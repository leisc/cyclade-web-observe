/**
 * Cyclade web_observe 的参考实现。
 *
 * 分两层：
 *   1. 框架无关的核心：ephemeral 抓取 / MCP 接管 / 结果校验
 *   2. 适配层：以某自研 agent 框架的 defineTool 为例，其他 agent 框架照形状改即可
 *
 * 关键设计：
 *   - 默认走一次性浏览器（快），登录态靠显式参数开启
 *   - 端点不可达时静默回退，但把 mode 暴露给调用方
 *   - 结果必须过 validate()，空壳/登录墙一律当失败
 */

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// ── 配置 ──────────────────────────────────────────────────────────────
const RUNTIME_CLI = "/opt/cyclade/runtime/node_modules/@cyclade/mcp/cyclade-cli.mjs";
const CYCLADE_HOME = "/opt/cyclade/data";
const ATTACH_ENDPOINT = process.env.CYCLADE_CDP ?? "http://127.0.0.1:9333";

const TIMEOUT_MS = 120_000;
const MIN_CHARS = 1200;
const MAX_CHARS = 20_000;

/** 视图低于这个长度，基本可以判定「只抓到了导航栏」。 */
const MIN_MEANINGFUL_VIEW = 800;

/** 出现这些特征说明撞上了登录墙或风控。 */
const BLOCK_MARKERS = ["扫码登录", "验证码", "安全验证", "Sign in", "captcha", "Access denied"];

// ── 类型 ──────────────────────────────────────────────────────────────
export type ObserveMode = "ephemeral" | "logged-in" | "ephemeral-fallback";

export type ObserveResult = {
	url: string;
	scene: string;
	sceneConfidence: number | null;
	mode: ObserveMode;
	view: string;
	elapsedMs: number;
};

// ── 核心：一次性抓取 ──────────────────────────────────────────────────
async function observeEphemeral(url: string, maxChars: number) {
	const { stdout } = await execFileAsync(
		process.execPath,
		[RUNTIME_CLI, "observe", url, "--json", "--max-chars", String(maxChars)],
		{
			timeout: TIMEOUT_MS,
			maxBuffer: 8 * 1024 * 1024,
			env: { ...process.env, CYCLADE_HOME, CYCLADE_MAX_THREADS: "2" },
		},
	);
	const data = JSON.parse(stdout);
	return {
		url: data.url ?? url,
		scene: data.scene12 ?? "UNKNOWN",
		sceneConfidence: data.sceneConf ?? null,
		mode: "ephemeral" as ObserveMode,
		view: (data.view1d?.text ?? "").slice(0, maxChars),
	};
}

// ── 核心：接管已登录浏览器 ────────────────────────────────────────────
/** 登录浏览器是否在跑。未启动就回退，而不是硬失败。 */
async function probeAttach(): Promise<string | undefined> {
	try {
		const res = await fetch(`${ATTACH_ENDPOINT}/json/version`, {
			signal: AbortSignal.timeout(800),
		});
		return res.ok ? ATTACH_ENDPOINT : undefined;
	} catch {
		return undefined;
	}
}

/**
 * 通过 stdio MCP 协议调用一次 goto。
 * 注意：observe 子命令不支持 --cdp-endpoint，接管只能走 mcp。
 */
function callMcpGoto(endpoint: string, url: string, maxChars: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [RUNTIME_CLI, "mcp", "--cdp-endpoint", endpoint], {
			env: { ...process.env, CYCLADE_HOME, CYCLADE_MAX_THREADS: "2" },
			stdio: ["pipe", "pipe", "pipe"],
		});

		let buffer = "";
		let settled = false;

		const finish = (error?: Error, text?: string) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				child.kill("SIGTERM");
			} catch {
				/* 可能已退出 */
			}
			if (error) reject(error);
			else resolve(text ?? "");
		};

		const timer = setTimeout(() => finish(new Error(`接管超时（${TIMEOUT_MS}ms）`)), TIMEOUT_MS);

		child.on("error", finish);
		child.on("exit", (code) => {
			if (!settled) finish(new Error(`MCP server 提前退出（code ${code}）`));
		});
		child.stderr.on("data", () => {});

		child.stdout.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			let index: number;
			while ((index = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, index).trim();
				buffer = buffer.slice(index + 1);
				if (!line.startsWith("{")) continue;

				let message: any;
				try {
					message = JSON.parse(line);
				} catch {
					continue;
				}

				if (message.id === 1) {
					child.stdin.write(
						`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
					);
					child.stdin.write(
						`${JSON.stringify({
							jsonrpc: "2.0",
							id: 2,
							method: "tools/call",
							params: { name: "goto", arguments: { url, max_chars: maxChars } },
						})}\n`,
					);
				} else if (message.id === 2) {
					const result = message.result ?? message.error;
					if (result?.isError) {
						finish(new Error(result.content?.[0]?.text ?? "MCP 工具返回错误"));
					} else {
						finish(undefined, result?.content?.[0]?.text ?? "");
					}
				}
			}
		});

		child.stdin.write(
			`${JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2024-11-05",
					capabilities: {},
					clientInfo: { name: "web-observe", version: "1.0" },
				},
			})}\n`,
		);
	});
}

/** 接管模式返回 Cyclade-1D 文本，头部形如 `# [INBOX_FEED 0.89] https://...`。 */
function parseViewHeader(text: string, fallbackUrl: string) {
	const match = text.match(/^#\s*\[([A-Za-z0-9_]+)\s+([0-9.]+)\]\s*(\S+)?/m);
	return {
		url: match?.[3] ?? fallbackUrl,
		scene: match?.[1] ?? "UNKNOWN",
		sceneConfidence: match?.[2] ? Number(match[2]) : null,
		mode: "logged-in" as ObserveMode,
		view: text,
	};
}

// ── 校验：不通过就当失败，别把空壳喂给上层 ────────────────────────────
export type Validation = { ok: boolean; reason?: string };

export function validate(result: ObserveResult, expectLoggedIn: boolean): Validation {
	if (expectLoggedIn && result.mode === "ephemeral-fallback") {
		return { ok: false, reason: "登录浏览器未启动，已回退到无登录模式" };
	}
	if (result.view.trim().length < MIN_MEANINGFUL_VIEW) {
		return { ok: false, reason: `视图仅 ${result.view.length} 字符，疑似捕获过早` };
	}
	const hit = BLOCK_MARKERS.find((marker) => result.view.includes(marker));
	if (hit) {
		return { ok: false, reason: `命中登录墙/风控特征「${hit}」` };
	}
	if ((result.sceneConfidence ?? 1) < 0.5) {
		return { ok: false, reason: `场景置信度 ${result.sceneConfidence}，页面可能未渲染完` };
	}
	return { ok: true };
}

// ── 对外入口 ──────────────────────────────────────────────────────────
export async function webObserve(
	url: string,
	options: { maxChars?: number; loggedIn?: boolean } = {},
): Promise<ObserveResult> {
	const maxChars = Math.min(MAX_CHARS, Math.max(MIN_CHARS, Math.trunc(options.maxChars ?? 4000)));
	const started = Date.now();

	let result: Omit<ObserveResult, "elapsedMs">;
	if (options.loggedIn) {
		const endpoint = await probeAttach();
		if (endpoint === undefined) {
			result = await observeEphemeral(url, maxChars);
			result.mode = "ephemeral-fallback";
		} else {
			result = parseViewHeader(await callMcpGoto(endpoint, url, maxChars), url);
		}
	} else {
		result = await observeEphemeral(url, maxChars);
	}

	return { ...result, elapsedMs: Date.now() - started };
}

// ── 适配层：某自研框架的 defineTool（其他框架照此改写） ─────────────────
//
// import { defineTool } from "@earendil-works/pi-durable";
// import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
//
// export const webObserveTool = defineTool({
//   name: "web_observe",
//   description:
//     "在本地浏览器中打开网页并返回结构化视图。默认一次性浏览器（快、无登录）；" +
//     "loggedIn=true 时接管已登录的常驻浏览器（慢，且会占用当前标签页）。" +
//     "纯搜索/静态文本请改用 fetch_url。",
//   parameters: obj({
//     url: str({ minLength: 1 }),
//     maxChars: opt(num({ description: "1200–20000，默认 4000" })),
//     loggedIn: opt(bool({ description: "true 时接管已登录浏览器" })),
//   }),
//   replay: "safe",
//   execute: async (args) => {
//     const result = await webObserve(args.url, {
//       maxChars: args.maxChars,
//       loggedIn: args.loggedIn === true,
//     });
//     const check = validate(result, args.loggedIn === true);
//     if (!check.ok) {
//       return { output: [{ type: "text", text: `取页失败：${check.reason}` }] };
//     }
//     return { output: [{ type: "text", text: JSON.stringify(result) }] };
//   },
// });

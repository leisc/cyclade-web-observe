// One-off MCP attach probe: connect to an already-running Chrome over CDP
// and issue a single tool call, without touching mcp.json.
import { spawn } from 'node:child_process';

const [, , endpoint, toolName, argsJson, timeoutMs = '60000'] = process.argv;
const cli = process.env.CYCLADE_CLI
  ?? `${process.env.HOME}/.cyclade/runtime/node_modules/@cyclade/mcp/cyclade-cli.mjs`;

if (!endpoint || !toolName) {
  console.error('用法: node attach-call.mjs <cdp-endpoint> <tool> <json-args> [timeoutMs]');
  console.error('例:   node attach-call.mjs http://127.0.0.1:9333 goto \'{"url":"https://example.com"}\'');
  process.exit(1);
}

try {
  const res = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1500) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch {
  console.error(`连不上 CDP 端点：${endpoint}`);
  console.error('先启动浏览器（scripts/login-desktop.sh start 或 scripts/chrome-profile.sh）。');
  process.exit(1);
}

const child = spawn(process.execPath, [cli, 'mcp', '--cdp-endpoint', endpoint], {
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buf = '';
let done = false;

function send(obj) {
  child.stdin.write(JSON.stringify(obj) + '\n');
}

function finish(code, text) {
  if (done) return;
  done = true;
  process.stdout.write(text ?? '');
  try { child.kill('SIGTERM'); } catch {}
  setTimeout(() => process.exit(code), 100);
}

const timer = setTimeout(() => finish(2, 'TIMEOUT waiting for tool result\n'), Number(timeoutMs));

child.stderr.on('data', () => {});

child.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line.startsWith('{')) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }

    if (msg.id === 1 && msg.result) {
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({
        jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: { name: toolName, arguments: JSON.parse(argsJson) },
      });
    } else if (msg.id === 2) {
      clearTimeout(timer);
      const r = msg.result ?? msg.error;
      if (r?.isError) {
        finish(1, 'TOOL_ERROR: ' + (r.content?.[0]?.text ?? JSON.stringify(r)) + '\n');
      } else {
        finish(0, (r?.content?.[0]?.text ?? JSON.stringify(r)) + '\n');
      }
    }
  }
});

child.on('exit', (code) => {
  if (!done) { clearTimeout(timer); finish(3, `server exited early (code ${code})\n`); }
});

send({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'attach-probe', version: '0' } },
});

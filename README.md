# cyclade-web-observe

一个 Agent Skill：教 agent **什么时候该用浏览器渲染取页，什么时候不该**。

针对 [Cyclade](https://huggingface.co/Cyclade-AI/cyclade-1) 的 `web_observe`（本地 Chromium + 28M 参数 ONNX 感知模型）编写，但结论对任何「渲染后取 DOM」的工具都适用。

---

## 为什么需要它

`web_observe` 的失败方式是**静默的**：

- 页面没渲染完就截图 → 返回「只有导航栏」的空壳，但 JSON 里字段齐全，看起来成功了
- 登录态过期 → 正常返回一个登录页视图，上层可能把它当正文总结
- 常驻浏览器没起 → 自动回退到无登录模式，读到的内容其实没有登录态

这四种模式我都踩过，写进了 `SKILL.md` 的第二节，每条都附实测证据。

---

## 核心结论

> **`web_observe` 是「眼睛」，不是「搜索引擎」。**

只有三个条件**同时**成立才值得用：

1. 内容必须 JS 渲染才拿得到
2. 需要交互（点击、翻页、填表）
3. 有可用登录态且不会中途失效

否则用 `fetch_url` / `curl`——快一个数量级，而且失败得明明白白。

实测对照：同一查询，纯 HTTP 抓 Bing 得 10 条结果（106 KB），`web_observe` 一次性模式返回 591 字节空壳。

---

## 安装

```bash
git clone https://github.com/<you>/cyclade-web-observe.git
cp -r cyclade-web-observe ~/.claude/skills/
# 或你所用 agent 的 skills 目录
```

---

## 内容

| 文件 | 说明 |
| :--- | :--- |
| [`SKILL.md`](SKILL.md) | 主文档：适用边界、四种失败模式、正确用法、验证清单 |
| [`reference/ubuntu-deployment.md`](reference/ubuntu-deployment.md) | 无显示器服务器上部署 + 拿登录态（含 macOS 屏幕共享的 VNC 认证坑） |
| [`reference/extension-example.ts`](reference/extension-example.ts) | 参考实现：双模式取页 + MCP 接管 + 结果校验 |
| [`reference/measured-baseline.md`](reference/measured-baseline.md) | 全部实测数字：耗时、内存、搜索对比、置信度 |
| [`scripts/login-desktop.sh`](scripts/login-desktop.sh) | 服务器上起 Xvfb + Chrome + x11vnc，供人工登录 |
| [`scripts/chrome-profile.sh`](scripts/chrome-profile.sh) | 本机起专用 Chrome（持久 profile + CDP 端口） |
| [`scripts/tabs.mjs`](scripts/tabs.mjs) | 管理 attach 模式下的标签页：列出 / 清理 / 自检 |
| [`scripts/attach-call.mjs`](scripts/attach-call.mjs) | 一次性 CLI，对已登录浏览器发单次 MCP 调用 |

---

## 三条最有用的经验

**1. 校验比调用重要。** 拿到结果先跑 `validate()`：字符数 < 800、命中登录墙特征、置信度 < 0.5，一律当失败。宁可报错，不要喂空壳给上层。

**2. 空就滚一屏再试，别重试第三次。** 同一页面加一次 `scroll` 从 0 条变 6 条；滚完还是空就换源。

**3. 接管模式只能走 `mcp`。** `observe` 子命令不支持 `--cdp-endpoint`，这点文档里没写，是我试出来的。

---

## 兼容性

- 上游工具：`@cyclade/mcp` 1.2.4（19 个工具，Apache-2.0）
- 官方行为准则 skill：`cyclade-browser`（由 `npx @cyclade/mcp agent-skill --apply` 安装）
- 本文档是**第三方补充**，与 Cyclade 官方无关，重点在「什么时候不该用」

---

## License

MIT

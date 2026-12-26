---
name: cyclade-web-observe
description: 用 Cyclade 的 web_observe 读取 JS 渲染页面、执行页面交互或访问登录态内容。包含适用边界判定、四种静默失败模式与验证清单。Use when a task truly needs a rendered DOM, clickable element handles, or an authenticated session; skip for plain HTTP fetches, static text extraction, and search-engine queries.
---

# Cyclade web_observe

给「要不要用浏览器渲染」这件事一个明确判据，并列出它会怎么骗你。

上游项目：[Cyclade-AI/cyclade-1](https://huggingface.co/Cyclade-AI/cyclade-1) ·
官方工具集 `@cyclade/mcp`（19 个工具，Apache-2.0）· 官方行为准则 skill `cyclade-browser`

---

## 一、先判断：默认不要用

`web_observe` 的代价是 **9–19 秒/次**，而纯 HTTP 抓取是 **< 1 秒**。先用三个问题筛：

| 条件 | 不满足时的做法 |
| :--- | :--- |
| 内容**必须** JS 渲染才拿得到？ | 用 `fetch_url` / `curl`，快一个数量级 |
| 需要**交互**（点击、翻页、填表）？ | 只读文本用 HTTP 抓取即可 |
| 有可用**登录态**且不会中途失效？ | 先解决登录，否则会静默降级 |

**三条全为真才用。** 只有一两条成立时，收益抵不过延迟和失败风险。

### 明确不适用的场景

- **搜索**。搜索引擎结果页是服务器端渲染的，HTTP 抓取反而更稳更快。实测同一查询：纯 HTML 抓 Bing 得 10 条结果（106 KB），`web_observe` 一次性模式返回 591 字节的空壳。
- **静态文章/文档**。`fetch_url` 直接拿正文，省掉渲染开销。
- **强风控站点**（部分国内搜索引擎）。渲染也过不去，IP 层面就被拦。

---

## 二、四种静默失败模式

这是本文档存在的核心理由：**它失败时不报错。**

### 1. 捕获过早 → 空壳

Cyclade 在页面 settle 之前就抓快照。SERP、无限滚动列表这类异步填充的页面，会返回一个「只有导航栏」的视图，但 JSON 里 `scene` 和 `view` 字段都有值，看起来是成功调用。

实测（Bing 搜索页）：

| 方式 | 返回 | 结果数 |
| :--- | :--- | :--- |
| 一次性 `observe` | 591 字节，仅搜索框 | 0 |
| attach 首屏 | 630 字符，仅导航栏 | 0 |
| attach + 滚动一屏 | 1,268 字符 | **6 条完整结果** |

**对策**：视图字符数低于阈值（建议 800）或结果区为空时，`scroll` 一屏再捕获一次。

### 2. 登录态过期 → 返回登录页

cookie 失效后不会报错，而是正常返回一个「请扫码登录」的页面视图。上层 agent 可能把它当成页面内容去总结。

**对策**：视图里出现登录墙特征（`扫码登录`、`验证码`、`Sign in`）时，返回明确错误，不要当成正文。

### 3. 端点不可达 → 静默回退

常驻浏览器没启动时，接管模式会回退到一次性模式。功能还能跑，但读的是**未登录**页面。

**对策**：结果里带 `mode` 字段（`ephemeral` / `logged-in` / `ephemeral-fallback`），调用方必须检查它。

### 4. 标签页被占用

接管模式复用**当前标签页**并导航它，不新开。无人值守时无所谓；有人在用浏览器时会被打断。

**对策**：无人值守场景可接受；交互场景需先确认用户不在使用。

---

## 三、正确用法

### 一次性模式（无登录，快）

```bash
npx -y @cyclade/mcp observe https://example.com --json --max-chars 4000
```

适合：公开的 JS 渲染页面、单次取页。

### 接管模式（有登录态，慢）

`observe` 子命令**不支持** `--cdp-endpoint`，接管只能走 `mcp`：

```bash
# 1) 起一个带持久 profile 的浏览器
chrome --remote-debugging-port=9333 --user-data-dir=/path/to/profile

# 2) 通过 stdio MCP 协议调用
#    initialize → tools/call goto
node cli.mjs mcp --cdp-endpoint http://127.0.0.1:9333
```

参考实现见 [`reference/extension-example.ts`](reference/extension-example.ts)。

### 取不到结果时

```text
view 字符数 < 800  →  scroll down 1 页  →  再捕获
仍为空             →  判定失败，换源，不要重试第三次
```

---

## 四、验证清单

调用后逐条核对，任何一条不通过都当失败处理：

- [ ] `mode` 是期望的模式（需要登录态时不能是 `ephemeral-fallback`）
- [ ] `view` 字符数 > 800，且不是「只有导航栏」的结构
- [ ] 视图里没有登录墙 / 验证码 / 风控特征
- [ ] `scene` 置信度 > 0.5（低于此值通常意味着页面没渲染完）
- [ ] 目标内容真的出现在视图里（关键词命中，而不是「应该有」）

---

## 五、部署

无显示器服务器上如何拿到登录态、如何起常驻浏览器：
见 [`reference/ubuntu-deployment.md`](reference/ubuntu-deployment.md)。

性能基线（2 vCPU / 1.6 GB Ubuntu）：
见 [`reference/measured-baseline.md`](reference/measured-baseline.md)。

---

## 六、一句话结论

**`web_observe` 是「眼睛」，不是「搜索引擎」。**
它的价值只在「渲染 + 交互 + 登录」三者同时成立时出现；
其余场景用 HTTP 抓取，快、稳、且失败得明明白白。

# scripts

配套脚本。都可独立运行，路径通过环境变量覆盖。

| 脚本 | 用途 |
| :--- | :--- |
| [`login-desktop.sh`](login-desktop.sh) | 无显示器服务器上起 Xvfb + Chrome(持久 profile) + x11vnc，供人工登录 |
| [`chrome-profile.sh`](chrome-profile.sh) | 在本机起一个专用 Chrome（持久 profile + CDP 端口），用于接管日常浏览器之外的会话 |
| [`tabs.mjs`](tabs.mjs) | 管理 attach 模式下的标签页：列出 / 按域名保留其余关闭 / 自检 |
| [`attach-call.mjs`](attach-call.mjs) | 一次性 CLI：通过 MCP 协议对已登录浏览器发单次工具调用，不改动任何配置 |

---

## 环境变量

| 变量 | 默认值 | 作用 |
| :--- | :--- | :--- |
| `CYCLADE_RUNTIME` | `$HOME/.cyclade/runtime` | npm 包安装目录（`tabs.mjs` 用来加载 `ws`） |
| `CYCLADE_CLI` | `$CYCLADE_RUNTIME/node_modules/@cyclade/mcp/cyclade-cli.mjs` | CLI 入口（`attach-call.mjs`） |
| `CYCLADE_DATA` | `/opt/cyclade/data` | 模型与 profile 所在目录（`login-desktop.sh`） |
| `SERVICE_USER` | 当前用户 | Chrome 以哪个用户运行（`login-desktop.sh`） |
| `CYCLADE_CDP` | `http://127.0.0.1:9333` | CDP 端点（`tabs.mjs`、`attach-call.mjs`） |
| `CYCLADE_CDP_PORT` | `9333` | 调试端口（`chrome-profile.sh`） |
| `CYCLADE_PROFILE_DIR` | `$HOME/.cyclade/profiles/main` | profile 目录（`chrome-profile.sh`） |

---

## 典型用法

### 服务器上配登录态

```bash
sudo ./login-desktop.sh start https://www.zhihu.com/signin
# 本地：ssh -N -L 5900:127.0.0.1:5900 user@server
#       open vnc://localhost:5900
sudo ./login-desktop.sh status
sudo ./login-desktop.sh stop          # 释放约 400 MB
```

### 一次性读取登录态页面

```bash
export CYCLADE_CLI=/opt/cyclade/runtime/node_modules/@cyclade/mcp/cyclade-cli.mjs
node attach-call.mjs http://127.0.0.1:9333 goto \
  '{"url":"https://www.zhihu.com/hot","max_chars":2000}' 90000
```

### 清理堆积的标签页

```bash
node tabs.mjs list
node tabs.mjs close --keep zhihu.com            # dry-run
node tabs.mjs close --keep zhihu.com --apply    # 真正关闭
```

---

## 注意

- `tabs.mjs` 依赖 `ws`，从 `CYCLADE_RUNTIME` 目录解析；如果报 `Cannot find module 'ws'`，把该变量指向装过 `@cyclade/mcp` 的目录。
- `attach-call.mjs` 每次都是新进程，但页面状态留在浏览器里，所以连续调用能接上前一次的位置。
- `login-desktop.sh` 的 `start` 会在已有进程时跳过重复启动；`stop` 会连 Chrome 一起停。

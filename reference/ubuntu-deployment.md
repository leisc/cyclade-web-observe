# 在无显示器的 Ubuntu 服务器上部署

目标：让 Cyclade 在远程服务器上既能渲染页面，又能复用人工登录的会话。

---

## 1. 前置

- Node.js ≥ 20.18
- Chrome / Chromium（`google-chrome` 或 `chromium-browser`）
- 磁盘：运行时约 600 MB + 模型 47 MB

```bash
node -v && google-chrome --version
```

---

## 2. 安装运行时

```bash
mkdir -p /opt/cyclade/runtime && cd /opt/cyclade/runtime
npm init -y
npm install @cyclade/mcp
```

### 必踩的坑：原生库 postinstall 被拦

较新的 npm 默认不执行依赖的安装脚本，`onnxruntime-node` 的原生库会缺失，表现为 ONNX 加载直接失败。补跑：

```bash
npm install-scripts approve onnxruntime-node
npm rebuild onnxruntime-node --foreground-scripts
```

验证原生库存在：

```bash
find node_modules/onnxruntime-node -name "libonnxruntime.so*" | head
```

### 拉模型

```bash
npx @cyclade/mcp pull
```

国内网络若无法直连 huggingface.co，用镜像：

```bash
CYCLADE_HF_ENDPOINT=https://hf-mirror.com npx @cyclade/mcp pull
```

模型默认落在 `~/.cyclade/models/`。用 `CYCLADE_HOME` 可改数据目录：

```bash
CYCLADE_HOME=/opt/cyclade/data npx @cyclade/mcp doctor
```

自检通过会看到 `Loaded : ... ms` 和 `Smoke OK`。

---

## 3. 登录态：可视化桌面

服务器没有显示器，`peek` 用不了。用 Xvfb + x11vnc 造一个。

```bash
apt-get install -y xvfb x11vnc
```

启动（完整脚本见 [`scripts/login-desktop.sh`](../scripts/login-desktop.sh)，核心就三行）：

```bash
Xvfb :99 -screen 0 1440x900x24 -nolisten tcp -ac &
DISPLAY=:99 google-chrome --user-data-dir=/path/to/profile \
  --remote-debugging-port=9333 --remote-debugging-address=127.0.0.1 &
x11vnc -display :99 -localhost -forever -shared -bg
```

### 关键：必须用 VNC 密码认证

macOS 的「屏幕共享」**不接受无认证的 VNC**。表现是连接后在 `ClientInit` 阶段直接断开，服务端日志只有一行：

```
rfbProcessClientMessage: client gone
```

这不是网络问题，是客户端兼容问题。修法是给 x11vnc 设密码：

```bash
x11vnc -storepasswd <password> /path/to/vnc.pass
x11vnc -display :99 -localhost -rfbauth /path/to/vnc.pass -forever -shared -bg
```

验证服务器广播的认证类型（`2` = 需要密码，`1` = 无认证）：

```bash
python3 - <<'PY'
import socket
s = socket.create_connection(("127.0.0.1", 5900), timeout=5)
print(s.recv(12))
s.sendall(b"RFB 003.008\n")
n = s.recv(1)[0]
print("types:", list(s.recv(n)))
PY
```

### 连上去

```bash
ssh -N -L 5900:127.0.0.1:5900 user@server
open vnc://localhost:5900        # macOS
```

登录一次后，会话留在 profile 目录里，下次启动同一 profile 即恢复。

### Chrome 136+ 的硬限制

调试开关指向默认数据目录会被**直接忽略**，必须配非默认 `--user-data-dir`。所以「复用日常 Chrome 的 profile」这条路官方封死了。

---

## 4. 让工具接管这个浏览器

```bash
node cli.mjs mcp --cdp-endpoint http://127.0.0.1:9333
```

注意：`observe` 子命令**不支持** `--cdp-endpoint`，只有 `mcp` 支持。

### 安全红线

`--remote-debugging-address` 绝不能写 `0.0.0.0`。CDP 等于浏览器的完全控制权，暴露到公网等于把登录态送人。需要跨机访问就用 SSH 隧道。

---

## 5. 常驻 vs 按需

| | 常驻 | 按需 |
| :--- | :--- | :--- |
| 内存 | 长期占 350–400 MB | 用完即释放 |
| 登录态 | 随时可用 | 每次要重新拉起 |
| 适合 | 内存充裕、频繁访问 | 1.5 GB 级小机器 |

1.6 GB 的机器建议按需：登录桌面平时停着，需要时 `start`，用完 `stop`。

---

## 6. 资源参考

| 项 | 数值（2 vCPU / 1.6 GB） |
| :--- | :--- |
| 运行时安装 | 577 MB |
| 模型 | 47 MB |
| Chrome 常驻 | ~350 MB |
| Xvfb | ~40 MB |
| x11vnc | ~15 MB |
| 单次 `observe` 峰值 | 229 MB（用完即释放） |

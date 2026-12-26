#!/usr/bin/env bash
# Cyclade 远程登录桌面：Xvfb + Chrome(持久 profile) + x11vnc
#
# 用途：在无显示器的服务器上开一个可视化浏览器，让你通过 SSH 隧道连进来，
#       手动登录需要的站点（扫码 / 密码 / 2FA 都可以）。登录态留在
#       /opt/cyclade/data/profile，后续 Cyclade 用 --cdp-endpoint 接管即可复用。
#
# 用法：
#   ./login-desktop.sh start [url]   启动（默认打开知乎登录页）
#   ./login-desktop.sh status        查看状态
#   ./login-desktop.sh stop          全部停止
#
# 连接方式（在你本地机器执行）：
#   ssh -L 5900:127.0.0.1:5900 root@<服务器>
#   然后 macOS 打开「屏幕共享」连 vnc://localhost:5900，或任意 VNC 客户端连 127.0.0.1:5900

set -uo pipefail

DISPLAY_NUM=":99"
CDP_PORT="9333"
VNC_PORT="5900"
DATA_DIR="${CYCLADE_DATA:-/opt/cyclade/data}"
PROFILE="${DATA_DIR}/profile"
SERVICE_USER="${SERVICE_USER:-$(id -un)}"
LOG="/var/log/cyclade-desktop.log"
URL="${2:-https://www.zhihu.com/signin}"

chrome_pid() { pgrep -f "remote-debugging-port=${CDP_PORT}" | head -1; }

case "${1:-start}" in
  start)
    if ! pgrep -f "Xvfb ${DISPLAY_NUM}" >/dev/null; then
      Xvfb "${DISPLAY_NUM}" -screen 0 1440x900x24 -nolisten tcp -ac >/dev/null 2>&1 &
      sleep 1
      echo "[ok] Xvfb ${DISPLAY_NUM}"
    else
      echo "[--] Xvfb 已在运行"
    fi

    if [ -z "$(chrome_pid)" ]; then
      mkdir -p "$PROFILE"
      chown -R "${SERVICE_USER}:${SERVICE_USER}" "$PROFILE"
      chmod 700 "$PROFILE"
      su -s /bin/bash "${SERVICE_USER}" -c "DISPLAY=${DISPLAY_NUM} google-chrome \
        --no-first-run --no-default-browser-check \
        --user-data-dir=${PROFILE} \
        --remote-debugging-port=${CDP_PORT} \
        --remote-debugging-address=127.0.0.1 \
        --window-size=1440,860 \
        '${URL}'" >"${LOG}" 2>&1 &
      sleep 5
      echo "[ok] Chrome 已启动（profile: ${PROFILE}）"
    else
      echo "[--] Chrome 已在运行（PID $(chrome_pid)）"
    fi

    if ! pgrep -x x11vnc >/dev/null; then
      x11vnc -display "${DISPLAY_NUM}" -localhost -nopw -forever -shared -bg -o "${LOG}.vnc" >/dev/null 2>&1
      sleep 1
      echo "[ok] x11vnc 已启动（仅监听 127.0.0.1:${VNC_PORT}）"
    else
      echo "[--] x11vnc 已在运行"
    fi

    echo
    echo "本地执行：ssh -L ${VNC_PORT}:127.0.0.1:${VNC_PORT} root@<服务器>"
    echo "然后 VNC 客户端连 127.0.0.1:${VNC_PORT}"
    echo "CDP 端口：http://127.0.0.1:${CDP_PORT}（供 Cyclade --cdp-endpoint 使用）"
    ;;

  status)
    echo "Xvfb    : $(pgrep -f "Xvfb ${DISPLAY_NUM}" >/dev/null && echo running || echo stopped)"
    echo "Chrome  : $([ -n "$(chrome_pid)" ] && echo "running (PID $(chrome_pid))" || echo stopped)"
    echo "x11vnc  : $(pgrep -x x11vnc >/dev/null && echo running || echo stopped)"
    echo "profile : $(du -sh "$PROFILE" 2>/dev/null | cut -f1)"
    echo "CDP     : $(curl -s --max-time 3 http://127.0.0.1:${CDP_PORT}/json/version >/dev/null && echo ok || echo unreachable)"
    echo "内存    : $(free -m | awk 'NR==2{print $7" MB available"}')"
    ;;

  stop)
    pkill -x x11vnc 2>/dev/null && echo "[ok] x11vnc 已停止"
    [ -n "$(chrome_pid)" ] && { pkill -f "remote-debugging-port=${CDP_PORT}"; echo "[ok] Chrome 已停止"; }
    pkill -f "Xvfb ${DISPLAY_NUM}" 2>/dev/null && echo "[ok] Xvfb 已停止"
    ;;

  *)
    echo "用法: $0 {start [url]|status|stop}" >&2
    exit 1
    ;;
esac

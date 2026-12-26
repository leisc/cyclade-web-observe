#!/usr/bin/env bash
# 启动一个「专用」Chrome，供 Cyclade MCP 接管，并保留登录态。
#
# 为什么不直接用日常 Chrome：
#   1. 日常 Chrome 没有 --remote-debugging-port，CDP 接不上；
#   2. Chrome 136 起，若把调试端口指向默认数据目录，该开关会被直接忽略
#      （官方为防 cookie 窃取而做的限制），所以必须用独立的 --user-data-dir。
#
# 用法：
#   ./chrome-profile.sh            # 默认端口 9333，profile 在 ~/.cyclade/profiles/main
#   CYCLADE_CDP_PORT=9444 ./chrome-profile.sh
#   CYCLADE_PROFILE_DIR=~/cyclade/zhihu ./chrome-profile.sh
#
# 启动后：在这个窗口里手动登录需要的站点（知乎等），cookie 会留在这个 profile 里，
# 下次用同样的 profile 启动即可保持登录。

set -euo pipefail

PORT="${CYCLADE_CDP_PORT:-9333}"
PROFILE="${CYCLADE_PROFILE_DIR:-$HOME/.cyclade/profiles/main}"
CHROME="${CYCLADE_CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"

if [ ! -x "$CHROME" ]; then
  echo "找不到 Chrome：$CHROME" >&2
  echo "用 CYCLADE_CHROME_PATH 指定可执行文件路径。" >&2
  exit 1
fi

mkdir -p "$PROFILE"
chmod 700 "$PROFILE" 2>/dev/null || true

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 $PORT 已被占用，先确认占用者不是别的程序：" >&2
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | head -3 >&2
  echo "换一个端口：CYCLADE_CDP_PORT=9444 $0" >&2
  exit 1
fi

echo "启动 Chrome"
echo "  profile : $PROFILE"
echo "  CDP     : http://127.0.0.1:$PORT"
echo

"$CHROME" \
  --remote-debugging-port="$PORT" \
  --remote-debugging-address=127.0.0.1 \
  --user-data-dir="$PROFILE" \
  --no-first-run \
  --no-default-browser-check \
  >/dev/null 2>&1 &

for _ in $(seq 1 40); do
  if curl -fsS --max-time 1 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
    echo "已就绪。"
    echo "接下来在这个窗口里手动登录需要的站点，登录态会保存到上面的 profile 目录。"
    echo "然后让 Cyclade 接上：mcp 启动参数加 --cdp-endpoint http://127.0.0.1:$PORT"
    exit 0
  fi
  sleep 0.5
done

echo "20 秒内端口没起来。常见原因：同一个 profile 已经有一个 Chrome 在跑。" >&2
exit 1

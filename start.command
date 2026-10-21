#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH="/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo '需要 Node.js 20 或更新版本。安装后再次双击启动。'
  read -r 'reply?按回车关闭…'
  exit 1
fi
if curl -fsS --max-time 2 http://127.0.0.1:47831/api/health 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.exit(JSON.parse(s).app==="product-bridge-local"?0:1)}catch{process.exit(1)}})'; then
  open 'http://127.0.0.1:47831'
  exit 0
fi
echo '商品桥启动中。保留此窗口；按 Ctrl+C 停止服务。'
(sleep 2; open 'http://127.0.0.1:47831') &
exec node server.mjs

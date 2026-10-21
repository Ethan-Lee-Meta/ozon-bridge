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
  actual_data=$(curl -fsS --max-time 3 http://127.0.0.1:47831/api/state | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).settings.dataPath||"")}catch{process.exit(1)}})')
  expected_data="${PWD}/data"
  if [[ "$actual_data" != "$expected_data" ]]; then
    echo "47831端口运行的是另一份商品桥，已拒绝打开旧实例。"
    echo "已有数据目录：$actual_data"
    echo "本次数据目录：$expected_data"
    echo '请先通过原实例的启动目录正常停止服务。'
    read -r 'reply?按回车关闭…'
    exit 1
  fi
  open 'http://127.0.0.1:47831'
  exit 0
fi
echo '商品桥启动中。保留此窗口；按 Ctrl+C 停止服务。'
(sleep 2; open 'http://127.0.0.1:47831') &
exec node server.mjs

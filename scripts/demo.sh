#!/bin/sh
# 시연 환경 띄우기(전부 모의). 로그는 .demo-logs/.
#   scripts/demo.sh            켜기. 블록체인 서버가 이미 켜져 있으면 그대로 두고 위임장·결제 기록을 이어서 쓴다.
#   scripts/demo.sh --fresh    처음부터. 블록체인과 기록을 모두 지우고 새로 시작한다.
#   scripts/demo.sh stop       앱·은행·가맹점·에이전트만 끈다. 블록체인은 켜 둬서 다음에 켜면 기록이 남아 있다.
#   scripts/demo.sh stop --all 블록체인까지 모두 끈다. 다음에 켜면 기록이 초기화된다(로컬 체인은 꺼지면 내용이 사라진다).
# 포트: 체인 8546(8545는 다른 프로젝트가 쓸 수 있다), 가맹점 8801~8804, 게이트웨이 8790, 에이전트 8795, 앱 5183.
cd "$(dirname "$0")/.." || exit 1
LOGS=.demo-logs; mkdir -p "$LOGS"
export ANCHOR_RPC_URL="${ANCHOR_RPC_URL:-http://127.0.0.1:8546}"
stop_services() { [ -f "$LOGS/pids" ] && while read -r p; do kill "$p" 2>/dev/null; done < "$LOGS/pids"; rm -f "$LOGS/pids"; }
stop_chain() { [ -f "$LOGS/chain.pid" ] && kill "$(cat "$LOGS/chain.pid")" 2>/dev/null; rm -f "$LOGS/chain.pid"; pkill -f "hardhat node --port 8546" 2>/dev/null; true; }
# 포트 확인은 nc 대신 node로 한다(nc는 윈도우 Git Bash 등에 없다).
port_open() { node -e 'const s=require("net").connect(+process.argv[1],"127.0.0.1");s.setTimeout(1000);s.on("connect",()=>{s.end();process.exit(0)});s.on("error",()=>process.exit(1));s.on("timeout",()=>{s.destroy();process.exit(1)})' "$1" 2>/dev/null; }
chain_alive() { [ -f "$LOGS/chain.pid" ] && kill -0 "$(cat "$LOGS/chain.pid")" 2>/dev/null && port_open 8546; }
bg() { name=$1; shift; "$@" > "$LOGS/$name.log" 2>&1 & echo $! >> "$LOGS/pids"; }
wait_port() { i=0; while ! port_open "$1"; do i=$((i+1)); [ $i -gt 60 ] && { echo "포트 $1 대기 실패. $LOGS 확인"; exit 1; }; sleep 0.5; done; }

if [ "$1" = "stop" ]; then
  stop_services
  if [ "$2" = "--all" ]; then stop_chain; echo "모두 껐다(다음에 켜면 기록이 초기화된다)"; else echo "껐다. 블록체인은 켜 둬서 다음에 켜면 기록이 남아 있다(모두 끄려면 stop --all)"; fi
  exit 0
fi
stop_services

if [ "$1" = "--fresh" ] || ! chain_alive || [ ! -f ledger/data/chain.json ]; then
  [ "$1" = "--fresh" ] && echo "처음부터 시작한다(기록을 지운다)" || echo "블록체인 서버가 꺼져 있어 새로 시작한다(이전 기록은 이어 쓸 수 없어 지운다)"
  stop_chain
  rm -rf gateway/data ledger/data
  sh -c "cd ledger/chain && exec npx hardhat node --port 8546" > "$LOGS/chain.log" 2>&1 & echo $! > "$LOGS/chain.pid"
  wait_port 8546
  # 포트가 열려도 노드가 RPC를 받기까지 잠깐 걸릴 수 있어 몇 번 다시 시도한다
  n=0; until node ledger/scripts/deploy.ts 2>/dev/null; do n=$((n+1)); [ $n -ge 10 ] && { echo "배포 실패. $LOGS/chain.log 확인"; exit 1; }; sleep 1; done
else
  echo "켜져 있는 블록체인과 이전 기록을 이어서 쓴다(처음부터 하려면 --fresh)"
fi
# 분쟁 판정 화면이 "알려진 레지스트리 주소"만 읽도록 앱에 알려 준다
node -e "console.log('VITE_REGISTRY_ADDRESS=' + require('./ledger/data/chain.json').address)" > app/.env.local
bg merchants node merchants/src/server.ts;  wait_port 8804
bg gateway node gateway/src/server.ts;      wait_port 8790
# --env-file은 이미 있는 환경변수를 덮지 않는다. 셸에서 물려받은 ANTHROPIC_*(예: 다른 도구가 넣은 BASE_URL)가 .env보다 앞서면 키가 엉뚱한 주소로 가 401이 난다.
[ -f .env ] && unset $(grep -oE '^ANTHROPIC_[A-Z_]+' .env)
bg agent node --env-file-if-exists=.env agent/src/server.ts; wait_port 8795
bg app npm --prefix app run dev -- --host 127.0.0.1 --port 5183 --strictPort; wait_port 5183
echo "준비됨: http://127.0.0.1:5183  (로그 $LOGS/, 끄기 scripts/demo.sh stop)"

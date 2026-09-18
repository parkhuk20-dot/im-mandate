#!/bin/sh
# 시연 환경 한 번에 띄우기(전부 모의). 로그는 .demo-logs/. 끝낼 때: scripts/demo.sh stop
# 포트: 체인 8546(8545는 다른 프로젝트가 쓸 수 있다), 가맹점 8801~8804, 게이트웨이 8790, 에이전트 8795, 앱 5183.
# 로컬 체인은 띄울 때마다 비어 있으므로 게이트웨이 DB도 매번 새로 시작한다(기기 키는 브라우저에 남는다).
cd "$(dirname "$0")/.." || exit 1
LOGS=.demo-logs; mkdir -p "$LOGS"
export ANCHOR_RPC_URL="${ANCHOR_RPC_URL:-http://127.0.0.1:8546}"
stop() { [ -f "$LOGS/pids" ] && while read -r p; do kill "$p" 2>/dev/null; done < "$LOGS/pids"; rm -f "$LOGS/pids"; }
if [ "$1" = "stop" ]; then stop; echo "멈췄다"; exit 0; fi
stop
rm -rf gateway/data ledger/data
bg() { name=$1; shift; "$@" > "$LOGS/$name.log" 2>&1 & echo $! >> "$LOGS/pids"; }
wait_port() { i=0; while ! nc -z 127.0.0.1 "$1" 2>/dev/null; do i=$((i+1)); [ $i -gt 60 ] && { echo "포트 $1 대기 실패. $LOGS 확인"; exit 1; }; sleep 0.5; done; }

bg chain sh -c "cd ledger/chain && exec npx hardhat node --port 8546"
wait_port 8546
# 포트가 열려도 노드가 RPC를 받기까지 잠깐 걸릴 수 있어 몇 번 다시 시도한다
n=0; until node ledger/scripts/deploy.ts; do n=$((n+1)); [ $n -ge 10 ] && { echo "배포 실패. $LOGS/chain.log 확인"; exit 1; }; sleep 1; done
# 분쟁 판정 화면이 "알려진 레지스트리 주소"만 읽도록 앱에 알려 준다
node -e "console.log('VITE_REGISTRY_ADDRESS=' + require('./ledger/data/chain.json').address)" > app/.env.local
bg merchants node merchants/src/server.ts;  wait_port 8804
bg gateway node gateway/src/server.ts;      wait_port 8790
bg agent node --env-file-if-exists=.env agent/src/server.ts; wait_port 8795
bg app npm --prefix app run dev -- --host 127.0.0.1 --port 5183 --strictPort; wait_port 5183
echo "준비됨: http://127.0.0.1:5183  (로그 $LOGS/, 종료 scripts/demo.sh stop)"

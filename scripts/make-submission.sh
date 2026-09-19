#!/bin/sh
# 제출용 파일을 만든다. 커밋된 내용만 담고(작업 중인 파일·키·node_modules 제외), 심사위원이 바로 실행할 수 있게 .env를 넣어 준다.
#   sh scripts/make-submission.sh            → 마지막 커밋으로
#   sh scripts/make-submission.sh <커밋>     → 그 커밋으로
set -e
cd "$(dirname "$0")/.."
REF="${1:-HEAD}"
NAME="im-mandate-제출-$(date +%Y%m%d)"
OUT="$(pwd)/../$NAME.zip"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git archive --format=tar "$REF" | (cd "$TMP" && tar xf -)     # 커밋된 파일만(.env·node_modules·data는 .gitignore로 빠짐)
cp docs/심사위원-실행안내.md "$TMP/실행안내.md"
sed -e 's|^ANTHROPIC_BASE_URL=.*|ANTHROPIC_BASE_URL=https://im-mandate.vercel.app/api/llm|' \
    -e 's|^ANTHROPIC_API_KEY=.*|ANTHROPIC_API_KEY=IMBANK-JUDGE-2026|' \
    .env.example > "$TMP/.env"                                 # 심사용 중계 주소와 접속 코드(진짜 키가 아니다)

if grep -rqE 'sk-ant-|sk-[A-Za-z0-9]{20,}' "$TMP"; then echo "키처럼 보이는 문자열이 있다. 중단한다."; exit 1; fi
( cd "$TMP" && zip -qr "$OUT" . -x '.git/*' )
echo "만들었다: $OUT"
unzip -l "$OUT" | tail -3

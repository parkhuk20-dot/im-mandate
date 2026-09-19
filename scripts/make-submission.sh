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

# 키가 섞여 들어갔는지 마지막 확인(이 스크립트 자신은 검사에서 뺀다)
# 접두사만 언급한 문서가 걸리지 않게 실제 키 길이까지 본다
if grep -rqE "sk""-[A-Za-z0-9_-]{20,}" "$TMP" --exclude=make-submission.sh; then echo "키처럼 보이는 문자열이 있다. 중단한다."; exit 1; fi
# zip 대신 python으로 묶는다(한글 파일 이름이 깨지지 않게 UTF-8 표시를 넣는다)
python3 - "$TMP" "$OUT" <<'PY'
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d != ".git"]
        for f in files:
            full = os.path.join(root, f)
            zi = zipfile.ZipInfo(os.path.relpath(full, src))
            zi.flag_bits |= 0x800  # 이름이 UTF-8임을 표시
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = (os.stat(full).st_mode & 0xFFFF) << 16
            with open(full, "rb") as fh: z.writestr(zi, fh.read())
PY
echo "만들었다: $OUT"
python3 -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(len(z.namelist()), \"개 파일\"); print(\"\\n\".join(n for n in z.namelist() if \"/\" not in n)[:400])" "$OUT"

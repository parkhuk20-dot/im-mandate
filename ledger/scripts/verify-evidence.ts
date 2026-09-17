// 분쟁 증거 묶음의 독립 검증. 서버·DB 없이 evidence JSON과 앵커(로컬 EVM 또는 파일)만으로 판정한다. 브라우저 앱과 같은 검증기(src/verify.ts)를 쓴다.
// 사용: node ledger/scripts/verify-evidence.ts <evidence.json> [rpcUrl | anchors.json] [레지스트리 주소]
//   레지스트리 주소를 주면, 증거가 다른 컨트랙트를 가리킬 때 읽지 않는다.
// exit 0 = 범위 안 정상 실행 또는 범위 밖이라 차단됨(기록이 온전하고 은행이 규칙대로 했다). exit 1 = 그 밖(변조·불일치·범위 밖 실행 의심·보류). 모의다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evmReader, verifyEvidence, type ChainReader, type Evidence } from "../src/verify.ts";

// 파일 앵커(모의의 모의): anchors.json과 그 옆의 .mandates.json을 읽는다.
export function fileReader(anchorsPath: string): ChainReader {
  const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
  return {
    root: async (_ref, batchId) => (read(anchorsPath) as { batchId: string; root: string }[]).find((a) => a.batchId === batchId)?.root ?? null,
    // 파일 앵커의 시각은 게이트웨이의 주입 시계와 다른 시계라 비교에 쓰지 않는다(상태만).
    mandateStatus: async (_ref, hash) => ({ status: (read(anchorsPath.replace(/\.json$/, "") + ".mandates.json") as Record<string, { status: string }>)[hash]?.status ?? "UNKNOWN" }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [path, source, address] = process.argv.slice(2);
  if (!path) { console.error("usage: verify-evidence.ts <evidence.json> [rpcUrl | anchors.json]"); process.exit(2); }
  const ev = JSON.parse(readFileSync(path, "utf8")) as Evidence;
  const src = source ?? process.env.ANCHOR_RPC_URL ?? "http://127.0.0.1:8545";
  const r = await verifyEvidence(ev, /^https?:/.test(src) ? evmReader(src, address ?? process.env.ANCHOR_CONTRACT) : fileReader(src));
  for (const c of r.checks) console.log(`${c.ok === null ? "??  " : c.ok ? "OK  " : "FAIL"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
  console.log(`판정: ${r.label}${r.reason ? ` (${r.reason})` : ""} — 증거가 가리키는 것이며 법적 책임 판단이 아니다`);
  process.exit(r.verdict === "OK" || r.verdict === "BLOCKED" ? 0 : 1);
}

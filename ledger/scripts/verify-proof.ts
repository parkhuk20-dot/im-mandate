// 독립 검증. 서버·DB 없이 proof JSON과 앵커(파일 또는 로컬 EVM)만으로 확인한다.
// 사용: node scripts/verify-proof.ts <proof.json> [anchors.json | rpcUrl]
//   anchor.ref가 file:… 이면 anchors.json(기본 ledger/data/anchors.json), evm:… 이면 JSON-RPC eth_call로 roots(batchId)를 읽는다(기본 ANCHOR_RPC_URL 또는 http://127.0.0.1:8545).
// exit 0 = 세 단계(leaf → root → anchor) 모두 일치. exit 1 = 하나라도 불일치. node:crypto와 fetch만 쓴다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashCanonical, parseEvmRef, readChainRoot, verifyProof, type ProofStep } from "../src/canon.ts";

type Proof = { record: unknown; leafHash: string; batchId: string | null; merkleRoot: string | null; proof: ProofStep[]; anchor?: { status: string; ref?: string } };
type Anchor = { batchId: string; root: string };

export function verify(p: Proof, anchors: Anchor[]): { ok: boolean; steps: { name: string; ok: boolean; detail?: string }[] } {
  const leaf = hashCanonical(p.record);
  const steps = [{ name: "leafHash = sha256(canonical(record))", ok: leaf === p.leafHash, detail: leaf === p.leafHash ? undefined : `계산 ${leaf} ≠ 제시 ${p.leafHash}` }];
  const rootOk = p.merkleRoot !== null && verifyProof(p.leafHash, p.proof, p.merkleRoot);
  steps.push({ name: "proof → merkleRoot", ok: rootOk, detail: rootOk ? undefined : p.merkleRoot === null ? "UNANCHORED (배치 없음)" : "루트 불일치" });
  const a = anchors.find((x) => x.batchId === p.batchId);
  const anchorOk = !!a && a.root === p.merkleRoot;
  steps.push({ name: "anchor root", ok: anchorOk, detail: anchorOk ? undefined : a ? `앵커 ${a.root} ≠ 제시 ${p.merkleRoot}` : `앵커에 배치 없음: ${p.batchId}` });
  return { ok: steps.every((s) => s.ok), steps };
}

// 앵커 출처를 읽어 {batchId, root} 목록으로 만든다. evm이면 체인에서, 아니면 파일에서.
export async function loadAnchors(p: Proof, source?: string): Promise<{ anchors: Anchor[]; where: string }> {
  const evm = p.anchor?.ref ? parseEvmRef(p.anchor.ref) : null;
  if (evm) {
    const rpcUrl = source ?? process.env.ANCHOR_RPC_URL ?? "http://127.0.0.1:8545";
    const { chainId, root } = await readChainRoot(rpcUrl, evm.address, evm.batchId);
    const where = `evm ${rpcUrl} chainId=${chainId} ${evm.address} roots(${evm.batchId})`;
    if (chainId !== evm.chainId) return { anchors: [], where: where + ` — ref의 chainId ${evm.chainId}와 다름` };
    return { anchors: root ? [{ batchId: evm.batchId, root }] : [], where };
  }
  const path = source ?? fileURLToPath(new URL("../data/anchors.json", import.meta.url));
  return { anchors: JSON.parse(readFileSync(path, "utf8")) as Anchor[], where: `file ${path}` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [proofPath, source] = process.argv.slice(2);
  if (!proofPath) { console.error("usage: verify-proof.ts <proof.json> [anchors.json | rpcUrl]"); process.exit(2); }
  const p = JSON.parse(readFileSync(proofPath, "utf8")) as Proof;
  let r;
  try {
    const { anchors, where } = await loadAnchors(p, source);
    console.log(`anchor source: ${where}`);
    r = verify(p, anchors);
  } catch (e) {
    console.log(`FAIL anchor 읽기 실패 — ${(e as Error).message}`); console.log("FAIL"); process.exit(1);
  }
  for (const s of r.steps) console.log(`${s.ok ? "OK  " : "FAIL"} ${s.name}${s.detail ? ` — ${s.detail}` : ""}`);
  console.log(r.ok ? "OK" : "FAIL");
  process.exit(r.ok ? 0 : 1);
}

// 정본 직렬화·해시·Merkle. 순수 함수만. 검증 스크립트가 서버 없이 이 파일만 쓴다.
// 규칙은 docs/spec.md 3절·4.4절·7절.
import { createHash } from "node:crypto";

export function canonical(v: unknown): string {
  return JSON.stringify(sortKeys(v));
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = Object.create(null); // __proto__ 같은 키도 그냥 키로 담긴다(해시에서 빠지지 않게)
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortKeys(x);
    }
    return out;
  }
  return v;
}

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const hashCanonical = (v: unknown) => sha256(canonical(v));

export type ProofStep = { hash: string; position: "left" | "right" };
const pair = (l: string, r: string) => sha256(Buffer.concat([Buffer.from(l, "hex"), Buffer.from(r, "hex")]));

// 홀수 레벨의 마지막 노드는 복제하지 않고 그대로 올린다.
export function merkleRoot(leaves: string[]): string {
  if (leaves.length === 0) throw new Error("empty batch");
  let level = leaves;
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? pair(level[i]!, level[i + 1]!) : level[i]!);
    level = next;
  }
  return level[0]!;
}

export function merkleProof(leaves: string[], index: number): ProofStep[] {
  const proof: ProofStep[] = [];
  let level = leaves, i = index;
  while (level.length > 1) {
    const sib = i % 2 === 0 ? i + 1 : i - 1;
    if (sib < level.length) proof.push({ hash: level[sib]!, position: sib < i ? "left" : "right" });
    const next: string[] = [];
    for (let j = 0; j < level.length; j += 2) next.push(j + 1 < level.length ? pair(level[j]!, level[j + 1]!) : level[j]!);
    level = next; i = Math.floor(i / 2);
  }
  return proof;
}

export function verifyProof(leaf: string, proof: ProofStep[], root: string): boolean {
  let h = leaf;
  for (const p of proof) h = p.position === "left" ? pair(p.hash, h) : pair(h, p.hash);
  return h === root;
}

// 오프셋 있는 ISO-8601만 받는다.
export const ISO_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
export const isIsoWithOffset = (s: unknown): s is string => typeof s === "string" && ISO_OFFSET.test(s) && !Number.isNaN(Date.parse(s));

// KST 달력 월 키 YYYY-MM.
export function monthKeyKst(iso: string): string {
  return new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 7);
}
// 서버 시계 기본값: KST 오프셋 표기.
export function nowKst(d = new Date()): string {
  return new Date(d.getTime() + 9 * 3600e3).toISOString().replace("Z", "+09:00");
}

// ---------- EVM 앵커 공통(순수) ----------
// 컨트랙트 키: batchId 문자열을 sha256으로 32바이트에 고정한다.
export const batchKey = (batchId: string) => "0x" + sha256(batchId);
// keccak256("roots(bytes32)")[0:4]. node:crypto에 keccak이 없어 상수로 둔다. tests/evm.test.ts가 ethers로 대조한다.
export const ROOTS_SELECTOR = "0xae6dead7";
// anchor.ref 형식: evm:<chainId>:<address>:<batchId>@block <n> tx <hash>
export const EVM_REF = /^evm:(\d+):(0x[0-9a-fA-F]{40}):([^@\s]+)@block (\d+) tx (0x[0-9a-fA-F]{64})$/;
export function parseEvmRef(ref: string) {
  const m = ref.match(EVM_REF);
  return m ? { chainId: Number(m[1]), address: m[2]!, batchId: m[3]!, blockNumber: Number(m[4]), txHash: m[5]! } : null;
}
// keccak256("status(bytes32)")[0:4]. 위임장 해시의 체인 상태(0 없음, 1 ACTIVE, 2 REVOKED).
export const STATUS_SELECTOR = "0x52ad0d5e";
export type MandateChainStatus = "UNKNOWN" | "ACTIVE" | "REVOKED";

// 의존성 없이 fetch만 쓰는 JSON-RPC. 검증 스크립트와 브라우저가 ethers 없이 체인을 직접 읽는다.
async function rpc(rpcUrl: string, method: string, params: unknown[]): Promise<string> {
  const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = (await r.json()) as { result?: string; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as string;
}
// eth_call로 roots(batchId)를 읽는다. 반환: root hex(0x 없음) 또는 비어 있으면 null.
export async function readChainRoot(rpcUrl: string, address: string, batchId: string): Promise<{ chainId: number; root: string | null }> {
  const chainId = Number(await rpc(rpcUrl, "eth_chainId", []));
  const out = await rpc(rpcUrl, "eth_call", [{ to: address, data: ROOTS_SELECTOR + batchKey(batchId).slice(2) }, "latest"]);
  const root = out.slice(2, 66); // (bytes32 root, uint256 timestamp, address submitter) 중 첫 워드
  return { chainId, root: /^0*$/.test(root) ? null : root };
}
// eth_call로 status(mandateHash)를 읽는다. 읽지 못하면 던진다(호출자는 거절로 처리한다).
export async function readChainMandateStatus(rpcUrl: string, address: string, mandateHash: string): Promise<{ chainId: number; status: MandateChainStatus }> {
  if (!/^[0-9a-f]{64}$/.test(mandateHash)) throw new Error("mandateHash: sha256 hex 필요");
  const chainId = Number(await rpc(rpcUrl, "eth_chainId", []));
  const out = await rpc(rpcUrl, "eth_call", [{ to: address, data: STATUS_SELECTOR + mandateHash }, "latest"]);
  if (!/^0x[0-9a-f]{64}$/i.test(out)) throw new Error("status(): 응답 형식"); // 컨트랙트가 없는 주소면 "0x"가 온다
  const n = Number(BigInt(out));
  return { chainId, status: n === 1 ? "ACTIVE" : n === 2 ? "REVOKED" : "UNKNOWN" };
}

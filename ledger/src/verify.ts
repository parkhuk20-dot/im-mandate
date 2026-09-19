// 분쟁 판정 검증기(docs/spec.md 8절). 게이트웨이를 믿지 않는다: 증거 묶음의 해시·서명·포함 증명을 전부 다시 계산하고, 루트는 체인에서 직접 읽는다.
// WebCrypto와 fetch만 쓴다(node 모듈 없음) → 브라우저(app)와 node(scripts/verify-evidence.ts)가 같은 파일을 돌린다.
// 법적 책임을 판단하지 않는다. "증거가 가리키는 것"만 분류한다. 모의다.
import { creditOk, inScope, stepUpReasonsOf } from "../../gateway/src/policy.ts";
import type { CartMandate, IntentMandate, MerchantEntry, Receipt } from "./types.ts";

export type Verdict = "OK" | "BLOCKED" | "MISMATCH" | "TAMPERED" | "SCOPE_VIOLATION" | "PENDING";
// 거절이지만 범위 문제가 아닌 것(사용자 거절·잔액·중복 고지서)은 "범위 밖"이라고 부르지 않는다. 판정 분류(BLOCKED)는 그대로다.
const NOT_SCOPE_LABEL: Record<string, string> = { STEP_UP_DECLINED: "사용자가 거절함", STEP_UP_EXPIRED: "확인 시간이 지나 실행 안 됨", INSUFFICIENT_FUNDS: "잔액이 모자라 결제 안 됨", BILL_ALREADY_PAID: "이미 낸 고지서라 결제 안 됨" };
export const VERDICT_LABEL: Record<Verdict, string> = {
  OK: "범위 안 정상 실행", BLOCKED: "범위 밖이라 차단됨", MISMATCH: "가맹점 확약과 불일치", TAMPERED: "기록 변조 감지",
  SCOPE_VIOLATION: "범위 밖 실행 의심", PENDING: "아직 확인 중",
};
export type CheckLine = { name: string; ok: boolean | null; detail?: string }; // null = 확인할 수 없음
type Sig = { alg: "ES256" | "Ed25519"; publicKeyId: string; sig: string };
type ProofStep = { hash: string; position: "left" | "right" };
type Rec = Record<string, any> & { recordId: string; seq: number; kind: string; prevRecordHash: string; createdAt: string };
export type Evidence = {
  mandate: IntentMandate; mandateStatus: string; deviceKey: { publicKeySpki: string } | null;
  cart: CartMandate; merchantKey: (Pick<MerchantEntry, "merchantId" | "publicKeySpki"> & Partial<Pick<MerchantEntry, "category" | "actions" | "name">>) | null;
  records: (Rec & { leafHash: string; batchId: string | null })[];
  proofs: { recordId: string; leafHash: string; batchId: string | null; merkleRoot: string | null; proof: ProofStep[]; anchor: { status: "ANCHORED" | "UNANCHORED"; ref?: string } }[];
  receipt: Receipt | null; gatewayKey: { publicKeySpki: string };
};
// 체인 읽기는 주입한다. 읽을 수 없으면 예외를 던진다.
// mandateStatus의 revokedAt: 체인이 철회를 기록한 시각(ISO). 읽을 수 있는 체인만 준다.
export type ChainReader = { root(ref: string, batchId: string): Promise<string | null>; mandateStatus?(ref: string, mandateHash: string): Promise<{ status: string; revokedAt?: string }> };

// ---------- 해시·서명(WebCrypto) ----------
const utf8 = (s: string) => new TextEncoder().encode(s);
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") { const o: Record<string, unknown> = Object.create(null); for (const k of Object.keys(v).sort()) { const x = (v as Record<string, unknown>)[k]; if (x !== undefined) o[k] = sortKeys(x); } return o; }
  return v;
}
export const sha256Hex = async (d: Uint8Array | string) => hex(await crypto.subtle.digest("SHA-256", (typeof d === "string" ? utf8(d) : d) as BufferSource));
export const hashCanonical = (v: unknown) => sha256Hex(JSON.stringify(sortKeys(v)));

async function verifyHash(hash: string, s: Sig | null | undefined, spkiB64: string | undefined): Promise<boolean> {
  try {
    if (!s || !spkiB64) return false;
    const spki = unb64(spkiB64);
    if (s.publicKeyId !== "k_" + (await sha256Hex(spki)).slice(0, 16)) return false;
    const [imp, alg] = s.alg === "ES256" ? [{ name: "ECDSA", namedCurve: "P-256" }, { name: "ECDSA", hash: "SHA-256" }] : [{ name: "Ed25519" }, { name: "Ed25519" }];
    const key = await crypto.subtle.importKey("spki", spki as BufferSource, imp, false, ["verify"]);
    return await crypto.subtle.verify(alg, key, unb64(s.sig) as BufferSource, utf8(hash) as BufferSource);
  } catch { return false; }
}
async function verifyDoc(doc: Record<string, any>, sigField: string, spki: string | undefined) {
  const { hash, [sigField]: s, ...core } = doc;
  const recomputed = await hashCanonical(core);
  return { hashOk: recomputed === hash, sigOk: recomputed === hash && (await verifyHash(recomputed, s, spki)), recomputed };
}
async function merkleRootFrom(leaf: string, proof: ProofStep[]) {
  let h = leaf;
  for (const p of proof) { const [l, r] = p.position === "left" ? [p.hash, h] : [h, p.hash]; const buf = new Uint8Array(64); buf.set(unhex(l), 0); buf.set(unhex(r), 32); h = await sha256Hex(buf); }
  return h;
}

// ---------- 판정 ----------
export async function verifyEvidence(ev: Evidence, chain: ChainReader): Promise<{ verdict: Verdict; label: string; reason: string | null; checks: CheckLine[]; chainMandateStatus: string | null }> {
  const checks: CheckLine[] = [];
  const add = (name: string, ok: boolean | null, detail?: string) => { checks.push({ name, ok, ...(detail && ok !== true ? { detail } : {}) }); return ok; }; // 설명은 통과하지 못한 줄에만 붙인다
  let tampered = false, pending = false, anchorRef: string | null = null;

  // 1. 기록: leafHash 재계산 → 포함 증명 → 체인의 루트
  for (const [i, r] of ev.records.entries()) {
    const { leafHash, batchId, ...record } = r, p = ev.proofs.find((x) => x.recordId === r.recordId), tag = `기록 #${r.seq} ${r.kind}`;
    const leaf = await hashCanonical(record);
    if (!add(`${tag}: 본문 해시`, leaf === leafHash && leaf === p?.leafHash, leaf === leafHash ? undefined : "본문이 기록 당시의 해시와 다르다")) tampered = true;
    const prev = ev.records[i - 1];
    if (prev && prev.seq + 1 === r.seq && !add(`${tag}: 앞 기록과의 사슬`, r.prevRecordHash === (await hashCanonical((({ leafHash: _l, batchId: _b, ...x }) => x)(prev))))) tampered = true;
    if (!p || p.anchor.status !== "ANCHORED" || !p.merkleRoot || !batchId) { add(`${tag}: 체인에 확정`, null, "아직 체인에 확정되지 않음(1분마다 자동으로 확정)"); pending = true; continue; }
    const rootOk = (await merkleRootFrom(leaf, p.proof)) === p.merkleRoot;
    if (!add(`${tag}: Merkle 포함 증명`, rootOk)) tampered = true;
    anchorRef = p.anchor.ref ?? null;
    try {
      const onChain = await chain.root(p.anchor.ref ?? "", batchId);
      if (!add(`${tag}: 체인의 루트와 일치`, onChain === p.merkleRoot, onChain === null ? "체인에 이 묶음이 없다" : undefined)) tampered = true;
    } catch (e) { add(`${tag}: 체인의 루트와 일치`, null, `체인을 읽지 못함: ${(e as Error).message}`); pending = true; }
  }

  const req = ev.records.find((r) => r.kind === "PAYMENT_REQUEST"), stepUp = [...ev.records].reverse().find((r) => r.kind === "STEP_UP" && r.reason !== "STEP_UP_SIGNATURE_INVALID");
  if (!req) return { verdict: "TAMPERED", label: VERDICT_LABEL.TAMPERED, reason: "결제 요청 기록이 없다", checks, chainMandateStatus: null };
  const recordCart = req.cart as CartMandate;

  // 2. 위임장·Cart: 기록에 박힌 해시와 지금 은행이 내놓은 본문이 같은가, 서명이 맞는가
  const m = await verifyDoc(ev.mandate as unknown as Record<string, any>, "userSignature", ev.deviceKey?.publicKeySpki);
  if (!add("위임장: 기록된 해시와 본문이 같다", m.hashOk && m.recomputed === req.mandateHash, "은행이 내놓은 위임장이 결제 당시 기록된 것과 다르다")) tampered = true;
  const mandateSigOk = add("위임장: 사용자 기기 키 서명", m.sigOk) === true;
  if (!add("장바구니: 기록 안의 Cart와 은행이 내놓은 Cart가 같다", (await hashCanonical(ev.cart)) === (await hashCanonical(recordCart)))) tampered = true;
  const c = await verifyDoc(recordCart as unknown as Record<string, any>, "merchantSignature", ev.merchantKey?.publicKeySpki);
  const cartOk = add("장바구니: 가맹점 서명(금액·품목이 가맹점이 확약한 그대로)", c.sigOk && c.recomputed === req.cartHash && recordCart.totalKrw === req.totalKrw, c.sigOk ? undefined : "가맹점이 서명한 내용과 다르다") === true;

  let chainMandateStatus: string | null = null, chainRevokedAt: string | undefined;
  if (anchorRef && chain.mandateStatus) { try { ({ status: chainMandateStatus, revokedAt: chainRevokedAt } = await chain.mandateStatus(anchorRef, ev.mandate.hash)); add(`위임장: 체인의 현재 상태 ${chainMandateStatus}`, chainMandateStatus !== "UNKNOWN", "체인에 등록된 적이 없는 위임장이다"); } catch { add("위임장: 체인의 현재 상태", null, "체인을 읽지 못함"); } }

  const final = stepUp ?? req, decision = final.decision as string, reason = (final.reason as string | null) ?? null;
  if (ev.receipt) {
    const rc = await verifyDoc(ev.receipt as unknown as Record<string, any>, "gatewaySignature", ev.gatewayKey.publicKeySpki);
    if (!add("영수증: 게이트웨이 서명, 금액·Cart 일치", rc.sigOk && ev.receipt.totalKrw === recordCart.totalKrw && ev.receipt.cartHash === recordCart.hash && ev.receipt.hash === final.receiptHash)) tampered = true;
  }

  // 3·4. 승인된 결제는 위임 범위를 다시 계산한다. 월 누적·잔액은 이 묶음만으로는 다시 셀 수 없어 게이트웨이 검사 결과를 표시만 한다.
  let scopeOk = true;
  if (decision === "APPROVED") {
    const mk = ev.merchantKey, t = Date.parse(req.createdAt), md = ev.mandate;
    const scope = mk?.category && mk.actions ? inScope(md, mk as MerchantEntry, recordCart.action) : "MERCHANT_UNKNOWN";
    scopeOk = add("범위: 가맹점·동작", scope === null, scope ?? undefined) === true && scopeOk;
    scopeOk = add("범위: 1회 한도(결제액과 적립액 중 큰 쪽)", recordCart.totalKrw > 0 && Math.max(recordCart.totalKrw, recordCart.creditKrw ?? 0) <= md.limits.perTransactionKrw, `${Math.max(recordCart.totalKrw, recordCart.creditKrw ?? 0)} / ${md.limits.perTransactionKrw}`) === true && scopeOk;
    scopeOk = add("범위: 충전 적립액이 결제액과 맞는다", creditOk(recordCart), `결제 ${recordCart.totalKrw} / 적립 ${recordCart.creditKrw}`) === true && scopeOk;
    // 철회: 승인 기록보다 앞선 철회 기록이 있거나, 체인의 철회 시각이 승인보다 앞서거나, 체인에 등록된 적이 없으면 은행이 철회·등록을 무시하고 승인한 것이다.
    const revokedBefore = ev.records.some((x) => x.kind === "MANDATE_REVOKED" && x.seq < final.seq) || (chainRevokedAt !== undefined && Date.parse(chainRevokedAt) + 1000 <= Date.parse(final.createdAt)); // 블록 시각은 초 단위로 내림된다 → 1초 여유
    scopeOk = add("범위: 승인 시점에 위임이 철회되지 않았다", !revokedBefore && chainMandateStatus !== "UNKNOWN", revokedBefore ? "철회된 뒤에 승인됐다" : "체인에 등록되지 않은 위임장으로 승인됐다") === true && scopeOk;
    scopeOk = add("범위: 유효 기간", t >= Date.parse(md.validFrom) && t < Date.parse(md.validUntil)) === true && scopeOk;
    scopeOk = add("범위: 에이전트", req.agentId === md.agentId) === true && scopeOk;
    // 처음 보는 가맹점 여부는 이 묶음만으로 다시 셀 수 없다. 금액·시간대는 다시 계산하고, 기록된 사유와 합친다.
    const needs = new Set<string>([...stepUpReasonsOf(md, recordCart.merchantId, recordCart.totalKrw, req.createdAt, true), ...((req.stepUpReasons as string[]) ?? [])]);
    if (needs.size > 0)
      scopeOk = add(`단계 상승(${[...needs].join(", ")}): 사용자 기기 키가 이 결제를 직접 승인`, !!stepUp && stepUp.challengeHash === req.challengeHash && (await verifyHash(stepUp.challengeHash, stepUp.userSignature, ev.deviceKey?.publicKeySpki)), "사용자 확인이 필요한 결제인데 서명된 승인이 없다") === true && scopeOk;
    scopeOk = mandateSigOk && cartOk && scopeOk;
  }

  // 변조가 보이면 변조. 앵커 전이거나 체인을 못 읽었으면 어떤 결정이든 보류(기록이 아직 은행 밖에 고정되지 않았다).
  const verdict: Verdict = tampered ? "TAMPERED" : pending || decision === "STEP_UP_REQUIRED" ? "PENDING"
    : decision === "DENIED" ? (reason?.startsWith("CART_") || !cartOk ? "MISMATCH" : "BLOCKED")
    : !scopeOk ? "SCOPE_VIOLATION" : "OK";
  const label = verdict === "BLOCKED" && reason && NOT_SCOPE_LABEL[reason] ? NOT_SCOPE_LABEL[reason]! : VERDICT_LABEL[verdict];
  return { verdict, label, reason: verdict !== "PENDING" ? reason : decision === "STEP_UP_REQUIRED" ? "사용자 확인 대기 중" : `기록이 아직 체인에 확정되지 않았어요. 1분 안에 자동으로 확정되고, 그러면 결과가 나와요(은행의 결정: ${decision === "DENIED" ? "막음" : decision === "APPROVED" ? "결제함" : decision}${reason ? ` ${reason}` : ""})`, checks, chainMandateStatus };
}

// ---------- 체인 읽기(EVM JSON-RPC, fetch만) ----------
const EVM_REF = /^evm:(\d+):(0x[0-9a-fA-F]{40}):/;
export const ROOTS_SELECTOR = "0xae6dead7", STATUS_SELECTOR = "0x52ad0d5e"; // canon.ts와 같은 값(tests/evm.test.ts가 ethers로 대조)
export const MANDATES_SELECTOR = "0x01e07972"; // keccak256("mandates(bytes32)")[0:4]
// expectedAddress: 검증자가 미리 알고 있는 레지스트리 주소. 주면, 증거가 다른 컨트랙트를 가리킬 때 읽지 않는다(은행이 고른 컨트랙트를 믿지 않는다).
export function evmReader(rpcUrl: string, expectedAddress?: string): ChainReader {
  const call = async (ref: string, data: string) => {
    const m = ref.match(EVM_REF);
    if (!m) throw new Error("EVM 앵커 참조가 아니다");
    if (expectedAddress && m[2]!.toLowerCase() !== expectedAddress.toLowerCase()) throw new Error(`증거가 가리키는 컨트랙트(${m[2]})가 알려진 레지스트리(${expectedAddress})와 다르다`);
    const rpc = async (method: string, params: unknown[]) => { const j = (await (await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as { result?: string; error?: { message: string } }; if (j.error) throw new Error(j.error.message); return j.result as string; };
    if (Number(await rpc("eth_chainId", [])) !== Number(m[1])) throw new Error("chainId가 다르다");
    return rpc("eth_call", [{ to: m[2], data }, "latest"]);
  };
  return {
    root: async (ref, batchId) => { const w = (await call(ref, ROOTS_SELECTOR + (await sha256Hex(batchId)))).slice(2, 66); return /^0*$/.test(w) ? null : w; },
    mandateStatus: async (ref, hash) => { // mandates(hash) → (uint8 status, uint256 updatedAt, address submitter)
      const out = (await call(ref, MANDATES_SELECTOR + hash)).slice(2), status = ["UNKNOWN", "ACTIVE", "REVOKED"][Number(BigInt("0x" + out.slice(0, 64)))] ?? "UNKNOWN";
      return { status, ...(status === "REVOKED" ? { revokedAt: new Date(Number(BigInt("0x" + out.slice(64, 128))) * 1000).toISOString() } : {}) };
    },
  };
}

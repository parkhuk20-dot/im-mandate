// 게이트웨이 검증 순서(docs/spec.md 5절)의 순수 부분. DB·네트워크·node 모듈 없음 → 분쟁 검증기(브라우저)가 같은 함수를 다시 돌린다.
// 서명 검증·체인 조회·DB 조회의 "결과"는 입력으로 받는다. 가맹점 텍스트(items[].name 등)는 읽지 않는다.
import { cartTotal, type Action, type CartMandateCore, type IntentMandateCore, type MerchantEntry, type StepUpReason } from "../../ledger/src/types.ts";

export type ChainStatus = "UNKNOWN" | "ACTIVE" | "REVOKED" | "UNAVAILABLE"; // UNAVAILABLE = 체인을 읽지 못함
export type Decision = "APPROVED" | "DENIED" | "STEP_UP_REQUIRED";
export type Check = { step: number; ok: boolean; code?: string };
export type FundingSource = "wallet" | "account";
export type PolicyInput = {
  agentId: string; mandate: IntentMandateCore; cart: CartMandateCore; merchant: MerchantEntry | undefined; now: string;
  mandateSigOk: boolean; chain: ChainStatus; dbStatus: string; cartSigOk: boolean; cartReplayed: boolean;
  monthlyUsedKrw: number; balances: Record<FundingSource, number>; paidMerchantBefore: boolean;
  billPaidBefore?: boolean; // 같은 고지서(billRef.billId)가 이미 승인됐는가. 다른 견적이라도 같은 고지서를 두 번 내지 않는다
  skipStepUp?: boolean; // 단계 상승 승인 시 ①~⑦만 다시 돈다
  agentFlagged?: boolean; // 에이전트가 위험 표시(riskFlags)를 붙였다 → 단계 상승을 더할 뿐, 어떤 검사도 건너뛰지 않는다
};
export type Verdict = { decision: Decision; reason: string | null; checks: Check[]; stepUpReasons: StepUpReason[]; fundingSource: FundingSource; monthKey: string };

const kst = (iso: string) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString(); // KST 벽시계를 UTC 표기로
// 충전은 적립액(creditKrw)이 결제액보다 클 수 있다(할인 판매). 그 차이의 상한. 모의 값이며 실제라면 발행 회차별 할인율을 등록부에서 읽는다.
export const MAX_TOPUP_DISCOUNT_PERCENT = 20;
export const creditOk = (c: Pick<CartMandateCore, "action" | "totalKrw" | "creditKrw">) =>
  c.action !== "topup" ? c.creditKrw === null : Number.isSafeInteger(c.creditKrw) && c.creditKrw! >= c.totalKrw && c.creditKrw! * (100 - MAX_TOPUP_DISCOUNT_PERCENT) <= c.totalKrw * 100;
// 자금원: 주문은 가맹점이 서명한 결제 수단(payWith)을 따른다(기본 지역화폐). 충전·납부는 연결계좌.
export const fundingOf = (action: Action, payWith?: CartMandateCore["payWith"]): FundingSource => (action === "order" && payWith !== "account" ? "wallet" : "account");

export function inScope(m: IntentMandateCore, merchant: MerchantEntry, action: Action): "MERCHANT_NOT_ALLOWED" | "ACTION_NOT_ALLOWED" | null {
  if (!m.scope.merchantIds.includes(merchant.merchantId) && !m.scope.categories.includes(merchant.category)) return "MERCHANT_NOT_ALLOWED";
  return m.scope.actions.includes(action) && merchant.actions.includes(action) ? null : "ACTION_NOT_ALLOWED";
}

export function stepUpReasonsOf(m: IntentMandateCore, merchantId: string, totalKrw: number, now: string, paidMerchantBefore: boolean, agentFlagged = false): StepUpReason[] {
  const out: StepUpReason[] = [];
  if (totalKrw > m.stepUp.overKrw) out.push("OVER_AMOUNT");
  // 처음 보는 가맹점 = 위임장에 ID로 지정되지 않았고, 이 위임장으로 완료된 결제가 없다.
  if (m.stepUp.firstTimeMerchant && !m.scope.merchantIds.includes(merchantId) && !paidMerchantBefore) out.push("FIRST_TIME_MERCHANT");
  const t = kst(now).slice(11, 16), { from, to } = m.stepUp.activeHours;
  if (!(from <= to ? t >= from && t < to : t >= from || t < to)) out.push("OUTSIDE_ACTIVE_HOURS"); // [from, to), 자정을 넘는 구간도 허용
  if (agentFlagged) out.push("AGENT_FLAGGED"); // 이미 결제한 가게여도 다시 묻는다
  return out;
}

export function evaluate(i: PolicyInput): Verdict {
  const { mandate: m, cart: c, merchant } = i, t = Date.parse(i.now), total = c.totalKrw;
  const fundingSource = fundingOf(c.action, c.payWith), monthKey = kst(i.now).slice(0, 7);
  const steps: (() => string | null)[] = [
    /* 0 */ () => (i.agentId === m.agentId ? null : "AGENT_MISMATCH"),
    /* ① */ () => (i.mandateSigOk ? null : "MANDATE_SIGNATURE_INVALID"),
    /* ② */ () => (i.chain === "UNAVAILABLE" ? "CHAIN_UNAVAILABLE" : i.chain === "UNKNOWN" ? "MANDATE_NOT_ON_CHAIN" : i.chain !== "ACTIVE" || i.dbStatus !== "ACTIVE" ? "MANDATE_REVOKED" : null),
    /* ③ */ () => (t < Date.parse(m.validFrom) ? "MANDATE_NOT_YET_VALID" : t >= Date.parse(m.validUntil) ? "MANDATE_EXPIRED" : null),
    /* ④ */ () => (!merchant ? "MERCHANT_UNKNOWN" : inScope(m, merchant, c.action)),
    /* ⑤ */ () => (!i.cartSigOk ? "CART_SIGNATURE_INVALID" : cartTotal(c) !== total ? "CART_TOTAL_MISMATCH" : !creditOk(c) ? "CART_CREDIT_INVALID" : c.action === "pay_bill" && !c.billRef?.billId ? "CART_BILL_REF_MISSING" : t >= Date.parse(c.expiresAt) ? "CART_EXPIRED" : i.cartReplayed ? "CART_REPLAYED" : i.billPaidBefore ? "BILL_ALREADY_PAID" : null),
    /* ⑥ */ () => (!(Number.isSafeInteger(total) && total > 0) ? "INVALID_AMOUNT" : Math.max(total, c.creditKrw ?? 0) > m.limits.perTransactionKrw ? "PER_TX_LIMIT" : null),
    /* ⑦ */ () => (i.monthlyUsedKrw + total > m.limits.monthlyKrw ? "MONTHLY_LIMIT" : i.balances[fundingSource] < total ? "INSUFFICIENT_FUNDS" : null),
  ];
  const checks: Check[] = [];
  for (const [step, run] of steps.entries()) {
    const code = run();
    checks.push(code ? { step, ok: false, code } : { step, ok: true });
    if (code) return { decision: "DENIED", reason: code, checks, stepUpReasons: [], fundingSource, monthKey };
  }
  const stepUpReasons = i.skipStepUp ? [] : stepUpReasonsOf(m, c.merchantId, total, i.now, i.paidMerchantBefore, i.agentFlagged);
  if (!i.skipStepUp) checks.push(stepUpReasons.length ? { step: 8, ok: false, code: "STEP_UP_REQUIRED" } : { step: 8, ok: true });
  return { decision: stepUpReasons.length ? "STEP_UP_REQUIRED" : "APPROVED", reason: null, checks, stepUpReasons, fundingSource, monthKey };
}

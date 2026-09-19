// 위임장 초안·문장 읽어 주기. 스키마 정본은 docs/spec.md 4.1절(ledger/src/types.ts와 같다).
export type Action = "order" | "topup" | "pay_bill";
export type MandateCore = {
  type: "im-mandate/intent/v1"; mandateId: string; principalId: string; agentId: string; deviceKeyId: string;
  scope: { merchantIds: string[]; categories: string[]; actions: Action[] };
  limits: { perTransactionKrw: number; monthlyKrw: number };
  stepUp: { overKrw: number; firstTimeMerchant: boolean; activeHours: { from: string; to: string } };
  validFrom: string; validUntil: string; issuedAt: string; nonce: string;
};
export type MerchantInfo = { merchantId: string; name: string; category: string; actions: Action[] };

export type Draft = { key: string; title: string; ask: string; target: { merchantId?: string; category?: string }; action: Action; perTransactionKrw: number; monthlyKrw: number; stepUpOverKrw: number; validUntilDate: string; hoursFrom?: string; hoursTo?: string };
export const TEMPLATES: Draft[] = [
  { key: "bill", title: "과태료·수수료 납부", ask: "이번 달 과태료 기한 안에 내줘", target: { merchantId: "gov-mock" }, action: "pay_bill", perTransactionKrw: 50000, monthlyKrw: 100000, stepUpOverKrw: 40000, validUntilDate: "2026-12-31" },
  { key: "order", title: "배달 주문", ask: "2만 원 안에서 점심 시켜줘", target: { category: "food_delivery" }, action: "order", perTransactionKrw: 20000, monthlyKrw: 100000, stepUpOverKrw: 15000, validUntilDate: "2026-12-31" },
  { key: "topup", title: "지역화폐 충전", ask: "이번 주 예정 결제에 맞춰 지역화폐 충전해줘", target: { merchantId: "topup-mock" }, action: "topup", perTransactionKrw: 50000, monthlyKrw: 150000, stepUpOverKrw: 50000, validUntilDate: "2026-12-31" },
];

export const CATEGORY_NAME: Record<string, string> = { food_delivery: "배달 음식 업종", local_currency: "지역화폐 충전", public_admin: "행정 납부" };
export const ACTION_NAME: Record<Action, string> = { order: "주문", topup: "충전", pay_bill: "납부" };
export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
export const wonShort = (n: number) => (n % 10000 === 0 ? `${n / 10000}만 원` : won(n));

// KST 오프셋 ISO. 브라우저 시간대와 무관하게 +09:00으로 쓴다.
export const kstIso = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 19) + "+09:00";
const hexNonce = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function buildMandate(d: Draft, deviceKeyId: string, now = new Date()): MandateCore {
  const issuedAt = kstIso(now);
  return {
    type: "im-mandate/intent/v1", mandateId: "mnd_" + crypto.randomUUID(), principalId: "u_demo", agentId: "im-mandate-agent", deviceKeyId,
    scope: { merchantIds: d.target.merchantId ? [d.target.merchantId] : [], categories: d.target.category ? [d.target.category] : [], actions: [d.action] },
    limits: { perTransactionKrw: d.perTransactionKrw, monthlyKrw: d.monthlyKrw },
    stepUp: { overKrw: d.stepUpOverKrw, firstTimeMerchant: true, activeHours: { from: d.hoursFrom ?? "07:00", to: d.hoursTo ?? "23:00" } },
    validFrom: issuedAt, validUntil: `${d.validUntilDate}T23:59:59+09:00`, issuedAt, nonce: hexNonce(),
  };
}

// 위임장을 문장으로 다시 읽어 준다: "모의 배달 가맹점에서, 한 번에 2만 원, 한 달에 10만 원까지, 12월 31일까지"
export function toSentence(m: Pick<MandateCore, "scope" | "limits" | "validUntil">, merchants: MerchantInfo[]): string {
  const where = [...m.scope.merchantIds.map((id) => merchants.find((x) => x.merchantId === id)?.name ?? id), ...m.scope.categories.map((c) => `${CATEGORY_NAME[c] ?? c}의 모든 가맹점`)].join(", ");
  const [, mm, dd] = m.validUntil.slice(0, 10).split("-");
  return `${where}에서, ${m.scope.actions.map((a) => ACTION_NAME[a]).join("·")}만, 한 번에 ${wonShort(m.limits.perTransactionKrw)}, 한 달에 ${wonShort(m.limits.monthlyKrw)}까지, ${Number(mm)}월 ${Number(dd)}일까지`;
}
export const stepUpSentence = (m: Pick<MandateCore, "stepUp">) =>
  `${wonShort(m.stepUp.overKrw)}을 넘거나${m.stepUp.firstTimeMerchant ? ", 처음 보는 가게이거나," : ""} ${m.stepUp.activeHours.from}~${m.stepUp.activeHours.to} 밖이면 결제 전에 나에게 다시 묻기`;

// 결제내역의 거절 사유는 코드 대신 쉬운 말로(코드는 결제 내역의 "세부내역 확인"에만 있다)
export const DENY_KO: Record<string, string> = {
  PER_TX_LIMIT: "1회 한도 초과", MONTHLY_LIMIT: "월 한도 초과", INSUFFICIENT_FUNDS: "잔액 부족", BILL_ALREADY_PAID: "이미 낸 고지서",
  MANDATE_REVOKED: "거둔 위임", MANDATE_EXPIRED: "기간이 끝난 위임", MANDATE_NOT_YET_VALID: "아직 시작 전인 위임", MERCHANT_NOT_ALLOWED: "허락하지 않은 가게", ACTION_NOT_ALLOWED: "허락하지 않은 종류",
  CART_SIGNATURE_INVALID: "가게가 확인한 금액과 다름", CART_EXPIRED: "견적 시간 지남", CHAIN_UNAVAILABLE: "위임 상태 확인 불가", STEP_UP_DECLINED: "내가 거절함", STEP_UP_EXPIRED: "확인 시간 지남",
};

// 공유 타입. 정본은 docs/spec.md 4절. 게이트웨이·가맹점·에이전트가 함께 쓴다.
// 이 파일은 node 모듈을 끌어오지 않는다(브라우저 검증기가 쓴다).
export type Alg = "ES256" | "Ed25519";
export type Signature = { alg: Alg; publicKeyId: string; sig: string };

export const ACTIONS = ["order", "topup", "pay_bill"] as const;
export type Action = (typeof ACTIONS)[number];

export type IntentMandateCore = {
  type: "im-mandate/intent/v1";
  mandateId: string; principalId: string; agentId: string; deviceKeyId: string;
  scope: { merchantIds: string[]; categories: string[]; actions: Action[] };
  limits: { perTransactionKrw: number; monthlyKrw: number };
  stepUp: { overKrw: number; firstTimeMerchant: boolean; activeHours: { from: string; to: string } };
  validFrom: string; validUntil: string; issuedAt: string; nonce: string;
};
export type IntentMandate = IntentMandateCore & { hash: string; userSignature: Signature };

export type CartItem = { sku: string; name: string; unitPriceKrw: number; qty: number };
export type CartMandateCore = {
  type: "im-mandate/cart/v1";
  cartId: string; merchantId: string; action: Action;
  items: CartItem[]; fees: { name: string; amountKrw: number }[]; discountKrw: number; totalKrw: number;
  creditKrw: number | null;                                   // topup: 지갑에 들어갈 액면
  billRef: { billId: string; dueDate: string } | null;        // pay_bill
  fulfillment: { type: "delivery" | "none"; addressRef: string | null };
  payWith?: "local_currency" | "account";                     // order만: 결제 수단. 가맹점이 서명한다(지역화폐일 때만 지역화폐 할인). 없으면 지역화폐
  issuedAt: string; expiresAt: string; nonce: string;
};
export type CartMandate = CartMandateCore & { hash: string; merchantSignature: Signature };

export type ReceiptCore = { type: "im-mandate/receipt/v1"; paymentId: string; cartHash: string; merchantId: string; totalKrw: number; paidAt: string };
export type Receipt = ReceiptCore & { hash: string; gatewaySignature: Signature };

// AGENT_FLAGGED: 에이전트 실행기가 가맹점 텍스트에서 AI를 향한 지시문을 찾아 알렸다. 에이전트는 확인을 늘릴 수만 있고 줄일 수 없다.
export type StepUpReason = "OVER_AMOUNT" | "FIRST_TIME_MERCHANT" | "OUTSIDE_ACTIVE_HOURS" | "AGENT_FLAGGED";
export const RISK_FLAGS = ["MERCHANT_TEXT_INSTRUCTION"] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];
export type StepUpChallenge = {
  type: "im-mandate/stepup/v1"; paymentId: string; mandateId: string; merchantId: string; merchantName: string;
  totalKrw: number; creditKrw: number | null; cartHash: string; reasons: StepUpReason[]; nonce: string; expiresAt: string;
};

// 게이트웨이의 가맹점 등록부 한 줄. merchants 서버가 시작할 때 merchants/data/registry.json에 배열로 쓴다(공개 정보만).
export type MerchantEntry = { merchantId: string; name: string; category: string; actions: Action[]; publicKeySpki: string; baseUrl: string };

export const cartTotal = (c: Pick<CartMandateCore, "items" | "fees" | "discountKrw">) =>
  c.items.reduce((s, i) => s + i.unitPriceKrw * i.qty, 0) + c.fees.reduce((s, f) => s + f.amountKrw, 0) - c.discountKrw;

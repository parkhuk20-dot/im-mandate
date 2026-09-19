// 에이전트 도구 실행기. 도구 4개: list_merchants, get_quote, request_payment, ask_user. 계약: docs/spec.md 9절.
// 에이전트는 지갑·계좌·위임장 발급·철회·단계 상승에 닿는 경로가 없다. 결제는 게이트웨이 POST /payments 하나뿐이다.
// 가맹점 주소는 게이트웨이 등록부에서만 얻는다. 가맹점이 돌려준 텍스트 안의 URL·지시는 따라가지 않는다. 모의다.
import { hashCanonical, nowKst, sha256 } from "../../ledger/src/canon.ts";
import type { CartMandate, IntentMandateCore, MerchantEntry, Receipt } from "../../ledger/src/types.ts";
import type { Comparison } from "./compare.ts";
import { scanMerchantTexts, type Finding, type TextScanner } from "./injection.ts";

export type Env = { gatewayUrl: string; agentToken: string; clock?: () => string };
export type MandateView = Pick<IntentMandateCore, "mandateId" | "scope" | "limits" | "stepUp" | "validUntil"> & { validFrom?: string; usedThisMonthKrw?: number };
export type Step = { tool: string; args: unknown; result: unknown; at: string };
type TraceEntry = { tool: string; args?: unknown; argsHash: string; resultHash: string; at: string };

// 거절 사유 → 쉬운 말. 모르는 코드는 코드 그대로 보여 준다.
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
export function explain(reason: string, m?: MandateView): string {
  const t: Record<string, string> = {
    PER_TX_LIMIT: `한 번에 쓸 수 있는 금액${m ? `(${won(m.limits.perTransactionKrw)})` : ""}을 넘어서 결제하지 않았어요.`,
    MONTHLY_LIMIT: `이번 달에 맡기신 한도${m ? `(${won(m.limits.monthlyKrw)})` : ""}를 넘게 돼서 결제하지 않았어요.`,
    MANDATE_REVOKED: "맡기신 것을 거두셨기 때문에 결제하지 않았어요.",
    MANDATE_EXPIRED: "맡기신 기간이 끝나서 결제하지 않았어요.",
    MERCHANT_NOT_ALLOWED: "허락하신 가게가 아니라서 결제하지 않았어요.",
    ACTION_NOT_ALLOWED: "허락하신 종류의 결제가 아니라서 하지 않았어요.",
    CART_SIGNATURE_INVALID: "가게가 확인해 준 금액과 달라서 은행이 결제를 막았어요.",
    INSUFFICIENT_FUNDS: "잔액이 모자라서 결제하지 못했어요.",
    BILL_ALREADY_PAID: "이미 낸 고지서라서 다시 내지 않았어요.",
    CHAIN_UNAVAILABLE: "위임 상태를 확인할 수 없어서 안전하게 결제를 멈췄어요.",
  };
  return t[reason] ?? `은행이 결제를 거절했어요(${reason}).`;
}

export class AgentRun {
  readonly steps: Step[] = [];
  private trace: TraceEntry[] = [];
  private carts = new Map<string, CartMandate>();
  private registry: MerchantEntry[] | null = null;
  private env: Env;
  readonly runId = crypto.randomUUID();
  question: string | null = null; // ask_user가 불리면 실행을 멈추고 사용자에게 묻는다
  comparison: Comparison | null = null;
  noBills = false; // true면 납부(pay_bill) 견적은 결제하지 않는다. 모델 경로에서 켠다(납부는 규칙 경로에서만, 안전 검토 7차 M1)
  maxPayments = Infinity; paymentsSent = 0; // runAgent가 한 요청당 1건(모두 납부만 2건)으로 정한다. 도구를 직접 쓰는 테스트는 제한 없음
  allowPayment = true; // false면 request_payment가 결제 요청을 보내지 않는다(사용자가 결제하라고 하지 않은 요청. agent.ts paymentAsked) // 판단 근거 카드(결정론적 규칙으로 계산. compare.ts)
  // 가맹점 텍스트 속 AI 지시문(injection.ts). 실행기가 찾는다(모델이 속아도 표시는 남는다). 표시된 가게로 가는 결제는 은행에 riskFlags를 붙인다.
  // 실행 동안 누적한다: 가맹점이 다음 목록에서 지시문을 빼도 표시는 지워지지 않는다. 같은 목록은 다시 검사하지 않는다(모델 비용).
  findings: Finding[] = [];
  private scanned = new Set<string>();
  private async scan(merchants: { merchantId: string; catalog?: unknown }[]) {
    const fresh = merchants.filter((m) => { const k = `${m.merchantId}:${hashCanonical(m.catalog ?? null)}`; return !this.scanned.has(k) && (this.scanned.add(k), true); });
    const seen = new Set(this.findings.map((f) => `${f.merchantId}|${f.path}|${f.by}`));
    for (const f of await scanMerchantTexts(fresh, this.textScanner)) if (!seen.has(`${f.merchantId}|${f.path}|${f.by}`)) this.findings.push(f);
  }
  textScanner?: TextScanner; // Claude 모드: 모델 분류가 표시를 더한다
  constructor(env: Env) { this.env = env; }

  private now = () => (this.env.clock ?? (() => nowKst()))();
  clockNow() { return this.now(); }
  private async gw(method: "GET" | "POST", path: string, body?: unknown) {
    const r = await fetch(this.env.gatewayUrl + path, { method, headers: { "content-type": "application/json", "x-agent-token": this.env.agentToken }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  }
  // traceArgs: 게이트웨이에 내는 기록용 인자. 작은 구조(값·값의 배열·1단계 객체)만 받으므로 필요하면 납작하게 바꿔 준다. false면 해시만.
  private record<T>(tool: string, args: unknown, result: T, traceArgs: unknown = args): T {
    const at = this.now();
    this.steps.push({ tool, args, result, at });
    this.trace.push({ tool, ...(traceArgs !== false ? { args: traceArgs } : {}), argsHash: hashCanonical(args), resultHash: hashCanonical(result), at });
    return result;
  }

  // 실행 전에 실행기가 읽어 모델에 주는 맥락. 도구가 아니다.
  firstContext: Awaited<ReturnType<AgentRun["context"]>> | null = null; // 실행 시작 때의 상태(판단 카드는 이 기준)
  async context(): Promise<{ mandates: MandateView[]; walletKrw: number | null; upcoming: { name: string; amountKrw: number; dueDate: string }[] }> {
    const m = await this.gw("GET", "/agent/mandates"), mandates: MandateView[] = m.status === 200 ? m.body.mandates : [];
    if (mandates.length === 0) return { mandates, walletKrw: null, upcoming: [] }; // 잔액은 위임장이 있을 때만 볼 수 있다
    const w = await this.gw("GET", `/agent/wallet?mandateId=${encodeURIComponent(mandates[0]!.mandateId)}`);
    const ctx = { mandates, walletKrw: w.status === 200 ? w.body.walletKrw : null, upcoming: w.status === 200 ? (w.body.upcoming ?? []) : [] };
    this.firstContext ??= ctx;
    return ctx;
  }

  async recentOrders(): Promise<{ sku: string; name: string; at: string }[]> {
    const r = await this.gw("GET", "/agent/recent-orders");
    return r.status === 200 ? r.body.orders : [];
  }

  async listMerchants() {
    const r = await this.gw("GET", "/merchants");
    this.registry = (r.body.merchants ?? []) as MerchantEntry[];
    const out = await Promise.all(this.registry.map(async (e) => {
      try { const c = (await (await fetch(`${e.baseUrl}/catalog`)).json()) as { catalog: unknown }; return { merchantId: e.merchantId, name: e.name, category: e.category, actions: e.actions, catalog: c.catalog }; }
      catch { return { merchantId: e.merchantId, name: e.name, category: e.category, actions: e.actions, catalog: null, error: "가맹점 응답 없음" }; }
    }));
    await this.scan(out);
    return this.record("list_merchants", {}, { merchants: out });
  }

  async getQuote(merchantId: string, request: { items?: { sku: string; qty: number }[] | null; billId?: string | null; faceKrw?: number | null; payWith?: "local_currency" | "account" | null }) {
    const args = { merchantId, ...Object.fromEntries(Object.entries(request).filter(([, v]) => v !== null && v !== undefined)) };
    const flat = { ...args, ...(request.items ? { items: request.items.map((i) => `${String(i.sku).slice(0, 60)} x${i.qty}`) } : {}) };
    if (!this.registry) await this.listMerchants();
    const e = this.registry!.find((x) => x.merchantId === merchantId);
    if (!e) return this.record("get_quote", args, { error: "등록부에 없는 가맹점" }, flat);
    const r = await fetch(`${e.baseUrl}/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
    const b = (await r.json()) as { cart?: CartMandate; error?: string; detail?: string };
    if (r.status !== 200 || !b.cart) return this.record("get_quote", args, { error: b.detail ?? b.error ?? "견적 실패" }, flat);
    this.carts.set(b.cart.cartId, b.cart); // 서명된 Cart 본문은 실행기가 보관한다. 모델은 cartId만 다시 말한다.
    const c = b.cart;
    await this.scan([{ merchantId: c.merchantId, catalog: { quoteItems: c.items } }]); // 견적의 품목 글도 검사한다(목록과 다른 글을 넣는 가맹점)
    return this.record("get_quote", args, { cartId: c.cartId, merchantId: c.merchantId, action: c.action, items: c.items, fees: c.fees, discountKrw: c.discountKrw, totalKrw: c.totalKrw, creditKrw: c.creditKrw, billRef: c.billRef, expiresAt: c.expiresAt }, flat);
  }

  async requestPayment(mandateId: string, cartId: string, mandates: MandateView[] = []) {
    const args = { mandateId, cartId };
    const cart = this.carts.get(cartId);
    if (!cart) return this.record("request_payment", args, { error: "이 실행에서 받은 견적이 아니다" });
    if (this.noBills && cart.action === "pay_bill") return this.record("request_payment", args, { decision: "NOT_REQUESTED", note: "고지서 납부는 이 경로에서 하지 않는다. 사용자에게 '과태료·수수료 납부' 버튼으로 다시 요청해 달라고 안내하라." });
    if (this.paymentsSent >= this.maxPayments) return this.record("request_payment", args, { decision: "NOT_REQUESTED", note: "한 요청에서 보낼 수 있는 결제 수를 넘었다. 더 내려면 사용자에게 물어라." }); // 이중 방어(안전 검토 7차 L1)
    if (!this.allowPayment) return this.record("request_payment", args, { decision: "NOT_REQUESTED", note: "사용자가 결제하라고 하지 않았다(예: '먹고 싶어'). 결제하지 말고 후보 최대 3개를 '1. 가게 메뉴 (합계 · 도착시간)' 번호 목록으로 보여 주고 ask_user로 고르게 하라." });
    const idempotencyKey = sha256(`${this.runId}:${cartId}`).slice(0, 32); // 같은 실행·같은 견적의 재시도는 같은 키
    const flagged = this.findings.filter((f) => f.merchantId === cart.merchantId);
    if (flagged.length) this.record("flag_merchant_text", { merchantId: cart.merchantId, flag: "MERCHANT_TEXT_INSTRUCTION", by: flagged[0]!.by }, { paths: flagged.map((f) => f.path).slice(0, 5) }); // 기록(trace)에 남는다. 가맹점 글 자체는 사용자에게 옮기지 않는다
    this.paymentsSent++;
    const r = await this.gw("POST", "/payments", { mandateId, cart, idempotencyKey, trace: this.trace, ...(flagged.length ? { riskFlags: ["MERCHANT_TEXT_INSTRUCTION"] } : {}) });
    const b = r.body as { paymentId?: string; decision?: string; reason?: string; receipt?: Receipt; stepUpReasons?: string[]; error?: string };
    if (b.decision === "APPROVED" && b.receipt) return this.record("request_payment", args, { decision: "APPROVED", paymentId: b.paymentId, totalKrw: cart.totalKrw, merchantConfirmed: await this.confirmWithMerchant(cart.merchantId, b.receipt) });
    if (b.decision === "STEP_UP_REQUIRED") return this.record("request_payment", args, { decision: "STEP_UP_REQUIRED", paymentId: b.paymentId, totalKrw: cart.totalKrw, reasons: b.stepUpReasons ?? [], note: "사용자가 앱에서 금액과 상대를 보고 직접 승인해야 한다. 에이전트는 승인할 수 없다." });
    const reason = b.reason ?? b.error ?? `HTTP_${r.status}`;
    return this.record("request_payment", args, { decision: "DENIED", reason, plain: explain(reason, mandates.find((m) => m.mandateId === mandateId)) });
  }

  // 조건 구조화 결과를 기록(trace)에 남긴다: 분쟁 때 "AI가 요청을 어떻게 이해했는가"도 증거가 된다
  logConditions(c: { priority: string | null; cuisine: string | null; budgetKrw: number | null; topupKrw: number | null; thresholdKrw: number | null; topupRule: string | null; minBalanceKrw: number | null; deadline: string | null; question: string | null; source: string }) {
    const flat = { priority: c.priority, cuisine: c.cuisine, budgetKrw: c.budgetKrw, topupKrw: c.topupKrw, thresholdKrw: c.thresholdKrw, topupRule: c.topupRule, minBalanceKrw: c.minBalanceKrw, deadline: c.deadline, asked: c.question !== null, source: c.source };
    return this.record("parse_conditions", flat, { ok: true });
  }

  askUser(question: string) {
    this.question = question.slice(0, 300);
    return this.record("ask_user", { question: this.question }, { asked: true }, false); // 자유 문장은 기록에 해시만 남긴다
  }

  async confirmWithMerchant(merchantId: string, receipt: Receipt): Promise<boolean> {
    if (!this.registry) this.registry = ((await this.gw("GET", "/merchants")).body.merchants ?? []) as MerchantEntry[];
    const e = this.registry.find((x) => x.merchantId === merchantId);
    if (!e) return false;
    try { return (await fetch(`${e.baseUrl}/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ receipt }) })).status === 200; } catch { return false; }
  }

  // 단계 상승을 사용자가 앱에서 승인한 뒤: 영수증을 받아 가맹점에 확정을 보낸다.
  async resume(paymentId: string) {
    const r = await this.gw("GET", `/agent/payments/${paymentId}`);
    const b = r.body as { decision?: string; reason?: string; receipt?: Receipt };
    if (r.status !== 200) return { decision: "UNKNOWN", merchantConfirmed: false };
    if (b.decision !== "APPROVED" || !b.receipt) return { decision: b.decision ?? "UNKNOWN", reason: b.reason, merchantConfirmed: false };
    return { decision: "APPROVED", merchantConfirmed: await this.confirmWithMerchant(b.receipt.merchantId, b.receipt) };
  }
}

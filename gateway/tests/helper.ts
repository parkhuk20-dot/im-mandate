// 테스트 공통: 임시 디렉터리·주입 시계로 게이트웨이를 띄운다. 가맹점 키·기기 키는 메모리에서 만든다(파일 없음).
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server.ts";
import { FileAnchorAdapter, type AnchorAdapter } from "../../ledger/src/anchor.ts";
import { nowKst } from "../../ledger/src/canon.ts";
import { keyIdOf, newKey, signDoc, signHash, spkiOf } from "../../ledger/src/sig.ts";
import { cartTotal, type Action, type CartMandate, type CartMandateCore, type IntentMandateCore, type MerchantEntry } from "../../ledger/src/types.ts";

export const SESSION = "demo-session-u1", AGENT_TOKEN = "test-agent-token", AGENT_ID = "im-mandate-agent";
const MERCHANT_DEFS: [string, string, string, Action][] = [
  ["delivery-mock", "모의 배달 가맹점", "food_delivery", "order"], ["evil-mock", "모의 악성 배달 가맹점", "food_delivery", "order"],
  ["topup-mock", "모의 충전소", "topup", "topup"], ["gov-mock", "모의 행정 납부", "gov_bill", "pay_bill"],
];

export async function startApp(over: { clock?: { now: string }; wrapAnchor?: (a: FileAnchorAdapter) => AnchorAdapter } = {}) {
  const clock = over.clock ?? { now: "2026-09-18T11:40:00+09:00" };
  const dir = mkdtempSync(join(tmpdir(), "im-mandate-gw-"));
  const merchantKeys = Object.fromEntries(MERCHANT_DEFS.map(([id]) => [id, newKey("Ed25519")]));
  const merchants: MerchantEntry[] = MERCHANT_DEFS.map(([merchantId, name, category, action]) => ({ merchantId, name, category, actions: [action], publicKeySpki: spkiOf(merchantKeys[merchantId]!), baseUrl: "http://127.0.0.1:0" }));
  const file = new FileAnchorAdapter(join(dir, "chain", "anchors.json")); // DB와 다른 파일 = "은행 DB 밖"
  const app = createApp({ dbPath: join(dir, "gateway.db"), gatewayKeyPath: join(dir, "gateway-key.pem"), anchor: over.wrapAnchor ? over.wrapAnchor(file) : file, merchants, clock: () => clock.now, agentTokens: { [AGENT_TOKEN]: AGENT_ID, "other-agent-token": "other-agent" } });
  const srv = createServer(app.handle);
  await new Promise<void>((ok) => srv.listen(0, ok));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string>) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", connection: "close", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, headers: r.headers, body: (r.status === 204 ? null : await r.json()) as any };
  };
  const user = (method: string, path: string, body?: unknown) => call(method, path, body, { "x-session": SESSION });
  const agent = (method: string, path: string, body?: unknown, token = AGENT_TOKEN) => call(method, path, body, { "x-agent-token": token });

  // 사용자 기기 키(ES256). 브라우저에서는 WebCrypto의 내보낼 수 없는 키다.
  const deviceKey = newKey("ES256"), deviceKeyId = keyIdOf(spkiOf(deviceKey));
  const reg = await user("POST", "/devices", { alg: "ES256", publicKeySpki: spkiOf(deviceKey) });
  if (reg.status !== 201) throw new Error("device 등록 실패");

  // S2 기본 위임장: 업종 food_delivery, order, 1회 20,000 / 월 100,000.
  const mandateDoc = (o: Partial<IntentMandateCore> = {}, key = deviceKey) => signDoc<IntentMandateCore, "userSignature">({
    type: "im-mandate/intent/v1", mandateId: "mnd_" + randomUUID(), principalId: "u_demo", agentId: AGENT_ID, deviceKeyId,
    scope: { merchantIds: [], categories: ["food_delivery"], actions: ["order"] }, limits: { perTransactionKrw: 20_000, monthlyKrw: 100_000 },
    stepUp: { overKrw: 15_000, firstTimeMerchant: true, activeHours: { from: "07:00", to: "23:00" } },
    validFrom: "2026-09-18T00:00:00+09:00", validUntil: "2026-12-31T23:59:59+09:00", issuedAt: clock.now, nonce: randomBytes(16).toString("hex"), ...o,
  }, "userSignature", key, "ES256");
  const issue = async (o: Partial<IntentMandateCore> = {}) => {
    const r = await user("POST", "/mandates", { mandate: mandateDoc(o) });
    if (r.status !== 201) throw new Error("위임장 등록 실패: " + JSON.stringify(r.body));
    return r.body.mandate as ReturnType<typeof mandateDoc>;
  };
  // S1 위임장: gov-mock 지정(처음 보는 가맹점 아님), pay_bill, 연결계좌.
  const GOV: Partial<IntentMandateCore> = { scope: { merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, limits: { perTransactionKrw: 50_000, monthlyKrw: 100_000 }, stepUp: { overKrw: 40_000, firstTimeMerchant: true, activeHours: { from: "07:00", to: "23:00" } } };

  // 가맹점이 서명한 Cart Mandate. 기본: 비빔밥 9,000 + 배달비 3,000 − 할인 500 = 11,500.
  const quote = (merchantId: string, o: Partial<CartMandateCore> & { unitPriceKrw?: number; qty?: number } = {}): CartMandate => {
    const { unitPriceKrw = 9_000, qty = 1, ...rest } = o;
    const action = MERCHANT_DEFS.find(([id]) => id === merchantId)?.[3] ?? "order";
    const d = { items: [{ sku: "sku-1", name: "비빔밥", unitPriceKrw, qty }], fees: action === "order" ? [{ name: "배달비", amountKrw: 3_000 }] : [], discountKrw: action === "order" ? 500 : 0 };
    const core: CartMandateCore = {
      type: "im-mandate/cart/v1", cartId: "cart_" + randomUUID(), merchantId, action, ...d, totalKrw: cartTotal(d), creditKrw: action === "topup" ? unitPriceKrw * qty : null,
      billRef: action === "pay_bill" ? { billId: "bill-" + randomUUID(), dueDate: "2026-10-31" } : null, fulfillment: { type: action === "order" ? "delivery" : "none", addressRef: action === "order" ? "addr-home" : null },
      issuedAt: clock.now, expiresAt: nowKst(new Date(Date.parse(clock.now) + 10 * 60_000)), nonce: randomBytes(16).toString("hex"), ...rest,
    };
    return signDoc(core, "merchantSignature", merchantKeys[merchantId] ?? newKey("Ed25519"), "Ed25519");
  };
  const pay = (mandateId: string, cart: CartMandate, idempotencyKey: string = randomUUID(), trace: unknown[] = []) => agent("POST", "/payments", { mandateId, cart, idempotencyKey, trace });
  // 단계 상승 승인: 앱이 하듯 GET /step-ups에서 챌린지 해시를 받아 기기 키로 서명한다.
  const approve = async (paymentId: string, key = deviceKey) => {
    const s = (await user("GET", "/step-ups")).body.stepUps.find((x: any) => x.challenge.paymentId === paymentId);
    return user("POST", `/payments/${paymentId}/step-up`, { approve: true, signature: signHash(s.challengeHash, key, "ES256") });
  };
  const wallet = async () => (await user("GET", "/wallet")).body as { walletKrw: number; accountKrw: number };
  return { dir, clock, db: app.gateway.ledger.db, file, user, agent, call, deviceKey, deviceKeyId, mandateDoc, issue, GOV, quote, pay, approve, wallet, close: () => new Promise<void>((ok) => { srv.close(() => ok()); srv.closeAllConnections(); }) };
}

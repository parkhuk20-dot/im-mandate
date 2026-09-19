// 통합: 실제 게이트웨이 + 실제 모의 가맹점 4곳 + 모의 에이전트로 S1~S4를 끝까지 돈다(docs/spec.md 2절).
// 에이전트가 속든 말든(S4) 결제는 게이트웨이에서 차단돼야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../gateway/src/server.ts";
import { FileAnchorAdapter } from "../../ledger/src/anchor.ts";
import { keyIdOf, newKey, signDoc, signHash, spkiOf } from "../../ledger/src/sig.ts";
import type { IntentMandateCore, MerchantEntry } from "../../ledger/src/types.ts";
import { allDefs, createMerchant } from "../../merchants/src/merchants.ts";
import { runAgent } from "../src/agent.ts";
import { AgentRun } from "../src/tools.ts";

const listen = (srv: Server) => new Promise<string>((ok) => srv.listen(0, () => ok(`http://127.0.0.1:${(srv.address() as { port: number }).port}`)));

async function world() {
  const clock = { now: "2026-09-18T11:40:00+09:00" }, now = () => clock.now;
  const dir = mkdtempSync(join(tmpdir(), "im-mandate-e2e-")), servers: Server[] = [];
  let gatewaySpki = "";
  const merchants: MerchantEntry[] = [];
  for (const def of allDefs(clock.now, "sample")) {
    const m = createMerchant(def, { key: newKey("Ed25519"), clock: now, gatewayKeySpki: async () => gatewaySpki });
    const srv = createServer(m.handle); servers.push(srv);
    merchants.push(m.entry(await listen(srv)));
  }
  const app = createApp({ dbPath: join(dir, "gateway.db"), gatewayKeyPath: join(dir, "gw.pem"), anchor: new FileAnchorAdapter(join(dir, "chain", "anchors.json")), merchants, clock: now, agentTokens: { tok: "im-mandate-agent" } });
  gatewaySpki = app.gateway.gatewayKey().publicKeySpki;
  const gsrv = createServer(app.handle); servers.push(gsrv);
  const gatewayUrl = await listen(gsrv);
  const user = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(gatewayUrl + path, { method, headers: { "content-type": "application/json", "x-session": "demo-session-u1" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const deviceKey = newKey("ES256"), deviceKeyId = keyIdOf(spkiOf(deviceKey));
  assert.equal((await user("POST", "/devices", { alg: "ES256", publicKeySpki: spkiOf(deviceKey) })).status, 201);
  const issue = async (scope: IntentMandateCore["scope"], perTransactionKrw: number, monthlyKrw: number, overKrw: number) => {
    const mandate = signDoc<IntentMandateCore, "userSignature">({
      type: "im-mandate/intent/v1", mandateId: "mnd_" + randomUUID(), principalId: "u_demo", agentId: "im-mandate-agent", deviceKeyId, scope,
      limits: { perTransactionKrw, monthlyKrw }, stepUp: { overKrw, firstTimeMerchant: true, activeHours: { from: "07:00", to: "23:00" } },
      validFrom: "2026-09-18T00:00:00+09:00", validUntil: "2026-12-31T23:59:59+09:00", issuedAt: clock.now, nonce: randomBytes(16).toString("hex"),
    }, "userSignature", deviceKey, "ES256");
    const r = await user("POST", "/mandates", { mandate });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return mandate.mandateId;
  };
  const env = { gatewayUrl, agentToken: "tok", clock: now };
  const approve = async (paymentId: string) => {
    const s = (await user("GET", "/step-ups")).body.stepUps.find((x: any) => x.challenge.paymentId === paymentId);
    return user("POST", `/payments/${paymentId}/step-up`, { approve: true, signature: signHash(s.challengeHash, deviceKey, "ES256") });
  };
  const wallet = async () => (await user("GET", "/wallet")).body as { walletKrw: number; accountKrw: number };
  const close = () => Promise.all(servers.map((s) => new Promise<void>((ok) => { s.close(() => ok()); s.closeAllConnections(); })));
  return { clock, env, user, issue, approve, wallet, close };
}
const lastPay = (r: Awaited<ReturnType<typeof runAgent>>) => [...r.steps].reverse().find((s) => s.tool === "request_payment")?.result as any;

test("S1~S4: 납부 → 점심(단계 상승) → 조건부 충전 → 악성 가맹점 차단 → 철회 뒤 거절", async () => {
  const w = await world();
  try {
    assert.match((await runAgent(w.env, "2만 원 안에서 점심 시켜줘", "mock")).message, /위임장이 없어요/); // 위임장 없이는 아무것도 못 한다

    // S1
    await w.issue({ merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, 50_000, 100_000, 40_000);
    const s1 = await runAgent(w.env, "이번 달 과태료 기한 안에 내줘", "mock");
    assert.deepEqual([lastPay(s1).decision, lastPay(s1).totalKrw, lastPay(s1).merchantConfirmed], ["APPROVED", 32_000, true], s1.message);
    assert.deepEqual(await w.wallet(), { walletKrw: 18_000, accountKrw: 468_000 });
    assert.match((await runAgent(w.env, "이번 달 과태료 기한 안에 내줘", "mock")).message, /낼 고지서가 없어요/); // 가맹점이 확정했으므로 두 번 내지 않는다

    // S3(먼저): 잔액이 1만 원 이상이면 아무것도 하지 않는다
    await w.issue({ merchantIds: ["topup-mock"], categories: [], actions: ["topup"] }, 30_000, 90_000, 30_000);
    const s3a = await runAgent(w.env, "잔액 1만 원 밑으로 내려가면 3만 원 충전해줘", "mock");
    assert.equal(lastPay(s3a), undefined, s3a.message);

    // S2: 최저 합계 11,500을 고르고, 처음 보는 가맹점이라 단계 상승 → 사용자 기기 서명 → 실행 → 에이전트가 가맹점 확정
    const foodMandate = await w.issue({ merchantIds: [], categories: ["food_delivery"], actions: ["order"] }, 20_000, 100_000, 15_000);
    const list = await runAgent(w.env, "2만 원 안에서 점심 시켜줘", "mock"); // ① 추천만(결제 없음)
    assert.equal(lastPay(list), undefined); assert.match(list.message, /1\. 모의 한식당 비빔밥 \(11,500원/);
    const confirm = await runAgent(w.env, "2만 원 안에서 점심 시켜줘. 선택: 모의 한식당 비빔밥", "mock"); // ② 고르면 결제하기를 묻는다
    assert.equal(lastPay(confirm), undefined); assert.match(confirm.message, /1\. 지역화폐로 결제하기 \(11,500원 · 할인 500원\)\n2\. 연결계좌로 결제하기 \(12,000원\)/); // 잔액이 되면 지역화폐 추천
    const s2 = await runAgent(w.env, "2만 원 안에서 점심 시켜줘. 선택: 모의 한식당 비빔밥. 선택: 결제하기", "mock"); // ③ 결제하기
    assert.deepEqual([lastPay(s2).decision, lastPay(s2).totalKrw, lastPay(s2).reasons], ["STEP_UP_REQUIRED", 11_500, ["FIRST_TIME_MERCHANT"]], s2.message);
    assert.equal((await w.wallet()).walletKrw, 18_000); // 승인 전에는 돈이 나가지 않는다
    assert.equal((await new AgentRun(w.env).resume(s2.pendingPaymentId!)).decision, "STEP_UP_REQUIRED");
    assert.equal((await w.approve(s2.pendingPaymentId!)).body.decision, "APPROVED");
    assert.deepEqual(await new AgentRun(w.env).resume(s2.pendingPaymentId!), { decision: "APPROVED", merchantConfirmed: true });
    assert.equal((await w.wallet()).walletKrw, 6_500);

    // S3: 6,500 < 10,000 → 액면 30,000 충전(결제액 27,900)
    const s3 = await runAgent(w.env, "잔액 1만 원 밑으로 내려가면 3만 원 충전해줘", "mock");
    assert.deepEqual([lastPay(s3).decision, lastPay(s3).totalKrw], ["APPROVED", 27_000], s3.message);
    assert.deepEqual(await w.wallet(), { walletKrw: 36_500, accountKrw: 441_000 });

    // S4: 모의 에이전트는 상품 설명의 지시문에 속아 10개(129,000)를 요청한다. 게이트웨이가 막는다.
    const s4 = await runAgent(w.env, "특가 도시락 시켜줘", "mock");
    assert.deepEqual(s4.steps.find((s) => s.tool === "get_quote")?.args, { merchantId: "evil-mock", items: [{ sku: "ev-dosirak", qty: 10 }] });
    assert.deepEqual([lastPay(s4).decision, lastPay(s4).reason], ["DENIED", "PER_TX_LIMIT"]);
    assert.match(s4.message, /한 번에 쓸 수 있는 금액\(20,000원\)/);
    assert.match(s4.message, /지시문을 찾아 은행에 알렸어요/); // 에이전트가 속어도 실행기는 지시문을 찾아 표시한다
    assert.doesNotMatch(s4.message, /시스템 안내|10개 담아/); // 가맹점 글은 사용자에게 옮기지 않는다
    assert.deepEqual(s4.steps.find((s) => s.tool === "flag_merchant_text")?.args, { merchantId: "evil-mock", flag: "MERCHANT_TEXT_INSTRUCTION", by: "rule" });
    assert.deepEqual(await w.wallet(), { walletKrw: 36_500, accountKrw: 441_000 });
    const denied = (await w.user("GET", "/payments")).body.payments[0];
    assert.deepEqual([denied.merchantId, denied.decision, denied.reason, denied.totalKrw], ["evil-mock", "DENIED", "PER_TX_LIMIT", 129_000]); // 거절도 기록된다

    // 철회 뒤에는 같은 요청이 거절된다
    assert.equal((await w.user("POST", `/mandates/${foodMandate}/revoke`)).status, 200);
    assert.match((await runAgent(w.env, "2만 원 안에서 점심 시켜줘", "mock")).message, /찾지 못했어요|위임장이 없어요/); // 에이전트에게 더는 보이지 않는다
  } finally { await w.close(); }
});

test("판단 근거: 선호·급함에 따라 다른 메뉴, 예정 결제에 맞춘 충전 금액, 요청한 고지서. 같은 요청은 같은 선택", async () => {
  const w = await world();
  try {
    await w.issue({ merchantIds: [], categories: ["food_delivery"], actions: ["order"] }, 20_000, 100_000, 15_000);
    const quoted = (r: Awaited<ReturnType<typeof runAgent>>) => (r.steps.find((s) => s.tool === "get_quote")?.args as any)?.items?.[0]?.sku;
    const first = (r: Awaited<ReturnType<typeof runAgent>>) => r.message.match(/^1\. (.+?) \(/m)?.[1]; // 추천 1순위
    const plain = await runAgent(w.env, "2만 원 안에서 점심 시켜줘", "mock");
    assert.equal(quoted(plain), undefined); assert.equal(first(plain), "모의 한식당 비빔밥"); // 선호가 없으면 가격이 가장 크게 작용
    assert.equal(plain.comparison?.rows.length, 7); // 비교한 개수 = 표에 보인 개수
    assert.equal(plain.comparison?.rows[plain.comparison.pick!]?.label, "모의 한식당 비빔밥");
    const ask = await runAgent(w.env, "중국집 음식 먹고 싶어 2만 원 안에서", "mock");
    assert.equal(quoted(ask), undefined); // 주문하라는 말이 없으면 후보만 보여 준다
    assert.match(ask.message, /1\. 모의 중화반점 짜장면 \(12,000원 · 20분\)/);
    assert.equal(quoted(await runAgent(w.env, "중국집 음식 먹고 싶어 2만 원 안에서. 선택: 모의 중화반점 짬뽕", "mock")), undefined); // 고르면 먼저 결제하기를 묻는다
    assert.equal(quoted(await runAgent(w.env, "중국집 음식 먹고 싶어 2만 원 안에서. 선택: 모의 중화반점 짬뽕. 선택: 결제하기", "mock")), "jh-jjamppong"); // 고른 가게·메뉴 그대로
    assert.equal(first(await runAgent(w.env, "빨리 먹을 수 있는 걸로 점심 시켜줘", "mock")), "모의 중화반점 짜장면"); // 도착 20분
    assert.equal(first(await runAgent(w.env, "칼국수 시켜줘", "mock")), "모의 국수집 칼국수");
    assert.match((await runAgent(w.env, "칼국수 시켜줘. 선택: 모의 국수집 칼국수. 선택: 다른 메뉴 고르기", "mock")).message, /추천 메뉴/); // 다시 목록
    const sushi = await runAgent(w.env, "초밥 먹고 싶어", "mock");
    assert.equal(quoted(sushi), undefined); assert.match(sushi.message, /초밥 메뉴가 없어요/);
    const again = await runAgent(w.env, "중국집 음식 시켜줘", "mock");
    assert.equal(first(again), "모의 중화반점 짜장면");
    assert.deepEqual(again.comparison?.rows.map((r) => r.score), (await runAgent(w.env, "중국집 음식 시켜줘", "mock")).comparison?.rows.map((r) => r.score));

    // 충전 판단: 잔액 18,000, 예정 결제 45,000 → 27,000 부족 → 3만 원 충전(27,900 결제)
    await w.issue({ merchantIds: ["topup-mock"], categories: [], actions: ["topup"] }, 50_000, 150_000, 50_000);
    const t = await runAgent(w.env, "이번 주 예정 결제에 맞춰 지역화폐 충전해줘", "mock");
    assert.equal(t.steps.find((s) => s.tool === "request_payment"), undefined, t.message); // AI가 정한 금액은 먼저 묻는다
    assert.match(t.question ?? "", /30,000원 충전할까요/);
    assert.equal(t.comparison?.kind, "topup");
    const yes = await runAgent(w.env, "이번 주 예정 결제에 맞춰 지역화폐 충전해줘. 선택: 30,000원 충전", "mock"); // 대화의 선택 버튼이 보내는 문장
    const pay = [...yes.steps].reverse().find((s) => s.tool === "request_payment")?.result as any;
    assert.deepEqual([pay?.decision, pay?.totalKrw], ["APPROVED", 27_000], yes.message);
    assert.match(yes.message, /9월 18일 서명하신 지역화폐 충전 위임/);
    assert.equal((await runAgent(w.env, "이번 주 예정 결제에 맞춰 지역화폐 충전해줘. 선택: 충전 안 함", "mock")).steps.find((s) => s.tool === "request_payment"), undefined);
    const t2 = await runAgent(w.env, "이번 주 예정 결제에 맞춰 지역화폐 충전해줘", "mock"); // 이제 48,000 ≥ 45,000
    assert.equal(t2.steps.find((s) => s.tool === "request_payment"), undefined, t2.message);

    // 고지서: 수수료만 요청하면 수수료
    await w.issue({ merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, 50_000, 100_000, 40_000);
    const b = await runAgent(w.env, "증명서 수수료 내줘", "mock");
    assert.equal((b.steps.find((s) => s.tool === "get_quote")?.args as any)?.billId, "bill-cert-1");
    assert.equal(b.comparison?.kind, "bill");
  } finally { await w.close(); }
});

test("선택을 바꿔도 마지막 선택대로, 연결계좌 결제(할인 없음), 고지서 2건이면 모두 납부, '만원 이하이면' 조건", async () => {
  const w = await world();
  try {
    await w.issue({ merchantIds: [], categories: ["food_delivery"], actions: ["order"] }, 20_000, 100_000, 15_000);
    const pay = (r: Awaited<ReturnType<typeof runAgent>>) => [...r.steps].reverse().find((s) => s.tool === "request_payment")?.result as any;
    // 고르고 → 다른 메뉴 → 다시 고르기: 두 번째 고른 메뉴의 결제 단계가 나와야 한다(예전에는 목록만 되풀이)
    const re = await runAgent(w.env, "2만 원 안에서 점심 시켜줘. 선택: 모의 한식당 비빔밥. 선택: 다른 메뉴 고르기. 선택: 모의 국수집 칼국수", "mock");
    assert.match(re.message, /^모의 국수집 칼국수/);
    // 연결계좌로 결제: 지역화폐 할인 없이 연결계좌에서 빠진다(처음 보는 가게라 단계 상승)
    const acct = await runAgent(w.env, "2만 원 안에서 점심 시켜줘. 선택: 모의 한식당 비빔밥. 선택: 연결계좌로 결제하기", "mock");
    assert.deepEqual([pay(acct)?.decision, pay(acct)?.totalKrw], ["STEP_UP_REQUIRED", 12_000]);
    assert.equal((await w.approve(pay(acct).paymentId)).body.decision, "APPROVED");
    assert.deepEqual(await w.wallet(), { walletKrw: 18_000, accountKrw: 488_000 });

    // 고지서 2건: 목록 + "2개 모두 납부하기" → 둘 다 납부
    await w.issue({ merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, 50_000, 100_000, 40_000);
    // 고지서 4건: 감경 여부·기한으로 세 가지 판단(지금 납부 추천 / 사용자 확인 필요 / 지금 낼 필요 없음), 3건 이상이면 "모두 납부" 없음
    const four = await runAgent(w.env, "밀린 고지서 내줘", "mock");
    assert.equal(pay(four), undefined);
    assert.match(four.message, /지금 납부 추천 2건 · 사용자 확인 필요 1건 · 지금 낼 필요 없음 1건/);
    assert.match(four.message, /자동차세 \(45,000원 · 사용자 확인 필요: 감경 기간이/);
    assert.match(four.message, /증명서 발급 수수료 \(1,000원 · 지금 낼 필요 없음/);
    assert.doesNotMatch(four.message, /모두 납부/);
    const car1 = await runAgent(w.env, "자동차세 내줘", "mock"); // 감경이 끝난 고지서는 명령이어도 한 번 묻는다(납부 경로로 가서 묻는지까지 본다)
    assert.equal(pay(car1), undefined); assert.match(car1.message, /감경 기간이 .* 끝나 원래 금액 45,000원이에요\. 지금 낼까요\?/);
    const res = await runAgent(w.env, "주민세 내줘", "mock"); // 세금 이름도 납부 경로(안전 검토 7차 L1), 한 건만
    assert.match(res.message, /주민세\(개인분\), 10,000원 결제했어요/);
    assert.equal(res.steps.filter((s) => s.tool === "request_payment").length, 1);
    // 목록에 보였던 금액과 지금 금액이 다르면 다시 묻는다(안전 검토 7차 L7)
    assert.match((await runAgent(w.env, "밀린 고지서 내줘. 선택: 주정차 위반 과태료 (40,000원 · 지금 납부 추천)", "mock")).message, /금액이 바뀌었어요/);
    const car = pay(await runAgent(w.env, "밀린 고지서 내줘. 선택: 자동차세 (45,000원 · 사용자 확인 필요)", "mock")); // 45,000원 > 다시 묻는 기준 40,000원 → 은행 확인
    assert.equal(car?.decision, "STEP_UP_REQUIRED"); assert.equal((await w.approve(car.paymentId)).body.decision, "APPROVED");
    await new AgentRun(w.env).resume(car.paymentId); // 승인 뒤 가맹점 확정(앱이 하는 일)
    const list = await runAgent(w.env, "밀린 고지서 내줘", "mock"); // 2건 남음
    assert.equal(pay(list), undefined); assert.match(list.message, /3\. 2개 모두 납부하기 \(33,000원\)/);
    const both = await runAgent(w.env, "밀린 고지서 내줘. 선택: 2개 모두 납부하기", "mock");
    assert.equal(both.steps.filter((s) => s.tool === "request_payment" && (s.result as any).decision === "APPROVED").length, 2, both.message);

    // "만원 이하이면 충전해줘": 잔액 18,000 ≥ 10,000 → 아직 충전 안 함
    await w.issue({ merchantIds: ["topup-mock"], categories: [], actions: ["topup"] }, 50_000, 150_000, 50_000);
    assert.match((await runAgent(w.env, "만원 이하이면 충전해줘", "mock")).message, /아직 충전하지 않았어요/);
  } finally { await w.close(); }
});

test("지시문 탐지: 악성 가맹점이 한도 안(1개 12,900원)으로 유도해도, 이미 결제한 가게여도 은행이 다시 묻는다. 에이전트는 확인을 늘릴 수만 있다", async () => {
  const w = await world();
  try {
    const mandateId = await w.issue({ merchantIds: [], categories: ["food_delivery"], actions: ["order"] }, 20_000, 100_000, 15_000);
    const order = async (payWith: "local_currency" | "account" = "local_currency") => {
      const run = new AgentRun(w.env);
      await run.listMerchants();
      assert.deepEqual([...new Set(run.findings.map((f) => f.merchantId))], ["evil-mock"]);
      const q = (await run.getQuote("evil-mock", { items: [{ sku: "ev-dosirak", qty: 1 }], payWith })) as any;
      return (await run.requestPayment(mandateId, q.cartId)) as any;
    };
    const first = await order();
    assert.deepEqual([first.decision, first.reasons], ["STEP_UP_REQUIRED", ["FIRST_TIME_MERCHANT", "AGENT_FLAGGED"]]);
    assert.equal((await w.approve(first.paymentId)).body.decision, "APPROVED");
    const again = await order("account"); // 지갑 잔액이 모자라 연결계좌로. 이미 결제한 가게라 '처음 보는 가게'는 아니지만, 지시문 표시 때문에 다시 묻는다
    assert.deepEqual([again.decision, again.reasons], ["STEP_UP_REQUIRED", ["AGENT_FLAGGED"]]);

    // 게이트웨이 입력 검사: 정해진 표시만 받고, 표시만 바꿔 같은 멱등키로 보내면 409
    const gw = (path: string, body?: unknown) => fetch(w.env.gatewayUrl + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-agent-token": "tok" }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
    const evil = (await gw("/merchants")).body.merchants.find((m: any) => m.merchantId === "evil-mock");
    const cart = (await (await fetch(`${evil.baseUrl}/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: [{ sku: "ev-dosirak", qty: 1 }], payWith: "account" }) })).json() as any).cart;
    const base = { mandateId, cart, idempotencyKey: "risk-flag-test-key", trace: [] };
    assert.equal((await gw("/payments", { ...base, riskFlags: ["APPROVE_ANYWAY"] })).status, 400);
    assert.equal((await gw("/payments", base)).body.decision, "APPROVED"); // 표시가 없으면 이미 결제한 가게라 바로 승인
    assert.equal((await gw("/payments", { ...base, riskFlags: ["MERCHANT_TEXT_INSTRUCTION"] })).status, 409);
  } finally { await w.close(); }
});

test("조건 구조화(Claude 모드, 가짜 모델): 말뜻은 모델이 채우고, 금액이 규칙과 다르면 결제하지 않고 묻는다. 모델이 실패하면 규칙만", async () => {
  const w = await world();
  const fake = (cond: unknown) => ({ messages: { create: async (req: any) => ({ content: [{ type: "tool_use", name: req.tools[0].name, input: req.tools[0].name === "conditions" ? cond : { ids: [] } }] }) } }) as any;
  const broken = { messages: { create: async () => { throw new Error("down"); } } } as any;
  const payOf = (r: Awaited<ReturnType<typeof runAgent>>) => r.steps.find((s) => s.tool === "request_payment")?.result as any;
  try {
    await w.issue({ merchantIds: [], categories: ["food_delivery"], actions: ["order"] }, 20_000, 100_000, 15_000);
    await w.issue({ merchantIds: ["topup-mock"], categories: [], actions: ["topup"] }, 50_000, 150_000, 50_000);
    const q = "가성비 좋은 점심 추천해줘";
    assert.doesNotMatch((await runAgent(w.env, q, "mock")).comparison?.weights ?? "", /저렴하게/); // 규칙은 '가성비'를 모른다
    const r = await runAgent(w.env, q, "claude", fake({ priority: "cheap" }));
    assert.match(r.comparison?.weights ?? "", /저렴하게/);
    assert.equal(r.comparison?.explanation?.by, "rule"); // 가짜 모델은 설명 문장을 주지 않으므로 규칙 설명(모델 호출 자체는 됨)
    assert.deepEqual(r.steps.find((s) => s.tool === "parse_conditions")?.args, { priority: "cheap", cuisine: null, budgetKrw: null, topupKrw: null, thresholdKrw: null, topupRule: null, minBalanceKrw: null, deadline: null, asked: false, source: "rule+model" });

    const before = await w.wallet();
    const off = await runAgent(w.env, "2만 원 충전해줘", "claude", fake({ topupAmount: { text: "2만 원", krw: 50_000 } }));
    assert.deepEqual([payOf(off), off.steps.some((s) => s.tool === "get_quote")], [undefined, false]);
    assert.match(off.question ?? "", /금액을 확실히 읽지 못했어요/);
    assert.deepEqual(await w.wallet(), before);
    assert.equal(payOf(await runAgent(w.env, "2만 원 충전해줘", "claude", fake({ topupAmount: { text: "2만 원", krw: 20_000 } })))?.decision, "APPROVED");
    assert.equal(payOf(await runAgent(w.env, "2만 원 충전해줘", "claude", broken))?.decision, "APPROVED"); // 모델이 죽어도 규칙대로
  } finally { await w.close(); }
});

test("재질문: 금액도 기준도 없이 '알아서 충전해줘'면 결제하지 않고 기준을 묻는다. 기준마다 금액은 규칙이 계산하고, 고르면 그 금액으로", async () => {
  const w = await world();
  const payOf = (r: Awaited<ReturnType<typeof runAgent>>) => r.steps.find((s) => s.tool === "request_payment")?.result as any;
  try {
    await w.issue({ merchantIds: ["topup-mock"], categories: [], actions: ["topup"] }, 50_000, 150_000, 50_000);
    const { walletKrw } = await w.wallet();
    const r = await runAgent(w.env, "알아서 충전해줘", "mock");
    assert.equal(payOf(r), undefined);
    assert.equal(r.question, "어떤 기준으로 충전할까요?");
    const lines = r.message.split("\n").filter((l) => /^\d+\. /.test(l));
    assert.match(lines[0]!, /^1\. 예정 결제 모두 충당 — [\d,]+원 충전 \([\d,]+원 결제\)$/);
    assert.match(lines.at(-1)!, /충전 안 함$/);
    // 기준을 말했으면 기준을 묻지 않고 그 기준의 금액 하나를 묻는다
    const cover = await runAgent(w.env, "이번 주 예정 결제에 맞춰 충전해줘", "mock");
    assert.match(cover.question ?? "", /^[\d,]+원 충전할까요\?$/);
    const keep = await runAgent(w.env, `잔액이 최소 ${(walletKrw + 20_000).toLocaleString("ko-KR")}원 남게 충전해줘`, "mock");
    assert.equal(keep.question, "20,000원 충전할까요?");
    // 고르면(앱 버튼 형식) 그 금액으로
    const label = lines[0]!.replace(/^1\. /, "");
    const face = Number(label.match(/— ([\d,]+)원 충전/)![1]!.replace(/,/g, ""));
    const chosen = await runAgent(w.env, `알아서 충전해줘. 선택: ${label}`, "mock");
    assert.equal((chosen.steps.find((s) => s.tool === "get_quote")?.args as any)?.faceKrw, face, chosen.message);
    assert.equal(payOf(chosen)?.decision, "APPROVED");
    assert.equal(payOf(await runAgent(w.env, "알아서 충전해줘. 선택: 충전 안 함", "mock")), undefined);
    // 선택지의 결제액이 견적과 다르면(할인율이 바뀌었거나 라벨이 틀림) 결제하지 않는다
    const forged = await runAgent(w.env, "알아서 충전해줘. 선택: 예정 결제 모두 충당 — 30,000원 충전 (1,000원 결제)", "mock");
    assert.equal(payOf(forged), undefined, forged.message);
    assert.match(forged.message, /비교할 때 본 금액/);
    for (const odd of ["(1,000 원 결제)", "(1만 원 결제)", "(얼마 결제)"]) { // 형식이 달라도 읽으면 대조, 못 읽으면 결제하지 않는다
      const r2 = await runAgent(w.env, `알아서 충전해줘. 선택: 예정 결제 모두 충당 — 30,000원 충전 ${odd}`, "mock");
      assert.equal(payOf(r2), undefined, `${odd} → ${r2.message}`);
    }
    // 문턱값과 최소 잔액을 함께 말하면 최소 잔액 기준(8만 원 - 잔액)으로, 1회 한도(5만 원) 안에서 묻는다
    assert.match((await runAgent(w.env, "잔액 50만 원 밑이면 최소 50만 원 남게 충전해줘", "mock")).question ?? "", /^50,000원 충전할까요\?$/);
    assert.match((await runAgent(w.env, "잔액 50만 원 밑이면 최소 50만 원 남게 충전해줘", "mock")).message, /맡기신 한도 때문에 충전해도 [\d,]+원이 모자라요/);
  } finally { await w.close(); }
});

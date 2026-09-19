// 안전 검토(docs/reviews/safety-2026-09-19-judgment.md) 재현 테스트. 판단형 충전이 사용자가 말한 것과 다르게 돈을 움직이지 않는지,
// 같은 고지서의 단계 상승 두 건이 모두 승인되지 않는지.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../../gateway/src/server.ts";
import { FileAnchorAdapter } from "../../../ledger/src/anchor.ts";
import { keyIdOf, newKey, signDoc, signHash, spkiOf } from "../../../ledger/src/sig.ts";
import type { IntentMandateCore, MerchantEntry } from "../../../ledger/src/types.ts";
import { allDefs, createMerchant } from "../../../merchants/src/merchants.ts";
import { paymentAsked, runAgent } from "../../src/agent.ts";
import { AgentRun } from "../../src/tools.ts";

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

const payOf = (r: any) => [...r.steps].reverse().find((s: any) => s.tool === "request_payment")?.result as any;
const TOPUP = { merchantIds: ["topup-mock"], categories: [], actions: ["topup" as const] };

test("A: 사용자가 말한 충전 금액을 그대로 쓴다(1만 원 → 1만 원)", async () => {
  const w = await world();
  try {
    await w.issue(TOPUP, 50_000, 150_000, 50_000);
    const r = await runAgent(w.env, "1만 원 충전해줘", "mock");
    assert.deepEqual((r.steps.find((s: any) => s.tool === "get_quote")?.args as any)?.faceKrw, 10_000, r.message);
    assert.deepEqual([payOf(r)?.decision, payOf(r)?.totalKrw], ["APPROVED", 9_000]);
  } finally { await w.close(); }
});

test("B: 충전 내역·질문에는 결제하지 않는다", async () => {
  const w = await world();
  try {
    await w.issue(TOPUP, 50_000, 150_000, 50_000);
    for (const q of ["지난달 충전 내역 알려줘", "충전 얼마나 했어?", "충전 필요해?"]) {
      const r = await runAgent(w.env, q, "mock");
      assert.equal(payOf(r), undefined, `${q} → ${r.message}`);
      assert.equal(r.steps.find((s: any) => s.tool === "get_quote"), undefined, q);
    }
    assert.deepEqual(await w.wallet(), { walletKrw: 18_000, accountKrw: 500_000 });
  } finally { await w.close(); }
});

test("C: 같은 고지서 단계 상승 두 건을 모두 승인하면 두 번째는 BILL_ALREADY_PAID, 돈은 한 번만", async () => {
  const w = await world();
  try {
    const mid = await w.issue({ merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, 50_000, 100_000, 10_000);
    const run = new AgentRun(w.env); const { mandates } = await run.context();
    const q1 = await run.getQuote("gov-mock", { billId: "bill-parking-1" }) as any, q2 = await run.getQuote("gov-mock", { billId: "bill-parking-1" }) as any;
    const p1 = await run.requestPayment(mid, q1.cartId, mandates) as any, p2 = await run.requestPayment(mid, q2.cartId, mandates) as any;
    assert.deepEqual([p1.decision, p2.decision], ["STEP_UP_REQUIRED", "STEP_UP_REQUIRED"]);
    assert.equal((await w.approve(p1.paymentId)).body.decision, "APPROVED");
    assert.equal((await w.approve(p2.paymentId)).body.reason, "BILL_ALREADY_PAID");
    assert.equal((await w.wallet()).accountKrw, 500_000 - 32_000);
  } finally { await w.close(); }
});

test("A·B 재검토: 금액 표현이 달라도 말한 금액만, 질문·판단형은 결제 없이 먼저 묻는다", async () => {
  const w = await world();
  try {
    await w.issue(TOPUP, 50_000, 150_000, 50_000);
    for (const [q, face] of [["1만 원어치 충전해줘", 10_000], ["만원 충전해줘", 10_000], ["10,000원 충전해줘", 10_000]] as const) {
      const r = await runAgent(w.env, q, "mock");
      assert.equal((r.steps.find((s: any) => s.tool === "get_quote")?.args as any)?.faceKrw, face, `${q} → ${r.message}`);
    }
    const before = await w.wallet();
    for (const q of ["충전해야 할까?", "얼마 충전해야 해?", "충전해도 돼?", "알아서 충전해줘"]) {
      const r = await runAgent(w.env, q, "mock");
      assert.equal(payOf(r), undefined, `${q} → ${r.message}`);
    }
    assert.deepEqual(await w.wallet(), before);
  } finally { await w.close(); }
});

test("A·B 2차 재검토: 금액이 들어간 질문은 결제하지 않고 묻는다. 부탁형은 결제", async () => {
  const w = await world();
  try {
    await w.issue(TOPUP, 50_000, 150_000, 50_000);
    const before = await w.wallet();
    for (const q of ["1만 원 충전해야 할까?", "3만 원 충전해도 돼?"]) {
      const r = await runAgent(w.env, q, "mock");
      assert.equal(payOf(r), undefined, `${q} → ${r.message}`);
      assert.match(r.question ?? "", /충전할까요/, q);
    }
    for (const q of ["2만 원 충전하면 괜찮을까", "3만 원 충전"]) assert.equal(payOf(await runAgent(w.env, q, "mock")), undefined, q); // 충전하라는 말이 없으면 잔액 안내만
    assert.deepEqual(await w.wallet(), before);
    const yes = await runAgent(w.env, "3만 원 충전해도 돼?. 선택: 30,000원 충전", "mock"); // 선택 버튼
    assert.equal(payOf(yes)?.totalKrw, 27_000, yes.message);
    for (const q of ["2만원 충전 좀 해줄래?", "3만 원 충전해줘야 할까?", "1만 원 충전해줘야 하나?", "1만 원 충전 부탁해도 될까?", "1만 원 충전해 줘야 할지 모르겠어", "1만 원 충전해 줄 수 있으면 좋겠는데"]) { // 질문 표지가 있으면 명령 표지가 있어도 묻는다
      const r = await runAgent(w.env, q, "mock");
      assert.equal(payOf(r), undefined, `${q} → ${r.message}`);
      assert.match(r.question ?? "", /충전할까요/, q);
    }
    assert.equal(payOf(await runAgent(w.env, "2만원 충전 좀 해줄래?. 선택: 20,000원 충전", "mock"))?.totalKrw, 18_000);
    for (const q of ["3만원 충전해줘", "1만 원 충전해 주세요.", "2만 원 충전 부탁해요!"]) assert.equal(payOf(await runAgent(w.env, q, "mock"))?.decision, "APPROVED", q); // 명령형 어미는 결제
    const mixed = await runAgent(w.env, "3만 5천 원 충전해줘", "mock");
    assert.equal((mixed.steps.find((s: any) => s.tool === "get_quote")?.args as any)?.faceKrw, 35_000);
  } finally { await w.close(); }
});

test("Claude 모드 결제 차단: 결제하라고 하지 않은 요청이면 모델이 request_payment를 불러도 은행에 보내지 않는다", async () => {
  for (const [q, ok] of [["파스타 먹고 싶어", false], ["중국집 음식 먹고 싶어", false], ["충전해야 할까?", false], ["2만 원 안에서 점심 시켜줘", true], ["이번 달 과태료 기한 안에 내줘", true], ["파스타 먹고 싶어. 선택: 봉골레 스파게티", true]] as const)
    assert.equal(paymentAsked(q), ok, q);
  const w = await world();
  try {
    const mid = await w.issue({ merchantIds: [], categories: ["food_delivery"], actions: ["order"] }, 20_000, 100_000, 15_000);
    const run = new AgentRun(w.env); run.allowPayment = false;
    const { mandates } = await run.context();
    const q = await run.getQuote("delivery-mock", { items: [{ sku: "hs-bibim", qty: 1 }] }) as any;
    assert.equal((await run.requestPayment(mid, q.cartId, mandates) as any).decision, "NOT_REQUESTED");
    assert.equal((await w.user("GET", "/payments")).body.payments.length, 0); // 은행에는 아무 요청도 없다
  } finally { await w.close(); }
});

test("6차 K1: 결제하라는 말이 없으면 모의 모드에서도 결제하지 않는다(과태료 얼마야? 등)", async () => {
  const w = await world();
  try {
    await w.issue({ merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, 50_000, 100_000, 40_000);
    const before = await w.wallet();
    for (const q of ["과태료 얼마야?", "증명서 수수료 얼마야?", "과태료 내야 할까?", "과태료 확인해줘", "과태료 조회해줘", "과태료 얼마인지 확인해 주세요", "과태료 내역 정리해줘"]) {
      const r = await runAgent(w.env, q, "mock");
      assert.equal(payOf(r), undefined, `${q} → ${r.message}`);
      assert.match(r.message, /낼까요\?/, q);
    }
    assert.deepEqual(await w.wallet(), before);
    assert.match((await runAgent(w.env, "과태료 얼마야?. 선택: 내지 않음", "mock")).message, /내지 않을게요/);
    for (const q of ["과태료 안 내줘", "과태료 아직 내지 말고 다음 주에 내줘", "과태료 다음 달에 내줘", "과태료 내일 내줘", "과태료 25일에 내줘", "과태료 10월에 내줘", "과태료 월급 들어오면 내줘", "과태료 이따가 내줘", "과태료 저녁에 내줘"]) // 부정·미래 시점은 지금 결제하지 않는다
      assert.equal(payOf(await runAgent(w.env, q, "mock")), undefined, q);
    assert.deepEqual(await w.wallet(), before);
    assert.equal(payOf(await runAgent(w.env, "과태료 얼마야?. 선택: 주정차 위반 과태료", "mock"))?.decision, "APPROVED"); // 고르면 낸다
    await w.issue({ merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, 50_000, 100_000, 40_000);
    assert.equal(payOf(await runAgent(w.env, "증명서 수수료 지금 바로 납부해 주세요", "mock"))?.decision, "APPROVED"); // 허용 수식어만 있으면 바로
  } finally { await w.close(); }
});

test("금액 파서 재검토(2026-09-20): 띄어 쓴 한 글자 수사·읽지 못한 앞부분·순서가 틀린 단위는 결제 없이 묻는다", async () => {
  const w = await world();
  try {
    await w.issue(TOPUP, 50_000, 150_000, 50_000);
    const before = await w.wallet();
    for (const q of ["이 만 원 충전해줘", "그냥 이 만 원 충전해줘", "오 만원 충전해줘", "일 이 만 원 충전해줘", "2억 3만 원 충전해줘", "1만 2만 원 충전해줘", ".5만 원 충전해줘", "1 5000원 충전해줘", "1,2만 원 충전해줘", "5천 2만 원 충전해줘", "1억 5천만 원 충전해줘", "2\ufe0f\u20e30만 원 충전해줘", "두 만 원 충전해줘", "3이나 5만 원 충전해줘", "3에서 5만 원 충전해줘", "몇 만 원 충전해줘", "수십 만 원 충전해줘", "서른 만 원 충전해줘", "일억 원 3만 원 충전해줘"]) {
      const r = await runAgent(w.env, q, "mock");
      assert.equal(payOf(r), undefined, `${q} → ${r.message}`);
    }
    assert.deepEqual(await w.wallet(), before);
    for (const [q, face] of [["1만 5천 원 충전해줘", 15_000], ["이만 원 충전해줘", 20_000], ["만 오천 원 충전해줘", 15_000]] as const) {
      const r = await runAgent(w.env, q, "mock");
      assert.equal((r.steps.find((s: any) => s.tool === "get_quote")?.args as any)?.faceKrw, face, `${q} → ${r.message}`);
    }
  } finally { await w.close(); }
});

test("조건 구조화 검토(2026-09-20): '선택:'으로 시작하게 직접 친 질문은 선택 버튼이 아니다 → 결제 없이 묻는다", async () => {
  const w = await world();
  try {
    await w.issue(TOPUP, 50_000, 150_000, 50_000);
    const before = await w.wallet();
    for (const q of ["선택: 2만 원 충전해도 될까?", "선택: 30,000원 충전", " 선택: 2만 원 충전해줘도 돼?"]) assert.equal(payOf(await runAgent(w.env, q, "mock")), undefined, q);
    assert.deepEqual(await w.wallet(), before);
    assert.equal(payOf(await runAgent(w.env, "2만 원 충전해도 될까?. 선택: 20,000원 충전", "mock"))?.decision, "APPROVED"); // 앱 버튼 형식은 그대로
  } finally { await w.close(); }
});

test("7차 M1: 모델 경로(noBills)에서는 납부 견적을 은행에 보내지 않는다", async () => {
  const w = await world();
  try {
    const mid = await w.issue({ merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, 50_000, 100_000, 40_000);
    const run = new AgentRun(w.env); run.noBills = true;
    const { mandates } = await run.context();
    const q = await run.getQuote("gov-mock", { billId: "bill-cert-1" }) as any;
    assert.equal((await run.requestPayment(mid, q.cartId, mandates) as any).decision, "NOT_REQUESTED");
    assert.equal((await w.user("GET", "/payments")).body.payments.length, 0);
  } finally { await w.close(); }
});

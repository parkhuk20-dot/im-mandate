// safety-reviewer 재검토(2026-09-18, 커밋 eb3b65d의 수정분). 보고서: docs/reviews/safety-2026-09-18-recheck.md
// 수정이 새 구멍을 만들었는지 본다: creditOk 경계값, authorizedBy 재사용, 철회 순서 변경의 부작용, 분쟁 검증기(ledger/src/verify.ts).
// 일반 테스트 = 막힘 확인. { todo } = 현재 실패(스위트는 깨지 않는다).
import test from "node:test";
import assert from "node:assert/strict";
import { startApp } from "../helper.ts";
import { SESSIONS } from "../../src/gateway.ts";
import { creditOk } from "../../src/policy.ts";
import type { AnchorAdapter, FileAnchorAdapter } from "../../../ledger/src/anchor.ts";
import { hashCanonical } from "../../../ledger/src/canon.ts";
import { keyIdOf, newKey, signHash, spkiOf } from "../../../ledger/src/sig.ts";
import type { IntentMandateCore } from "../../../ledger/src/types.ts";
import { verifyEvidence, type Evidence } from "../../../ledger/src/verify.ts";
import { fileReader } from "../../../ledger/scripts/verify-evidence.ts";
import { join } from "node:path";

type T = Awaited<ReturnType<typeof startApp>>;
const withApp = (fn: (t: T) => Promise<void>, over?: Parameters<typeof startApp>[0]) => async () => { const t = await startApp(over); try { await fn(t); } finally { await t.close(); } };
const START = { walletKrw: 18_000, accountKrw: 500_000 };
const TOPUP: Partial<IntentMandateCore> = { scope: { merchantIds: ["topup-mock"], categories: [], actions: ["topup"] }, limits: { perTransactionKrw: 30_000, monthlyKrw: 90_000 }, stepUp: { overKrw: 30_000, firstTimeMerchant: true, activeHours: { from: "07:00", to: "23:00" } } };
const deviceAddHash = (principalId: string, publicKeySpki: string) => hashCanonical({ type: "im-mandate/device-add/v1", principalId, publicKeySpki });

// ---------- (1) creditKrw ----------
test("R1a creditKrw 경계: 할인 20% 정확히는 통과, 1원 넘으면 거절, 적립 < 결제액 거절, 적립액이 1회 한도를 넘으면 PER_TX_LIMIT", withApp(async (t) => {
  const m = await t.issue(TOPUP);
  const topup = (face: number, pay: number, creditKrw = face) => t.quote("topup-mock", { unitPriceKrw: face, discountKrw: face - pay, totalKrw: pay, creditKrw });
  const reason = async (c: ReturnType<typeof topup>) => { const r = (await t.pay(m.mandateId, c)).body; return r.reason ?? r.decision; };
  assert.equal(await reason(topup(10_000, 8_000)), "APPROVED");                    // 20% 정확히
  assert.equal(await reason(topup(10_000, 7_999)), "CART_CREDIT_INVALID");         // 20% + 1원
  assert.equal(await reason(topup(10_000, 8_000, 10_001)), "CART_CREDIT_INVALID"); // 품목 액면과 다른 적립액
  assert.equal(await reason(topup(10_000, 10_000, 9_999)), "CART_CREDIT_INVALID"); // 돈은 다 받고 덜 적립
  assert.equal(await reason(topup(30_000, 27_900)), "APPROVED");                   // S3: 적립 30,000 = 1회 한도
  assert.equal(await reason(topup(37_000, 30_000)), "PER_TX_LIMIT");               // 결제액은 한도 안이지만 적립액이 한도 밖
  assert.deepEqual(await t.wallet(), { walletKrw: 18_000 + 10_000 + 30_000, accountKrw: 500_000 - 8_000 - 27_900 });
}));

test("R1b creditOk 순수 함수: 형식이 틀린 값·topup이 아닌데 적립액이 있는 Cart는 false. 안전 정수 끝에서도 '더 주는 쪽'으로 틀리지 않는다", () => {
  for (const creditKrw of [null, 0, -1, 1.5, NaN, Infinity, "10000" as unknown as number]) assert.equal(creditOk({ action: "topup", totalKrw: 10_000, creditKrw }), false, String(creditKrw));
  assert.equal(creditOk({ action: "order", totalKrw: 10_000, creditKrw: 10_000 }), false);
  assert.equal(creditOk({ action: "pay_bill", totalKrw: 10_000, creditKrw: null }), true);
  const big = Number.MAX_SAFE_INTEGER, exact = Number((BigInt(big) * 80n + 99n) / 100n); // 통과하는 가장 작은 결제액
  assert.equal(creditOk({ action: "topup", totalKrw: exact, creditKrw: big }), true);
  assert.equal(creditOk({ action: "topup", totalKrw: exact - 2, creditKrw: big }), false); // 곱이 2^53을 넘어 1원 단위는 뭉개질 수 있다(정보). 2원이면 잡힌다. ⑥의 1회 한도가 어차피 막는다
});

// ---------- (2) 철회 순서 ----------
// 현재 실패. revokeMandate()가 DB 철회(tx 1) → 체인 → 기록 추가(tx 2)로 나뉘었다. tx 2가 실패하면(또는 그 사이에 프로세스가 죽으면) 철회는 됐는데 MANDATE_REVOKED 기록이 없다.
// 다시 철회를 눌러도 newlyRevoked=false, chainRef=null이라 기록은 영영 생기지 않는다. 안전한 방향(결제는 막힌다)이지만 "모든 실행은 기록된다"가 깨지고 분쟁 증거에 철회 시각이 빠진다.
// 고치는 방법: tx 1에서 상태 변경과 MANDATE_REVOKED(chainRef: null) 기록을 함께 쓴다(기록 실패 → 철회도 롤백 → 500 → 사용자가 다시 누른다). 체인 철회가 끝나면 chainRef를 담은 두 번째 기록을 덧붙인다.
test("R2a 철회 기록: 기록 쓰기가 한 번 실패해도, 다시 철회하면 MANDATE_REVOKED 기록이 남아야 한다", withApp(async (t) => {
  const m = await t.issue(t.GOV);
  t.db.exec("CREATE TRIGGER records_fail BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  assert.equal((await t.user("POST", `/mandates/${m.mandateId}/revoke`)).status, 500);
  t.db.exec("DROP TRIGGER records_fail");
  assert.equal((await t.pay(m.mandateId, t.quote("gov-mock", { unitPriceKrw: 1_000 }))).body.reason, "MANDATE_REVOKED"); // 결제는 막힌다(안전한 방향)
  assert.equal((await t.user("POST", `/mandates/${m.mandateId}/revoke`)).status, 200);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM records WHERE kind = 'MANDATE_REVOKED' AND mandate_id = ?").get(m.mandateId)!.n, 1, "철회 기록 없음");
}));

// 현재 실패(수정 전에도 같았다). 체인 장애 중 철회하면 "DB는 REVOKED, 체인은 ACTIVE"로 남고, 사용자가 다시 누르기 전에는 아무도 체인 철회를 재시도하지 않는다.
// 그동안은 "DB만 고쳐서는 되살릴 수 없다"가 성립하지 않는다(아래에서 DB를 ACTIVE로 되돌리면 결제가 승인된다).
// 고치는 방법: DB가 REVOKED인데 체인이 ACTIVE인 위임장을 게이트웨이가 스스로 재시도한다(시작 시·주기적·그 위임장으로 요청이 올 때). 앱은 503이면 "철회 확정 대기"를 눈에 띄게 표시한다.
test("R2b 체인 장애 중 철회: 체인이 돌아오면 게이트웨이가 스스로 체인 철회를 끝내야 DB 되돌리기로 되살릴 수 없다", async () => {
  const chain = { down: false };
  const wrapAnchor = (a: FileAnchorAdapter): AnchorAdapter => new Proxy(a, { get: (o, k) => (chain.down && typeof (o as any)[k] === "function" ? async () => { throw new Error("rpc down"); } : (o as any)[k].bind(o)) });
  await withApp(async (t) => {
    const m = await t.issue(t.GOV);
    chain.down = true;
    assert.equal((await t.user("POST", `/mandates/${m.mandateId}/revoke`)).status, 503);
    chain.down = false;
    assert.equal((await t.pay(m.mandateId, t.quote("gov-mock", { unitPriceKrw: 1_000 }))).body.reason, "MANDATE_REVOKED"); // 여기까지는 통과: DB가 막는다
    t.db.prepare("UPDATE mandates SET status = 'ACTIVE', revoked_at = NULL WHERE mandate_id = ?").run(m.mandateId); // 은행 DB만 고쳐 되살리기
    const r = (await t.pay(m.mandateId, t.quote("gov-mock", { unitPriceKrw: 32_000 }))).body;
    assert.equal(r.decision, "DENIED", `체인 상태 ${await t.file.mandateStatus(m.hash)}, 결정 ${r.decision}`);
    assert.deepEqual(await t.wallet(), START);
  }, { wrapAnchor })();
});

// ---------- (3) authorizedBy ----------
test("R3 추가 기기 키: 기존 키가 '그 키'에 서명해야만 등록된다. 다른 키용 서명·위임장 서명·단계 상승 서명·다른 사용자의 서명은 재사용되지 않는다", async () => {
  SESSIONS["other-session"] = "u_other";
  try {
    await withApp(async (t) => {
      const other = (method: string, path: string, body?: unknown) => t.call(method, path, body, { "x-session": "other-session" });
      const k2 = newKey("ES256"), k3 = newKey("ES256"), reg = (key = k3, authorizedBy?: unknown) => t.user("POST", "/devices", { alg: "ES256", publicKeySpki: spkiOf(key), ...(authorizedBy === undefined ? {} : { authorizedBy }) });
      const okSig = signHash(deviceAddHash("u_demo", spkiOf(k2)), t.deviceKey, "ES256");
      assert.equal((await reg(k2, okSig)).status, 201); // 정상 경로
      assert.equal((await reg(k2)).status, 201); // 같은 키의 재등록은 멱등(서명 없이도 새로 얻는 것이 없다)
      assert.equal((await t.user("POST", "/mandates", { mandate: t.mandateDoc({ deviceKeyId: keyIdOf(spkiOf(k2)) }, k2) })).status, 201); // 추가된 키로 위임장 발급
      const m = await t.issue(), p = (await t.pay(m.mandateId, t.quote("delivery-mock"))).body, ch = (await t.user("GET", "/step-ups")).body.stepUps[0].challengeHash as string;
      const attempts: [string, unknown][] = [
        ["서명 없음", undefined], ["k2용 서명을 k3에 재사용", okSig], ["위임장 서명", m.userSignature], ["단계 상승 서명", signHash(ch, t.deviceKey, "ES256")],
        ["새 키가 스스로 서명", signHash(deviceAddHash("u_demo", spkiOf(k3)), k3, "ES256")], ["새 키 서명 + 기존 키 ID 흉내", { ...signHash(deviceAddHash("u_demo", spkiOf(k3)), k3, "ES256"), publicKeyId: t.deviceKeyId }],
        ["다른 사용자 이름으로 만든 서명", signHash(deviceAddHash("u_other", spkiOf(k3)), t.deviceKey, "ES256")],
      ];
      for (const [name, sig] of attempts) assert.equal((await reg(k3, sig)).status, 403, name);
      assert.equal((await reg(k3, null)).status, 400);
      assert.equal((await reg(k3, { ...okSig, alg: "Ed25519" })).status, 400);
      // u_other의 첫 키는 세션으로 등록된다(모의 한계: 첫 등록은 은행 앱의 본인확인을 대신한다). 그 키로 u_demo의 기기를 추가할 수는 없다
      const ok = newKey("ES256");
      assert.equal((await other("POST", "/devices", { alg: "ES256", publicKeySpki: spkiOf(ok) })).status, 201);
      assert.equal((await reg(k3, signHash(deviceAddHash("u_demo", spkiOf(k3)), ok, "ES256"))).status, 403);
      assert.equal((await other("POST", "/devices", { alg: "ES256", publicKeySpki: spkiOf(k2), authorizedBy: signHash(deviceAddHash("u_other", spkiOf(k2)), ok, "ES256") })).status, 409); // 남의 키
      assert.equal(p.decision, "STEP_UP_REQUIRED");
      assert.deepEqual(await t.wallet(), START);
    })();
  } finally { delete SESSIONS["other-session"]; }
});

// ---------- 분쟁 검증기 ----------
// 현재 실패. 검증기는 위임장의 체인 상태를 "UNKNOWN이 아닌가"로만 보고(verify.ts:96) 판정에는 쓰지 않는다. 증거 안의 MANDATE_REVOKED 기록 순서도 보지 않는다.
// 그래서 은행이 철회를 무시하고 승인한 결제(가장 중요한 분쟁)가 "범위 안 정상 실행"으로 나온다. 돈을 움직이는 구멍은 아니고 검증기의 탐지 공백이다.
// 고치는 방법: APPROVED인데 (a) 증거에 그 결제보다 seq가 앞선 MANDATE_REVOKED 기록이 있거나 (b) 체인의 철회 시각(mandates(hash).updatedAt)이 결제 기록 시각보다 앞서면 SCOPE_VIOLATION. 체인 상태가 UNKNOWN이어도 OK를 주지 않는다.
test("R4 분쟁 검증기: 은행이 철회를 무시하고 승인한 결제는 '범위 안 정상 실행'이 아니어야 한다", async () => {
  const bank = { ignoresChain: false };
  const wrapAnchor = (file: FileAnchorAdapter): AnchorAdapter => ({
    submit: (e) => file.submit(e), get: (b) => file.get(b), registerMandate: (h) => file.registerMandate(h), revokeMandate: (h) => file.revokeMandate(h),
    mandateStatus: async (h) => (bank.ignoresChain ? "ACTIVE" : file.mandateStatus(h)), // 철회를 무시하는 은행
  });
  await withApp(async (t) => {
    const m = await t.issue(t.GOV);
    assert.equal((await t.user("POST", `/mandates/${m.mandateId}/revoke`)).status, 200);
    bank.ignoresChain = true;
    t.db.prepare("UPDATE mandates SET status = 'ACTIVE', revoked_at = NULL WHERE mandate_id = ?").run(m.mandateId);
    const p = (await t.pay(m.mandateId, t.quote("gov-mock", { unitPriceKrw: 32_000 }))).body;
    assert.equal(p.decision, "APPROVED"); // 은행이 규칙을 어겼다
    await t.user("POST", "/anchor", {});
    const ev = (await t.user("GET", `/payments/${p.paymentId}/evidence`)).body as Evidence;
    const r = await verifyEvidence(ev, fileReader(join(t.dir, "chain", "anchors.json")));
    assert.equal(r.chainMandateStatus, "REVOKED");
    assert.ok(ev.records.some((x) => x.kind === "MANDATE_REVOKED" && x.seq < ev.records.find((y) => y.kind === "PAYMENT_REQUEST")!.seq), "증거 안에 결제보다 앞선 철회 기록이 있다");
    assert.notEqual(r.verdict, "OK", `철회 뒤 승인인데 판정이 '${r.label}'`);
  }, { wrapAnchor })();
});

// 현재 실패. 검증기의 범위 재계산(verify.ts:110)은 totalKrw만 본다. 게이트웨이 정책에 새로 들어간 creditOk·max(totalKrw, creditKrw)를 다시 계산하지 않는다.
// 은행이 부풀린 충전을 승인했어도 "범위 안 정상 실행"이 된다. 고치는 방법: policy.ts의 creditOk를 가져와 같은 식으로 검사한다.
test("R5 분쟁 검증기: 적립액 검사(creditOk·1회 한도)를 다시 계산해야 한다", async () => {
  const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../../../ledger/src/verify.ts", import.meta.url), "utf8"));
  assert.ok(/creditOk|creditKrw/.test(src), "verify.ts가 creditKrw를 전혀 보지 않는다(범위: 1회 한도는 totalKrw만)");
});

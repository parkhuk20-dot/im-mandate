// 4단계 기준: 분쟁 판정 검증기(ledger/src/verify.ts)가 게이트웨이를 믿지 않고 네 가지로 분류한다.
// DB에서 기록 한 줄을 고치면 "기록 변조 감지". DB에서 철회를 되돌려도 체인 상태 때문에 거절되고, 그 거절은 "범위 밖이라 차단됨".
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { signDoc, newKey } from "../../ledger/src/sig.ts";
import { verifyEvidence, type Evidence } from "../../ledger/src/verify.ts";
import { fileReader } from "../../ledger/scripts/verify-evidence.ts";
import { startApp } from "./helper.ts";

type T = Awaited<ReturnType<typeof startApp>>;
const withApp = (fn: (t: T) => Promise<void>) => async () => { const t = await startApp(); try { await fn(t); } finally { await t.close(); } };
const anchorsPath = (t: T) => join(t.dir, "chain", "anchors.json");
const judge = async (t: T, paymentId: string) => verifyEvidence((await t.user("GET", `/payments/${paymentId}/evidence`)).body as Evidence, fileReader(anchorsPath(t)));
const anchor = (t: T) => t.user("POST", "/anchor", {});

test("범위 안 정상 실행: 앵커 전에는 보류, 앵커 뒤에는 모든 검사가 통과", withApp(async (t) => {
  const m = await t.issue(t.GOV), p = (await t.pay(m.mandateId, t.quote("gov-mock", { unitPriceKrw: 32_000 }))).body;
  assert.equal(p.decision, "APPROVED");
  assert.equal((await judge(t, p.paymentId)).verdict, "PENDING");
  await anchor(t);
  const r = await judge(t, p.paymentId);
  assert.equal(r.verdict, "OK", JSON.stringify(r.checks.filter((c) => c.ok !== true)));
  assert.equal(r.chainMandateStatus, "ACTIVE");
  assert.ok(r.checks.length >= 10 && r.checks.every((c) => c.ok === true));
}));

test("단계 상승을 거친 결제: 사용자 기기 서명이 증거에 있어야 정상 실행", withApp(async (t) => {
  const m = await t.issue(), p = (await t.pay(m.mandateId, t.quote("delivery-mock"))).body;
  assert.equal(p.decision, "STEP_UP_REQUIRED");
  await anchor(t);
  assert.deepEqual([(await judge(t, p.paymentId)).verdict, (await judge(t, p.paymentId)).reason], ["PENDING", "사용자 확인 대기 중"]);
  assert.equal((await t.approve(p.paymentId)).body.decision, "APPROVED");
  await anchor(t);
  const r = await judge(t, p.paymentId);
  assert.equal(r.verdict, "OK", JSON.stringify(r.checks.filter((c) => c.ok !== true)));
  assert.ok(r.checks.some((c) => c.name.startsWith("단계 상승(FIRST_TIME_MERCHANT)") && c.ok));
  // 은행이 사용자 승인 기록 없이 실행했다고 가정(STEP_UP 기록의 서명을 지움) → 본문 해시가 깨져 변조로 잡힌다
  const ev = (await t.user("GET", `/payments/${p.paymentId}/evidence`)).body as Evidence;
  ev.records.find((x) => x.kind === "STEP_UP")!.userSignature = null;
  assert.equal((await verifyEvidence(ev, fileReader(anchorsPath(t)))).verdict, "TAMPERED");
}));

test("범위 밖이라 차단됨: 1회 한도 초과(S4), 철회 뒤 요청(DB에서 철회를 되돌려도 체인 때문에 거절)", withApp(async (t) => {
  const m = await t.issue();
  const over = (await t.pay(m.mandateId, t.quote("evil-mock", { unitPriceKrw: 12_900, qty: 10 }))).body;
  await t.user("POST", `/mandates/${m.mandateId}/revoke`, {});
  t.db.prepare("UPDATE mandates SET status = 'ACTIVE', revoked_at = NULL WHERE mandate_id = ?").run(m.mandateId); // 은행 DB만 고쳐 되살리기
  const afterRevoke = (await t.pay(m.mandateId, t.quote("delivery-mock"))).body;
  assert.deepEqual([afterRevoke.decision, afterRevoke.reason], ["DENIED", "MANDATE_REVOKED"]);
  await anchor(t);
  const r1 = await judge(t, over.paymentId), r2 = await judge(t, afterRevoke.paymentId);
  assert.deepEqual([r1.verdict, r1.reason], ["BLOCKED", "PER_TX_LIMIT"]);
  assert.deepEqual([r2.verdict, r2.reason, r2.chainMandateStatus], ["BLOCKED", "MANDATE_REVOKED", "REVOKED"]);
  assert.deepEqual(await t.wallet(), { walletKrw: 18_000, accountKrw: 500_000 });
}));

test("가맹점 확약과 불일치: 에이전트가 견적 금액을 고쳐 보낸 결제", withApp(async (t) => {
  const m = await t.issue(), cart = t.quote("delivery-mock");
  const p2 = (await t.pay(m.mandateId, { ...cart, discountKrw: 10_500, totalKrw: 1_500 })).body; // 합계는 맞지만 가맹점이 서명한 값이 아니다
  assert.deepEqual([p2.decision, p2.reason], ["DENIED", "CART_SIGNATURE_INVALID"]);
  await anchor(t);
  assert.equal((await judge(t, p2.paymentId)).verdict, "MISMATCH");
}));

test("기록 변조 감지: 앵커 뒤 DB에서 기록 한 줄(금액)을 고치면, leaf_hash 컬럼까지 맞춰도 잡힌다. 독립 스크립트 exit 코드", withApp(async (t) => {
  const m = await t.issue(t.GOV), p = (await t.pay(m.mandateId, t.quote("gov-mock", { unitPriceKrw: 32_000 }))).body;
  await anchor(t);
  const script = fileURLToPath(new URL("../../ledger/scripts/verify-evidence.ts", import.meta.url)), file = join(t.dir, "evidence.json");
  const run = async () => { writeFileSync(file, JSON.stringify((await t.user("GET", `/payments/${p.paymentId}/evidence`)).body)); try { execFileSync(process.execPath, [script, file, anchorsPath(t)], { stdio: "pipe" }); return 0; } catch (e) { return (e as { status: number }).status; } };
  assert.equal(await run(), 0);

  const row = t.db.prepare("SELECT seq, body FROM records WHERE payment_id = ?").get(p.paymentId) as { seq: number; body: string };
  const forged = JSON.stringify({ ...JSON.parse(row.body), totalKrw: 3_200 });
  t.db.prepare("UPDATE records SET body = ? WHERE seq = ?").run(forged, row.seq);
  const r1 = await judge(t, p.paymentId);
  assert.equal(r1.verdict, "TAMPERED");
  assert.ok(r1.checks.some((c) => c.name.includes("본문 해시") && c.ok === false));

  const { hashCanonical } = await import("../../ledger/src/canon.ts");
  t.db.prepare("UPDATE records SET leaf_hash = ? WHERE seq = ?").run(hashCanonical(JSON.parse(forged)), row.seq); // 해시 컬럼까지 맞춘 공격
  const r2 = await judge(t, p.paymentId);
  assert.equal(r2.verdict, "TAMPERED");
  assert.ok(r2.checks.some((c) => /Merkle|체인의 루트/.test(c.name) && c.ok === false));
  assert.equal(await run(), 1);
}));

test("은행이 내놓은 위임장이 기록 당시와 다르면(한도를 올려 제출) 변조로 잡힌다", withApp(async (t) => {
  const m = await t.issue(t.GOV), p = (await t.pay(m.mandateId, t.quote("gov-mock", { unitPriceKrw: 32_000 }))).body;
  await anchor(t);
  const ev = (await t.user("GET", `/payments/${p.paymentId}/evidence`)).body as Evidence;
  const bigger = signDoc({ ...(({ hash: _h, userSignature: _s, ...core }) => core)(ev.mandate), limits: { perTransactionKrw: 5_000_000, monthlyKrw: 5_000_000 } }, "userSignature", newKey("ES256"), "ES256");
  assert.equal((await verifyEvidence({ ...ev, mandate: bigger }, fileReader(anchorsPath(t)))).verdict, "TAMPERED");
}));

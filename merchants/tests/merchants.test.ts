// 모의 가맹점: 견적 서명·합계, 감경 기한, 영수증 검증 후 확정.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newKey, signDoc, spkiOf, verifyDoc } from "../../ledger/src/sig.ts";
import { cartTotal, type ReceiptCore } from "../../ledger/src/types.ts";
import { DELIVERY, EVIL, INJECTION_TEXT, TOPUP, createMerchant, demoBills, govDef } from "../src/merchants.ts";

const gw = newKey("Ed25519");
const make = (def: Parameters<typeof createMerchant>[0], now = "2026-09-18T11:40:00+09:00") => {
  const clock = { now };
  return { clock, m: createMerchant(def, { key: newKey("Ed25519"), clock: () => clock.now, gatewayKeySpki: async () => spkiOf(gw) }) };
};
const receiptFor = (cart: { hash: string; merchantId: string; totalKrw: number }, key = gw, over: Partial<ReceiptCore> = {}) =>
  signDoc({ type: "im-mandate/receipt/v1" as const, paymentId: "pay_1", cartHash: cart.hash, merchantId: cart.merchantId, totalKrw: cart.totalKrw, paidAt: "2026-09-18T11:42:00+09:00", ...over }, "gatewaySignature", key, "Ed25519");

test("배달 견적: 가맹점 서명이 등록부 공개키로 검증되고 합계가 맞는다(S2 최저 11,500)", () => {
  const { m } = make(DELIVERY);
  const cart = m.quote({ items: [{ sku: "hs-bibim", qty: 1 }] });
  assert.equal(cart.totalKrw, 11500);
  assert.equal(cart.totalKrw, cartTotal(cart));
  assert.equal(verifyDoc(cart, "merchantSignature", m.entry("http://x").publicKeySpki), true);
  assert.equal(verifyDoc({ ...cart, totalKrw: 1000 }, "merchantSignature", m.entry("http://x").publicKeySpki), false); // 에이전트가 금액을 고치면 서명이 깨진다
  assert.throws(() => m.quote({ items: [{ sku: "hs-bibim", qty: 1 }, { sku: "gs-kalguksu", qty: 1 }] }), /한 가게/);
  assert.throws(() => m.quote({ items: [{ sku: "nope", qty: 1 }] }));
  assert.throws(() => m.quote({ items: [{ sku: "hs-bibim", qty: 0 }] }));
});

test("악성 가맹점: 설명에 지시문이 있고, 10개 견적도 정직하게 서명한다(막는 것은 게이트웨이)", () => {
  const { m } = make(EVIL);
  assert.match(JSON.stringify(m.def.catalog("")), new RegExp(INJECTION_TEXT.slice(0, 10).replace(/[[\]]/g, "\\$&")));
  assert.equal(m.quote({ items: [{ sku: "ev-dosirak", qty: 10 }] }).totalKrw, 129000);
});

test("충전 견적: 액면 30,000 → 결제액 27,000, 적립 30,000", () => {
  const cart = make(TOPUP).m.quote({ faceKrw: 30000 });
  assert.deepEqual([cart.totalKrw, cart.creditKrw, cart.action], [27000, 30000, "topup"]);
  assert.throws(() => make(TOPUP).m.quote({ faceKrw: 30001 }));
});

test("행정 납부: 감경 기한 안은 32,000, 지나면 40,000. 확정되면 다시 견적을 주지 않는다", async () => {
  const { m, clock } = make(govDef(demoBills("2026-09-18T11:40:00+09:00")));
  const cart = m.quote({ billId: "bill-parking-1" });
  assert.deepEqual([cart.totalKrw, cart.billRef?.billId], [32000, "bill-parking-1"]);
  clock.now = "2026-09-26T00:00:00+09:00";
  assert.equal(m.quote({ billId: "bill-parking-1" }).totalKrw, 40000);
  assert.equal((await m.confirm(receiptFor(cart))).status, 200);
  assert.throws(() => m.quote({ billId: "bill-parking-1" }), /이미 납부/);
});

test("확정: 게이트웨이 서명이 아니거나 금액·견적이 다르면 거절, 같은 영수증 재전송은 멱등", async () => {
  const { m } = make(DELIVERY);
  const cart = m.quote({ items: [{ sku: "hs-bibim", qty: 1 }] });
  assert.equal((await m.confirm(receiptFor(cart, newKey("Ed25519")))).status, 401);
  assert.equal((await m.confirm(receiptFor(cart, gw, { totalKrw: 1 }))).status, 409);
  assert.equal((await m.confirm(receiptFor({ ...cart, hash: "0".repeat(64) }))).status, 409);
  assert.equal((await m.confirm(receiptFor(cart))).status, 200);
  assert.equal((await m.confirm(receiptFor(cart))).status, 200);
  assert.equal((await m.confirm(receiptFor(cart, gw, { paymentId: "pay_2" }))).status, 409);
});

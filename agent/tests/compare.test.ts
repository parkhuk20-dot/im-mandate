// 추천 규칙: 최근 주문한 메뉴는 순위를 낮추고, 추천 3개는 서로 다른 가게·종류로. 같은 입력이면 같은 결과.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DELIVERY } from "../../merchants/src/merchants.ts";
import { orderPlan } from "../src/compare.ts";

const m = [{ merchantId: "delivery-mock", catalog: DELIVERY.catalog("2026-09-18T11:40:00+09:00") }];
const names = (q: string, recent: string[] = []) => orderPlan(q, m, 20_000, recent).top.map((o) => `${o.store.name} ${o.menu.name}`);

test("추천: 서로 다른 가게·종류 3개, 최근 주문한 메뉴(같은 이름 포함)는 뒤로, 결과는 결정적", () => {
  const first = orderPlan("점심 시켜줘", m, 20_000).top;
  assert.equal(new Set(first.map((o) => o.store.name)).size, first.length);
  assert.equal(new Set(first.map((o) => o.store.cuisine)).size, first.length);
  assert.equal(names("점심 시켜줘")[0], "모의 한식당 비빔밥");
  assert.notEqual(names("점심 시켜줘", ["hs-bibim"])[0], "모의 한식당 비빔밥"); // 방금 먹은 메뉴는 1순위에서 내려간다
  assert.deepEqual(names("점심 시켜줘", ["hs-bibim"]), names("점심 시켜줘", ["hs-bibim"]));
  assert.equal(names("중국집 음식 먹고 싶어", ["jh-jjajang"])[0], "모의 중화반점 짬뽕"); // 같은 종류 안에서도 방금 먹은 것은 뒤로
});

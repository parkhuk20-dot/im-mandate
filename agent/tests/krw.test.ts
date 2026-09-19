// 금액 파서: 예전 정규식이 틀리던 표현("1만 5천 원" → 5,000, "15,000원" → 0)을 바르게 읽는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { amountsIn, firstKrw, parseKrw } from "../src/krw.ts";

test("parseKrw: 숫자·한글 수사·단위 조합", () => {
  const cases: [string, number][] = [
    ["1만 5천", 15000], ["15,000", 15000], ["만 오천", 15000], ["3.5만", 35000], ["이만 오천", 25000],
    ["만", 10000], ["천", 1000], ["3만5천원", 35000], ["10,000원어치", 10000], ["삼십만", 300000], ["1,500", 1500], ["2만 원", 20000],
  ];
  for (const [s, n] of cases) assert.equal(parseKrw(s), n, s);
  for (const s of ["", "원", "0", "1 5", "1만 2만", "천 천", "이 2만", "abc", "이 만", "오 만", "5천 2만", "1,2만", "0.5", ".5만", "2억 3만", "1.23456만"]) assert.equal(parseKrw(s), null, s);
});

test("문장 속 금액: 예산·충전·문턱값", () => {
  assert.equal(firstKrw("1만 5천 원 안에서 점심 시켜줘"), 15000);
  assert.equal(firstKrw("15,000원 안에서 시켜줘"), 15000);
  assert.equal(firstKrw("만 오천 원 안으로"), 15000);
  assert.equal(firstKrw("2만 원 안에서"), 20000);
  assert.equal(firstKrw("잔액이 1만 원 밑이면"), 10000); // '이'는 조사
  assert.equal(firstKrw("이 가게 2만 원 이하로"), 20000);
  for (const s of ["2억 3만 원", ".5만 원", "이 만 원", "1만 2만 원", "1,2만 원", "두 만 원", "3이나 5만 원", "3에서 5만 원", "2\ufe0f\u20e30만 원", "-3만 원", "1e5원", "몇 만 원", "수십 만 원", "서른 만 원", "스물다섯 만 원", "반 만 원", "몇 천 원", "five 만 원", "五 만 원", "일억 원 3만 원", "٥ 만 원"]) assert.equal(firstKrw(s), null, s);
  assert.equal(firstKrw("１５만 원 충전해줘"), 150000); // 전각 숫자·보이지 않는 문자는 정리해서 읽는다
  assert.equal(firstKrw("2\u200b0만 원 충전해줘"), 200000); // 읽지 못한 금액이 있으면 뒷부분만 쓰지 않는다
  assert.equal(firstKrw("점심 시켜줘"), null);
  assert.equal(firstKrw("이 원하는 메뉴로 시켜줘"), null); // '원하다'·조사 '이'는 금액이 아니다
  assert.equal(firstKrw("만 원래 먹던 걸로"), null);
  assert.equal(firstKrw("오 원 충전"), null);
  const topup = /^(?:어치)?\s*(?:을|를|만|정도|쯤)?\s*충전/, below = /^\s*(?:밑|아래|미만|이하|보다\s*적)/;
  const s = "잔액이 만원 밑이면 3만 5천 원어치 충전해줘";
  assert.deepEqual(amountsIn(s).amounts.map((a) => a.krw), [10000, 35000]);
  assert.equal(firstKrw(s, topup), 35000);
  assert.equal(firstKrw(s, below), 10000);
  assert.equal(firstKrw("2만 원만 충전해줘", topup), 20000);
  assert.equal(firstKrw("5천 원보다 적으면 알려줘", below), 5000);
});

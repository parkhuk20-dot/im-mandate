// 조건 구조화: 말뜻(우선순위·음식 종류)은 모델이 채우고, 금액·날짜는 규칙과 교차검증만 한다(다르면 묻는다).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeConditions, parseDeadline, ruleConditions, sanitizeModel } from "../src/conditions.ts";

const NOW = "2026-09-20T10:00:00+09:00"; // 일요일
const merge = (req: string, raw: unknown, kind: "order" | "topup" | "bill" = /충전/.test(req) ? "topup" : "order") => mergeConditions(ruleConditions(req, NOW), sanitizeModel(raw, req), kind);

test("기한: 규칙이 읽는 말만, 주는 일요일에 끝난다", () => {
  const cases: [string, string | null][] = [
    ["오늘까지", "2026-09-20"], ["내일까지 내줘", "2026-09-21"], ["이번 주까지", "2026-09-20"], ["다음 주까지", "2026-09-27"],
    ["이번 달 안에", "2026-09-30"], ["25일까지", "2026-09-25"], ["5일까지", "2026-10-05"], ["10월 3일까지", "2026-10-03"], ["1월 2일까지", "2027-01-02"],
    ["다음 주에", null], ["곧", null], ["2월 30일까지", null], ["31일까지", null],
  ];
  for (const [s, d] of cases) assert.equal(parseDeadline(s, NOW), d, s);
});

test("말뜻: 규칙이 못 읽은 것만 모델이 채운다. 목록 밖 값은 버린다", () => {
  assert.deepEqual([merge("가성비 좋은 점심 추천해줘", { priority: "cheap" }).priority, merge("가성비 좋은 점심 추천해줘", {}).priority], ["cheap", null]);
  assert.equal(merge("느끼한 거 먹고 싶어", { cuisine: "양식" }).cuisine, "양식");
  assert.equal(merge("빨리 오는 걸로 시켜줘", { priority: "cheap" }).priority, "fast"); // 규칙이 찾은 것이 먼저
  assert.equal(merge("짜장면 먹고 싶어", { cuisine: "양식" }).cuisine, "중식");
  assert.equal(merge("점심 추천", { priority: "free", cuisine: "우주식" }).priority, null);
});

test("금액: 모델과 규칙이 같으면 그대로, 다르거나 규칙이 못 읽었으면 묻는다. 요청에 없는 조각은 버린다", () => {
  const ok = merge("1만 5천 원 안에서 점심 시켜줘", { budget: { text: "1만 5천 원", krw: 15000 } });
  assert.deepEqual([ok.budgetKrw, ok.question], [15000, null]);
  const off = merge("1만 5천 원 충전해줘", { topupAmount: { text: "1만 5천 원", krw: 50000 } });
  assert.deepEqual([off.topupKrw, /금액을 확실히 읽지 못했어요/.test(off.question ?? "")], [15000, true]);
  const unreadable = merge("몇 만 원 충전해줘", { topupAmount: { text: "만 원", krw: 10000 } }); // 규칙이 일부러 안 읽은 것을 모델이 채우지 못한다
  assert.deepEqual([unreadable.topupKrw, unreadable.question !== null], [null, true]);
  const invented = merge("점심 시켜줘", { budget: { text: "3만 원", krw: 30000 } }); // 요청에 없는 금액
  assert.deepEqual([invented.budgetKrw, invented.question], [null, null]);
  assert.equal(merge("2만 원 충전해줘", { topupAmount: { text: "2만 원", krw: 2e20 } }).question, null); // 형식이 틀리면 버린다
  assert.equal(merge("잔액 1만 원 밑이면 3만 원 충전해줘", { budget: { text: "3만 원", krw: 30000 } }).question, null); // 충전에서는 예산을 대조하지 않는다
});

test("기한: 모델 날짜가 규칙과 다르면 묻고, 규칙이 못 읽는 기한은 쓰지 않는다", () => {
  assert.equal(merge("다음 주까지 낼 거 알려줘", { deadline: { text: "다음 주까지", date: "2026-09-27" } }, "bill").question, null);
  assert.match(merge("다음 주까지 낼 거 알려줘", { deadline: { text: "다음 주까지", date: "2026-09-26" } }, "bill").question ?? "", /언제까지인지/);
  const vague = merge("곧 낼 거 알려줘", { deadline: { text: "곧", date: "2026-09-22" } });
  assert.deepEqual([vague.deadline, vague.question], [null, null]);
});

test("충전 기준: '예정 결제에 맞춰'·'최소 N원 남게'는 규칙이, '나갈 돈 모자라지 않게' 같은 말뜻은 모델이(예정 결제 충당만) 채운다", () => {
  assert.deepEqual([ruleConditions("이번 주 예정 결제에 맞춰 충전해줘", NOW).topupRule, ruleConditions("부족한 만큼 충전해줘", NOW).topupRule], ["cover_upcoming", "cover_upcoming"]);
  const keep = ruleConditions("잔액이 최소 1만 원 남게 충전해줘", NOW);
  assert.deepEqual([keep.topupRule, keep.minBalanceKrw], ["keep_min", 10000]);
  assert.equal(ruleConditions("알아서 충전해줘", NOW).topupRule, null);
  assert.equal(ruleConditions("3만 원 남았는데 알아서 충전해줘", NOW).topupRule, null); // 지금 잔액 설명은 목표가 아니다
  assert.equal(ruleConditions("만 원 이상 유지되게 충전해줘", NOW).minBalanceKrw, 10000);
  assert.equal(merge("다음 주에 돈 모자라지 않게 충전해줘", { topupRule: "cover_upcoming" }).topupRule, "cover_upcoming");
  assert.equal(merge("알아서 충전해줘", { topupRule: "keep_min" }).topupRule, null); // 최소 잔액은 금액이 필요해 모델 말만으로는 안 된다
});

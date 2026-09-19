// 심사용 모델 중계의 판정 규칙(접속 코드·만료·모델 고정·토큰 상한·본문 크기).
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeGate, MAX_BODY_BYTES, MAX_OUTPUT_TOKENS } from "../llm.ts";

const env = { code: "JUDGE-CODE", until: "2026-12-31", model: "claude-sonnet-4", hasKey: true };
const body = (o: Record<string, unknown> = {}) => JSON.stringify({ model: "claude-opus-4", max_tokens: 99999, messages: [{ role: "user", content: "hi" }], ...o });
const at = (d: string) => new Date(`${d}T00:00:00Z`);

test("중계: 코드가 맞고 기간 안이면 모델을 고정하고 출력 길이를 묶는다", () => {
  const g = judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body(), env, at("2026-10-01"));
  assert.equal(g.ok, true);
  if (!g.ok) return;
  assert.equal(g.body.model, "claude-sonnet-4"); // 다른 모델을 요청해도 고정
  assert.equal(g.body.max_tokens, MAX_OUTPUT_TOKENS);
  assert.deepEqual(g.body.messages, [{ role: "user", content: "hi" }]);
  assert.equal(g.day, "2026-10-01");
});

test("중계: 코드·기간·경로·본문 검사", () => {
  const cases: [string, ReturnType<typeof judgeGate>, number][] = [
    ["코드 없음", judgeGate("/llm/v1/messages", "POST", undefined, body(), env), 401],
    ["코드 틀림", judgeGate("/llm/v1/messages", "POST", "다른코드", body(), env), 401],
    ["만료", judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body(), env, at("2027-01-01")), 403],
    ["다른 경로", judgeGate("/llm/v1/models", "POST", "JUDGE-CODE", body(), env), 404],
    ["GET", judgeGate("/llm/v1/messages", "GET", "JUDGE-CODE", body(), env), 404],
    ["스트리밍", judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body({ stream: true }), env), 400],
    ["messages 없음", judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", JSON.stringify({}), env), 400],
    ["JSON 아님", judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", "{", env), 400],
    ["너무 큼", judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body({ pad: "x".repeat(MAX_BODY_BYTES) }), env), 413],
    ["서버에 키 없음", judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body(), { ...env, hasKey: false }), 503],
    ["중계 꺼짐", judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body(), { ...env, code: undefined }), 503],
  ];
  for (const [name, g, status] of cases) {
    assert.equal(g.ok, false, name);
    if (!g.ok) assert.equal(g.status, status, name);
  }
});

test("중계: 한도 기본값과 max_tokens 통과값", () => {
  const g = judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body({ max_tokens: 100 }), { ...env, until: undefined }, at("2026-10-01"));
  assert.equal(g.ok, true);
  if (!g.ok) return;
  assert.equal(g.body.max_tokens, 100); // 상한보다 작으면 그대로
  assert.deepEqual([g.perDay, g.perMinute], [300, 20]);
});

test("중계: 서버 도구(web_search 등)는 걸러내고 에이전트 도구만 넘긴다", () => {
  const tools = [{ type: "web_search_20250305", name: "web_search" }, { name: "get_quote", input_schema: { type: "object" } }];
  const g = judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body({ tools }), env, at("2026-10-01"));
  assert.equal(g.ok, true);
  if (!g.ok) return;
  assert.deepEqual(g.body.tools, [{ name: "get_quote", input_schema: { type: "object" } }]);
});

test("중계: 만료일을 설정하지 않아도 기본 만료가 있다", () => {
  const g = judgeGate("/llm/v1/messages", "POST", "JUDGE-CODE", body(), { ...env, until: undefined }, at("2030-01-01"));
  assert.equal(g.ok, false);
  if (!g.ok) assert.equal(g.status, 403);
});

// 심사용 모델 중계(B안). 심사위원이 내려받은 코드가 이 주소를 ANTHROPIC_BASE_URL로 쓰면, 진짜 API 키 없이 Claude를 쓸 수 있다.
// 키는 배포 서버의 환경변수에만 있고 제출물에는 "심사용 접속 코드"만 들어간다. 코드가 퍼져도 아래 제한으로 피해가 묶인다.
//   접속 코드 확인 · 모델 고정 · max_tokens 상한 · 본문 크기 상한 · 분·일 호출 횟수 제한(Redis) · 만료일
// 여기(llm.ts)는 순수 판정만 하고, 실제 호출·카운터는 api/index.ts가 한다.
export type JudgeEnv = {
  code?: string;          // JUDGE_CODE: 제출물에 적는 접속 코드
  until?: string;         // JUDGE_UNTIL: YYYY-MM-DD(이 날까지, KST). 없으면 아래 기본 만료일
  perDay?: number;        // JUDGE_DAILY(기본 300)
  perMinute?: number;     // JUDGE_PER_MIN(기본 20)
  model?: string;         // ANTHROPIC_MODEL(기본 claude-sonnet-4)
  hasKey: boolean;        // ANTHROPIC_API_KEY가 있는가
};
export type Gate =
  | { ok: false; status: number; error: string }
  | { ok: true; body: Record<string, unknown>; day: string; perDay: number; perMinute: number };

export const MAX_BODY_BYTES = 32 * 1024; // 호출당 입력 토큰 상한 구실(안전 검토 9차 M2)
export const MAX_OUTPUT_TOKENS = 4000;
export const DEFAULT_UNTIL = "2026-12-31"; // JUDGE_UNTIL이 없어도 만료는 있다(안전 검토 9차 L3)
const kstDay = (now: Date) => new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

/** 접속 코드·만료·본문을 확인하고, 실제로 보낼 본문(모델 고정·토큰 상한)을 돌려준다. */
export function judgeGate(path: string, method: string, apiKey: string | undefined, raw: string, env: JudgeEnv, now = new Date()): Gate {
  if (method !== "POST" || !/^\/llm\/v1\/messages\/?$/.test(path)) return { ok: false, status: 404, error: "중계는 POST /api/llm/v1/messages만 받는다" };
  if (!env.hasKey || !env.code) return { ok: false, status: 503, error: "이 배포본에는 심사용 모델 중계가 켜져 있지 않다. 키 없이 모의 모드로 돌거나 각자 키를 쓴다" };
  if (!apiKey || apiKey !== env.code) return { ok: false, status: 401, error: "심사용 접속 코드가 맞지 않다. 제출물의 .env를 확인한다" };
  const until = env.until || DEFAULT_UNTIL;
  if (kstDay(now) > until) return { ok: false, status: 403, error: `심사용 중계는 ${until}까지만 쓴다. 각자 API 키를 넣거나 키 없이 모의 모드로 돈다` };
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return { ok: false, status: 413, error: "요청이 너무 크다" };
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw) as Record<string, unknown>; } catch { return { ok: false, status: 400, error: "JSON이 아니다" }; }
  if (!Array.isArray(b.messages)) return { ok: false, status: 400, error: "messages 필요" };
  if (b.stream) return { ok: false, status: 400, error: "중계는 스트리밍을 지원하지 않는다" };
  const max = Number(b.max_tokens);
  // 서버 도구(web_search 등 type이 붙은 도구)는 막는다. 내부 턴마다 입력이 다시 과금돼 출력 상한이 비용 상한 구실을 못 한다(안전 검토 9차 H1).
  // 이 프로젝트의 에이전트 도구는 모두 type 없는 클라이언트 도구다.
  const tools = Array.isArray(b.tools) ? b.tools.filter((t) => !(t && typeof t === "object" && "type" in (t as object))) : undefined;
  return {
    ok: true,
    // 모델은 고정하고 출력 길이를 묶는다(비용 상한). 나머지 필드는 그대로 보낸다.
    body: { ...b, ...(tools ? { tools } : {}), model: env.model ?? "claude-sonnet-4", max_tokens: Number.isFinite(max) && max > 0 ? Math.min(max, MAX_OUTPUT_TOKENS) : MAX_OUTPUT_TOKENS },
    day: kstDay(now),
    perDay: env.perDay ?? 300,
    perMinute: env.perMinute ?? 20,
  };
}

export const judgeEnvOf = (e: NodeJS.ProcessEnv): JudgeEnv => ({
  code: e.JUDGE_CODE, until: e.JUDGE_UNTIL, model: e.ANTHROPIC_MODEL,
  perDay: e.JUDGE_DAILY ? Number(e.JUDGE_DAILY) : undefined,
  perMinute: e.JUDGE_PER_MIN ? Number(e.JUDGE_PER_MIN) : undefined,
  hasKey: !!e.ANTHROPIC_API_KEY,
});

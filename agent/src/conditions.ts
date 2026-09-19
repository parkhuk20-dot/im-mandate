// 자연어 조건 구조화(docs/AI-역할-고도화.md ①). 규칙이 정본이고, 모델(Claude 모드)은
//  - 규칙이 못 읽은 말뜻(우선순위·음식 종류: "가성비", "느끼한 거")을 채우고
//  - 금액·날짜는 규칙과 교차검증만 한다. 값이 다르면 결제하지 않고 다시 묻는다. 모델이 금액·날짜를 정하는 일은 없다.
import type Anthropic from "@anthropic-ai/sdk";
import { CUISINES } from "./compare.ts";
import { firstKrw, norm } from "./krw.ts";

export type Priority = "cheap" | "fast";
export type TopupRule = "cover_upcoming" | "keep_min";
export type Conditions = {
  priority: Priority | null; cuisine: string | null;
  budgetKrw: number | null; topupKrw: number | null; thresholdKrw: number | null;
  topupRule: TopupRule | null; minBalanceKrw: number | null; // 금액 없이 충전할 때의 기준("예정 결제에 맞춰" / "최소 N원 남게")
  deadline: string | null;  // YYYY-MM-DD(KST). 규칙이 읽은 것만
  question: string | null;  // 규칙과 모델이 다르게 읽었을 때 사용자에게 물을 말
  source: "rule" | "rule+model" | "rule(model failed)";
};

// 충전 금액은 "N원(어치) 충전", 문턱값은 "N원 밑·이하·보다 적으면"
export const saidWon = (s: string) => firstKrw(s, /^(?:어치)?\s*(?:을|를|만|정도|쯤)?\s*충전/);
export const thresholdWon = (s: string) => firstKrw(s, /^\s*(?:밑|아래|미만|이하|보다\s*적)/);
// "최소 1만 원 남게", "2만 원은 남도록", "만 원 이상 유지되게". "3만 원 남았는데"(지금 잔액 설명)는 목표가 아니다
export const minBalanceWon = (s: string) => firstKrw(s, /^\s*(?:은|는|이|가|정도|쯤)?\s*(?:남(?:게|도록|기|겨)|이상\s*(?:남(?:게|도록|기|겨)|유지|되게|되도록))/);
const COVER = /예정\s*(?:된\s*)?결제|나갈\s*(?:돈|것|거)|부족한\s*만큼|모자란\s*만큼/;

const kstDate = (iso: string, addDays = 0) => new Date(Date.parse(iso) + 9 * 3600e3 + addDays * 86400e3).toISOString().slice(0, 10);
/** "오늘·내일·모레·이번 주·다음 주·이번 달·N일·M월 N일" + "까지·안에·내로"만 읽는다. 주는 일요일에 끝난다. 그 밖은 null. */
export function parseDeadline(request: string, now: string): string | null {
  const m = norm(request).match(/(오늘|내일|모레|이번\s*주|다음\s*주|이번\s*달|(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\s*일)\s*(?:까지|안에|안으로|내로|이내)/);
  if (!m) return null;
  const today = kstDate(now), dow = new Date(today + "T00:00:00Z").getUTCDay(), toSun = (7 - dow) % 7;
  const [y, mo] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const ymd = (yy: number, mm: number, dd: number) => { const d = new Date(Date.UTC(yy, mm - 1, dd)); return d.getUTCMonth() === mm - 1 ? d.toISOString().slice(0, 10) : null; };
  const w = m[1]!.replace(/\s/g, "");
  if (w === "오늘") return today;
  if (w === "내일") return kstDate(now, 1);
  if (w === "모레") return kstDate(now, 2);
  if (w === "이번주") return kstDate(now, toSun);
  if (w === "다음주") return kstDate(now, toSun + 7);
  if (w === "이번달") return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); // 이번 달 마지막 날
  if (m[2]) { const d = ymd(y, Number(m[2]), Number(m[3])); return d && d < today ? ymd(y + 1, Number(m[2]), Number(m[3])) : d; }
  const d = ymd(y, mo, Number(m[4]));
  if (!d) return null; // 이번 달에 없는 날("9월 31일")은 다음 달로 넘기지 않는다
  return d >= today ? d : ymd(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, Number(m[4]));
}

export function ruleConditions(request: string, now: string): Conditions {
  const fast = /빨리|급해|빠른|서둘/.test(request), cheap = /싸게|저렴|아껴/.test(request);
  return {
    priority: fast ? "fast" : cheap ? "cheap" : null, cuisine: CUISINES.find((c) => c.re.test(request))?.key ?? null,
    budgetKrw: firstKrw(request), topupKrw: saidWon(request), thresholdKrw: thresholdWon(request),
    topupRule: minBalanceWon(request) !== null ? "keep_min" : COVER.test(request) ? "cover_upcoming" : null, minBalanceKrw: minBalanceWon(request),
    deadline: parseDeadline(request, now), question: null, source: "rule",
  };
}

type Span = { text: string; krw: number };
export type ModelConditions = { topupRule?: TopupRule; priority?: Priority; cuisine?: string; budget?: Span; topupAmount?: Span; threshold?: Span; deadline?: { text: string; date: string } };

/** 모델 출력은 믿지 않는다: 형식이 맞고, 원문 조각이 실제 요청에 있는 것만 남긴다. */
export function sanitizeModel(raw: unknown, request: string): ModelConditions {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>, req = norm(request).replace(/\s+/g, "");
  const inReq = (t: unknown) => typeof t === "string" && t.trim().length > 0 && t.length <= 40 && req.includes(norm(t).replace(/\s+/g, ""));
  const span = (v: any): Span | undefined => (v && inReq(v.text) && Number.isSafeInteger(v.krw) && v.krw > 0 ? { text: String(v.text), krw: v.krw } : undefined);
  const out: ModelConditions = {};
  if (o.priority === "cheap" || o.priority === "fast") out.priority = o.priority;
  if (CUISINES.some((c) => c.key === o.cuisine)) out.cuisine = o.cuisine;
  if (o.topupRule === "cover_upcoming") out.topupRule = o.topupRule; // "최소 N원"은 금액이 필요해 규칙만 읽는다
  for (const [k, v] of [["budget", span(o.budget)], ["topupAmount", span(o.topupAmount)], ["threshold", span(o.threshold)]] as const) if (v) out[k] = v;
  if (o.deadline && inReq(o.deadline.text) && /^\d{4}-\d{2}-\d{2}$/.test(String(o.deadline.date))) out.deadline = { text: String(o.deadline.text), date: String(o.deadline.date) };
  return out;
}

/** 규칙 + 모델. 말뜻은 규칙에 없을 때만 모델 것을, 금액·날짜는 규칙 값을 쓰되 모델과 다르면 묻는다. */
// kind: 요청의 일. 예산은 주문에서만, 충전 금액·문턱값은 충전에서만 대조한다("잔액 1만 원 밑이면 3만 원 충전"의 첫 금액을 예산으로 보지 않게)
export function mergeConditions(rules: Conditions, m: ModelConditions, kind: "order" | "topup" | "bill" = "order"): Conditions {
  const out: Conditions = { ...rules, source: "rule+model", priority: rules.priority ?? m.priority ?? null, cuisine: rules.cuisine ?? m.cuisine ?? null, topupRule: rules.topupRule ?? m.topupRule ?? null };
  const pairs: [Span | undefined, number | null][] = kind === "order" ? [[m.budget, rules.budgetKrw]] : kind === "topup" ? [[m.topupAmount, rules.topupKrw], [m.threshold, rules.thresholdKrw]] : [];
  const off = pairs.find(([s, r]) => s && s.krw !== r)?.[0];
  if (off) out.question = `금액을 확실히 읽지 못했어요("${off.text}"). 숫자로 다시 말씀해 주세요. 예: 15,000원`;
  else if (m.deadline && rules.deadline && m.deadline.date !== rules.deadline) out.question = `언제까지인지 확실히 읽지 못했어요("${m.deadline.text}"). 날짜로 다시 말씀해 주세요. 예: 9월 27일까지`;
  return out;
}

const SCHEMA = {
  type: "object",
  properties: {
    priority: { type: "string", enum: ["cheap", "fast"], description: "싸게·가성비면 cheap, 빨리·급함이면 fast. 말하지 않았으면 생략" },
    cuisine: { type: "string", enum: CUISINES.map((c) => c.key), description: "원하는 음식 종류. 말하지 않았으면 생략" },
    topupRule: { type: "string", enum: ["cover_upcoming"], description: "금액 없이 충전하면서 '다음 주 나갈 돈 모자라지 않게'처럼 예정 결제에 맞추라고 했으면 cover_upcoming. 아니면 생략" },
    budget: { type: "object", properties: { text: { type: "string" }, krw: { type: "integer" } }, required: ["text", "krw"], description: "주문 예산. text는 요청에서 그대로 복사" },
    topupAmount: { type: "object", properties: { text: { type: "string" }, krw: { type: "integer" } }, required: ["text", "krw"], description: "충전하라는 금액. text는 그대로 복사" },
    threshold: { type: "object", properties: { text: { type: "string" }, krw: { type: "integer" } }, required: ["text", "krw"], description: "'잔액 N원 밑이면'의 N. text는 그대로 복사" },
    deadline: { type: "object", properties: { text: { type: "string" }, date: { type: "string" } }, required: ["text", "date"], description: "'다음 주까지' 같은 기한. date는 YYYY-MM-DD" },
  },
} as const;

/** 모델로 조건을 뽑는다. 8초에 끊고 재시도하지 않는다. 실패하면 null(→ 규칙만). */
export async function modelConditions(client: Pick<Anthropic, "messages">, model: string, request: string, now: string): Promise<ModelConditions | null> {
  const r = await client.messages.create({
    model, max_tokens: 300,
    system: `오늘은 ${kstDate(now)}(KST)이다. 사용자의 결제 요청에서 조건만 뽑아 conditions 도구로 보고하라. 요청에 없는 조건은 생략한다. 금액·기한의 text는 요청의 글자를 그대로 복사한다. 추측하지 않는다.`,
    tools: [{ name: "conditions", description: "요청의 조건", input_schema: SCHEMA as unknown as Anthropic.Tool.InputSchema }],
    tool_choice: { type: "tool", name: "conditions" },
    messages: [{ role: "user", content: request.slice(0, 500) }],
  }, { signal: AbortSignal.timeout(8000), maxRetries: 0 });
  const use = r.content.find((c) => c.type === "tool_use");
  return use && use.type === "tool_use" ? sanitizeModel(use.input, request) : null;
}

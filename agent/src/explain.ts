// 계획 설명(docs/AI-역할-고도화.md ③). 모델 입력은 규칙이 계산한 영향 요소(factors)뿐이다.
// 사용자 원문·가맹점 글(가게·메뉴·고지서 이름 포함)은 넣지 않는다: 이름은 {pick}으로 두고 화면에서만 채운다.
// 설명은 표시만 하고 순위·금액·결제 어디에도 다시 들어가지 않는다.
import type Anthropic from "@anthropic-ai/sdk";
import type { Comparison } from "./compare.ts";

const fill = (s: string, c: Comparison) => s.replaceAll("{pick}", c.pickName ?? "고른 것");

/** 규칙 설명: 영향 요소를 그대로 잇는다. 모델이 없거나 검사에 걸리면 이것을 쓴다. */
export const ruleExplanation = (c: Comparison): string | null => (c.factors?.length ? fill(c.factors.join(". ").replace(/([^.])$/, "$1."), c) : null);

// 숫자는 단위까지 같아야 한다("20분"을 "20% 할인"으로 바꿔 쓰지 못하게)
const tokens = (s: string) => new Set((s.match(/\d[\d,]*\s*(?:원|분|%|건|일)?/g) ?? []).map((n) => n.replace(/[\s,]/g, "")));
/** 모델 문장 검사. 하나라도 걸리면 버린다. */
export function explanationOk(text: string, c: Comparison): boolean {
  const allowed = tokens((c.factors ?? []).join(" "));
  return text.length > 0 && text.length <= 240
    && [...tokens(text)].every((n) => allowed.has(n))
    && !/[일이삼사오육칠팔구십백천만]+\s*(?:원|분|%)/.test(text) // 한글 수로 숫자 검사를 비껴가지 못하게
    && !/(?:결제|주문|충전|납부)\S{0,3}\s*(?:까지\s*)?(?:완료|끝|됐|되었|했|마쳤|처리|접수|승인)/.test(text) // 끝났다고 말하지 않는다
    && !/https?:|www\.|[a-z0-9-]+\.[a-z]{2,}|\.\S*한국|링크|전화|연락|고객센터|비밀번호|인증|설치|앱을/i.test(text) // 주소·연락·인증 유도 금지
    && (!/할인/.test(text) || (c.factors ?? []).some((f) => /할인/.test(f))) // 할인이 없는데 할인을 말하지 않는다
    && !/[{}]/.test(text.replaceAll("{pick}", "")); // 모르는 자리표시
}

/** 모델 설명. 6초에 끊고 재시도하지 않는다. 실패·검사 탈락이면 규칙 설명. */
export async function explain(c: Comparison, client?: Pick<Anthropic, "messages">, model?: string): Promise<Comparison["explanation"]> {
  const rule = ruleExplanation(c);
  if (!rule) return null;
  if (!client || !model) return { text: rule, by: "rule" };
  try {
    const r = await client.messages.create({
      model, max_tokens: 250,
      system: "너는 은행 앱의 설명 문구 작성자다. 입력 JSON의 factors는 규칙이 계산한 결과다. 무엇이 이 선택에 영향을 줬는지 한두 문장, 존댓말로 쉽게 풀어 써라. {pick}은 고른 것의 이름 자리이니 그대로 두어라. 입력에 없는 숫자·사실을 더하지 말고, 결제가 끝났다고 말하지 마라. 문장만 출력하라.",
      messages: [{ role: "user", content: JSON.stringify({ factors: c.factors }) }],
    }, { signal: AbortSignal.timeout(6000), maxRetries: 0 }); // 실측 약 3초(copa 중계). 넘기면 규칙 설명
    const text = r.content.map((x) => (x.type === "text" ? x.text : "")).join("").trim();
    return explanationOk(text, c) ? { text: fill(text, c), by: "model" } : { text: rule, by: "rule", fallback: "check" }; // fallback: 왜 규칙 설명인지(화면에는 안 보임)
  } catch (e) { console.error("[explain] 모델 설명 실패:", (e as { name?: string }).name ?? "error"); return { text: rule, by: "rule", fallback: "error" }; }
}

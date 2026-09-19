// 금액 표현을 원 단위 정수로 읽는다: "1만 5천", "15,000", "만 오천", "3.5만", "이만 오천", "만".
// 규칙 파서다. LLM이 금액을 읽더라도 이 파서와 값이 같을 때만 쓴다(docs/AI-역할-고도화.md ①).
const DIGIT: Record<string, number> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };

/** 금액 조각 하나("1만 5천", "15,000")를 읽는다. "원"은 붙어 있어도 된다. 애매하거나 읽을 수 없거나 0 이하면 null(→ 에이전트는 묻는다). */
export function parseKrw(text: string): number | null {
  const s = text.replace(/(\d),(?=\d{3}(?!\d))/g, "$1").trim().replace(/\s*원(?:어치)?$/, ""); // 천 단위 쉼표만 지운다("1,2만"은 읽지 않는다)
  if (!s) return null;
  const words = s.split(/\s+/);
  // 띄어 쓴 한 글자 수사("이 만", "오 만")는 지시어·감탄사일 수 있다. 띄어쓰기는 "만" 뒤에서만 받는다("1만 5천", "만 오천"; "5천 2만"·"1 5"는 안 읽음).
  if (words.some((w) => /^[일이삼사오육칠팔구]$/.test(w)) || words.slice(0, -1).some((w) => !w.endsWith("만"))) return null;
  const toks = words.join("").match(/\d+(?:\.\d+)?|\S/g)!;
  let total = 0, section = 0, cur: number | null = null, lastSmall = Infinity, sawMan = false;
  for (const [i, t] of toks.entries()) {
    if (/^\d/.test(t) || t in DIGIT) {
      if (cur !== null) return null;
      if (t.includes(".") && !/^[만천]$/.test(toks[i + 1] ?? "")) return null; // 소수는 "3.5만", "1.5천"만
      cur = /^\d/.test(t) ? Number(t) : DIGIT[t]!;
    } else if (t in SMALL) {
      if (SMALL[t]! >= lastSmall) return null; // "천 천", "백 천"
      section += (cur ?? 1) * SMALL[t]!; lastSmall = SMALL[t]!; cur = null;
    } else if (t === "만") {
      if (sawMan) return null; // "1만 2만"
      total = (section + (cur ?? 0) || 1) * 10000; section = 0; cur = null; lastSmall = Infinity; sawMan = true;
    } else return null; // 억·조·기호 등
  }
  const krw = total + section + (cur ?? 0);
  return Number.isSafeInteger(krw) && krw > 0 ? krw : null;
}

// 숫자로 시작하거나, 앞 글자가 한글이 아닌 한글 수사로 시작해 "원"으로 끝나는 조각("잔액이 1만 원"의 '이'는 시작이 아니다)
// "원하는·원래"의 '원'은 단위가 아니다.
const PHRASE = /(?:\d|(?<![가-힣])[일이삼사오육칠팔구십백천만])[\d,.일이삼사오육칠팔구십백천만\s]*?원(?![하래인])/g;

// 전각 숫자(１５)·보이지 않는 서식 문자(복사해 붙일 때 섞임)를 먼저 정리한다. injection.ts도 같은 정리를 쓴다
export const norm = (s: string) => s.normalize("NFKC").replace(/\p{Cf}/gu, "");
// 이 파서가 읽지 못하는 수 표기가 문장에 있으면 문장 전체를 읽지 않는다: "일억 원", 한자 수, 아라비아 밖의 숫자
const FOREIGN_NUMBER = /[억조]\s*원|[一二三四五六七八九十百千万萬億]|(?![0-9])\p{Nd}/u;
// 숫자 없이 "만/천"으로 시작하는 조각("만 원")은 앞 낱말이 이 목록일 때만 읽는다. 그 밖("몇 만", "서른 만", "five 만")은 수의 일부를 놓친 것일 수 있다
const BARE_OK = /^(?:잔액|잔고|지갑|예산|딱|그냥|일단|대략|약|총|최대|최소|금액|지역화폐|이번엔|이번에는|오늘은)(?:이|은|는|을|를|도|만|으로|로)?$/;
// 금액 조각은 문장 시작·공백·일반 문장부호 뒤에서만 시작한다. 그 밖(숫자 이모지, -, $, 1e5)이면 앞부분을 놓친 것이다
const CLEAN_START = /(?:^|[\s!?:;()"'“”‘’])$/; // 붙은 "." ","는 소수·자릿수일 수 있어 제외(".5만")
// 앞 낱말에 숫자가 있거나 억·조로 끝나거나 고유어 수("두 만 원")면 금액의 일부를 놓친 것이다("3이나 5만 원", "2억 3만 원")
const NUMERIC_WORD = /\d|[억조]$|^(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무)$/;

/** 문장 속 금액들(정리한 문장 기준). 읽지 못한 금액 조각이 하나라도 있으면 unreadable(뒷부분만 골라 쓰지 않는다). */
export function amountsIn(raw: string): { text: string; amounts: { text: string; krw: number; end: number }[]; unreadable: boolean } {
  const s = norm(raw), amounts: { text: string; krw: number; end: number }[] = [];
  let unreadable = FOREIGN_NUMBER.test(s);
  PHRASE.lastIndex = 0;
  for (let m; (m = PHRASE.exec(s)); ) {
    if (!/[\d십백천만]/.test(m[0])) continue; // 숫자도 단위도 없는 조각("오 원")은 금액이 아니다
    const before = s.slice(0, m.index), prevWord = before.trimEnd().split(/\s+/).pop() ?? "";
    const bareBad = !/^\d/.test(m[0]) && prevWord !== "" && !BARE_OK.test(prevWord);
    const krw = !CLEAN_START.test(before) || NUMERIC_WORD.test(prevWord) || bareBad ? null : parseKrw(m[0]);
    if (krw === null) unreadable = true;
    else amounts.push({ text: m[0].trim(), krw, end: m.index + m[0].length });
  }
  return { text: s, amounts, unreadable };
}

/** 첫 금액. 뒤따르는 말(after, "원" 바로 뒤부터 맞춘다)이 있으면 그 말이 붙은 첫 금액. 문장에 읽지 못한 금액이 있으면 null. */
export const firstKrw = (s: string, after?: RegExp): number | null => {
  const { text, amounts, unreadable } = amountsIn(s);
  return unreadable ? null : amounts.find((a) => !after || after.test(text.slice(a.end)))?.krw ?? null;
};

// AI 판단 근거 카드. 비교·점수는 이 파일의 결정론적 규칙으로만 매긴다(LLM이 점수를 매기거나 금액·혜택을 지어내지 않는다).
// 같은 요청·같은 데이터면 항상 같은 선택이 나온다. 입력은 가맹점 목록(가맹점 데이터)과 은행이 준 지갑 정보뿐이다. 모의다.
// 앱(브라우저)도 Comparison 타입을 가져다 쓰므로 서버 코드(tools.ts)를 끌어오지 않게 필요한 모양만 적는다.
type MandateView = { limits: { perTransactionKrw: number; monthlyKrw: number }; validFrom?: string; validUntil: string; usedThisMonthKrw?: number };

export type Comparison = {
  kind: "order" | "bill" | "topup";
  title: string;            // "배달 메뉴 7개 비교"
  criteria: string[];       // 비교 축
  weights: string | null;   // "가격 50 · 도착 20 · 선호 20 · 할인 10"
  columns: string[];
  rows: { label: string; cells: string[]; score?: number; note?: string }[];
  pick: number | null;      // rows 인덱스. null = 고르지 않음
  reason: string;           // 선택과 이유 한 줄
  inputs: string | null;    // 판단에 쓴 은행·가맹점 데이터(충전: 잔액·예정 결제·혜택·한도)
  basis: string | null;     // 적용된 위임과 한도(에이전트가 채운다)
  factors?: string[];       // 이 결정에 영향을 준 것(규칙이 만든 문장). 설명(explain.ts)의 유일한 입력. 가게·메뉴·고지서 이름은 {pick}으로 둔다(가맹점 글이 모델에 가지 않게)
  pickName?: string;        // {pick} 자리에 화면에서만 넣을 이름
  pickMerchantId?: string;  // 고른 것의 가맹점(지시문 표시 가게면 모델 설명을 쓰지 않는다)
  explanation?: { text: string; by: "model" | "rule"; fallback?: "check" | "error" } | null; // 사람 말 설명. 모델은 factors·reason만 보고 쓰고, 입력에 없는 숫자를 쓰면 버린다
};

const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
const wonShort = (n: number) => (n % 10000 === 0 ? `${n / 10000}만 원` : won(n));
const md = (iso: string) => `${Number(iso.slice(5, 7))}월 ${Number(iso.slice(8, 10))}일`;
const round1 = (n: number) => Math.round(n * 10) / 10;

// 적용된 위임과 한도(판단 카드·알림 공통). validFrom = 앱이 서명한 시각.
export function basisOf(m: MandateView | undefined, what: string): string | null {
  if (!m) return null;
  const left = m.limits.monthlyKrw - (m.usedThisMonthKrw ?? 0);
  return `${md(m.validFrom ?? m.validUntil)} 서명하신 ${what} 위임 · 1회 ${wonShort(m.limits.perTransactionKrw)} · 이번 달 남은 한도 ${won(Math.max(0, left))}`;
}

// ---------- 배달: 가격 + 배달비 + 도착시간 + 할인 + 선호 ----------
export const CUISINES: { key: string; re: RegExp }[] = [
  { key: "중식", re: /중식|중국|중화|짜장|짬뽕|탕수육/ },
  { key: "한식", re: /한식|비빔밥|찌개|국밥/ },
  { key: "분식", re: /분식|김밥|떡볶이/ },
  { key: "면", re: /(?<!쌀)국수|칼국수|면\s?요리|면류/ },
  { key: "일식", re: /일식|초밥|스시|돈가스|돈까스|카츠|라멘|우동/ },
  { key: "양식", re: /양식|피자|파스타|스파게티|리조또|스테이크|햄버거|버거/ },
  { key: "세계요리", re: /세계요리|쌀국수|베트남|커리|카레|인도|태국/ },
];
type Store = { name: string; area?: string; cuisine?: string; etaMin?: number; deliveryFeeKrw: number; localCurrencyDiscountKrw: number; menu: { sku: string; name: string; priceKrw: number }[] };
export type OrderOption = { merchantId: string; store: Store; menu: Store["menu"][number]; total: number; eta: number };

const DISH_SYNONYMS = [/파스타|스파게티/, /돈가스|돈까스|카츠/, /카레|커리/, /짜장/, /짬뽕/, /초밥|스시/, /햄버거|버거/];
// recent: 최근 주문한 메뉴 sku(최신 먼저). 같은 메뉴는 크게, 같은 가게는 조금 순위를 내린다(매번 같은 메뉴만 나오지 않게).
// hint: 요청 글에서 규칙이 못 찾은 말뜻을 모델이 채운 것(conditions.ts). 규칙이 찾은 것이 먼저다.
export function orderPlan(request: string, merchants: { merchantId: string; catalog?: any }[], budget: number, recent: string[] = [], hint: { priority?: "cheap" | "fast" | null; cuisine?: string | null } = {}) {
  const said = CUISINES.find((c) => c.re.test(request)) ?? null, prefDef = said ?? CUISINES.find((c) => c.key === hint.cuisine) ?? null, pref = prefDef?.key ?? null;
  const fast0 = /빨리|급해|빠른|서둘/.test(request), cheap0 = /싸게|저렴|아껴/.test(request);
  const fast = fast0 || (!cheap0 && hint.priority === "fast"), cheap = cheap0 || (!fast0 && hint.priority === "cheap");
  const w = fast ? { price: 25, eta: 45, pref: 20, disc: 10 } : cheap ? { price: 65, eta: 5, pref: 20, disc: 10 } : { price: 50, eta: 20, pref: 20, disc: 10 };
  const all: OrderOption[] = merchants.flatMap((v) => ((v.catalog?.stores ?? []) as Store[]).flatMap((s) => s.menu.map((mn) => ({ merchantId: v.merchantId, store: s, menu: mn, total: mn.priceKrw + s.deliveryFeeKrw - s.localCurrencyDiscountKrw, eta: s.etaMin ?? 40 }))));
  const named0 = all.filter((o) => request.includes(o.menu.name)); // 메뉴 이름을 말했으면 그 메뉴가 선호
  const exact = named0.filter((o) => request.includes(o.store.name)), named = exact.length ? exact : named0; // 가게 이름까지 말했으면(선택 버튼) 그 가게의 그 메뉴
  // 음식 종류(중식·일식…)를 말했으면 그 업종, 요리 이름(초밥·짜장…)을 말했으면 그 요리(동의어 포함)만 선호로 본다
  const word = said ? request.match(said.re)![0] : null; // 모델이 채운 종류는 업종으로만 본다(요리 이름 아님)
  const dish = word && !/^(중식|중국|중화|한식|일식|양식|세계요리|분식|베트남|인도|태국|면\s?요리|면류)$/.test(word) ? new RegExp(DISH_SYNONYMS.find((g) => g.test(word))?.source ?? word) : null;
  const wants = (o: OrderOption) => (named.length ? named.includes(o) : dish ? dish.test(o.menu.name) : prefDef ? o.store.cuisine === prefDef.key || prefDef.re.test(o.menu.name) : true);
  const within = all.filter((o) => o.total <= budget);
  const minTotal = Math.min(...within.map((o) => o.total)), minEta = Math.min(...within.map((o) => o.eta)), maxDisc = Math.max(0, ...within.map((o) => o.store.localCurrencyDiscountKrw));
  const recentStore = (o: OrderOption) => recent.some((sku) => o.store.menu.some((mm) => mm.sku === sku));
  const recentNames = all.filter((o) => recent.slice(0, 3).includes(o.menu.sku)).map((o) => o.menu.name); // 최근 3건의 메뉴 이름(다른 가게의 같은 메뉴도 낮춘다)
  const recentPenalty = (o: OrderOption) => (recent.slice(0, 3).includes(o.menu.sku) ? 25 : recentNames.includes(o.menu.name) ? 15 : recentStore(o) ? 8 : 0);
  const score = (o: OrderOption) => round1(w.price * (minTotal / o.total) + w.eta * (minEta / o.eta) + w.pref * (wants(o) ? 1 : 0) + w.disc * (maxDisc ? o.store.localCurrencyDiscountKrw / maxDisc : 0) - recentPenalty(o));
  const scored = all.map((o) => ({ o, score: o.total <= budget ? score(o) : null }))
    .sort((a, b) => Number(wants(b.o) && b.score !== null) - Number(wants(a.o) && a.score !== null) || (b.score ?? -1) - (a.score ?? -1) || a.o.total - b.o.total || a.o.eta - b.o.eta); // 선호에 맞는 것 먼저
  const eligible = scored.filter((x) => x.score !== null && wants(x.o));
  const best = eligible[0] ?? null;
  const prefLabel = named.length ? named[0]!.menu.name : dish ? word : pref;
  const rows = scored.map((x) => ({
    label: `${x.o.store.name} ${x.o.menu.name}`,
    cells: [won(x.o.total), won(x.o.store.deliveryFeeKrw), x.o.store.localCurrencyDiscountKrw ? `-${won(x.o.store.localCurrencyDiscountKrw)}` : "-", `${x.o.eta}분`, `${x.o.store.cuisine ?? "-"}${x.o.store.area ? ` · ${x.o.store.area}` : ""}${recent.slice(0, 3).includes(x.o.menu.sku) ? " · 최근 주문" : ""}`],
    ...(x.score !== null ? { score: x.score } : { note: "예산 초과" }),
  }));
  const reason = best
    ? `${best.o.store.name} ${best.o.menu.name}: 합계 ${won(best.o.total)} · ${best.o.eta}분 도착${prefLabel ? ` · ${prefLabel} 선호에 맞음` : ""} → 1위`
    : prefLabel && !all.some(wants) ? `등록된 가게 중에 ${prefLabel} 메뉴가 없어요${pref && dish && all.some((o) => o.store.cuisine === pref) ? `(${pref}은 다른 메뉴가 있어요)` : ""}`
    : prefLabel ? `예산 ${won(budget)} 안에서 ${prefLabel} 메뉴를 찾지 못했어요` : `예산 ${won(budget)} 안에서 주문할 수 있는 메뉴가 없어요`;
  const comparison: Comparison = {
    kind: "order", title: `배달 메뉴 ${all.length}개 비교`, criteria: ["가격", "배달비", "도착시간", "할인", prefLabel ? `선호(${prefLabel})` : "선호"],
    weights: `가격 ${w.price} · 도착 ${w.eta} · 선호 ${w.pref} · 할인 ${w.disc}${fast ? " (빨리)" : cheap ? " (저렴하게)" : ""}${recent.length ? " · 최근 주문한 메뉴는 낮춤" : ""}`,
    columns: ["합계", "배달비", "할인", "도착", "종류"], rows, pick: best ? scored.indexOf(best) : null, reason, inputs: (merchants.map((v) => v.catalog?.source).find(Boolean) as string | undefined) ?? null, basis: null,
  };
  // 추천 3개는 서로 다른 가게에서, 음식 종류도 되도록 겹치지 않게(순위 순으로 고르되 이미 고른 가게는 건너뛰고, 종류가 겹치면 뒤로)
  const top: OrderOption[] = [];
  for (const pass of [0, 1]) for (const x of eligible) {
    if (top.length >= 3) break;
    if (top.includes(x.o) || top.some((t) => t.store === x.o.store)) continue;
    if (pass === 0 && !named.length && !dish && top.some((t) => t.store.cuisine === x.o.store.cuisine)) continue;
    top.push(x.o);
  }
  if (best) comparison.factors = [
    ...(named.length ? ["고르신 메뉴({pick})예요"] : dish || pref ? [`${dish ? word : pref}을 원하셔서 그 메뉴를 먼저 봤어요`] : []), // word·pref는 정해진 낱말 목록에서만 온다
    ...(fast ? ["빨리 오는 것을 더 중요하게 봤어요"] : cheap ? ["합계가 싼 것을 더 중요하게 봤어요"] : []),
    ...(recent.length && !named.length ? ["최근 주문한 메뉴와 가게는 순위를 낮췄어요"] : []),
    `합계 ${won(best.o.total)}(메뉴 ${won(best.o.menu.priceKrw)} + 배달비 ${won(best.o.store.deliveryFeeKrw)}${best.o.store.localCurrencyDiscountKrw ? ` - 지역화폐 할인 ${won(best.o.store.localCurrencyDiscountKrw)}` : ""}) · 약 ${best.o.eta}분`,
    ...(Number.isFinite(budget) ? [`예산 ${won(budget)} 안이에요(말씀하신 금액과 맡기신 1회 한도 중 작은 쪽)`] : []),
  ];
  if (best) { comparison.pickName = `${best.o.store.name} ${best.o.menu.name}`; comparison.pickMerchantId = best.o.merchantId; }
  return { best: best?.o ?? null, top, comparison, pref: prefLabel };
}

// 이상 징후(규칙): 최근 주문 평균보다 1.5배 넘게 비싸면 한 줄로 알린다. 막지는 않는다(금액 기준 확인은 은행 단계 상승이 따로 한다)
export function priceyNote(pastTotals: number[], total: number): string {
  if (!pastTotals.length) return "";
  const avg = Math.round(pastTotals.reduce((a, b) => a + b, 0) / pastTotals.length);
  return total > avg * 1.5 ? `평소 주문(최근 ${pastTotals.length}건 평균 ${won(avg)})보다 ${won(total - avg)} 비싸요. ` : "";
}

// ---------- 과태료·공과금: 납부기한 + 감면 여부 + 금액 + 잔액 ----------
type Bill = { billId: string; title: string; amountKrw: number; reducedAmountKrw: number | null; reducedUntil: string | null; discountBasis?: string | null; dueDate: string; status: string; payableNowKrw: number };
// 고지서별 AI 판단(규칙). 감경 여부와 납부기한으로 세 가지로 나눈다.
//  지금 납부 추천: 감경 기한 안(지금 내면 줄어듦) 또는 감경 없이 납부기한 7일 이내
//  사용자 확인 필요: 감경 기간이 이미 끝나 원래 금액만 낼 수 있음(지금 낼지 사람이 정한다)
//  지금 낼 필요 없음: 감경이 없고 납부기한이 7일보다 많이 남음(기한 가까이 내도 손해 없음)
export type BillVerdict = { kind: "pay_now" | "confirm" | "not_needed"; label: string; why: string };
export const BILL_URGENT_DAYS = 7;
export function billVerdict(b: Bill, now: string): BillVerdict {
  const days = (iso: string) => Math.ceil((Date.parse(iso) - Date.parse(now)) / 86400e3);
  const reducing = b.reducedAmountKrw !== null && b.reducedUntil !== null && b.payableNowKrw === b.reducedAmountKrw;
  if (reducing) return { kind: "pay_now", label: "지금 납부 추천", why: `${md(b.reducedUntil!)}까지 내면 ${won(b.amountKrw - b.reducedAmountKrw!)} 감경, ${days(b.reducedUntil!)}일 남음` };
  if (b.reducedAmountKrw !== null && b.reducedUntil !== null) return { kind: "confirm", label: "사용자 확인 필요", why: `감경 기간이 ${md(b.reducedUntil)}에 끝나 원래 금액 ${won(b.amountKrw)}` };
  if (days(b.dueDate) <= BILL_URGENT_DAYS) return { kind: "pay_now", label: "지금 납부 추천", why: `납부기한 ${md(b.dueDate)}, ${days(b.dueDate)}일 남음` };
  return { kind: "not_needed", label: "지금 낼 필요 없음", why: `감경 없음, 납부기한 ${md(b.dueDate)}` };
}
const VERDICT_RANK = { pay_now: 0, confirm: 1, not_needed: 2 } as const;
// 요청에 고지서 이름의 낱말(과태료·수수료·자동차세·주민세…)이 있으면 그 고지서만. 없으면(예: "밀린 고지서") 전부. 두 글자 이상 낱말만 본다
export function billFilter(request: string, bills: { title: string }[]): { test: (title: string) => boolean } | null {
  const words = (t: string) => t.split(/[\s()]+/).filter((w) => w.length >= 2 && !/고지서|요금/.test(w));
  const hit = bills.filter((b) => words(b.title).some((w) => request.includes(w)));
  if (!hit.length) return null;
  const titles = new Set(hit.map((b) => b.title));
  return { test: (title: string) => titles.has(title) };
}
export function billPlan(request: string, bills: Bill[], now: string) {
  const only = billFilter(request, bills);
  const days = (iso: string) => Math.ceil((Date.parse(iso) - Date.parse(now)) / 86400e3);
  const key = (b: Bill) => Date.parse(b.reducedUntil && b.payableNowKrw === b.reducedAmountKrw ? b.reducedUntil : b.dueDate);
  // 미납 먼저, 그다음 판단(지금 납부 추천 → 확인 필요 → 지금 낼 필요 없음), 같은 판단 안에서는 기한이 가까운 순
  const sorted = [...bills].sort((a, b) => (a.status === "UNPAID" ? 0 : 1) - (b.status === "UNPAID" ? 0 : 1) || VERDICT_RANK[billVerdict(a, now).kind] - VERDICT_RANK[billVerdict(b, now).kind] || key(a) - key(b));
  const pickIdx = sorted.findIndex((b) => b.status === "UNPAID" && (!only || only.test(b.title)));
  const rows = sorted.map((b) => ({
    label: b.title,
    cells: [won(b.amountKrw), b.status === "PAID" ? "납부함" : won(b.payableNowKrw), b.reducedAmountKrw !== null && b.reducedUntil ? `${md(b.reducedUntil)}까지 -${won(b.amountKrw - b.reducedAmountKrw)}${days(b.reducedUntil) < 0 ? "(끝남)" : ""}` : "없음", `${md(b.dueDate)} (D-${days(b.dueDate)})`, b.status === "PAID" ? "-" : billVerdict(b, now).label],
    ...(b.status === "PAID" ? { note: "이미 냄" } : {}),
  }));
  const p = pickIdx >= 0 ? sorted[pickIdx]! : null;
  const saving = p && p.reducedAmountKrw !== null && p.payableNowKrw === p.reducedAmountKrw ? p.amountKrw - p.reducedAmountKrw : 0;
  const reason = !p ? "지금 낼 고지서가 없어요"
    : billVerdict(p, now).kind !== "pay_now" ? `${p.title}: ${billVerdict(p, now).label} — ${billVerdict(p, now).why}`
    : saving ? `${p.title}: 감면 기한이 ${days(p.reducedUntil!)}일 남아 지금 내면 ${won(saving)} 줄어듦 → 먼저 납부${p.discountBasis ? ` · 근거: ${p.discountBasis}` : ""}`
    : `${p.title}: 납부기한 D-${days(p.dueDate)} → ${won(p.payableNowKrw)} 납부`;
  const comparison: Comparison = {
    kind: "bill", title: `고지서 ${bills.length}건 확인`, criteria: ["납부기한", "감면 여부", "금액", "잔액"], weights: "판단: 감경 기한 안이거나 기한 7일 이내 → 지금 납부 추천 · 감경 기간 끝남 → 사용자 확인 필요 · 그 밖 → 지금 낼 필요 없음",
    columns: ["원래 금액", "지금 내면", "감면", "납부기한", "판단"], rows, pick: pickIdx >= 0 ? pickIdx : null, reason, inputs: null, basis: null,
  };
  if (p) comparison.factors = [
    `{pick}: ${billVerdict(p, now).label}`,
    ...(saving ? [`${md(p.reducedUntil!)}까지 내면 ${won(saving)} 줄어요`] : [`납부기한 ${md(p.dueDate)}`]),
    `지금 낼 금액 ${won(p.payableNowKrw)}`,
  ];
  if (p) comparison.pickName = p.title;
  return { bill: p, comparison, saving };
}

// ---------- 지역화폐 충전: 현재 잔액 + 예정 결제 + 충전 혜택 + 월 한도 ----------
type TopupCatalog = { discountPercent: number; faceKrw: { min: number; max: number; step: number }; monthlyCapKrw?: number; boughtThisMonthKrw?: number };
// minKrw: 기준을 "잔액이 최소 N원 남도록"으로 할 때의 N. 없으면 "예정 결제를 모두 충당".
export function topupPlan(walletKrw: number, upcoming: { name: string; amountKrw: number; dueDate: string }[], cat: TopupCatalog, m: MandateView, minKrw?: number) {
  const step = cat.faceKrw.step, pct = cat.discountPercent;
  const upcomingKrw = upcoming.reduce((s, u) => s + u.amountKrw, 0), targetKrw = minKrw ?? upcomingKrw, need = targetKrw - walletKrw;
  const payOf = (face: number) => face - Math.floor((face * pct) / 100);
  const capLeft = (cat.monthlyCapKrw ?? Infinity) - (cat.boughtThisMonthKrw ?? 0), mandateLeft = m.limits.monthlyKrw - (m.usedThisMonthKrw ?? 0);
  // 1회 한도는 결제액·적립액 중 큰 쪽(=액면)으로 본다(게이트웨이 ⑥과 같은 기준)
  const fits = (face: number) => face <= m.limits.perTransactionKrw && payOf(face) <= mandateLeft && face <= capLeft && face <= cat.faceKrw.max;
  const ceil = (n: number) => Math.max(cat.faceKrw.min, Math.ceil(n / step) * step);
  const maxFit = [...Array(Math.floor(cat.faceKrw.max / step)).keys()].map((i) => (i + 1) * step).filter(fits).pop() ?? 0;
  const faces = need <= 0 ? [0, ceil(step)] : [...new Set([0, ceil(need), ceil(need) + step, maxFit].filter((f) => f === 0 || f >= cat.faceKrw.min))].sort((a, b) => a - b);
  const rows = faces.map((f) => {
    const after = walletKrw + f;
    return {
      label: f === 0 ? "충전 안 함" : `${wonShort(f)} 충전`,
      cells: [f ? won(payOf(f)) : "-", f ? `+${won(f - payOf(f))}` : "-", won(after)],
      ...(f && !fits(f) ? { note: f > m.limits.perTransactionKrw ? "1회 한도 초과" : f > capLeft ? "월 구매한도 초과" : "위임 월 한도 초과" } : {}),
    };
  });
  const ok = faces.map((f, i) => ({ f, i })).filter(({ f }) => f === 0 || fits(f));
  const covering = ok.find(({ f }) => walletKrw + f >= targetKrw);
  const chosen = need <= 0 ? ok[0]! : covering ?? ok[ok.length - 1]!;
  const face = chosen.f;
  const reason = minKrw !== undefined ? (need <= 0 ? `잔액 ${won(walletKrw)}이 이미 ${won(minKrw)} 이상이라 충전하지 않아요`
      : face === 0 ? `잔액을 ${won(minKrw)} 이상으로 맞추기에 ${won(need)}이 모자라지만 맡기신 한도 안에서 충전할 수 있는 금액이 없어요`
      : `잔액을 ${won(minKrw)} 이상으로 맞추려면 ${won(need)}이 모자라 ${wonShort(face)} 충전(${won(payOf(face))} 결제, 혜택 ${pct}% ${won(face - payOf(face))})${walletKrw + face < minKrw ? ` · 위임 한도 때문에 ${won(minKrw - walletKrw - face)}은 여전히 부족` : ""}`)
    : need <= 0 ? `잔액 ${won(walletKrw)}으로 예정 결제 ${won(upcomingKrw)}을 낼 수 있어 충전하지 않아요`
    : face === 0 ? `예정 결제에 ${won(need)}이 모자라지만 맡기신 한도 안에서 충전할 수 있는 금액이 없어요`
    : `예정 결제 ${won(upcomingKrw)} 중 ${won(need)}이 모자라 ${wonShort(face)} 충전(${won(payOf(face))} 결제, 혜택 ${pct}% ${won(face - payOf(face))})${walletKrw + face < upcomingKrw ? ` · 위임 한도 때문에 ${won(upcomingKrw - walletKrw - face)}은 여전히 부족` : ""}`;
  const comparison: Comparison = {
    kind: "topup", title: "충전 금액 비교", criteria: ["현재 잔액", "예정 결제", "충전 혜택", "월 한도"], weights: null,
    columns: ["결제", "혜택", "충전 후 잔액"], rows, pick: chosen.i, reason,
    basis: null, inputs: `현재 잔액 ${won(walletKrw)} · 예정 결제 ${upcoming.map((u) => `${u.name} ${won(u.amountKrw)}(${md(u.dueDate)})`).join(", ")} · 혜택 ${pct}% · 월 구매한도 남은 ${won(Math.max(0, capLeft))}`,
  };
  comparison.factors = [
    `현재 잔액 ${won(walletKrw)}`,
    minKrw !== undefined ? `목표 잔액 ${won(minKrw)}` : `예정 결제 ${won(upcomingKrw)}`,
    `충전 혜택 ${pct}%`,
    `이번 달 남은 위임 한도 ${won(Math.max(0, mandateLeft))}`,
    reason,
  ];
  return { faceKrw: face, comparison, need };
}

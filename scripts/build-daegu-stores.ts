// merchants/daegu-food.json(대구광역시_맛집 공공데이터 스냅숏)에서 시연용 배달 가게를 골라 merchants/src/daegu-stores.ts를 만든다.
// 공공데이터에 있는 것: 상호·주소(구)·업종·메뉴와 가격. 없는 것: 배달 여부·배달비·도착시간 → 아래 규칙으로 "모의 추정"한다.
// 실행: node scripts/build-daegu-stores.ts
import { readFileSync, writeFileSync } from "node:fs";

type Row = { id: string; area: string; address: string; category: string; name: string; hours: string; menu: string };
const src = JSON.parse(readFileSync(new URL("../merchants/daegu-food.json", import.meta.url), "utf8")) as { source: string; fetchedAt: string; data: Row[] };

// 시연 사용자의 모의 주소는 수성구. 배달 거리는 구 단위로만 추정한다(좌표가 없다).
const HOME = "수성구";
const NEAR: Record<string, string[]> = { 중구: ["동구", "서구", "남구", "북구", "수성구"], 동구: ["중구", "북구", "수성구"], 서구: ["중구", "남구", "북구", "달서구"], 남구: ["중구", "서구", "수성구", "달서구"], 북구: ["중구", "동구", "서구"], 수성구: ["중구", "동구", "남구"], 달서구: ["서구", "남구", "달성군"], 달성군: ["달서구"] };
const ring = (area: string) => (area === HOME ? 0 : NEAR[HOME]!.includes(area) ? 1 : 2);
const PER_CATEGORY: Record<string, number> = { 한식: 4, 중식: 3, 일식: 3, 양식: 2, 세계요리: 2 };
// 1인 식사로 배달될 법한 메뉴만: 6,000~15,000원, 무게 단위 고기·2인 이상·코스 제외
const SKIP = /\d+\s*g|\d+\s*인|삼겹|오겹|목살|갈비살|등심|한우|코스|모둠|세트\s*\(|전골|수육|보쌈|족발|회\b|라떼|주스|커피|에이드|스무디|아메리카노|케이크|차$|아이스티/;
const menuOf = (s: string) => (s ?? "").split(/<br\s*\/?>|\n/).map((l) => l.match(/^\s*(.+?)\s*([\d,]{4,7})\s*원/)).flatMap((m) => {
  if (!m) return [];
  const name = m[1]!.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#0?39;/g, "'").replace(/[·\-:]\s*$/, "").trim(), price = Number(m[2]!.replace(/,/g, ""));
  return price >= 6000 && price <= 15000 && name.length <= 16 && !SKIP.test(name) ? [{ name, price }] : [];
});

const picked: { row: Row; menu: { name: string; price: number }[] }[] = [];
for (const [cat, n] of Object.entries(PER_CATEGORY)) {
  const cands = src.data.filter((r) => r.category === cat).map((row) => ({ row, menu: menuOf(row.menu).slice(0, 2) })).filter((c) => c.menu.length > 0)
    .sort((a, b) => ring(a.row.area) - ring(b.row.area) || Number(a.row.id) - Number(b.row.id));
  picked.push(...cands.slice(0, n));
}
const PREP: Record<string, number> = { 중식: 10, 한식: 15, 일식: 15, 양식: 15, 세계요리: 15 };
const stores = picked.map(({ row, menu }) => {
  const r = ring(row.area);
  return {
    storeId: `dg-${row.id}`, name: row.name.replace(/&amp;/g, "&"), area: row.area, cuisine: row.category,
    etaMin: PREP[row.category]! + [10, 20, 30][r]!,       // 모의 추정: 조리 + 구 거리
    deliveryFeeKrw: [2000, 3000, 4000][r]!,                // 모의 추정
    localCurrencyDiscountKrw: Number(row.id) % 3 === 0 ? 500 : 0, // 모의 값
    menu: menu.map((m, i) => ({ sku: `dg-${row.id}-${i + 1}`, name: m.name, priceKrw: m.price, description: `${row.name} ${m.name}` })),
  };
});
const ts = `// 자동 생성: node scripts/build-daegu-stores.ts (손으로 고치지 않는다)
// 가게·메뉴·가격: ${src.source}, 받은 시각 ${src.fetchedAt}
// 배달비·도착시간·지역화폐 할인은 공공데이터에 없어 구 단위 거리로 만든 모의 추정값이다. 실제 배달 가능 여부·주문과 무관하다.
export const DAEGU_STORES = ${JSON.stringify(stores, null, 1)};
export const DAEGU_SOURCE = ${JSON.stringify({ source: src.source, fetchedAt: src.fetchedAt, home: HOME })};
`;
writeFileSync(new URL("../merchants/src/daegu-stores.ts", import.meta.url), ts);
console.log(stores.map((s) => `${s.area} ${s.cuisine} ${s.name}: ${s.menu.map((m) => `${m.name} ${m.priceKrw}`).join(", ")} · ${s.etaMin}분 · 배달비 ${s.deliveryFeeKrw}`).join("\n"));

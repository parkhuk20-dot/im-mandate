// 대구광역시_맛집 공공데이터(data.go.kr 15057236, 제공: 대구광역시 위생정책과, 이용허락범위 제한 없음)를 받아 저장한다.
// 원본 API: https://www.daegufood.go.kr/kor/api/tasty.html?mode=json&addr=<구·군>  (인증키 없음. 브라우저 User-Agent가 없으면 404로 넘긴다)
// 실행: node scripts/fetch-daegu-food.ts  → merchants/daegu-food.json (시연 중에는 원본을 부르지 않고 이 스냅숏만 쓴다)
import { writeFileSync } from "node:fs";

const AREAS = ["중구", "동구", "서구", "남구", "북구", "수성구", "달서구", "달성군", "군위군"];
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36";
type Row = Record<string, string>;

const all: Row[] = [];
for (const addr of AREAS) {
  const r = await fetch(`https://www.daegufood.go.kr/kor/api/tasty.html?mode=json&addr=${encodeURIComponent(addr)}`, { headers: { "user-agent": UA, referer: "https://www.data.go.kr/" }, redirect: "manual" });
  if (r.status !== 200) throw new Error(`${addr}: HTTP ${r.status}`);
  const body = (await r.json()) as { data?: Row[] };
  console.log(addr, body.data?.length ?? 0);
  all.push(...(body.data ?? []).map((x) => ({ ...x, AREA: addr })));
}
const out = {
  source: "대구광역시_맛집 (공공데이터포털 15057236, 제공 대구광역시 위생정책과, 이용허락범위 제한 없음)",
  api: "https://www.daegufood.go.kr/kor/api/tasty.html",
  fetchedAt: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19) + "+09:00",
  count: all.length,
  // 필요한 칸만 남긴다(전화·설명 등은 시연에 쓰지 않는다)
  data: all.map((x) => ({ id: x.OPENDATA_ID, area: x.AREA, address: x.GNG_CS, category: x.FD_CS, name: x.BZ_NM, hours: x.MBZ_HR, menu: x.MNU })),
};
writeFileSync(new URL("../merchants/daegu-food.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log("저장:", out.count, "곳");

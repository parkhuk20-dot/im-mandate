// 시연용: 은행 DB에서 가장 최근 승인 결제 기록의 금액을 몰래 고친다(앵커 뒤에 실행). 분쟁 판정 화면이 "기록 변조 감지"를 띄워야 한다. 모의다.
// 사용: node scripts/tamper-demo.ts [새 금액]
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
const db = new DatabaseSync(fileURLToPath(new URL("../gateway/data/gateway.db", import.meta.url)));
const row = db.prepare("SELECT seq, body FROM records WHERE kind = 'PAYMENT_REQUEST' AND batch_id IS NOT NULL AND json_extract(body, '$.decision') IN ('APPROVED','STEP_UP_REQUIRED') ORDER BY seq DESC LIMIT 1").get() as { seq: number; body: string } | undefined;
if (!row) { console.error("앵커된 결제 기록이 없다. 앱의 전체 > 지금 앵커하기를 먼저 누른다."); process.exit(1); }
const body = JSON.parse(row.body), to = Number(process.argv[2] ?? 1_150);
db.prepare("UPDATE records SET body = ? WHERE seq = ?").run(JSON.stringify({ ...body, totalKrw: to }), row.seq);
console.log(`기록 #${row.seq}의 금액을 ${body.totalKrw} → ${to}로 고쳤다(${body.merchantId}). 앱의 이력에서 그 결제를 다시 열어 본다.`);

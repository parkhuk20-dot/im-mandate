// 테스트 공통: 임시 DB·앵커 파일로 원장을 만든다. 시계는 주입.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger.ts";
import { FileAnchorAdapter } from "../src/anchor.ts";

export function newLedger(clock: { now: string } = { now: "2026-09-18T11:40:00+09:00" }) {
  const dir = mkdtempSync(join(tmpdir(), "im-mandate-ledger-"));
  const ledger = new Ledger({ dbPath: join(dir, "ledger.db"), anchor: new FileAnchorAdapter(join(dir, "anchors.json")), clock: () => clock.now });
  // 결제 요청 기록 하나를 덧붙인다(게이트웨이가 하는 것과 같은 방식: tx 안에서 append).
  const add = (totalKrw = 11_500, decision = "APPROVED") =>
    ledger.tx(() => ledger.append({ kind: "PAYMENT_REQUEST", mandateId: "mnd_test", principalId: "u_demo", paymentId: "pay_" + crypto.randomUUID(), extra: { merchantId: "delivery-mock", totalKrw, decision } })).record;
  return { dir, ledger, add, clock };
}

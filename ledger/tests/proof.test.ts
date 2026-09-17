// 포함 증명: 성공, 변조 탐지, 다른 배치 proof, 스크립트 독립 실행.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { newLedger } from "./helper.ts";
import { verify } from "../scripts/verify-proof.ts";
import { hashCanonical, merkleProof, merkleRoot, verifyProof, canonical } from "../src/canon.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/verify-proof.ts", import.meta.url));

test("canonical: 키 순서 무관, undefined 제외, 중첩 정렬", () => {
  assert.equal(canonical({ b: 1, a: { z: [3, { y: 1, x: 2 }], u: undefined }, n: null }), '{"a":{"z":[3,{"x":2,"y":1}]},"b":1,"n":null}');
});

test("merkle: 잎 1~7개 모두 각 잎의 proof가 루트를 재현한다", () => {
  for (let n = 1; n <= 7; n++) {
    const leaves = Array.from({ length: n }, (_, i) => "ab".repeat(31) + i.toString(16).padStart(2, "0"));
    const root = merkleRoot(leaves);
    for (let i = 0; i < n; i++) assert.ok(verifyProof(leaves[i]!, merkleProof(leaves, i), root), `n=${n} i=${i}`);
    if (n > 1) assert.ok(!verifyProof(leaves[0]!, merkleProof(leaves, 1), root), "다른 잎의 proof");
  }
});

test("포함 증명: 성공 / 필드 변조 실패 / 다른 배치 proof 실패 / 스크립트 exit 코드", async () => {
  const t = newLedger(), U = "u_demo";
  const recs = [t.add(11_500), t.add(80_000, "DENIED"), t.add(32_000), t.add(27_900), t.add(1_000)];
  // 앵커 전: UNANCHORED.
  const before = await t.ledger.proof(U, recs[1]!.recordId);
  assert.equal(before.anchor.status, "UNANCHORED"); assert.equal(before.batchId, null);
  assert.ok(!verify(before, []).ok);

  const a1 = await t.ledger.anchor();
  assert.equal(a1.count, 5);
  const p = await t.ledger.proof(U, recs[1]!.recordId);
  assert.equal(p.anchor.status, "ANCHORED"); assert.equal(p.batchId, a1.batchId);
  const anchors = JSON.parse(readFileSync(join(t.dir, "anchors.json"), "utf8"));
  assert.equal(anchors[0].root, a1.root);
  assert.ok(verify(p, anchors).ok, "성공");
  await assert.rejects(t.ledger.proof("u_other", recs[1]!.recordId), /RECORD_NOT_FOUND/); // 남의 기록

  // 기록 한 필드 변조 → leafHash 불일치.
  const tampered = structuredClone(p); tampered.record.totalKrw = 8_000;
  const v1 = verify(tampered, anchors); assert.ok(!v1.ok); assert.ok(!v1.steps[0]!.ok);
  const tampered2 = structuredClone(p); tampered2.record.decision = "APPROVED";
  assert.ok(!verify(tampered2, anchors).ok);
  // leafHash까지 맞춰 바꿔도 루트가 어긋난다.
  const tampered3 = structuredClone(tampered); tampered3.leafHash = hashCanonical(tampered3.record);
  const v3 = verify(tampered3, anchors); assert.ok(v3.steps[0]!.ok && !v3.steps[1]!.ok);

  // 두 번째 배치. 첫 배치 기록에 두 번째 배치 proof를 붙이면 실패.
  t.add(500); const extra = t.add(700);
  const a2 = await t.ledger.anchor();
  assert.equal(a2.count, 2);
  const p2 = await t.ledger.proof(U, extra.recordId);
  const anchors2 = JSON.parse(readFileSync(join(t.dir, "anchors.json"), "utf8"));
  assert.ok(verify(p2, anchors2).ok);
  const crossed = { ...p, proof: p2.proof, merkleRoot: p2.merkleRoot, batchId: p2.batchId };
  const vc = verify(crossed, anchors2); assert.ok(!vc.ok); assert.ok(vc.steps[0]!.ok && !vc.steps[1]!.ok);
  // 앵커 파일이 다른 루트를 가지면 실패.
  assert.ok(!verify(p, [{ batchId: p.batchId!, root: "ff".repeat(32) }]).ok);
  // 앵커 대상 없음.
  assert.equal((await t.ledger.anchor()).count, 0);

  // 스크립트 독립 실행.
  const pp = join(t.dir, "proof.json"), tp = join(t.dir, "tampered.json"), ap = join(t.dir, "anchors.json");
  writeFileSync(pp, JSON.stringify(p)); writeFileSync(tp, JSON.stringify(tampered));
  const ok = spawnSync(process.execPath, [SCRIPT, pp, ap], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr); assert.match(ok.stdout, /\nOK\n$/);
  const bad = spawnSync(process.execPath, [SCRIPT, tp, ap], { encoding: "utf8" });
  assert.equal(bad.status, 1); assert.match(bad.stdout, /FAIL leafHash/);
});

test("기록 사슬: seq는 단조, prevRecordHash가 앞 기록의 leafHash와 이어진다. tx가 실패하면 기록도 남지 않는다", () => {
  const t = newLedger();
  for (let i = 0; i < 3; i++) t.add();
  assert.throws(() => t.ledger.tx(() => { t.ledger.append({ kind: "PAYMENT_REQUEST", mandateId: "mnd_test", principalId: "u_demo", extra: {} }); throw new Error("뒤에서 실패"); }));
  t.add();
  const recs = t.ledger.listRecords("u_demo", { mandateId: "mnd_test" });
  assert.deepEqual(recs.map((r) => r.seq), [1, 2, 3, 4]);
  assert.equal(recs[0]!.prevRecordHash, "0".repeat(64));
  for (let i = 1; i < recs.length; i++) assert.equal(recs[i]!.prevRecordHash, recs[i - 1]!.leafHash);
  for (const r of recs) { const { leafHash, batchId: _b, ...record } = r; assert.equal(hashCanonical(record), leafHash); }
});

test("DB 변조 탐지: 앵커 뒤 sqlite에서 기록을 UPDATE하면 proof 검증이 실패한다(leafHash까지 맞춰도 root가 다르다)", async () => {
  const t = newLedger(), U = "u_demo";
  const denied = t.add(80_000, "DENIED"); t.add(); t.add(); t.add();
  assert.equal((await t.ledger.anchor()).count, 4);
  const anchors = JSON.parse(readFileSync(join(t.dir, "anchors.json"), "utf8"));
  assert.ok(verify(await t.ledger.proof(U, denied.recordId), anchors).ok, "변조 전 OK");

  // 1) 거절 기록을 DB에서 승인으로 고침 → leaf 불일치.
  t.ledger.db.prepare("UPDATE records SET body = json_set(body, '$.decision', 'APPROVED') WHERE record_id = ?").run(denied.recordId);
  const p1 = await t.ledger.proof(U, denied.recordId);
  const v1 = verify(p1, anchors); assert.ok(!v1.ok); assert.ok(!v1.steps[0]!.ok, "leafHash 단계 실패");
  // 2) leaf_hash 컬럼까지 맞춰 고침 → leaf는 맞지만 root 불일치.
  t.ledger.db.prepare("UPDATE records SET leaf_hash = ? WHERE record_id = ?").run(hashCanonical(p1.record), denied.recordId);
  const p2 = await t.ledger.proof(U, denied.recordId);
  const v2 = verify(p2, anchors); assert.ok(!v2.ok); assert.ok(v2.steps[0]!.ok && !v2.steps[1]!.ok, "root 단계 실패");
  // 스크립트도 같은 판정.
  const tp = join(t.dir, "tampered-db.json"); writeFileSync(tp, JSON.stringify(p2));
  assert.equal(spawnSync(process.execPath, [SCRIPT, tp, join(t.dir, "anchors.json")], { encoding: "utf8" }).status, 1);
});

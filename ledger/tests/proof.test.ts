// 포함 증명: 성공, 변조 탐지, 다른 배치 proof, 스크립트 독립 실행.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp, DELEGATION, navReq, transferReq } from "./helper.ts";
import { verify } from "../scripts/verify-proof.ts";
import { merkleProof, merkleRoot, verifyProof, canonical } from "../src/canon.ts";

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
  const t = await startApp();
  try {
    const dlg = (await t.api("POST", "/delegations", DELEGATION)).body.delegation;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await t.api("POST", "/actions/request", navReq(dlg.delegationId))).body.recordId);
    const q = await t.api("POST", "/actions/request", transferReq(dlg.delegationId));
    const c = await t.api("POST", `/actions/${q.body.recordId}/confirm`, { nonce: crypto.randomUUID() });
    assert.ok(c.body.executionToken);
    // 앵커 전: UNANCHORED, 실행은 막히지 않았다(토큰 발급됨).
    const before = await t.api("GET", `/records/${ids[1]}/proof`);
    assert.equal(before.body.anchor.status, "UNANCHORED"); assert.equal(before.body.batchId, null);
    assert.ok(!verify(before.body, []).ok);

    const a1 = await t.api("POST", "/anchor", {});
    assert.equal(a1.status, 200); assert.equal(a1.body.count, 5); // REQUEST×4 + CONFIRM
    const p = await t.api("GET", `/records/${ids[1]}/proof`);
    assert.equal(p.body.anchor.status, "ANCHORED"); assert.equal(p.body.batchId, a1.body.batchId);
    const anchors = JSON.parse(readFileSync(join(t.dir, "anchors.json"), "utf8"));
    assert.equal(anchors[0].root, a1.body.root);
    assert.ok(verify(p.body, anchors).ok, "성공");

    // 기록 한 필드 변조 → leafHash 불일치.
    const tampered = structuredClone(p.body); tampered.record.params.targetElementId = "btn-transfer-submit";
    const v1 = verify(tampered, anchors); assert.ok(!v1.ok); assert.ok(!v1.steps[0]!.ok);
    const tampered2 = structuredClone(p.body); tampered2.record.policyCheck.result = "DENY";
    assert.ok(!verify(tampered2, anchors).ok);
    // leafHash까지 맞춰 바꿔도 루트가 어긋난다.
    const { hashCanonical } = await import("../src/canon.ts");
    const tampered3 = structuredClone(tampered); tampered3.leafHash = hashCanonical(tampered3.record);
    const v3 = verify(tampered3, anchors); assert.ok(v3.steps[0]!.ok && !v3.steps[1]!.ok);

    // 두 번째 배치. 첫 배치 기록에 두 번째 배치 proof를 붙이면 실패.
    await t.api("POST", `/actions/${q.body.recordId}/result`, { executionToken: c.body.executionToken, resultHash: "h", status: "DONE" });
    const extra = (await t.api("POST", "/actions/request", navReq(dlg.delegationId))).body.recordId;
    const a2 = await t.api("POST", "/anchor", {});
    assert.equal(a2.body.count, 2);
    const p2 = await t.api("GET", `/records/${extra}/proof`);
    const anchors2 = JSON.parse(readFileSync(join(t.dir, "anchors.json"), "utf8"));
    assert.ok(verify(p2.body, anchors2).ok);
    const crossed = { ...p.body, proof: p2.body.proof, merkleRoot: p2.body.merkleRoot, batchId: p2.body.batchId };
    const vc = verify(crossed, anchors2); assert.ok(!vc.ok); assert.ok(vc.steps[0]!.ok && !vc.steps[1]!.ok);
    // 앵커 파일이 다른 루트를 가지면 실패.
    assert.ok(!verify(p.body, [{ batchId: p.body.batchId, root: "ff".repeat(32) }]).ok);
    // 앵커 대상 없음.
    assert.equal((await t.api("POST", "/anchor", {})).body.count, 0);

    // 스크립트 독립 실행.
    const pp = join(t.dir, "proof.json"), tp = join(t.dir, "tampered.json"), ap = join(t.dir, "anchors.json");
    writeFileSync(pp, JSON.stringify(p.body)); writeFileSync(tp, JSON.stringify(tampered));
    const ok = spawnSync(process.execPath, [SCRIPT, pp, ap], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr); assert.match(ok.stdout, /\nOK\n$/);
    const bad = spawnSync(process.execPath, [SCRIPT, tp, ap], { encoding: "utf8" });
    assert.equal(bad.status, 1); assert.match(bad.stdout, /FAIL leafHash/);
  } finally { await t.close(); }
});

test("기록 체인: prevRecordHash가 앞 기록의 leafHash와 이어진다", async () => {
  const t = await startApp();
  try {
    const dlg = (await t.api("POST", "/delegations", DELEGATION)).body.delegation;
    for (let i = 0; i < 3; i++) await t.api("POST", "/actions/request", navReq(dlg.delegationId));
    const recs = (await t.api("GET", `/records?delegationId=${dlg.delegationId}`)).body.records;
    assert.equal(recs[0].prevRecordHash, "0".repeat(64));
    for (let i = 1; i < recs.length; i++) assert.equal(recs[i].prevRecordHash, recs[i - 1].leafHash);
  } finally { await t.close(); }
});

test("DB 변조 탐지: 앵커 뒤 sqlite에서 기록 컬럼을 UPDATE하면 proof 검증이 실패한다(leafHash까지 맞춰도 root가 다르다)", async () => {
  const t = await startApp();
  try {
    const dlg = (await t.api("POST", "/delegations", DELEGATION)).body.delegation;
    const q = await t.api("POST", "/actions/request", transferReq(dlg.delegationId));
    const c = await t.api("POST", `/actions/${q.body.recordId}/confirm`, { nonce: crypto.randomUUID() });
    const d = await t.api("POST", `/actions/${q.body.recordId}/result`, { executionToken: c.body.executionToken, resultHash: "honest-hash", status: "DONE" });
    await t.api("POST", "/actions/request", navReq(dlg.delegationId));
    assert.equal((await t.api("POST", "/anchor", {})).body.count, 4);
    const anchors = JSON.parse(readFileSync(join(t.dir, "anchors.json"), "utf8"));
    assert.ok(verify((await t.api("GET", `/records/${q.body.recordId}/proof`)).body, anchors).ok, "변조 전 OK");

    // 1) params.amountKrw를 DB에서 고침 → leaf 불일치.
    t.ledger.db.prepare("UPDATE records SET body = json_set(body, '$.params.amountKrw', 3000000) WHERE record_id = ?").run(q.body.recordId);
    const p1 = (await t.api("GET", `/records/${q.body.recordId}/proof`)).body;
    const v1 = verify(p1, anchors); assert.ok(!v1.ok); assert.ok(!v1.steps[0]!.ok, "leafHash 단계 실패");
    // 2) leaf_hash 컬럼까지 맞춰 고침 → leaf는 맞지만 root 불일치.
    const { hashCanonical } = await import("../src/canon.ts");
    t.ledger.db.prepare("UPDATE records SET leaf_hash = ? WHERE record_id = ?").run(hashCanonical(p1.record), q.body.recordId);
    const p2 = (await t.api("GET", `/records/${q.body.recordId}/proof`)).body;
    const v2 = verify(p2, anchors); assert.ok(!v2.ok); assert.ok(v2.steps[0]!.ok && !v2.steps[1]!.ok, "root 단계 실패");
    // 형제 기록의 proof도 깨진다(변조된 잎이 형제 해시로 들어가므로).
    // 3) RESULT 행의 resultHash 변조도 같은 방식으로 탐지.
    t.ledger.db.prepare("UPDATE records SET body = json_set(body, '$.resultHash', 'forged') WHERE record_id = ?").run(d.body.resultRecordId);
    const v3 = verify((await t.api("GET", `/records/${d.body.resultRecordId}/proof`)).body, anchors); assert.ok(!v3.ok && !v3.steps[0]!.ok);
    // 스크립트도 같은 판정.
    const tp = join(t.dir, "tampered-db.json"); writeFileSync(tp, JSON.stringify(p2));
    assert.equal(spawnSync(process.execPath, [SCRIPT, tp, join(t.dir, "anchors.json")], { encoding: "utf8" }).status, 1);
  } finally { await t.close(); }
});

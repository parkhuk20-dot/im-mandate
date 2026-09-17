// EVM 어댑터의 순수 부분: selector 상수, ref 파싱, 환경변수 선택, RPC 없을 때 실패(503 경로). 하드햇 노드 없이 돈다.
// 실제 체인 왕복은 scripts/anchor-demo.ts로 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import { id, Interface } from "ethers";
import { batchKey, parseEvmRef, ROOTS_SELECTOR, STATUS_SELECTOR, readChainMandateStatus, readChainRoot, sha256 } from "../src/canon.ts";
import { MANDATES_SELECTOR } from "../src/verify.ts";
import { anchorFromEnv, EvmAnchorAdapter, FileAnchorAdapter, HARDHAT_ACCOUNT0_KEY, ANCHOR_ABI } from "../src/anchor.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("ROOTS_SELECTOR는 keccak256('roots(bytes32)')[0:4]와 같고 ABI 인코딩과 일치한다", () => {
  assert.equal(ROOTS_SELECTOR, id("roots(bytes32)").slice(0, 10));
  const data = new Interface(ANCHOR_ABI).encodeFunctionData("roots", [batchKey("batch_x")]);
  assert.equal(data, ROOTS_SELECTOR + batchKey("batch_x").slice(2));
  assert.equal(batchKey("batch_x"), "0x" + sha256("batch_x"));
});

test("STATUS_SELECTOR는 keccak256('status(bytes32)')[0:4]와 같고, ABI에 되돌리는 함수가 없다", () => {
  assert.equal(STATUS_SELECTOR, id("status(bytes32)").slice(0, 10));
  assert.equal(MANDATES_SELECTOR, id("mandates(bytes32)").slice(0, 10)); // 브라우저 검증기가 철회 시각을 읽는 데 쓴다
  const h = sha256("mandate");
  const iface = new Interface(ANCHOR_ABI);
  assert.equal(iface.encodeFunctionData("status", ["0x" + h]), STATUS_SELECTOR + h);
  const fns: string[] = []; iface.forEachFunction((f) => fns.push(f.name));
  assert.deepEqual(fns.sort(), ["anchor", "register", "revoke", "roots", "status"]);
});

test("File 어댑터 철회 레지스트리: UNKNOWN → ACTIVE → REVOKED 단방향, 상태 파일은 앵커·DB와 다른 파일", async () => {
  const dir = mkdtempSync(join(tmpdir(), "im-mandate-reg-"));
  const a = new FileAnchorAdapter(join(dir, "anchors.json")), h = sha256("m1");
  assert.equal(a.mandatesPath, join(dir, "anchors.mandates.json"));
  assert.equal(await a.mandateStatus(h), "UNKNOWN");
  await assert.rejects(a.revokeMandate(h), /UNKNOWN/);          // 등록 안 된 것은 철회 못 한다
  await assert.rejects(a.registerMandate("not-a-hash"));
  await a.registerMandate(h);
  assert.equal(await a.mandateStatus(h), "ACTIVE");
  await assert.rejects(a.registerMandate(h), /ACTIVE/);          // 중복 등록 불가
  await a.revokeMandate(h);
  assert.equal(await a.mandateStatus(h), "REVOKED");
  await assert.rejects(a.registerMandate(h), /REVOKED/);         // 철회된 해시를 다시 ACTIVE로 만들 수 없다
  await assert.rejects(a.revokeMandate(h), /REVOKED/);
  assert.equal(await new FileAnchorAdapter(join(dir, "anchors.json")).mandateStatus(h), "REVOKED"); // 파일에 남는다
  assert.equal(await a.get("batch_none"), null);                 // 앵커 파일 형식은 그대로
});

test("anchor.ref 파싱", () => {
  const addr = "0x5FbDB2315678afecb367f032d93F642f64180aa3", tx = "0x" + "ab".repeat(32);
  assert.deepEqual(parseEvmRef(`evm:31337:${addr}:batch_1@block 7 tx ${tx}`), { chainId: 31337, address: addr, batchId: "batch_1", blockNumber: 7, txHash: tx });
  assert.equal(parseEvmRef("file:/x/anchors.json#batch_1"), null);
});

test("어댑터 선택: 기본 file, chain.json이 있으면 evm, ANCHOR_MODE가 우선, evm인데 주소 없으면 오류", () => {
  const dir = mkdtempSync(join(tmpdir(), "im-mandate-evm-"));
  assert.equal(anchorFromEnv(dir, {}).mode, "file");
  assert.ok(anchorFromEnv(dir, {}).adapter instanceof FileAnchorAdapter);
  assert.throws(() => anchorFromEnv(dir, { ANCHOR_MODE: "evm" }), /chain\.json/);
  writeFileSync(join(dir, "chain.json"), JSON.stringify({ rpcUrl: "http://127.0.0.1:1", address: "0x" + "11".repeat(20), chainId: 31337 }));
  const e = anchorFromEnv(dir, {});
  assert.equal(e.mode, "evm"); assert.ok(e.adapter instanceof EvmAnchorAdapter); assert.match(e.detail, /127\.0\.0\.1:1/);
  assert.equal(anchorFromEnv(dir, { ANCHOR_MODE: "file" }).mode, "file");
  assert.match(anchorFromEnv(dir, { ANCHOR_RPC_URL: "http://127.0.0.1:2", ANCHOR_CONTRACT: "0x" + "22".repeat(20) }).detail, /127\.0\.0\.1:2 0x2222/);
  assert.equal(HARDHAT_ACCOUNT0_KEY.length, 66);
});

test("RPC가 죽어 있으면 submit·get·readChainRoot가 던진다(서버는 503, 기록 UNANCHORED)", async () => {
  const a = new EvmAnchorAdapter({ rpcUrl: "http://127.0.0.1:1", address: "0x" + "11".repeat(20), signerKey: HARDHAT_ACCOUNT0_KEY, chainId: 31337, timeoutMs: 3000 });
  await assert.rejects(a.submit({ batchId: "b", root: "ab".repeat(32), timestamp: "2026-09-17T00:00:00+09:00", submitter: "x" }));
  await assert.rejects(a.get("b"));
  await assert.rejects(readChainRoot("http://127.0.0.1:1", "0x" + "11".repeat(20), "b"));
  // 위임장 상태도 마찬가지: 읽지 못하면 던진다 → 게이트웨이는 CHAIN_UNAVAILABLE로 거절한다.
  await assert.rejects(a.registerMandate(sha256("m")));
  await assert.rejects(a.mandateStatus(sha256("m")));
  await assert.rejects(readChainMandateStatus("http://127.0.0.1:1", "0x" + "11".repeat(20), sha256("m")));
});

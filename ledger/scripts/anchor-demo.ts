// 한 번에: 하드햇 노드 띄우기 → 배포 → 기록 만들기 → EVM 앵커 → proof → verify-proof(독립) → 변조본 재검증.
// 사용: npm run anchor-demo. 임시 디렉터리를 쓰므로 data/는 건드리지 않는다. 모의(로컬 EVM).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deploy } from "./deploy.ts";
import { EvmAnchorAdapter, HARDHAT_ACCOUNT0_KEY } from "../src/anchor.ts";
import { Ledger } from "../src/ledger.ts";
import { hashCanonical } from "../src/canon.ts";

const CHAIN_DIR = fileURLToPath(new URL("../chain/", import.meta.url));
const VERIFY = fileURLToPath(new URL("./verify-proof.ts", import.meta.url));
const RPC = process.env.ANCHOR_RPC_URL ?? "http://127.0.0.1:8545";
const log = (s: string) => console.log(`[demo] ${s}`);

async function rpcReady(url: string, ms = 30_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }); if (r.ok) return; } catch {}
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw new Error(`RPC ${url} 응답 없음`);
}

const node = spawn("npx", ["hardhat", "node"], { cwd: CHAIN_DIR, stdio: ["ignore", "pipe", "pipe"], detached: true });
node.stderr.on("data", (d) => process.stderr.write(`[hardhat] ${d}`));
const stop = () => { try { process.kill(-node.pid!, "SIGTERM"); } catch {} };
process.on("exit", stop);
let exitCode = 1;
try {
  await rpcReady(RPC);
  log(`hardhat node 응답 ${RPC}`);
  const dir = mkdtempSync(join(tmpdir(), "im-guide-anchor-demo-"));
  const chain = await deploy({ rpcUrl: RPC, out: join(dir, "chain.json"), log });
  const adapter = new EvmAnchorAdapter({ rpcUrl: RPC, address: chain.address, signerKey: HARDHAT_ACCOUNT0_KEY, chainId: chain.chainId });
  const ledger = new Ledger({ dbPath: join(dir, "ledger.db"), issuerKeyPath: join(dir, "issuer-key.pem"), anchor: adapter });
  const dlg = ledger.createDelegation("u_demo", {
    agentId: "im-guide-agent", allowedActions: ["navigate", "submit_transfer"], limits: { perTransactionKrw: 50_000, monthlyKrw: 200_000 },
    allowedPayees: [{ payeeId: "p-daughter" }], allowedAccounts: ["acc-1"], validFrom: "2026-01-01T00:00:00+09:00", validUntil: "2027-01-01T00:00:00+09:00",
  });
  const home = { screen: "home", elements: [{ id: "btn-home-transfer", kind: "button", disabled: false }], data: {} };
  const nav = ledger.requestAction("u_demo", { delegationId: dlg.delegationId, nonce: "n1", action: "navigate", params: { targetElementId: "btn-home-transfer" }, screen: home, guide: { model: "mock", promptHash: "", targetElementId: "btn-home-transfer", guidance: "돈 보내기를 누르세요", risk: "NONE" } });
  const confirmScreen = { screen: "transfer-confirm", elements: [{ id: "btn-transfer-submit", kind: "button", disabled: false }], data: { draft: { accountId: "acc-1", payeeId: "p-daughter", amountKrw: 30_000, billId: null } } };
  const q = ledger.requestAction("u_demo", { delegationId: dlg.delegationId, nonce: "n2", action: "submit_transfer", params: { accountId: "acc-1", payeeId: "p-daughter", amountKrw: 30_000, targetElementId: "btn-transfer-submit" }, screen: confirmScreen, guide: { model: "mock", promptHash: "", targetElementId: "btn-transfer-submit", guidance: "보내기", risk: "MONEY" } });
  const c = ledger.confirmAction("u_demo", q.recordId, "n3") as { executionToken: string };
  ledger.recordResult("u_demo", q.recordId, c.executionToken, "demo-result-hash", "DONE");
  log(`기록 4건(REQUEST×2, CONFIRM, RESULT). navigate=${nav.decision}, transfer=${q.decision}→CONFIRMED→DONE`);

  const a = await ledger.anchor();
  log(`EVM 앵커: batch=${a.batchId} root=${a.root} count=${a.count}`);
  const onChain = await adapter.get(a.batchId!);
  log(`체인에서 읽음: root=${onChain?.root} submitter=${onChain?.submitter} at ${onChain?.timestamp}`);

  const p = await ledger.proof("u_demo", q.recordId);
  log(`proof: anchor=${p.anchor.status} ref=${(p.anchor as { ref?: string }).ref}`);
  const proofPath = join(dir, "proof.json"); writeFileSync(proofPath, JSON.stringify(p, null, 2));
  const tampered = structuredClone(p) as typeof p & { record: { params: { amountKrw: number } } };
  tampered.record.params.amountKrw = 3_000_000; tampered.leafHash = hashCanonical(tampered.record); // leafHash까지 맞춰도 루트가 어긋난다
  const tamperedPath = join(dir, "tampered.json"); writeFileSync(tamperedPath, JSON.stringify(tampered));

  const run = (label: string, file: string) => {
    const r = spawnSync(process.execPath, [VERIFY, file, RPC], { encoding: "utf8" });
    console.log(`--- verify-proof ${label} (exit ${r.status}) ---\n${r.stdout}${r.stderr}`);
    return r.status;
  };
  const okExit = run("원본", proofPath), badExit = run("변조본(금액 300만 원)", tamperedPath);
  exitCode = okExit === 0 && badExit === 1 ? 0 : 1;
  log(exitCode === 0 ? "성공: 원본 OK(exit 0), 변조본 FAIL(exit 1)" : `실패: 원본 exit ${okExit}, 변조본 exit ${badExit}`);
  log(`산출물: ${dir}`);
} catch (e) {
  console.error("[demo] 실패:", (e as Error).message);
} finally {
  stop();
  process.exit(exitCode);
}

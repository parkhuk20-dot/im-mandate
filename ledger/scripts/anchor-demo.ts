// 한 번에: 하드햇 노드 띄우기 → MandateRegistry 배포 → 위임장 해시 등록·철회(단방향) → 기록 만들기 → EVM 앵커 → proof → verify-proof(독립) → 변조본 재검증.
// 사용: npm run anchor-demo. 임시 디렉터리를 쓰므로 data/는 건드리지 않는다. 모의(로컬 EVM).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deploy } from "./deploy.ts";
import { EvmAnchorAdapter, HARDHAT_ACCOUNT0_KEY } from "../src/anchor.ts";
import { Ledger } from "../src/ledger.ts";
import { hashCanonical, readChainMandateStatus, sha256 } from "../src/canon.ts";
const NPX = process.platform === "win32" ? "npx.cmd" : "npx"; // 윈도우는 npx.cmd로만 실행된다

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

// 8545를 다른 세션이 쓰고 있으면 ANCHOR_RPC_URL=http://127.0.0.1:8546 처럼 포트를 바꿔 돌린다.
const node = spawn(NPX, ["hardhat", "node", "--port", new URL(RPC).port || "8545"], { cwd: CHAIN_DIR, stdio: ["ignore", "pipe", "pipe"], detached: true });
node.stderr.on("data", (d) => process.stderr.write(`[hardhat] ${d}`));
const stop = () => { try { process.kill(-node.pid!, "SIGTERM"); } catch {} };
process.on("exit", stop);
let exitCode = 1;
try {
  await rpcReady(RPC);
  log(`hardhat node 응답 ${RPC}`);
  const dir = mkdtempSync(join(tmpdir(), "im-mandate-anchor-demo-"));
  const chain = await deploy({ rpcUrl: RPC, out: join(dir, "chain.json"), log });
  const adapter = new EvmAnchorAdapter({ rpcUrl: RPC, address: chain.address, signerKey: HARDHAT_ACCOUNT0_KEY, chainId: chain.chainId });
  const ledger = new Ledger({ dbPath: join(dir, "ledger.db"), anchor: adapter });

  // 위임장 해시의 상태: 등록 → ACTIVE → 철회 → REVOKED. 되돌릴 수 없다. 체인에는 해시와 상태만 올라간다.
  const mandateHash = sha256("demo-mandate-" + Date.now());
  const chainStatus = async () => (await readChainMandateStatus(RPC, chain.address, mandateHash)).status; // ethers 없이 fetch로 직접 읽는다
  log(`위임장 ${mandateHash.slice(0, 12)}… 등록 전: ${await chainStatus()}`);
  log(`register: ${(await adapter.registerMandate(mandateHash)).ref}`);
  const s1 = await chainStatus();
  await adapter.revokeMandate(mandateHash);
  const s2 = await chainStatus();
  const reRegister = await adapter.registerMandate(mandateHash).then(() => "성공(잘못됨)", () => "거절됨");
  log(`상태: 등록 후 ${s1} → 철회 후 ${s2}, 철회된 해시 재등록: ${reRegister}, 어댑터가 읽은 상태: ${await adapter.mandateStatus(mandateHash)}`);
  if (s1 !== "ACTIVE" || s2 !== "REVOKED" || reRegister !== "거절됨") throw new Error("철회 레지스트리 동작이 기대와 다르다");

  const add = (totalKrw: number, decision: string) => ledger.tx(() => ledger.append({ kind: "PAYMENT_REQUEST", mandateId: "mnd_demo", principalId: "u_demo", paymentId: "pay_demo_" + totalKrw, extra: { mandateHash, merchantId: "delivery-mock", totalKrw, decision } })).record;
  add(11_500, "APPROVED"); const q = add(80_000, "DENIED"); add(32_000, "APPROVED");
  log("기록 3건(PAYMENT_REQUEST: 승인 11,500 / 거절 80,000 / 승인 32,000)");

  const a = await ledger.anchor();
  log(`EVM 앵커: batch=${a.batchId} root=${a.root} count=${a.count}`);
  const onChain = await adapter.get(a.batchId!);
  log(`체인에서 읽음: root=${onChain?.root} submitter=${onChain?.submitter} at ${onChain?.timestamp}`);

  const p = await ledger.proof("u_demo", q.recordId);
  log(`proof: anchor=${p.anchor.status} ref=${(p.anchor as { ref?: string }).ref}`);
  const proofPath = join(dir, "proof.json"); writeFileSync(proofPath, JSON.stringify(p, null, 2));
  const tampered = structuredClone(p);
  tampered.record.decision = "APPROVED"; tampered.leafHash = hashCanonical(tampered.record); // 거절을 승인으로 고치고 leafHash까지 맞춰도 루트가 어긋난다
  const tamperedPath = join(dir, "tampered.json"); writeFileSync(tamperedPath, JSON.stringify(tampered));

  const run = (label: string, file: string) => {
    const r = spawnSync(process.execPath, [VERIFY, file, RPC], { encoding: "utf8" });
    console.log(`--- verify-proof ${label} (exit ${r.status}) ---\n${r.stdout}${r.stderr}`);
    return r.status;
  };
  const okExit = run("원본", proofPath), badExit = run("변조본(거절 → 승인)", tamperedPath);
  exitCode = okExit === 0 && badExit === 1 ? 0 : 1;
  log(exitCode === 0 ? "성공: 원본 OK(exit 0), 변조본 FAIL(exit 1)" : `실패: 원본 exit ${okExit}, 변조본 exit ${badExit}`);
  log(`산출물: ${dir}`);
} catch (e) {
  console.error("[demo] 실패:", (e as Error).message);
} finally {
  stop();
  process.exit(exitCode);
}

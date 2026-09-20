// MandateRegistry 배포. 로컬 Hardhat 노드(npm run chain)가 떠 있어야 한다. 모의.
// 사용: node scripts/deploy.ts  (환경변수 ANCHOR_RPC_URL, ANCHOR_SIGNER_KEY, ANCHOR_CHAIN_ID; 결과는 ledger/data/chain.json)
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ContractFactory, JsonRpcProvider, Network, Wallet } from "ethers";
import { HARDHAT_ACCOUNT0_KEY } from "../src/anchor.ts";
const NPX = process.platform === "win32" ? "npx.cmd" : "npx"; // 윈도우는 npx.cmd로만 실행된다

const CHAIN_DIR = fileURLToPath(new URL("../chain/", import.meta.url));
const ARTIFACT = `${CHAIN_DIR}artifacts/contracts/MandateRegistry.sol/MandateRegistry.json`;

export async function deploy(opts: { rpcUrl?: string; signerKey?: string; chainId?: number; out: string; log?: (s: string) => void } ) {
  const log = opts.log ?? (() => {});
  const rpcUrl = opts.rpcUrl ?? "http://127.0.0.1:8545", chainId = opts.chainId ?? 31337;
  const c = spawnSync(NPX, ["hardhat", "compile"], { cwd: CHAIN_DIR, encoding: "utf8" });
  if (c.status !== 0) throw new Error("hardhat compile 실패: " + c.stderr + c.stdout);
  const art = JSON.parse(readFileSync(ARTIFACT, "utf8")) as { abi: unknown[]; bytecode: string };
  const provider = new JsonRpcProvider(rpcUrl, chainId, { staticNetwork: new Network("local", chainId) });
  const wallet = new Wallet(opts.signerKey ?? HARDHAT_ACCOUNT0_KEY, provider);
  const contract = await new ContractFactory(art.abi as never, art.bytecode, wallet).deploy();
  const rc = await contract.deploymentTransaction()!.wait();
  const address = await contract.getAddress();
  const info = { rpcUrl, chainId, address, deployer: wallet.address, txHash: rc!.hash, blockNumber: rc!.blockNumber, deployedAt: new Date().toISOString() };
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, JSON.stringify(info, null, 2) + "\n");
  log(`MandateRegistry 배포: ${address} (chainId ${chainId}, block ${info.blockNumber}) → ${opts.out}`);
  return info;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = fileURLToPath(new URL("../data/chain.json", import.meta.url));
  deploy({ rpcUrl: process.env.ANCHOR_RPC_URL, signerKey: process.env.ANCHOR_SIGNER_KEY, chainId: process.env.ANCHOR_CHAIN_ID ? Number(process.env.ANCHOR_CHAIN_ID) : undefined, out, log: console.log })
    .catch((e) => { console.error("배포 실패:", (e as Error).message); process.exit(1); });
}

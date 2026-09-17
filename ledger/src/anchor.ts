// 앵커 어댑터. 3단계 = 로컬 파일. 4단계에서 로컬 EVM 컨트랙트(batchId → root, timestamp, submitter)로 교체한다.
// 모의다. 실제 체인과 연결되지 않는다.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { JsonRpcProvider, Wallet, Contract, Network } from "ethers";
import { batchKey } from "./canon.ts";
import { dirname } from "node:path";

export type AnchorEntry = { batchId: string; root: string; timestamp: string; submitter: string };
export interface AnchorAdapter {
  submit(entry: AnchorEntry): Promise<{ ref: string }>;
  get(batchId: string): Promise<AnchorEntry | null>;
}

export class FileAnchorAdapter implements AnchorAdapter {
  private path: string;
  constructor(path: string) { this.path = path; }
  private readAll(): AnchorEntry[] {
    return existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as AnchorEntry[]) : [];
  }
  async submit(entry: AnchorEntry) {
    const all = this.readAll();
    if (all.some((a) => a.batchId === entry.batchId)) throw new Error(`batch already anchored: ${entry.batchId}`);
    all.push(entry);
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(all, null, 2) + "\n");
    return { ref: `file:${this.path}#${entry.batchId}` };
  }
  async get(batchId: string) {
    return this.readAll().find((a) => a.batchId === batchId) ?? null;
  }
}

// ---------- 로컬 EVM(Hardhat) 어댑터 ----------
// 체인에는 (batchKey, root, timestamp, submitter)만 올라간다. 기록 본문·개인정보·금액은 올라가지 않는다.
// 하드햇 기본 계정 0의 키는 공개된 테스트 키다. 로컬 시연 전용이며 실제 자산과 무관하다.
export const HARDHAT_ACCOUNT0_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
export const ANCHOR_ABI = [
  "function anchor(bytes32 batchId, bytes32 root)",
  "function roots(bytes32) view returns (bytes32 root, uint256 timestamp, address submitter)",
  "event Anchored(bytes32 indexed batchId, bytes32 root, uint256 timestamp, address submitter)",
];
export type EvmConfig = { rpcUrl: string; address: string; signerKey: string; chainId: number; timeoutMs?: number };

export class EvmAnchorAdapter implements AnchorAdapter {
  private cfg: EvmConfig;
  private contract: Contract;
  constructor(cfg: EvmConfig) {
    this.cfg = cfg;
    // staticNetwork: RPC가 죽어 있어도 네트워크 감지 재시도로 매달리지 않고 호출 자체가 실패한다.
    const provider = new JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: new Network("local", cfg.chainId) });
    this.contract = new Contract(cfg.address, ANCHOR_ABI, new Wallet(cfg.signerKey, provider));
  }
  private withTimeout<T>(p: Promise<T>): Promise<T> {
    const ms = this.cfg.timeoutMs ?? 15_000;
    return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`anchor rpc timeout ${ms}ms`)), ms).unref())]);
  }
  async submit(entry: AnchorEntry) {
    const tx = await this.withTimeout(this.contract.anchor!(batchKey(entry.batchId), "0x" + entry.root));
    const rc = (await this.withTimeout(tx.wait())) as { blockNumber: number; hash: string };
    return { ref: `evm:${this.cfg.chainId}:${this.cfg.address}:${entry.batchId}@block ${rc.blockNumber} tx ${rc.hash}` };
  }
  async get(batchId: string) {
    const [root, ts, submitter] = (await this.withTimeout(this.contract.roots!(batchKey(batchId)))) as [string, bigint, string];
    if (/^0x0*$/.test(root)) return null;
    return { batchId, root: root.slice(2), timestamp: new Date(Number(ts) * 1000).toISOString(), submitter };
  }
}

// 서버 시작 시 어댑터 선택. ANCHOR_MODE=evm|file. 미지정이면 ANCHOR_RPC_URL/ANCHOR_CONTRACT 환경변수나 data/chain.json이 있을 때 evm.
export function anchorFromEnv(dataDir: string, env = process.env): { mode: "evm" | "file"; adapter: AnchorAdapter; detail: string } {
  const chainPath = `${dataDir}/chain.json`;
  const chain = existsSync(chainPath) ? (JSON.parse(readFileSync(chainPath, "utf8")) as { rpcUrl: string; address: string; chainId: number }) : null;
  const mode = env.ANCHOR_MODE ?? (env.ANCHOR_RPC_URL || env.ANCHOR_CONTRACT || chain ? "evm" : "file");
  if (mode !== "evm") return { mode: "file", adapter: new FileAnchorAdapter(`${dataDir}/anchors.json`), detail: `${dataDir}/anchors.json` };
  const address = env.ANCHOR_CONTRACT ?? chain?.address;
  if (!address) throw new Error("ANCHOR_MODE=evm인데 ANCHOR_CONTRACT도 data/chain.json도 없다. npm run chain:deploy 먼저.");
  const cfg: EvmConfig = { rpcUrl: env.ANCHOR_RPC_URL ?? chain?.rpcUrl ?? "http://127.0.0.1:8545", address, signerKey: env.ANCHOR_SIGNER_KEY ?? HARDHAT_ACCOUNT0_KEY, chainId: Number(env.ANCHOR_CHAIN_ID ?? chain?.chainId ?? 31337) };
  return { mode: "evm", adapter: new EvmAnchorAdapter(cfg), detail: `${cfg.rpcUrl} ${cfg.address} chainId=${cfg.chainId}` };
}

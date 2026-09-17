// 앵커 어댑터 = 기록 묶음의 Merkle Root + 위임장 해시의 상태(철회 레지스트리). 파일 또는 로컬 EVM(MandateRegistry). docs/spec.md 7절.
// 모의다. 실제 체인과 연결되지 않는다. 위임장 본문·개인정보·금액·가맹점명은 여기로 오지 않는다(해시와 상태만).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { JsonRpcProvider, Wallet, Contract, Network } from "ethers";
import { batchKey, nowKst, type MandateChainStatus } from "./canon.ts";
import { dirname } from "node:path";

export type AnchorEntry = { batchId: string; root: string; timestamp: string; submitter: string };
export interface AnchorAdapter {
  submit(entry: AnchorEntry): Promise<{ ref: string }>;
  get(batchId: string): Promise<AnchorEntry | null>;
  // 철회는 단방향이다. REVOKED를 ACTIVE로 되돌리는 메서드는 없다.
  registerMandate(hash: string): Promise<{ ref: string }>;
  revokeMandate(hash: string): Promise<{ ref: string }>;
  mandateStatus(hash: string): Promise<MandateChainStatus>;
}
const HASH = /^[0-9a-f]{64}$/;
const hex32 = (hash: string) => { if (!HASH.test(hash)) throw new Error("mandate hash: sha256 hex 필요"); return "0x" + hash; };

// 위임장 상태는 앵커 파일 옆의 별도 파일(<이름>.mandates.json)에 둔다. 게이트웨이 DB와 다른 파일이라 테스트에서 "은행 DB 밖"을 대신한다.
export class FileAnchorAdapter implements AnchorAdapter {
  private path: string;
  readonly mandatesPath: string;
  constructor(path: string) { this.path = path; this.mandatesPath = path.replace(/\.json$/, "") + ".mandates.json"; }
  private readMandates(): Record<string, { status: "ACTIVE" | "REVOKED"; updatedAt: string }> {
    return existsSync(this.mandatesPath) ? JSON.parse(readFileSync(this.mandatesPath, "utf8")) : {};
  }
  private setMandate(hash: string, from: MandateChainStatus, to: "ACTIVE" | "REVOKED") {
    hex32(hash);
    const all = this.readMandates(), cur = all[hash]?.status ?? "UNKNOWN";
    if (cur !== from) throw new Error(`mandate ${to === "ACTIVE" ? "register" : "revoke"}: 현재 상태 ${cur}`);
    all[hash] = { status: to, updatedAt: nowKst() };
    mkdirSync(dirname(this.mandatesPath), { recursive: true });
    writeFileSync(this.mandatesPath, JSON.stringify(all, null, 2) + "\n");
    return { ref: `file:${this.mandatesPath}#${hash}` };
  }
  async registerMandate(hash: string) { return this.setMandate(hash, "UNKNOWN", "ACTIVE"); }
  async revokeMandate(hash: string) { return this.setMandate(hash, "ACTIVE", "REVOKED"); }
  async mandateStatus(hash: string): Promise<MandateChainStatus> { return this.readMandates()[hash]?.status ?? "UNKNOWN"; }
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
// 체인에는 (batchKey, root, timestamp, submitter)와 (위임장 해시, 상태, 시각, 제출자)만 올라간다. 기록 본문·개인정보·금액은 올라가지 않는다.
// 하드햇 기본 계정 0의 키는 공개된 테스트 키다. 로컬 시연 전용이며 실제 자산과 무관하다.
export const HARDHAT_ACCOUNT0_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
export const ANCHOR_ABI = [
  "function anchor(bytes32 batchId, bytes32 root)",
  "function roots(bytes32) view returns (bytes32 root, uint256 timestamp, address submitter)",
  "event Anchored(bytes32 indexed batchId, bytes32 root, uint256 timestamp, address submitter)",
  "function register(bytes32 mandateHash)",
  "function revoke(bytes32 mandateHash)",
  "function status(bytes32 mandateHash) view returns (uint8)",
  "event MandateRegistered(bytes32 indexed mandateHash, uint256 timestamp, address submitter)",
  "event MandateRevoked(bytes32 indexed mandateHash, uint256 timestamp, address submitter)",
];
export type EvmConfig = { rpcUrl: string; address: string; signerKey: string; chainId: number; timeoutMs?: number };

export class EvmAnchorAdapter implements AnchorAdapter {
  private cfg: EvmConfig;
  private contract: Contract;
  constructor(cfg: EvmConfig) {
    this.cfg = cfg;
    // staticNetwork: RPC가 죽어 있어도 네트워크 감지 재시도로 매달리지 않고 호출 자체가 실패한다.
    // cacheTimeout -1: ethers는 같은 RPC 요청을 250ms 캐시한다. 등록 직후 철회처럼 연달아 보내면 nonce 조회가 캐시돼 "nonce too low"가 난다.
    const provider = new JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: new Network("local", cfg.chainId), cacheTimeout: -1 });
    this.contract = new Contract(cfg.address, ANCHOR_ABI, new Wallet(cfg.signerKey, provider));
  }
  private withTimeout<T>(p: Promise<T>): Promise<T> {
    const ms = this.cfg.timeoutMs ?? 15_000;
    return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`anchor rpc timeout ${ms}ms`)), ms).unref())]);
  }
  // 쓰기는 한 줄로 세운다. 제출자 계정이 하나라 동시에 보내면 같은 nonce를 집어 하나가 실패한다.
  private queue: Promise<unknown> = Promise.resolve();
  private async write(fn: "anchor" | "register" | "revoke", args: string[]) {
    const run = async () => {
      const tx = await this.withTimeout(this.contract[fn]!(...args));
      return (await this.withTimeout(tx.wait())) as { blockNumber: number; hash: string };
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
  async submit(entry: AnchorEntry) {
    const rc = await this.write("anchor", [batchKey(entry.batchId), "0x" + entry.root]);
    return { ref: `evm:${this.cfg.chainId}:${this.cfg.address}:${entry.batchId}@block ${rc.blockNumber} tx ${rc.hash}` };
  }
  private async send(fn: "register" | "revoke", hash: string) {
    const rc = await this.write(fn, [hex32(hash)]);
    return { ref: `evm:${this.cfg.chainId}:${this.cfg.address}:mandate-${hash}@block ${rc.blockNumber} tx ${rc.hash}` };
  }
  registerMandate(hash: string) { return this.send("register", hash); }
  revokeMandate(hash: string) { return this.send("revoke", hash); }
  async mandateStatus(hash: string): Promise<MandateChainStatus> {
    const n = Number(await this.withTimeout(this.contract.status!(hex32(hash))));
    return n === 1 ? "ACTIVE" : n === 2 ? "REVOKED" : "UNKNOWN";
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

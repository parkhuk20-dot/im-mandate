// 원장 핵심: 위임장 발급·철회, 정책 검사, 추가 전용 기록, 배치·포함 증명. 계약: docs/ledger-contract.md
// 모의다. 실제 은행·계좌·체인과 연결되지 않는다. 개인정보(이름·계좌번호)는 받지도 저장하지도 않는다.
import { DatabaseSync } from "node:sqlite";
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { riskOf, FORBIDDEN_TARGET } from "../../agent/src/guide.ts"; // 실행 판단도 안내와 같은 기준(safety 요구사항 1·12)
import { hashCanonical, merkleProof, merkleRoot, monthKeyKst, nowKst, sha256, type ProofStep } from "./canon.ts";
import type { AnchorAdapter } from "./anchor.ts";

export const ACTIONS = ["navigate", "select_account", "select_payee", "enter_amount", "view_balance", "select_bill", "submit_transfer", "submit_bill_payment"] as const;
export type ActionId = (typeof ACTIONS)[number];
export const MONEY_ACTIONS: ReadonlySet<string> = new Set(["submit_transfer", "submit_bill_payment"]);
const REQUIRED: Partial<Record<ActionId, string[]>> = {
  select_account: ["accountId"], select_payee: ["payeeId"], select_bill: ["billId"], enter_amount: ["amountKrw"],
  submit_transfer: ["accountId", "payeeId", "amountKrw"], submit_bill_payment: ["accountId", "billId", "amountKrw"],
};
const GENESIS = "0".repeat(64);

export class LedgerError extends Error {
  status: number; code: string; detail?: string;
  constructor(status: number, code: string, detail?: string) { super(detail ?? code); this.status = status; this.code = code; this.detail = detail; }
}
const fail = (status: number, code: string, detail?: string): never => { throw new LedgerError(status, code, detail); };

export type Risk = "NONE" | "MONEY" | "STOP";
export type Delegation = {
  delegationId: string; principalId: string; agentId: string; allowedActions: ActionId[];
  limits: { perTransactionKrw: number; monthlyKrw: number }; allowedPayees: { payeeId: string }[]; allowedAccounts: string[];
  validFrom: string; validUntil: string; issuedAt: string; hash: string;
  issuerSignature: { alg: "Ed25519"; publicKeyId: string; publicKeyPem: string; sig: string };
  status: "ACTIVE" | "REVOKED"; revokedAt: string | null;
};
export type DelegationInput = Omit<Delegation, "delegationId" | "principalId" | "issuedAt" | "hash" | "issuerSignature" | "status" | "revokedAt">;
export type Params = { accountId?: string; payeeId?: string; amountKrw?: number; billId?: string; targetElementId?: string };
export type Screen = { screen: string; elements: { id: string; kind: string; disabled: boolean }[]; data: { draft?: Record<string, unknown>; bills?: { id: string; amountKrw: number }[] } };
export type Guide = { model: string; promptHash: string; targetElementId: string | null; guidance: string; risk: Risk };
export type ActionRequest = { delegationId: string; nonce: string; action: ActionId; params: Params; screen: Screen; guide: Guide };
export type Decision = "ALLOW" | "NEED_CONFIRM" | "DENY";
export type ConfirmView = { action: ActionId; amountKrw: number; accountId: string; payeeId?: string; billId?: string };
type Verdict = { decision: Decision; reason?: string; serverRisk: Risk; amountKrw?: number; confirmView?: ConfirmView };

// ---------- 정책 검사(순수). 문장·라벨·data의 문자열은 보지 않는다. ----------
const TOKEN_TTL_MS = 10 * 60_000;

export function evaluate(dlg: Delegation, now: string, req: Omit<ActionRequest, "nonce" | "delegationId">, monthlyUsed: number): Verdict {
  const { action, params, screen, guide } = req;
  const target = guide.targetElementId;
  const serverRisk = riskOf(target, guide.risk);
  const deny = (reason: string): Verdict => ({ decision: "DENY", reason, serverRisk });
  if (dlg.status !== "ACTIVE") return deny("DELEGATION_REVOKED");
  const t = Date.parse(now);
  if (t < Date.parse(dlg.validFrom)) return deny("DELEGATION_NOT_YET_VALID");
  if (t >= Date.parse(dlg.validUntil)) return deny("DELEGATION_EXPIRED");
  if (!dlg.allowedActions.includes(action)) return deny("ACTION_NOT_ALLOWED");
  if (params.targetElementId !== undefined && params.targetElementId !== target) return deny("TARGET_MISMATCH");
  if (serverRisk === "STOP") return deny("STOP_TARGET");
  if (target !== null && FORBIDDEN_TARGET.test(target)) return deny("FORBIDDEN_TARGET");
  if (target !== null && !screen.elements.some((e) => e.id === target && !e.disabled)) return deny("ELEMENT_NOT_ON_SCREEN");
  const money = MONEY_ACTIONS.has(action);
  // 돈 동작은 요소 id가 돈 버튼일 때만. 모델이 risk를 MONEY로 올려도 대상 없는·비돈 요소로는 돈 동작을 못 한다(safety 3-b).
  if (money !== (riskOf(target, "NONE") === "MONEY")) return deny("TARGET_ACTION_MISMATCH");
  for (const k of REQUIRED[action] ?? []) if ((params as Record<string, unknown>)[k] === undefined) return deny("MISSING_PARAMS");

  if (money) {
    const draft = screen.data.draft ?? {};
    if (action === "submit_transfer") {
      if (screen.screen !== "transfer-confirm") return deny("SCREEN_MISMATCH");
      if (params.accountId !== draft.accountId || params.payeeId !== draft.payeeId || params.amountKrw !== draft.amountKrw) return deny("DRAFT_MISMATCH");
    } else {
      if (screen.screen !== "bill-confirm") return deny("SCREEN_MISMATCH");
      const bill = (screen.data.bills ?? []).find((b) => b.id === params.billId);
      if (!bill || params.accountId !== draft.accountId || params.billId !== draft.billId || params.amountKrw !== bill.amountKrw) return deny("DRAFT_MISMATCH");
    }
    if (!(params.amountKrw! > 0)) return deny("INVALID_AMOUNT");
  }
  const payee = action === "select_payee" || action === "submit_transfer" ? params.payeeId : action === "select_bill" || action === "submit_bill_payment" ? params.billId : undefined;
  if (payee !== undefined && !dlg.allowedPayees.some((p) => p.payeeId === payee)) return deny("PAYEE_NOT_ALLOWED");
  if ((action === "select_account" || money) && !dlg.allowedAccounts.includes(params.accountId!)) return deny("ACCOUNT_NOT_ALLOWED");
  const amt = money || action === "enter_amount" ? params.amountKrw! : undefined;
  if (amt !== undefined) {
    if (amt > dlg.limits.perTransactionKrw) return deny("PER_TX_LIMIT");
    if (monthlyUsed + amt > dlg.limits.monthlyKrw) return deny("MONTHLY_LIMIT");
  }
  if (!money) return { decision: "ALLOW", serverRisk };
  const confirmView: ConfirmView = { action, amountKrw: params.amountKrw!, accountId: params.accountId!, ...(action === "submit_transfer" ? { payeeId: params.payeeId! } : { billId: params.billId! }) };
  return { decision: "NEED_CONFIRM", serverRisk, amountKrw: params.amountKrw!, confirmView };
}

// ---------- 저장소 ----------
const SCHEMA = `
CREATE TABLE IF NOT EXISTS delegations (
  delegation_id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL,
  status TEXT NOT NULL, revoked_at TEXT, seq INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS records (
  seq INTEGER PRIMARY KEY, record_id TEXT NOT NULL UNIQUE, delegation_id TEXT NOT NULL, principal_id TEXT NOT NULL,
  request_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT, amount_krw INTEGER, month_key TEXT, token_hash TEXT,
  body TEXT NOT NULL, prev_hash TEXT NOT NULL, leaf_hash TEXT NOT NULL UNIQUE, batch_id TEXT, created_at TEXT NOT NULL,
  UNIQUE(request_id, kind));
CREATE INDEX IF NOT EXISTS records_usage ON records(delegation_id, month_key, kind);
CREATE TABLE IF NOT EXISTS nonces (principal_id TEXT NOT NULL, nonce TEXT NOT NULL, PRIMARY KEY(principal_id, nonce));
CREATE TABLE IF NOT EXISTS batches (batch_id TEXT PRIMARY KEY, root TEXT NOT NULL, count INTEGER NOT NULL, created_at TEXT NOT NULL, anchor_ref TEXT NOT NULL);
`;

type Row = { seq: number; record_id: string; delegation_id: string; principal_id: string; request_id: string; kind: string; status: string | null; amount_krw: number | null; token_hash: string | null; body: string; leaf_hash: string; batch_id: string | null; month_key: string | null; created_at: string };

export type LedgerOptions = { dbPath: string; issuerKeyPath: string; anchor: AnchorAdapter; clock?: () => string; submitter?: string };

export class Ledger {
  readonly db: DatabaseSync;
  readonly now: () => string;
  private key: KeyObject;
  private pubPem: string;
  private pubId: string;
  private opts: LedgerOptions;
  constructor(opts: LedgerOptions) {
    this.opts = opts;
    mkdirSync(dirname(opts.dbPath), { recursive: true });
    this.db = new DatabaseSync(opts.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    this.now = opts.clock ?? (() => nowKst());
    this.key = loadOrCreateKey(opts.issuerKeyPath);
    const pub = createPublicKey(this.key);
    this.pubPem = pub.export({ type: "spki", format: "pem" }) as string;
    this.pubId = "k_" + sha256(pub.export({ type: "spki", format: "der" })).slice(0, 16);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  // ---------- 위임장 ----------
  createDelegation(principalId: string, input: DelegationInput): Delegation {
    const core = { delegationId: "dlg_" + randomUUID(), principalId, ...input, issuedAt: this.now() };
    const hash = hashCanonical(core);
    const sig = sign(null, Buffer.from(hash), this.key).toString("base64");
    const dlg: Delegation = { ...core, hash, issuerSignature: { alg: "Ed25519", publicKeyId: this.pubId, publicKeyPem: this.pubPem, sig }, status: "ACTIVE", revokedAt: null };
    this.db.prepare("INSERT INTO delegations (delegation_id, principal_id, body, hash, status, created_at) VALUES (?,?,?,?,?,?)")
      .run(dlg.delegationId, principalId, JSON.stringify(dlg), hash, "ACTIVE", core.issuedAt);
    return dlg;
  }
  getDelegation(principalId: string, id: string): Delegation {
    const row = this.db.prepare("SELECT body FROM delegations WHERE delegation_id = ? AND principal_id = ?").get(id, principalId) as { body: string } | undefined;
    return row ? (JSON.parse(row.body) as Delegation) : fail(404, "DELEGATION_NOT_FOUND");
  }
  listDelegations(principalId: string): Delegation[] {
    return (this.db.prepare("SELECT body FROM delegations WHERE principal_id = ? ORDER BY created_at").all(principalId) as { body: string }[]).map((r) => JSON.parse(r.body) as Delegation);
  }
  revokeDelegation(principalId: string, id: string): Delegation {
    return this.tx(() => {
      const dlg = this.getDelegation(principalId, id);
      if (dlg.status === "REVOKED") return dlg;
      const revoked: Delegation = { ...dlg, status: "REVOKED", revokedAt: this.now() };
      this.db.prepare("UPDATE delegations SET body = ?, status = 'REVOKED', revoked_at = ? WHERE delegation_id = ?").run(JSON.stringify(revoked), revoked.revokedAt, id);
      return revoked;
    });
  }

  // ---------- 기록(추가 전용) ----------
  private append(r: { delegationId: string; principalId: string; requestId: string | null; kind: string; status?: string; amountKrw?: number; monthKey?: string; tokenHash?: string; extra: Record<string, unknown> }) {
    const prev = this.db.prepare("SELECT seq, leaf_hash FROM records ORDER BY seq DESC LIMIT 1").get() as { seq: number; leaf_hash: string } | undefined;
    const dseq = (this.db.prepare("SELECT seq FROM delegations WHERE delegation_id = ?").get(r.delegationId) as { seq: number }).seq;
    const recordId = "rec_" + randomUUID();
    const record = { recordId, seq: (prev?.seq ?? 0) + 1, delegationSeq: dseq, delegationId: r.delegationId, principalId: r.principalId, requestId: r.requestId ?? recordId, kind: r.kind, createdAt: this.now(), prevRecordHash: prev?.leaf_hash ?? GENESIS, ...r.extra };
    const leafHash = hashCanonical(record);
    this.db.prepare("INSERT INTO records (seq, record_id, delegation_id, principal_id, request_id, kind, status, amount_krw, month_key, token_hash, body, prev_hash, leaf_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(record.seq, recordId, r.delegationId, r.principalId, record.requestId, r.kind, r.status ?? null, r.amountKrw ?? null, r.monthKey ?? null, r.tokenHash ?? null, JSON.stringify(record), record.prevRecordHash, leafHash, record.createdAt);
    return { record, leafHash };
  }
  private useNonce(principalId: string, nonce: string) {
    if (this.db.prepare("SELECT 1 FROM nonces WHERE principal_id = ? AND nonce = ?").get(principalId, nonce)) fail(409, "NONCE_REUSED");
    this.db.prepare("INSERT INTO nonces (principal_id, nonce) VALUES (?,?)").run(principalId, nonce);
  }
  // 이번 달 사용량 = DONE 결과 합계 + 결과 미보고 CONFIRMED 예약분.
  monthlyUsed(delegationId: string, monthKey: string): number {
    const r = this.db.prepare(`SELECT COALESCE(SUM(amount_krw), 0) AS used FROM records r WHERE delegation_id = ? AND month_key = ? AND (
      (kind = 'RESULT' AND status = 'DONE') OR
      (kind = 'CONFIRM' AND NOT EXISTS (SELECT 1 FROM records x WHERE x.request_id = r.request_id AND x.kind = 'RESULT')))`).get(delegationId, monthKey) as { used: number };
    return r.used;
  }
  private issueToken() { const token = randomBytes(32).toString("hex"); return { token, tokenHash: sha256(token) }; }

  requestAction(principalId: string, req: ActionRequest) {
    return this.tx(() => {
      const dlg = this.getDelegation(principalId, req.delegationId);
      this.useNonce(principalId, req.nonce);
      const now = this.now();
      const v = evaluate(dlg, now, req, this.monthlyUsed(dlg.delegationId, monthKeyKst(now)));
      const tok = v.decision === "ALLOW" ? this.issueToken() : null;
      const { record } = this.append({
        delegationId: dlg.delegationId, principalId, requestId: null, kind: "REQUEST", status: v.decision, tokenHash: tok?.tokenHash,
        extra: {
          nonce: req.nonce, action: req.action, params: req.params, screen: req.screen, screenStateHash: hashCanonical(req.screen),
          model: { id: req.guide.model, promptHash: req.guide.promptHash },
          proposal: { targetElementId: req.guide.targetElementId, guidance: req.guide.guidance.slice(0, 80), claimedRisk: req.guide.risk, serverRisk: v.serverRisk },
          policyCheck: { result: v.decision, reason: v.reason ?? null }, confirmView: v.confirmView ?? null, executionTokenHash: tok?.tokenHash ?? null,
        },
      });
      return { recordId: record.recordId, decision: v.decision, ...(v.reason ? { reason: v.reason } : {}), ...(v.confirmView ? { confirmView: v.confirmView } : {}), ...(tok ? { executionToken: tok.token } : {}) };
    });
  }

  confirmAction(principalId: string, recordId: string, nonce: string) {
    return this.tx(() => {
      const row = this.db.prepare("SELECT * FROM records WHERE record_id = ? AND kind = 'REQUEST' AND principal_id = ?").get(recordId, principalId) as Row | undefined;
      if (!row) fail(404, "RECORD_NOT_FOUND");
      if (row!.status !== "NEED_CONFIRM") fail(409, "NOT_CONFIRMABLE");
      if (this.db.prepare("SELECT 1 FROM records WHERE request_id = ? AND kind IN ('CONFIRM','REJECT')").get(recordId)) fail(409, "ALREADY_DECIDED");
      this.useNonce(principalId, nonce);
      const b = JSON.parse(row!.body) as { action: ActionId; params: Params; screen: Screen; model: { id: string; promptHash: string }; proposal: { targetElementId: string | null; guidance: string; claimedRisk: Risk } };
      const req = { action: b.action, params: b.params, screen: b.screen, guide: { model: b.model.id, promptHash: b.model.promptHash, targetElementId: b.proposal.targetElementId, guidance: b.proposal.guidance, risk: b.proposal.claimedRisk } };
      const dlg = this.getDelegation(principalId, row!.delegation_id); // 트랜잭션 안에서 다시 읽는다. 캐시 없음.
      const now = this.now(), monthKey = monthKeyKst(now);
      const v = evaluate(dlg, now, req, this.monthlyUsed(dlg.delegationId, monthKey));
      if (v.decision !== "NEED_CONFIRM") {
        const reason = v.reason ?? "NOT_CONFIRMABLE";
        this.append({ delegationId: dlg.delegationId, principalId, requestId: recordId, kind: "REJECT", status: "DENY", extra: { nonce, policyCheck: { result: "DENY", reason } } });
        return { decision: "DENY" as const, reason, recordId };
      }
      this.db.prepare("UPDATE delegations SET seq = seq + 1 WHERE delegation_id = ?").run(dlg.delegationId); // 위임장별 단조 시퀀스
      const tok = this.issueToken();
      this.append({
        delegationId: dlg.delegationId, principalId, requestId: recordId, kind: "CONFIRM", status: "CONFIRMED", amountKrw: v.amountKrw, monthKey, tokenHash: tok.tokenHash,
        extra: { nonce, confirmedAt: now, policyCheck: { result: "ALLOW", reason: null }, confirmView: v.confirmView, amountKrw: v.amountKrw, monthKey, executionTokenHash: tok.tokenHash },
      });
      return { executionToken: tok.token, recordId };
    });
  }

  recordResult(principalId: string, recordId: string, executionToken: string, resultHash: string, status: "DONE" | "FAILED") {
    return this.tx(() => {
      const row = this.db.prepare("SELECT * FROM records WHERE request_id = ? AND principal_id = ? AND token_hash IS NOT NULL").get(recordId, principalId) as Row | undefined;
      if (!row || row.token_hash !== sha256(executionToken)) fail(401, "TOKEN_INVALID");
      if (this.db.prepare("SELECT 1 FROM records WHERE request_id = ? AND kind = 'RESULT'").get(recordId)) fail(409, "RESULT_EXISTS");
      const now = this.now(), monthKey = monthKeyKst(now), amountKrw = row!.amount_krw ?? 0;
      // 실행 토큰 유효기간: 확인 후 10분, 그리고 확인한 달 안에서만. 지난달 예약을 이달 사용량으로 넘기지 못한다(safety 2-b). 예약분은 확인한 달에 남는다(fail-closed).
      if (Date.parse(now) - Date.parse(row!.created_at) > TOKEN_TTL_MS || (row!.month_key && row!.month_key !== monthKey)) fail(410, "TOKEN_EXPIRED");
      const { record } = this.append({ delegationId: row!.delegation_id, principalId, requestId: recordId, kind: "RESULT", status, amountKrw, monthKey, extra: { status, resultHash, amountKrw, monthKey } });
      return { recordId, resultRecordId: record.recordId };
    });
  }

  listRecords(principalId: string, delegationId: string) {
    const rows = this.db.prepare("SELECT body, leaf_hash, batch_id FROM records WHERE principal_id = ? AND delegation_id = ? ORDER BY seq").all(principalId, delegationId) as Row[];
    return rows.map((r) => ({ ...JSON.parse(r.body), leafHash: r.leaf_hash, batchId: r.batch_id }));
  }

  // ---------- 배치·앵커 ----------
  async anchor() {
    const rows = this.db.prepare("SELECT seq, leaf_hash FROM records WHERE batch_id IS NULL ORDER BY seq").all() as { seq: number; leaf_hash: string }[];
    if (rows.length === 0) return { batchId: null, root: null, count: 0 };
    const batchId = "batch_" + randomUUID(), root = merkleRoot(rows.map((r) => r.leaf_hash)), timestamp = this.now();
    // ponytail: 앵커 성공 후 DB 기록이 실패하면 앵커에 고아 항목이 남는다. 다음 /anchor가 새 batchId로 다시 묶으므로 기록은 잃지 않는다.
    const { ref } = await this.opts.anchor.submit({ batchId, root, timestamp, submitter: this.opts.submitter ?? "im-guide-ledger" });
    this.tx(() => {
      this.db.prepare("INSERT INTO batches (batch_id, root, count, created_at, anchor_ref) VALUES (?,?,?,?,?)").run(batchId, root, rows.length, timestamp, ref);
      const upd = this.db.prepare("UPDATE records SET batch_id = ? WHERE seq = ? AND batch_id IS NULL");
      for (const r of rows) upd.run(batchId, r.seq);
    });
    return { batchId, root, count: rows.length };
  }

  async proof(principalId: string, recordId: string) {
    const row = this.db.prepare("SELECT * FROM records WHERE record_id = ? AND principal_id = ?").get(recordId, principalId) as Row | undefined;
    if (!row) fail(404, "RECORD_NOT_FOUND");
    const record = JSON.parse(row!.body) as Record<string, unknown>;
    if (!row!.batch_id) return { record, leafHash: row!.leaf_hash, batchId: null, merkleRoot: null, proof: [] as ProofStep[], anchor: { status: "UNANCHORED" as const } };
    const leaves = (this.db.prepare("SELECT leaf_hash FROM records WHERE batch_id = ? ORDER BY seq").all(row!.batch_id) as { leaf_hash: string }[]).map((r) => r.leaf_hash);
    const batch = this.db.prepare("SELECT root, anchor_ref FROM batches WHERE batch_id = ?").get(row!.batch_id) as { root: string; anchor_ref: string };
    const entry = await this.opts.anchor.get(row!.batch_id);
    return {
      record, leafHash: row!.leaf_hash, batchId: row!.batch_id, merkleRoot: batch.root, proof: merkleProof(leaves, leaves.indexOf(row!.leaf_hash)),
      anchor: entry && entry.root === batch.root ? { status: "ANCHORED" as const, ref: batch.anchor_ref } : { status: "UNANCHORED" as const },
    };
  }
}

function loadOrCreateKey(path: string): KeyObject {
  if (existsSync(path)) return createPrivateKey(readFileSync(path, "utf8"));
  const { privateKey } = generateKeyPairSync("ed25519");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }) as string, { mode: 0o600 });
  return privateKey;
}

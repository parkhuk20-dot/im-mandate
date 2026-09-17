// 원장 핵심: 추가 전용 기록(prevRecordHash 사슬), 배치·앵커, 포함 증명. 계약: docs/spec.md 4.4절·7절.
// 정책은 여기 없다(gateway/src/policy.ts). 게이트웨이는 같은 DB 연결·같은 tx()로 기록과 잔액 차감을 한 트랜잭션에 묶는다.
// 모의다. 실제 은행·계좌·체인과 연결되지 않는다.
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hashCanonical, merkleProof, merkleRoot, nowKst, type ProofStep } from "./canon.ts";
import type { AnchorAdapter } from "./anchor.ts";

const GENESIS = "0".repeat(64);

export class LedgerError extends Error {
  status: number; code: string; detail?: string;
  constructor(status: number, code: string, detail?: string) { super(detail ?? code); this.status = status; this.code = code; this.detail = detail; }
}
export const fail = (status: number, code: string, detail?: string): never => { throw new LedgerError(status, code, detail); };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS records (
  seq INTEGER PRIMARY KEY, record_id TEXT NOT NULL UNIQUE, mandate_id TEXT NOT NULL, principal_id TEXT NOT NULL, payment_id TEXT,
  kind TEXT NOT NULL, body TEXT NOT NULL, prev_hash TEXT NOT NULL, leaf_hash TEXT NOT NULL UNIQUE, batch_id TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS records_payment ON records(payment_id);
CREATE INDEX IF NOT EXISTS records_mandate ON records(mandate_id);
CREATE TABLE IF NOT EXISTS batches (batch_id TEXT PRIMARY KEY, root TEXT NOT NULL, count INTEGER NOT NULL, created_at TEXT NOT NULL, anchor_ref TEXT NOT NULL);
`;

type Row = { seq: number; record_id: string; body: string; leaf_hash: string; batch_id: string | null };
export type LedgerRecord = Record<string, unknown> & { recordId: string; seq: number; kind: string; mandateId: string; principalId: string; createdAt: string; prevRecordHash: string };
export type LedgerOptions = { dbPath: string; anchor: AnchorAdapter; clock?: () => string; submitter?: string };

export class Ledger {
  readonly db: DatabaseSync;
  readonly now: () => string;
  readonly chain: AnchorAdapter;
  private submitter: string;
  constructor(opts: LedgerOptions) {
    mkdirSync(dirname(opts.dbPath), { recursive: true });
    this.db = new DatabaseSync(opts.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    this.now = opts.clock ?? (() => nowKst());
    this.chain = opts.anchor;
    this.submitter = opts.submitter ?? "im-mandate-gateway";
  }

  // BEGIN IMMEDIATE로 쓰기를 직렬화한다. fn은 동기여야 한다(await가 끼면 다른 요청이 같은 트랜잭션에 섞인다).
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  // 추가 전용. tx() 안에서 부른다. INSERT가 실패하면 던지고, 호출자의 트랜잭션(잔액 차감 포함)이 함께 롤백된다.
  append(r: { kind: string; mandateId: string; principalId: string; paymentId?: string; extra: Record<string, unknown> }) {
    const prev = this.db.prepare("SELECT seq, leaf_hash FROM records ORDER BY seq DESC LIMIT 1").get() as { seq: number; leaf_hash: string } | undefined;
    const record: LedgerRecord = {
      ...r.extra, recordId: "rec_" + randomUUID(), seq: (prev?.seq ?? 0) + 1, kind: r.kind, mandateId: r.mandateId, principalId: r.principalId,
      ...(r.paymentId ? { paymentId: r.paymentId } : {}), createdAt: this.now(), prevRecordHash: prev?.leaf_hash ?? GENESIS,
    };
    const leafHash = hashCanonical(record);
    this.db.prepare("INSERT INTO records (seq, record_id, mandate_id, principal_id, payment_id, kind, body, prev_hash, leaf_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(record.seq, record.recordId, r.mandateId, r.principalId, r.paymentId ?? null, r.kind, JSON.stringify(record), record.prevRecordHash, leafHash, record.createdAt);
    return { record, leafHash };
  }

  listRecords(principalId: string, by: { mandateId?: string; paymentId?: string }) {
    const rows = this.db.prepare("SELECT body, leaf_hash, batch_id FROM records WHERE principal_id = ? AND (? IS NULL OR mandate_id = ?) AND (? IS NULL OR payment_id = ?) ORDER BY seq")
      .all(principalId, by.mandateId ?? null, by.mandateId ?? null, by.paymentId ?? null, by.paymentId ?? null) as Row[];
    return rows.map((r) => ({ ...(JSON.parse(r.body) as LedgerRecord), leafHash: r.leaf_hash, batchId: r.batch_id }));
  }

  // ---------- 배치·앵커 ----------
  async anchor() {
    const rows = this.db.prepare("SELECT seq, leaf_hash FROM records WHERE batch_id IS NULL ORDER BY seq").all() as { seq: number; leaf_hash: string }[];
    if (rows.length === 0) return { batchId: null, root: null, count: 0 };
    const batchId = "batch_" + randomUUID(), root = merkleRoot(rows.map((r) => r.leaf_hash)), timestamp = this.now();
    // ponytail: 앵커 성공 후 DB 기록이 실패하면 앵커에 고아 항목이 남는다. 다음 /anchor가 새 batchId로 다시 묶으므로 기록은 잃지 않는다.
    const { ref } = await this.chain.submit({ batchId, root, timestamp, submitter: this.submitter });
    this.tx(() => {
      this.db.prepare("INSERT INTO batches (batch_id, root, count, created_at, anchor_ref) VALUES (?,?,?,?,?)").run(batchId, root, rows.length, timestamp, ref);
      const upd = this.db.prepare("UPDATE records SET batch_id = ? WHERE seq = ? AND batch_id IS NULL");
      for (const r of rows) upd.run(batchId, r.seq);
    });
    return { batchId, root, count: rows.length };
  }

  async proof(principalId: string, recordId: string) {
    const row = this.db.prepare("SELECT * FROM records WHERE record_id = ? AND principal_id = ?").get(recordId, principalId) as Row | undefined;
    if (!row) return fail(404, "RECORD_NOT_FOUND");
    const record = JSON.parse(row.body) as LedgerRecord;
    if (!row.batch_id) return { record, leafHash: row.leaf_hash, batchId: null, merkleRoot: null, proof: [] as ProofStep[], anchor: { status: "UNANCHORED" as const } };
    const leaves = (this.db.prepare("SELECT leaf_hash FROM records WHERE batch_id = ? ORDER BY seq").all(row.batch_id) as { leaf_hash: string }[]).map((r) => r.leaf_hash);
    const batch = this.db.prepare("SELECT root, anchor_ref FROM batches WHERE batch_id = ?").get(row.batch_id) as { root: string; anchor_ref: string };
    const entry = await this.chain.get(row.batch_id);
    return {
      record, leafHash: row.leaf_hash, batchId: row.batch_id, merkleRoot: batch.root, proof: merkleProof(leaves, leaves.indexOf(row.leaf_hash)),
      anchor: entry && entry.root === batch.root ? { status: "ANCHORED" as const, ref: batch.anchor_ref } : { status: "UNANCHORED" as const },
    };
  }
}

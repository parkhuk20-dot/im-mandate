// 위임 결제 게이트웨이(모의 은행). 기기 키·위임장·철회·결제 검증(①~⑧)·단계 상승·모의 지갑/연결계좌·영수증. 계약: docs/spec.md 3~7절.
// 전부 모의다. 돈은 이 DB 안의 숫자일 뿐이고 실제 은행·지역화폐·체인과 연결되지 않는다.
// 원칙: 승인 기록과 잔액 차감은 같은 트랜잭션. 기록을 남기지 못하면 결제하지 않는다. 체인을 읽지 못하면 거절한다.
import { createPublicKey, randomBytes, randomUUID, type KeyObject } from "node:crypto";
import { hashCanonical, monthKeyKst, nowKst, sha256 } from "../../ledger/src/canon.ts";
import { Ledger, fail, type LedgerOptions } from "../../ledger/src/ledger.ts";
import { keyIdOf, loadOrCreateKey, signDoc, spkiOf, verifyDoc, verifyHash, type Signature } from "../../ledger/src/sig.ts";
import type { CartMandate, IntentMandate, MerchantEntry, Receipt, ReceiptCore, RiskFlag, StepUpChallenge } from "../../ledger/src/types.ts";
import { evaluate, type ChainStatus, type Check, type Verdict } from "./policy.ts";

export type GatewayOptions = LedgerOptions & {
  gatewayKeyPath: string; merchants: MerchantEntry[]; agentTokens: Record<string, string>;
  startBalances?: { walletKrw: number; accountKrw: number };
};
export const SESSIONS: Record<string, string> = { "demo-session-u1": "u_demo" }; // 시연용 세션 하나
export type PaymentRequest = { mandateId: string; cart: CartMandate; idempotencyKey: string; trace: unknown[]; riskFlags?: RiskFlag[] };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS device_keys (device_key_id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, spki TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mandates (
  mandate_id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, agent_id TEXT NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS balances (principal_id TEXT NOT NULL, kind TEXT NOT NULL, krw INTEGER NOT NULL CHECK (krw >= 0), PRIMARY KEY (principal_id, kind));
CREATE TABLE IF NOT EXISTS payments (
  payment_id TEXT PRIMARY KEY, mandate_id TEXT NOT NULL, principal_id TEXT NOT NULL, agent_id TEXT NOT NULL, idem_key_hash TEXT NOT NULL, request_hash TEXT NOT NULL,
  cart_id TEXT NOT NULL, merchant_id TEXT NOT NULL, total_krw INTEGER NOT NULL, status TEXT NOT NULL, reason TEXT, month_key TEXT,
  cart TEXT NOT NULL, challenge TEXT, receipt TEXT, response TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE (agent_id, idem_key_hash));
CREATE UNIQUE INDEX IF NOT EXISTS payments_cart_once ON payments(cart_id) WHERE status = 'APPROVED';
CREATE INDEX IF NOT EXISTS payments_usage ON payments(mandate_id, status, month_key);
`;
type MandateRow = { mandate_id: string; principal_id: string; agent_id: string; body: string; hash: string; status: string; revoked_at: string | null };
type PaymentRow = { payment_id: string; mandate_id: string; principal_id: string; agent_id: string; request_hash: string; merchant_id: string; total_krw: number; status: string; reason: string | null; cart: string; challenge: string | null; receipt: string | null; response: string; created_at: string };
const STEP_UP_TTL_MS = 5 * 60_000;
// 모의 예정 결제: 지역화폐 지갑에서 곧 나갈 정기·예약 결제(은행이 아는 정보). 충전 판단에 쓴다. 날짜는 조회 시각 기준, 금액은 지어낸 값이다.
const UPCOMING_DEMO = [{ name: "모의 정기 도시락 구독", amountKrw: 24_000, inDays: 3 }, { name: "모의 헬스장 월회비", amountKrw: 21_000, inDays: 5 }];
const cartHashOf = ({ hash: _h, merchantSignature: _s, ...core }: CartMandate) => hashCanonical(core); // 제출된 그대로의 해시(주장된 hash 필드가 아니라)

export class Gateway {
  readonly ledger: Ledger;
  private key: KeyObject;
  private merchants: Map<string, MerchantEntry>;
  private opts: GatewayOptions;
  constructor(opts: GatewayOptions) {
    this.opts = opts;
    this.ledger = new Ledger(opts);
    this.db.exec(SCHEMA);
    this.key = loadOrCreateKey(opts.gatewayKeyPath, "Ed25519");
    this.merchants = new Map(opts.merchants.map((m) => [m.merchantId, m]));
    const b = opts.startBalances ?? { walletKrw: 18_000, accountKrw: 500_000 };
    const seed = this.db.prepare("INSERT OR IGNORE INTO balances (principal_id, kind, krw) VALUES (?,?,?)");
    for (const p of Object.values(SESSIONS)) { seed.run(p, "wallet", b.walletKrw); seed.run(p, "account", b.accountKrw); }
  }
  private get db() { return this.ledger.db; }
  private get now() { return this.ledger.now; }

  // ---------- 공개 정보 ----------
  listMerchants() { return [...this.merchants.values()].map(({ publicKeySpki: _k, ...m }) => m); }
  gatewayKey() { const publicKeySpki = spkiOf(this.key); return { alg: "Ed25519" as const, publicKeyId: keyIdOf(publicKeySpki), publicKeySpki }; }

  // ---------- 기기 키 ----------
  // 첫 기기 키는 세션으로 등록한다(실제라면 은행 앱의 본인확인·기기 등록 절차). 두 번째부터는 이미 등록된 기기 키의 서명이 있어야 한다.
  // 그래야 세션만 훔친 공격자가 자기 키를 끼워 넣어 위임장 발급·단계 상승 승인을 할 수 없다.
  registerDevice(principalId: string, publicKeySpki: string, authorizedBy: Signature | null = null) {
    let ok = false;
    try { const k = createPublicKey({ key: Buffer.from(publicKeySpki, "base64"), format: "der", type: "spki" }); ok = k.asymmetricKeyType === "ec" && k.asymmetricKeyDetails?.namedCurve === "prime256v1"; } catch {}
    if (!ok) fail(400, "DEVICE_KEY_INVALID", "P-256 SPKI(base64) 필요");
    const deviceKeyId = keyIdOf(publicKeySpki);
    if (this.deviceSpki(principalId, deviceKeyId)) return { deviceKeyId }; // 같은 기기의 재등록은 멱등
    if (this.db.prepare("SELECT 1 FROM device_keys WHERE device_key_id = ?").get(deviceKeyId)) fail(409, "DEVICE_KEY_TAKEN"); // 남의 기기 키
    const existing = this.db.prepare("SELECT device_key_id, spki FROM device_keys WHERE principal_id = ?").all(principalId) as { device_key_id: string; spki: string }[];
    const hash = hashCanonical({ type: "im-mandate/device-add/v1", principalId, publicKeySpki });
    if (existing.length > 0 && !existing.some((d) => authorizedBy?.publicKeyId === d.device_key_id && verifyHash(hash, authorizedBy, d.spki))) fail(403, "DEVICE_KEY_NOT_AUTHORIZED", "이미 등록된 기기 키의 서명이 필요하다");
    this.db.prepare("INSERT OR IGNORE INTO device_keys (device_key_id, principal_id, spki, created_at) VALUES (?,?,?,?)").run(deviceKeyId, principalId, publicKeySpki, this.now());
    if (!this.deviceSpki(principalId, deviceKeyId)) fail(409, "DEVICE_KEY_TAKEN");
    return { deviceKeyId };
  }
  private deviceSpki(principalId: string, deviceKeyId: string) {
    return (this.db.prepare("SELECT spki FROM device_keys WHERE device_key_id = ? AND principal_id = ?").get(deviceKeyId, principalId) as { spki: string } | undefined)?.spki;
  }

  // ---------- 위임장 ----------
  // 서명 검증 → 체인 등록 → 저장. 체인이 실패하면 503이고 아무것도 저장하지 않는다.
  async registerMandate(principalId: string, mandate: IntentMandate) {
    if (mandate.principalId !== principalId) fail(400, "bad_input", "principalId가 세션과 다름");
    const spki = this.deviceSpki(principalId, mandate.deviceKeyId);
    if (!spki) fail(400, "DEVICE_KEY_UNKNOWN");
    // 위임장에 실린 키가 아니라 등록된 키로 검증한다.
    if (!verifyDoc(mandate, "userSignature", spki!)) fail(400, "MANDATE_SIGNATURE_INVALID");
    if (this.db.prepare("SELECT 1 FROM mandates WHERE mandate_id = ? OR hash = ?").get(mandate.mandateId, mandate.hash)) fail(409, "MANDATE_EXISTS");
    // ponytail: 체인 등록 뒤 DB 저장이 실패하면 체인에 쓰이지 않는 ACTIVE 해시가 남는다. DB에 위임장이 없어 결제에는 못 쓴다.
    const { ref } = await this.ledger.chain.registerMandate(mandate.hash).catch((e) => { console.error("[gateway] 체인 등록 실패:", (e as Error).message); return fail(503, "CHAIN_UNAVAILABLE", "위임장을 저장하지 않았다"); });
    this.ledger.tx(() => {
      this.db.prepare("INSERT INTO mandates (mandate_id, principal_id, agent_id, body, hash, status, created_at) VALUES (?,?,?,?,?,'ACTIVE',?)")
        .run(mandate.mandateId, principalId, mandate.agentId, JSON.stringify(mandate), mandate.hash, this.now());
      this.ledger.append({ kind: "MANDATE_REGISTERED", mandateId: mandate.mandateId, principalId, extra: { mandateHash: mandate.hash, chainRef: ref } });
    });
    return { mandate, status: "ACTIVE", chainRef: ref };
  }
  private mandateRow(mandateId: string, principalId?: string): MandateRow {
    const row = this.db.prepare("SELECT * FROM mandates WHERE mandate_id = ? AND (? IS NULL OR principal_id = ?)").get(mandateId, principalId ?? null, principalId ?? null) as MandateRow | undefined;
    return row ?? fail(404, "MANDATE_NOT_FOUND");
  }
  private monthlyUsed(mandateId: string, monthKey: string) {
    return (this.db.prepare("SELECT COALESCE(SUM(total_krw), 0) AS used FROM payments WHERE mandate_id = ? AND status = 'APPROVED' AND month_key = ?").get(mandateId, monthKey) as { used: number }).used;
  }
  private mandateView = (r: MandateRow) => ({ mandate: JSON.parse(r.body) as IntentMandate, status: r.status, revokedAt: r.revoked_at, usedThisMonthKrw: this.monthlyUsed(r.mandate_id, monthKeyKst(this.now())) });
  listMandates(principalId: string) {
    return (this.db.prepare("SELECT * FROM mandates WHERE principal_id = ? ORDER BY created_at, mandate_id").all(principalId) as MandateRow[]).map(this.mandateView);
  }
  // DB 철회 → 체인 철회. 멱등. DB를 먼저 막아야 "체인은 REVOKED인데 DB는 ACTIVE"인 틈에 결제가 커밋되지 않는다(유효 = 체인 ACTIVE 그리고 DB ACTIVE).
  // 철회는 기록보다 먼저다: 기록 쓰기가 실패해도 철회는 하고 500을 돌려준다. 다시 부르면 빠진 기록을 채운다. 체인이 실패하면 503이고 다시 부르면(또는 그 위임장으로 결제 요청이 오면) 체인 철회를 재시도한다.
  async revokeMandate(principalId: string, mandateId: string) {
    const row = this.mandateRow(mandateId, principalId);
    const setRevoked = () => this.db.prepare("UPDATE mandates SET status = 'REVOKED', revoked_at = ? WHERE mandate_id = ? AND status = 'ACTIVE'").run(this.now(), mandateId);
    let recordFailed = false;
    try {
      this.ledger.tx(() => {
        setRevoked();
        if (!this.db.prepare("SELECT 1 FROM records WHERE kind = 'MANDATE_REVOKED' AND mandate_id = ?").get(mandateId))
          this.ledger.append({ kind: "MANDATE_REVOKED", mandateId, principalId, extra: { mandateHash: row.hash } });
      });
    } catch (e) { recordFailed = true; console.error("[gateway] 철회 기록 실패(철회는 진행):", (e as Error).message); this.ledger.tx(setRevoked); }
    let chainRef: string | null = null, chainDown = false;
    try { if ((await this.ledger.chain.mandateStatus(row.hash)) !== "REVOKED") chainRef = (await this.ledger.chain.revokeMandate(row.hash)).ref; }
    catch (e) { chainDown = true; console.error("[gateway] 체인 철회 실패(DB는 철회함):", (e as Error).message); }
    if (chainRef) try { this.ledger.tx(() => this.ledger.append({ kind: "MANDATE_REVOKE_ANCHORED", mandateId, principalId, extra: { mandateHash: row.hash, chainRef } })); } catch { recordFailed = true; }
    if (chainDown) fail(503, "CHAIN_UNAVAILABLE", "DB에서는 철회됐다. 체인 철회는 다시 시도해야 한다");
    if (recordFailed) throw new Error("철회는 됐지만 기록을 남기지 못했다. 다시 시도하면 기록을 채운다");
    return this.mandateView(this.mandateRow(mandateId, principalId));
  }

  // ---------- 에이전트가 볼 수 있는 것: 자기에게 발급된 ACTIVE 위임장의 범위, 그 위임자의 지갑 잔액 ----------
  agentMandates(agentId: string) {
    const rows = this.db.prepare("SELECT * FROM mandates WHERE agent_id = ? AND status = 'ACTIVE' ORDER BY created_at, mandate_id").all(agentId) as MandateRow[];
    return rows.map((r) => { const { mandate: m, usedThisMonthKrw } = this.mandateView(r); return { mandateId: m.mandateId, scope: m.scope, limits: m.limits, stepUp: m.stepUp, validFrom: m.validFrom, validUntil: m.validUntil, usedThisMonthKrw }; });
  }
  agentWallet(agentId: string, mandateId: string) {
    const row = this.mandateRow(mandateId);
    if (row.agent_id !== agentId || row.status !== "ACTIVE") fail(404, "MANDATE_NOT_FOUND");
    // 에이전트에게는 지갑 잔액과 지갑의 예정 결제만 보인다(연결계좌 잔액은 보이지 않는다).
    const t = Date.parse(this.now());
    return { walletKrw: this.balances(row.principal_id).wallet, upcoming: UPCOMING_DEMO.map((u) => ({ name: u.name, amountKrw: u.amountKrw, dueDate: nowKst(new Date(t + u.inDays * 86400e3)).slice(0, 10) })) };
  }
  // 이 에이전트가 최근 결제한 배달 주문 5건(메뉴 sku·이름·시각). 같은 메뉴만 추천하지 않게 추천 순위에 쓴다. 금액·주소는 주지 않는다.
  agentRecentOrders(agentId: string) {
    // 이 에이전트가 지금 맡고 있는 위임자(가장 최근 ACTIVE 위임장의 위임자)의 주문만. 한 에이전트가 여러 위임자를 맡아도 남의 메뉴가 섞이지 않는다
    const who = this.db.prepare("SELECT principal_id FROM mandates WHERE agent_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1").get(agentId) as { principal_id: string } | undefined;
    if (!who) return [];
    const rows = this.db.prepare("SELECT cart, created_at FROM payments WHERE agent_id = ? AND principal_id = ? AND status = 'APPROVED' ORDER BY created_at DESC, rowid DESC LIMIT 20").all(agentId, who.principal_id) as { cart: string; created_at: string }[];
    return rows.map((r) => ({ cart: JSON.parse(r.cart) as CartMandate, at: r.created_at })).filter((r) => r.cart.action === "order").slice(0, 5)
      .map((r) => ({ merchantId: r.cart.merchantId, sku: r.cart.items[0]?.sku ?? "", name: r.cart.items[0]?.name ?? "", at: r.at }));
  }
  agentPayment(agentId: string, paymentId: string) {
    const p = this.db.prepare("SELECT * FROM payments WHERE payment_id = ? AND agent_id = ?").get(paymentId, agentId) as PaymentRow | undefined;
    if (!p) return fail(404, "PAYMENT_NOT_FOUND");
    return { paymentId, decision: p.status, ...(p.reason ? { reason: p.reason } : {}), ...(p.receipt ? { receipt: JSON.parse(p.receipt) as Receipt } : {}) };
  }

  // ---------- 지갑 ----------
  private balances(principalId: string) {
    const rows = this.db.prepare("SELECT kind, krw FROM balances WHERE principal_id = ?").all(principalId) as { kind: "wallet" | "account"; krw: number }[];
    return { wallet: 0, account: 0, ...Object.fromEntries(rows.map((r) => [r.kind, r.krw])) } as { wallet: number; account: number };
  }
  wallet(principalId: string) { const b = this.balances(principalId); return { walletKrw: b.wallet, accountKrw: b.account }; }

  // ---------- 결제 ----------
  private async chainStatus(hash: string): Promise<ChainStatus> {
    try { return await this.ledger.chain.mandateStatus(hash); } catch (e) { console.error("[gateway] 체인 조회 실패 → 거절:", (e as Error).message); return "UNAVAILABLE"; }
  }
  // ①~⑧(또는 ①~⑦). tx 안에서 부른다. 체인 상태만 tx 직전에 읽은 값을 받는다.
  private judge(row: MandateRow, cart: CartMandate, agentId: string, chain: ChainStatus, selfPaymentId: string | null, skipStepUp: boolean, agentFlagged = false): Verdict {
    const mandate = JSON.parse(row.body) as IntentMandate, now = this.now();
    const spki = this.deviceSpki(row.principal_id, mandate.deviceKeyId), merchant = this.merchants.get(cart.merchantId);
    const has = (sql: string, ...a: string[]) => !!this.db.prepare(sql).get(...a);
    return evaluate({
      agentId, mandate, cart, merchant, now, chain, dbStatus: row.status, skipStepUp, agentFlagged,
      mandateSigOk: !!spki && mandate.mandateId === row.mandate_id && mandate.principalId === row.principal_id && verifyDoc(mandate, "userSignature", spki),
      cartSigOk: !!merchant && verifyDoc(cart, "merchantSignature", merchant.publicKeySpki),
      cartReplayed: has("SELECT 1 FROM payments WHERE cart_id = ? AND status = 'APPROVED' AND payment_id IS NOT ?", cart.cartId, selfPaymentId ?? ""),
      monthlyUsedKrw: this.monthlyUsed(row.mandate_id, monthKeyKst(now)), balances: this.balances(row.principal_id),
      paidMerchantBefore: has("SELECT 1 FROM payments WHERE mandate_id = ? AND merchant_id = ? AND status = 'APPROVED'", row.mandate_id, cart.merchantId),
      billPaidBefore: !!cart.billRef && has("SELECT 1 FROM payments WHERE principal_id = ? AND merchant_id = ? AND status = 'APPROVED' AND json_extract(cart, '$.billRef.billId') = ? AND payment_id IS NOT ?", row.principal_id, cart.merchantId, cart.billRef.billId, selfPaymentId ?? ""),
    });
  }
  // 잔액 이동 + 영수증. tx 안에서만. 잔액이 음수가 되면 CHECK 제약이 던져 전체가 롤백된다.
  private settle(principalId: string, paymentId: string, cart: CartMandate, v: Verdict): Receipt {
    this.db.prepare("UPDATE balances SET krw = krw - ? WHERE principal_id = ? AND kind = ?").run(cart.totalKrw, principalId, v.fundingSource);
    if (cart.action === "topup") this.db.prepare("UPDATE balances SET krw = krw + ? WHERE principal_id = ? AND kind = 'wallet'").run(cart.creditKrw, principalId);
    const core: ReceiptCore = { type: "im-mandate/receipt/v1", paymentId, cartHash: cart.hash, merchantId: cart.merchantId, totalKrw: cart.totalKrw, paidAt: this.now() };
    return signDoc(core, "gatewaySignature", this.key, "Ed25519");
  }

  async pay(agentId: string, req: PaymentRequest) {
    const cart = req.cart, idemKeyHash = sha256(req.idempotencyKey), requestHash = hashCanonical({ mandateId: req.mandateId, cart, ...(req.riskFlags?.length ? { riskFlags: req.riskFlags } : {}) }); // 위험 표시만 바꿔 같은 키로 다시 보내면 409
    // 멱등키: 같은 키 + 같은 본문 → 저장된 응답 그대로(차감 없음). 같은 키 + 다른 본문 → 409.
    const replay = () => {
      const p = this.db.prepare("SELECT request_hash, response FROM payments WHERE agent_id = ? AND idem_key_hash = ?").get(agentId, idemKeyHash) as PaymentRow | undefined;
      if (p && p.request_hash !== requestHash) fail(409, "IDEMPOTENCY_CONFLICT");
      return p ? (JSON.parse(p.response) as Record<string, unknown>) : null;
    };
    const early = replay();
    if (early) return early;
    const row0 = this.mandateRow(req.mandateId);
    if (row0.agent_id !== agentId) fail(404, "MANDATE_NOT_FOUND"); // 남의 위임장은 없는 것과 같다. 남의 원장에 거절 기록을 쌓게 두지 않는다
    const hash0 = (JSON.parse(row0.body) as IntentMandate).hash;
    let chain0 = await this.chainStatus(hash0); // ② 체인은 비동기라 tx 직전에 읽는다
    // 자가 복구: DB는 철회됐는데 체인이 아직 ACTIVE면(체인 장애 중 철회) 지금 체인 철회를 끝낸다. 그래야 DB만 되돌려 되살릴 수 없다.
    if (row0.status === "REVOKED" && chain0 === "ACTIVE") chain0 = await this.ledger.chain.revokeMandate(hash0).then(() => "REVOKED" as const, () => chain0);
    return this.ledger.tx(() => {
      const again = replay(); // 같은 키의 동시 재전송
      if (again) return again;
      const row = this.mandateRow(req.mandateId), mandate = JSON.parse(row.body) as IntentMandate;
      const v = this.judge(row, cart, agentId, mandate.hash === hash0 ? chain0 : "UNAVAILABLE", null, false, !!req.riskFlags?.length);
      const paymentId = "pay_" + randomUUID(), now = this.now(), cartHash = cartHashOf(cart);
      const receipt = v.decision === "APPROVED" ? this.settle(row.principal_id, paymentId, cart, v) : null;
      const challenge: StepUpChallenge | null = v.decision !== "STEP_UP_REQUIRED" ? null : {
        type: "im-mandate/stepup/v1", paymentId, mandateId: row.mandate_id, merchantId: cart.merchantId, merchantName: this.merchants.get(cart.merchantId)!.name, // 등록부의 이름. 가맹점이 보낸 텍스트가 아니다
        totalKrw: cart.totalKrw, creditKrw: cart.creditKrw, cartHash, reasons: v.stepUpReasons, nonce: randomBytes(16).toString("hex"), expiresAt: nowKst(new Date(Date.parse(now) + STEP_UP_TTL_MS)),
      };
      const { record } = this.ledger.append({
        kind: "PAYMENT_REQUEST", mandateId: row.mandate_id, principalId: row.principal_id, paymentId,
        extra: {
          agentId, idempotencyKeyHash: idemKeyHash, mandateHash: mandate.hash, merchantId: cart.merchantId, action: cart.action, totalKrw: cart.totalKrw, cartHash, cart,
          checks: v.checks, decision: v.decision, reason: v.reason, stepUpReasons: v.stepUpReasons, fundingSource: v.fundingSource, monthKey: v.monthKey,
          trace: req.trace, challengeHash: challenge ? hashCanonical(challenge) : null, receiptHash: receipt?.hash ?? null,
        },
      });
      const response = {
        paymentId, decision: v.decision, recordId: record.recordId, ...(v.reason ? { reason: v.reason } : {}),
        ...(challenge ? { stepUpReasons: challenge.reasons, expiresAt: challenge.expiresAt } : {}), ...(receipt ? { receipt } : {}),
      };
      this.db.prepare("INSERT INTO payments (payment_id, mandate_id, principal_id, agent_id, idem_key_hash, request_hash, cart_id, merchant_id, total_krw, status, reason, month_key, cart, challenge, receipt, response, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(paymentId, row.mandate_id, row.principal_id, agentId, idemKeyHash, requestHash, cart.cartId, cart.merchantId, cart.totalKrw, v.decision, v.reason, receipt ? v.monthKey : null,
          JSON.stringify(cart), challenge ? JSON.stringify(challenge) : null, receipt ? JSON.stringify(receipt) : null, JSON.stringify(response), now);
      return response;
    });
  }

  // ---------- 단계 상승 ----------
  private paymentRow(principalId: string, paymentId: string): PaymentRow {
    const p = this.db.prepare("SELECT * FROM payments WHERE payment_id = ? AND principal_id = ?").get(paymentId, principalId) as PaymentRow | undefined;
    return p ?? fail(404, "PAYMENT_NOT_FOUND");
  }
  stepUps(principalId: string) {
    const rows = this.db.prepare("SELECT * FROM payments WHERE principal_id = ? AND status = 'STEP_UP_REQUIRED' ORDER BY created_at").all(principalId) as PaymentRow[];
    return rows.map((p) => { const challenge = JSON.parse(p.challenge!) as StepUpChallenge; return { challenge, challengeHash: hashCanonical(challenge), cart: JSON.parse(p.cart) as CartMandate }; })
      .filter((s) => Date.parse(this.now()) < Date.parse(s.challenge.expiresAt));
  }
  // 승인이면 챌린지 해시에 대한 기기 서명을 검증하고 ①~⑦을 전부 다시 돌린 뒤 실행한다. 그래서 동시 승인 두 건이 월 한도를 넘지 못한다.
  async resolveStepUp(principalId: string, paymentId: string, approve: boolean, signature: Signature | null) {
    const p0 = this.paymentRow(principalId, paymentId);
    if (p0.status !== "STEP_UP_REQUIRED") fail(409, "STEP_UP_ALREADY_HANDLED");
    const hash0 = (JSON.parse(this.mandateRow(p0.mandate_id).body) as IntentMandate).hash;
    const chain0 = approve ? await this.chainStatus(hash0) : "UNAVAILABLE";
    return this.ledger.tx(() => {
      const p = this.paymentRow(principalId, paymentId);
      if (p.status !== "STEP_UP_REQUIRED") fail(409, "STEP_UP_ALREADY_HANDLED");
      const row = this.mandateRow(p.mandate_id), mandate = JSON.parse(row.body) as IntentMandate, cart = JSON.parse(p.cart) as CartMandate;
      const challenge = JSON.parse(p.challenge!) as StepUpChallenge, challengeHash = hashCanonical(challenge), now = this.now();
      const spki = this.deviceSpki(principalId, mandate.deviceKeyId);
      // 서명된 챌린지가 실제로 실행될 Cart를 가리키는지도 본다(DB에서 cart만 바꿔치기한 경우).
      const sigOk = !!signature && !!spki && challenge.paymentId === paymentId && challenge.cartHash === cartHashOf(cart) && challenge.totalKrw === cart.totalKrw && verifyHash(challengeHash, signature, spki);
      let reason: string | null = null, checks: Check[] = [], v: Verdict | null = null;
      if (!approve) reason = "STEP_UP_DECLINED";
      else if (Date.parse(now) >= Date.parse(challenge.expiresAt)) reason = "STEP_UP_EXPIRED";
      else if (!sigOk) reason = "STEP_UP_SIGNATURE_INVALID";
      else { v = this.judge(row, cart, p.agent_id, mandate.hash === hash0 ? chain0 : "UNAVAILABLE", paymentId, true); reason = v.reason; checks = v.checks; }
      const receipt = v?.decision === "APPROVED" ? this.settle(principalId, paymentId, cart, v) : null;
      const decision = receipt ? "APPROVED" : "DENIED";
      const { record } = this.ledger.append({
        kind: "STEP_UP", mandateId: row.mandate_id, principalId, paymentId,
        extra: { challengeHash, userSignature: signature, decision, reason, checks, receiptHash: receipt?.hash ?? null },
      });
      // 잘못된 서명은 사용자의 거절이 아니다. 시도만 기록하고 챌린지는 만료까지 대기 상태로 둔다.
      if (reason !== "STEP_UP_SIGNATURE_INVALID")
        this.db.prepare("UPDATE payments SET status = ?, reason = ?, month_key = ?, receipt = ? WHERE payment_id = ?").run(decision, reason, receipt ? v!.monthKey : null, receipt ? JSON.stringify(receipt) : null, paymentId);
      return { paymentId, decision, recordId: record.recordId, ...(reason ? { reason } : {}), ...(receipt ? { receipt } : {}) };
    });
  }

  // ---------- 이력·증거 ----------
  listPayments(principalId: string) {
    const rows = this.db.prepare("SELECT * FROM payments WHERE principal_id = ? ORDER BY created_at DESC, rowid DESC").all(principalId) as PaymentRow[];
    return rows.map((p) => ({ paymentId: p.payment_id, mandateId: p.mandate_id, merchantId: p.merchant_id, merchantName: this.merchants.get(p.merchant_id)?.name ?? null, totalKrw: p.total_krw, decision: p.status, reason: p.reason, createdAt: p.created_at }));
  }
  // 분쟁 증거 묶음(spec 8절). 판정은 게이트웨이를 믿지 않는 검증기가 한다. 여기서는 있는 그대로 내준다.
  async evidence(principalId: string, paymentId: string) {
    const p = this.paymentRow(principalId, paymentId), row = this.mandateRow(p.mandate_id, principalId), mandate = JSON.parse(row.body) as IntentMandate;
    const merchant = this.merchants.get(p.merchant_id), spki = this.deviceSpki(principalId, mandate.deviceKeyId);
    const records = [...this.ledger.listRecords(principalId, { mandateId: p.mandate_id }).filter((r) => r.kind.startsWith("MANDATE_")), ...this.ledger.listRecords(principalId, { paymentId })].sort((a, b) => a.seq - b.seq);
    const proofs = [];
    for (const r of records) { const { record: _r, ...proof } = await this.ledger.proof(principalId, r.recordId); proofs.push({ recordId: r.recordId, ...proof }); }
    return {
      mandate, mandateStatus: row.status, deviceKey: spki ? { deviceKeyId: mandate.deviceKeyId, alg: "ES256", publicKeySpki: spki } : null,
      cart: JSON.parse(p.cart) as CartMandate, merchantKey: merchant ? { merchantId: merchant.merchantId, name: merchant.name, category: merchant.category, actions: merchant.actions, alg: "Ed25519", publicKeySpki: merchant.publicKeySpki } : null,
      records, proofs, receipt: p.receipt ? (JSON.parse(p.receipt) as Receipt) : null, gatewayKey: this.gatewayKey(),
    };
  }
}

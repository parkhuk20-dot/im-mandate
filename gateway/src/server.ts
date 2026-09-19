// 게이트웨이 HTTP 서버. 경로·필드는 docs/spec.md 6절. 포트 8790. 모의다.
// 인증 둘: 사용자 x-session → principalId, 에이전트 x-agent-token → agentId. 서로의 경로는 401.
// 입력 검증은 "판단에 쓰는 필드"만 본다. 가맹점 텍스트(items[].name, fees[].name 등)는 읽지도 판단에 쓰지도 않는다(서명 대상이라 그대로 보관만 한다).
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { anchorFromEnv } from "../../ledger/src/anchor.ts";
import { canonical, isIsoWithOffset } from "../../ledger/src/canon.ts";
import { LedgerError } from "../../ledger/src/ledger.ts";
import type { Signature } from "../../ledger/src/sig.ts";
import { ACTIONS, RISK_FLAGS, type Action, type CartMandate, type IntentMandate, type MerchantEntry, type RiskFlag } from "../../ledger/src/types.ts";
import { Gateway, SESSIONS, type GatewayOptions, type PaymentRequest } from "./gateway.ts";

class Bad extends Error {}
const bad = (m: string): never => { throw new Bad(m); };
const str = (v: unknown, name: string, max = 200, min = 1): string => (typeof v === "string" && v.length >= min && v.length <= max ? v : bad(`${name}: string(${min}..${max}) 필요`));
const int = (v: unknown, name: string, min = 0): number => (Number.isSafeInteger(v) && (v as number) >= min ? (v as number) : bad(`${name}: ${min} 이상 정수 필요`));
const obj = (v: unknown, name: string): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${name}: object 필요`));
const arr = (v: unknown, name: string, max = 100): unknown[] => (Array.isArray(v) && v.length <= max ? v : bad(`${name}: array(<=${max}) 필요`));
const iso = (v: unknown, name: string): string => (isIsoWithOffset(v) ? v : bad(`${name}: 오프셋 있는 ISO-8601 필요`));
const re = (v: unknown, name: string, r: RegExp): string => (typeof v === "string" && r.test(v) ? v : bad(`${name}: 형식`));
const action = (v: unknown, name: string): Action => ((ACTIONS as readonly string[]).includes(v as string) ? (v as Action) : bad(`${name}: order|topup|pay_bill`));
const HEX64 = /^[0-9a-f]{64}$/, HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const signature = (v: unknown, name: string, alg: string): Signature => {
  const s = obj(v, name);
  if (s.alg !== alg) bad(`${name}.alg: ${alg} 필요`);
  return { alg: s.alg as Signature["alg"], publicKeyId: str(s.publicKeyId, `${name}.publicKeyId`, 40), sig: str(s.sig, `${name}.sig`, 400) };
};

// 형식만 본다. 서명은 Gateway가 "받은 그대로의 문서"로 검증하므로 여기서 필드를 고치거나 버리지 않는다.
function parseMandate(raw: unknown): IntentMandate {
  const m = obj(raw, "mandate"), scope = obj(m.scope, "scope"), limits = obj(m.limits, "limits"), su = obj(m.stepUp, "stepUp"), hours = obj(su.activeHours, "stepUp.activeHours");
  if (m.type !== "im-mandate/intent/v1") bad("type");
  re(m.mandateId, "mandateId", /^mnd_[\w-]{8,80}$/); str(m.principalId, "principalId", 80); str(m.agentId, "agentId", 80); str(m.deviceKeyId, "deviceKeyId", 40);
  const ids = arr(scope.merchantIds, "scope.merchantIds", 50).map((x, i) => str(x, `scope.merchantIds[${i}]`, 80));
  const cats = arr(scope.categories, "scope.categories", 50).map((x, i) => str(x, `scope.categories[${i}]`, 80));
  const acts = arr(scope.actions, "scope.actions", 3).map((x, i) => action(x, `scope.actions[${i}]`));
  if (ids.length + cats.length === 0 || acts.length === 0 || new Set(acts).size !== acts.length) bad("scope: 가맹점(ID 또는 업종)과 동작이 하나 이상 필요, 중복 불가");
  int(limits.perTransactionKrw, "limits.perTransactionKrw", 1); int(limits.monthlyKrw, "limits.monthlyKrw", 1); int(su.overKrw, "stepUp.overKrw");
  if (typeof su.firstTimeMerchant !== "boolean") bad("stepUp.firstTimeMerchant: boolean 필요");
  re(hours.from, "stepUp.activeHours.from", HHMM); re(hours.to, "stepUp.activeHours.to", HHMM);
  if (Date.parse(iso(m.validFrom, "validFrom")) >= Date.parse(iso(m.validUntil, "validUntil"))) bad("validFrom < validUntil 필요");
  iso(m.issuedAt, "issuedAt"); re(m.nonce, "nonce", /^[0-9a-f]{32}$/); re(m.hash, "hash", HEX64);
  if (signature(m.userSignature, "userSignature", "ES256").publicKeyId !== m.deviceKeyId) bad("userSignature.publicKeyId ≠ deviceKeyId");
  return m as unknown as IntentMandate;
}

function parseCart(raw: unknown): CartMandate {
  const c = obj(raw, "cart");
  if (c.type !== "im-mandate/cart/v1") bad("cart.type");
  re(c.cartId, "cart.cartId", /^cart_[\w-]{8,80}$/); str(c.merchantId, "cart.merchantId", 80);
  const act = action(c.action, "cart.action");
  for (const [i, x] of arr(c.items, "cart.items", 100).entries()) { const it = obj(x, `cart.items[${i}]`); int(it.unitPriceKrw, `cart.items[${i}].unitPriceKrw`); int(it.qty, `cart.items[${i}].qty`, 1); }
  for (const [i, x] of arr(c.fees, "cart.fees", 20).entries()) int(obj(x, `cart.fees[${i}]`).amountKrw, `cart.fees[${i}].amountKrw`);
  int(c.discountKrw, "cart.discountKrw");
  if (!Number.isSafeInteger(c.totalKrw)) bad("cart.totalKrw: 정수 필요"); // 0 이하·한도 초과는 형식 오류가 아니라 ⑥의 거절 사유다
  if (act === "topup") int(c.creditKrw, "cart.creditKrw", 1); else if (c.creditKrw !== null) bad("cart.creditKrw: topup이 아니면 null");
  if (c.payWith !== undefined && (act !== "order" || (c.payWith !== "local_currency" && c.payWith !== "account"))) bad("cart.payWith: order에서만 local_currency|account");
  iso(c.issuedAt, "cart.issuedAt"); iso(c.expiresAt, "cart.expiresAt"); re(c.hash, "cart.hash", HEX64);
  signature(c.merchantSignature, "cart.merchantSignature", "Ed25519");
  return c as unknown as CartMandate;
}

// trace는 에이전트의 주장이다. 판단에 쓰지 않고 기록에만 넣는다. args는 작은 구조만: 원시값, 원시값 배열, 1단계 객체.
function parseTrace(raw: unknown): unknown[] {
  const prim = (v: unknown, name: string) => (v === null || typeof v === "boolean" || Number.isSafeInteger(v) || (typeof v === "string" && v.length <= 80) ? v : bad(`${name}: string(<=80)|정수|boolean|null 필요`));
  const val = (v: unknown, name: string) => (Array.isArray(v) ? arr(v, name, 50).map((x, i) => prim(x, `${name}[${i}]`)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [str(k, `${name} key`, 40), prim(x, `${name}.${k}`)])) : prim(v, name));
  const out = arr(raw ?? [], "trace", 50).map((x, i) => {
    const t = obj(x, `trace[${i}]`), n = `trace[${i}]`;
    const args = t.args === undefined ? undefined : Object.fromEntries(Object.entries(obj(t.args, `${n}.args`)).map(([k, v]) => [str(k, `${n}.args key`, 40), val(v, `${n}.args.${k}`)]));
    return { tool: str(t.tool, `${n}.tool`, 40), ...(args ? { args } : {}), argsHash: str(t.argsHash, `${n}.argsHash`, 128), resultHash: str(t.resultHash, `${n}.resultHash`, 128), at: iso(t.at, `${n}.at`) };
  });
  if (Buffer.byteLength(canonical(out)) > 16384) bad("trace: 16KB 이하");
  return out;
}
// 에이전트의 위험 표시. 정해진 값만 받는다. 붙이면 단계 상승이 더해질 뿐이다(policy.ts agentFlagged).
function parseRiskFlags(raw: unknown): { riskFlags?: RiskFlag[] } {
  if (raw === undefined) return {};
  const flags = arr(raw, "riskFlags", RISK_FLAGS.length).map((x, i) => (RISK_FLAGS as readonly unknown[]).includes(x) ? (x as RiskFlag) : bad(`riskFlags[${i}]: ${RISK_FLAGS.join("|")}`));
  return flags.length ? { riskFlags: [...new Set(flags)] } : {};
}
function parsePayment(raw: unknown): PaymentRequest {
  const b = obj(raw, "body");
  return { mandateId: str(b.mandateId, "mandateId", 100), cart: parseCart(b.cart), idempotencyKey: str(b.idempotencyKey, "idempotencyKey", 128, 8), trace: parseTrace(b.trace), ...parseRiskFlags(b.riskFlags) };
}

// CORS는 허용한 앱 출처에만 연다(기본: 시연 앱). 아무 웹페이지나 사용자의 세션으로 조회·철회를 부르지 못한다.
const ORIGINS = (process.env.APP_ORIGINS ?? "http://127.0.0.1:5183,http://localhost:5183").split(",");
const corsFor = (origin: string) => ({ ...(ORIGINS.includes(origin) ? { "access-control-allow-origin": origin, vary: "origin" } : {}), "access-control-allow-headers": "content-type,x-session", "access-control-allow-methods": "GET,POST,OPTIONS" });

export function createApp(opts: GatewayOptions) {
  const gateway = new Gateway(opts);
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const CORS = corsFor(String(req.headers.origin ?? ""));
    const json = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json", ...CORS }); res.end(JSON.stringify(body)); };
    try {
      if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
      const url = new URL(req.url ?? "/", "http://localhost"), m = req.method, path = url.pathname;
      let body: unknown = {};
      if (m === "POST") {
        let raw = "", bytes = 0; // 제한은 문자 수가 아니라 바이트다
        for await (const chunk of req) { bytes += (chunk as Buffer).length; if (bytes > 65536) return json(413, { error: "too large" }); raw += chunk; }
        try { body = raw ? JSON.parse(raw) : {}; } catch { return json(400, { error: "bad_input", detail: "JSON 아님" }); }
      }
      let r: RegExpMatchArray | null;
      // 공개
      if (m === "GET" && path === "/merchants") return json(200, { merchants: gateway.listMerchants() });
      if (m === "GET" && path === "/gateway-key") return json(200, gateway.gatewayKey());

      // 에이전트: x-agent-token만 본다. 세션 헤더가 있어도 소용없다.
      const isAgentPath = path.startsWith("/agent/") || (m === "POST" && path === "/payments");
      if (isAgentPath) {
        const token = String(req.headers["x-agent-token"] ?? "");
        const agentId = Object.hasOwn(opts.agentTokens, token) ? opts.agentTokens[token]! : null;
        if (!agentId) return json(401, { error: "unauthorized" });
        if (m === "GET" && path === "/agent/mandates") return json(200, { mandates: gateway.agentMandates(agentId) });
        if (m === "GET" && path === "/agent/recent-orders") return json(200, { orders: gateway.agentRecentOrders(agentId) });
        if (m === "GET" && path === "/agent/wallet") return json(200, gateway.agentWallet(agentId, str(url.searchParams.get("mandateId"), "mandateId", 100)));
        if (m === "GET" && (r = path.match(/^\/agent\/payments\/([\w-]+)$/))) return json(200, gateway.agentPayment(agentId, r[1]!));
        if (m === "POST" && path === "/payments") return json(200, await gateway.pay(agentId, parsePayment(body)));
        return json(404, { error: "not found" });
      }

      // 사용자: x-session만 본다. 에이전트 토큰으로는 들어올 수 없다.
      const session = String(req.headers["x-session"] ?? "");
      const principalId = Object.hasOwn(SESSIONS, session) ? SESSIONS[session]! : null;
      if (!principalId) return json(401, { error: "unauthorized" });
      if (m === "POST" && path === "/devices") {
        const b = obj(body, "body");
        if (b.alg !== "ES256") bad("alg: ES256 필요");
        return json(201, gateway.registerDevice(principalId, str(b.publicKeySpki, "publicKeySpki", 400), b.authorizedBy === undefined ? null : signature(b.authorizedBy, "authorizedBy", "ES256")));
      }
      if (m === "POST" && path === "/mandates") return json(201, await gateway.registerMandate(principalId, parseMandate(obj(body, "body").mandate)));
      if (m === "GET" && path === "/mandates") return json(200, { mandates: gateway.listMandates(principalId) });
      if (m === "POST" && (r = path.match(/^\/mandates\/([\w-]+)\/revoke$/))) return json(200, await gateway.revokeMandate(principalId, r[1]!));
      if (m === "GET" && path === "/step-ups") return json(200, { stepUps: gateway.stepUps(principalId) });
      if (m === "POST" && (r = path.match(/^\/payments\/([\w-]+)\/step-up$/))) {
        const b = obj(body, "body");
        if (typeof b.approve !== "boolean") bad("approve: boolean 필요");
        return json(200, await gateway.resolveStepUp(principalId, r[1]!, b.approve as boolean, b.approve ? signature(b.signature, "signature", "ES256") : null));
      }
      if (m === "GET" && path === "/wallet") return json(200, gateway.wallet(principalId));
      if (m === "GET" && path === "/payments") return json(200, { payments: gateway.listPayments(principalId) });
      if (m === "GET" && (r = path.match(/^\/payments\/([\w-]+)\/evidence$/))) return json(200, await gateway.evidence(principalId, r[1]!));
      if (m === "GET" && (r = path.match(/^\/records\/([\w-]+)\/proof$/))) return json(200, await gateway.ledger.proof(principalId, r[1]!));
      if (m === "POST" && path === "/anchor") {
        try { return json(200, await gateway.ledger.anchor()); } catch (e) { console.error("[gateway] 앵커 실패, UNANCHORED 유지:", (e as Error).message); return json(503, { error: "anchor_unavailable" }); }
      }
      return json(404, { error: "not found" });
    } catch (e) {
      if (e instanceof Bad) return json(400, { error: "bad_input", detail: e.message });
      if (e instanceof LedgerError) return json(e.status, { error: e.code, ...(e.detail ? { detail: e.detail } : {}) });
      console.error("[gateway] 기록 실패 → 결제하지 않음:", (e as Error).message);
      return json(500, { error: "record_write_failed" }); // 트랜잭션이 롤백됐다. 잔액은 그대로다
    }
  }
  return { handle, gateway };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
  const registryPath = resolve(root, process.env.MERCHANT_REGISTRY ?? "merchants/data/registry.json");
  if (!existsSync(registryPath)) { console.error(`가맹점 등록부가 없다: ${registryPath}\n먼저 가맹점 서버를 실행해 등록부를 만든다: npm run merchants`); process.exit(1); }
  const merchants = JSON.parse(readFileSync(registryPath, "utf8")) as MerchantEntry[];
  const PORT = Number(process.env.PORT ?? 8790);
  const { mode, adapter, detail } = anchorFromEnv(`${root}/ledger/data`); // 체인 설정(chain.json)·파일 앵커는 ledger/data, DB·게이트웨이 키는 gateway/data
  const { handle, gateway } = createApp({
    dbPath: `${root}/gateway/data/gateway.db`, gatewayKeyPath: `${root}/gateway/data/gateway-key.pem`, anchor: adapter, merchants,
    agentTokens: { [process.env.AGENT_TOKEN ?? "demo-agent-token"]: "im-mandate-agent" },
  });
  // 주기 앵커(기본 60초, ANCHOR_INTERVAL_SEC=0이면 끔). 앵커 전 기록은 분쟁 판정에서 "보류"로 나온다. 실패하면 UNANCHORED로 남고 다음 주기에 다시 묶는다.
  const every = Number(process.env.ANCHOR_INTERVAL_SEC ?? 60);
  if (every > 0) setInterval(() => { gateway.ledger.anchor().then((a) => a.count && console.log(`[gateway] 앵커 ${a.count}건 root=${a.root}`), (e) => console.error("[gateway] 주기 앵커 실패:", (e as Error).message)); }, every * 1000).unref();
  createServer(handle).listen(PORT, "127.0.0.1", () => console.log(`[im-mandate gateway] http://localhost:${PORT} 가맹점 ${merchants.length}곳, chain=${mode} ${detail} (모의. 실제 은행·지역화폐·체인 아님)`));
}

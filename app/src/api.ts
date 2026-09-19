// 게이트웨이(모의 은행)·에이전트 호출. 사용자 경로는 x-session으로만 들어간다. 모의다.
import type { MandateCore, MerchantInfo } from "./mandate.ts";
import type { Signature } from "./device.ts";
import type { Evidence } from "../../ledger/src/verify.ts";

const GW = import.meta.env.VITE_GATEWAY_URL ?? "http://127.0.0.1:8790";
const AGENT = import.meta.env.VITE_AGENT_URL ?? "http://127.0.0.1:8795";

// 은행 세션(x-session)은 게이트웨이에 보낸다. 로컬 에이전트에는 앱-에이전트 토큰만 보내고, 공개 배포본에서는 방문자 공간을 고르도록 세션도 함께 보낸다(에이전트가 사용자 행세를 하는 데 쓰이지 않는다: 은행에는 에이전트 토큰으로만 들어간다).
// 배포본은 서버가 인스턴스마다 저장소를 따로 갖는다. 기기 키를 모르는 인스턴스에 걸리면 한 번 다시 등록하고 재시도한다(로컬 시연에는 영향 없다).
let reregister: (() => Promise<void>) | null = null;
export const onDeviceUnknown = (fn: () => Promise<void>) => { reregister = fn; };

// 로컬 시연은 시연 사용자 하나(demo-session-u1). 공개 배포본은 방문자마다 자기 공간을 갖도록 브라우저가 세션을 하나 만들어 저장한다.
const SESSION = (() => {
  if (import.meta.env.VITE_CHAIN_MODE !== "file") return "demo-session-u1";
  try { const v = localStorage.getItem("im-mandate-visitor"); if (v && /^demo-[0-9a-f-]{36}$/.test(v)) return v; const n = "demo-" + crypto.randomUUID(); localStorage.setItem("im-mandate-visitor", n); return n; }
  catch { return "demo-" + crypto.randomUUID(); } // 저장이 막힌 브라우저는 새로고침하면 새 공간이 된다
})();

async function once<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(base === GW ? { "x-session": SESSION } : { "x-app-token": import.meta.env.VITE_AGENT_APP_TOKEN ?? "demo-app-token", ...(import.meta.env.VITE_CHAIN_MODE === "file" ? { "x-session": SESSION } : {}) }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.detail ?? j.error ?? `HTTP ${r.status}`);
  return j as T;
}
async function call<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
  try { return await once<T>(base, method, path, body); }
  catch (e) {
    if (!reregister || !/DEVICE_KEY_UNKNOWN/.test((e as Error).message)) throw e;
    await reregister();
    return once<T>(base, method, path, body);
  }
}
export type SignedMandate = MandateCore & { hash: string; userSignature: Signature };
export type MandateView = { mandate: SignedMandate; status: "ACTIVE" | "REVOKED"; revokedAt: string | null; usedThisMonthKrw: number };
export type Challenge = { type: string; paymentId: string; mandateId: string; merchantId: string; merchantName: string; totalKrw: number; creditKrw: number | null; cartHash: string; reasons: string[]; nonce: string; expiresAt: string };
export type CartView = { action: "order" | "topup" | "pay_bill"; payWith?: "local_currency" | "account"; items: { name: string; unitPriceKrw: number; qty: number }[]; fees: { name: string; amountKrw: number }[]; discountKrw: number; totalKrw: number };
export type StepUp = { challenge: Challenge; challengeHash: string; cart: CartView };
export type Payment = { paymentId: string; mandateId: string; merchantId: string; merchantName: string | null; totalKrw: number; decision: "APPROVED" | "DENIED" | "STEP_UP_REQUIRED"; reason: string | null; createdAt: string };
export type AgentStep = { tool: string; args: Record<string, unknown>; result: Record<string, unknown>; at: string };
export type { Comparison } from "../../agent/src/compare.ts";
import type { Comparison } from "../../agent/src/compare.ts";
export type RunResult = { mode: string; model: string; message: string; question: string | null; steps: AgentStep[]; pendingPaymentId: string | null; comparison?: Comparison | null };

export const api = {
  registerDevice: (publicKeySpki: string) => call<{ deviceKeyId: string }>(GW, "POST", "/devices", { alg: "ES256", publicKeySpki }),
  merchants: () => call<{ merchants: MerchantInfo[] }>(GW, "GET", "/merchants").then((r) => r.merchants),
  mandates: () => call<{ mandates: MandateView[] }>(GW, "GET", "/mandates").then((r) => r.mandates),
  issue: (mandate: SignedMandate) => call(GW, "POST", "/mandates", { mandate }),
  revoke: (id: string) => call(GW, "POST", `/mandates/${id}/revoke`, {}),
  wallet: () => call<{ walletKrw: number; accountKrw: number }>(GW, "GET", "/wallet"),
  stepUps: () => call<{ stepUps: StepUp[] }>(GW, "GET", "/step-ups").then((r) => r.stepUps),
  resolveStepUp: (paymentId: string, approve: boolean, signature?: Signature) => call<{ decision: string; reason?: string }>(GW, "POST", `/payments/${paymentId}/step-up`, approve ? { approve, signature } : { approve }),
  payments: () => call<{ payments: Payment[] }>(GW, "GET", "/payments").then((r) => r.payments),
  evidence: (paymentId: string) => call<Evidence>(GW, "GET", `/payments/${paymentId}/evidence`),
  anchor: () => call<{ batchId: string | null; root: string | null; count: number }>(GW, "POST", "/anchor", {}),
  // 배포본 전용: 체인 노드가 없어 이 서버가 내준 앵커 파일에서 Root를 읽는다(로컬 시연은 체인에서 직접 읽는다).
  anchors: () => call<{ anchors: { batchId: string; root: string }[]; mandates: Record<string, { status: string }> }>(GW, "GET", "/anchors"),
  run: (request: string, mode?: "mock") => call<RunResult>(AGENT, "POST", "/run", { request, ...(mode ? { mode } : {}) }),
  resume: (paymentId: string) => call<{ decision: string; merchantConfirmed: boolean }>(AGENT, "POST", "/resume", { paymentId }),
};

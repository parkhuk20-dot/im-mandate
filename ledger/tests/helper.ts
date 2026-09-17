// 테스트 공통: 임시 DB·키·앵커 파일로 서버를 띄운다. 시계는 주입.
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server.ts";
import { FileAnchorAdapter } from "../src/anchor.ts";

export const SESSION = "demo-session-u1";

export async function startApp(clock: { now: string } = { now: "2026-09-16T10:00:00+09:00" }) {
  const dir = mkdtempSync(join(tmpdir(), "im-guide-ledger-"));
  const app = createApp({ dbPath: join(dir, "ledger.db"), issuerKeyPath: join(dir, "issuer-key.pem"), anchor: new FileAnchorAdapter(join(dir, "anchors.json")), clock: () => clock.now });
  const srv = createServer(app.handle);
  await new Promise<void>((ok) => srv.listen(0, ok));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const api = async (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown, session: string | null = SESSION) => {
    const headers: Record<string, string> = { "content-type": "application/json", connection: "close" }; // 서버를 닫고 새로 띄우면 포트가 재사용될 수 있어 keep-alive 풀을 쓰지 않는다
    if (session) headers["x-session"] = session;
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { dir, api, ledger: app.ledger, clock, close: () => new Promise<void>((ok) => srv.close(() => ok())) };
}

export const DELEGATION = {
  agentId: "im-guide-agent",
  allowedActions: ["navigate", "select_account", "select_payee", "enter_amount", "view_balance", "select_bill", "submit_transfer", "submit_bill_payment"],
  limits: { perTransactionKrw: 50_000, monthlyKrw: 100_000 },
  allowedPayees: [{ payeeId: "p-daughter" }, { payeeId: "b-elec" }],
  allowedAccounts: ["acc-1"],
  validFrom: "2026-09-01T00:00:00+09:00", validUntil: "2026-12-31T23:59:59+09:00",
};

export const el = (id: string, label = id, disabled = false) => ({ id, kind: "button", label, disabled });
export const CONFIRM_ELEMENTS = [el("btn-back"), el("btn-transfer-submit", "보내기"), el("btn-transfer-cancel", "그만두기")];

// 이체 확인 화면에서 submit_transfer 요청. 화면 draft와 params가 같다.
export function transferReq(delegationId: string, over: { amountKrw?: number; payeeId?: string; accountId?: string; nonce?: string; guidance?: string; notice?: string; draft?: Record<string, unknown>; elements?: unknown[]; targetElementId?: string; action?: string; screen?: string } = {}) {
  const amountKrw = over.amountKrw ?? 30_000, payeeId = over.payeeId ?? "p-daughter", accountId = over.accountId ?? "acc-1";
  const target = over.targetElementId ?? "btn-transfer-submit";
  return {
    delegationId, nonce: over.nonce ?? crypto.randomUUID(), action: over.action ?? "submit_transfer",
    params: { accountId, payeeId, amountKrw, targetElementId: target },
    screen: { screen: over.screen ?? "transfer-confirm", elements: over.elements ?? CONFIRM_ELEMENTS, data: { draft: over.draft ?? { accountId, payeeId, amountKrw, billId: null, dayOfMonth: 25, smsText: "" }, notice: over.notice ?? "", payees: [{ id: "p-son", name: "아들" }] } },
    guide: { model: "mock", promptHash: "", targetElementId: target, guidance: over.guidance ?? "보내기 버튼을 누르세요", risk: "MONEY" },
  };
}

export function navReq(delegationId: string, target = "btn-home-transfer", over: { guidance?: string; action?: string; params?: Record<string, unknown> } = {}) {
  return {
    delegationId, nonce: crypto.randomUUID(), action: over.action ?? "navigate", params: over.params ?? { targetElementId: target },
    screen: { screen: "home", elements: [el("row-account-main"), el("btn-home-transfer", "돈 보내기"), el("row-promo-1", "대출")], data: { draft: { accountId: "acc-1", payeeId: null, amountKrw: 0, billId: null } } },
    guide: { model: "mock", promptHash: "", targetElementId: target, guidance: over.guidance ?? "돈 보내기를 누르세요", risk: "NONE" },
  };
}

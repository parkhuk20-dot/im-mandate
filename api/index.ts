// 배포용 어댑터: 게이트웨이·모의 가맹점 4곳·에이전트를 서버리스 함수 하나에 담는다. 시연용 공개 URL을 위한 것이고, 로컬 시연(scripts/demo.sh)이 정본이다.
// 로컬과 다른 점(화면에도 표시한다): ① 체인이 없다 — 위임장 상태와 앵커는 /tmp의 파일 앵커다. 그래서 분쟁 판정은 체인이 아니라 이 서버가 내준 앵커 파일을 읽는다.
// ② 저장소가 /tmp라 인스턴스가 바뀌면 위임장·결제 기록이 사라진다. ③ 에이전트는 기본이 모의 계획(AGENT_MODE=mock)이다.
// 경로: /api/gw/* 게이트웨이, /api/m/<merchantId>/* 가맹점, /api/agent/run|resume 에이전트, /api/gw/anchors 앵커 파일(읽기 전용).
// vercel.json의 rewrite가 원래 경로를 쿼리 p로 넘긴다(/api/gw/wallet → /api/index?p=gw/wallet).
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, createPrivateKey, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createApp } from "../gateway/src/server.ts";
import { FileAnchorAdapter } from "../ledger/src/anchor.ts";
import { spkiOf } from "../ledger/src/sig.ts";
import type { MerchantEntry } from "../ledger/src/types.ts";
import { allDefs, createMerchant } from "../merchants/src/merchants.ts";
import { runAgent } from "../agent/src/agent.ts";
import { AgentRun } from "../agent/src/tools.ts";

const DIR = "/tmp/im-mandate";
const ANCHORS = `${DIR}/chain/anchors.json`;
const AGENT_TOKEN = "deploy-agent-token";
const APP_TOKEN = process.env.AGENT_APP_TOKEN ?? "demo-app-token";

// 인스턴스가 여러 개 떠도 가맹점·게이트웨이 키가 같아야 서명이 맞는다. 시연용 고정 시드에서 Ed25519 키를 만든다(비밀이 아니다. 사용자 기기 키와 무관하다).
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const seededKey = (label: string): KeyObject => {
  const seed = createHash("sha256").update(`im-mandate-deploy-demo/${label}`).digest();
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
};

// 배포에서는 이 서버가 앵커 파일을 그대로 내준다. 브라우저 검증기는 그 파일에서 Root를 읽는다(로컬 시연처럼 체인 노드에서 읽는 것이 아니다).
const readAnchors = () => ({
  anchors: existsSync(ANCHORS) ? JSON.parse(readFileSync(ANCHORS, "utf8")) : [],
  mandates: existsSync(ANCHORS.replace(/\.json$/, "") + ".mandates.json") ? JSON.parse(readFileSync(ANCHORS.replace(/\.json$/, "") + ".mandates.json", "utf8")) : {},
});

let app: ReturnType<typeof createApp> | null = null;
let merchantHandlers: Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>> | null = null;

function boot(origin: string) {
  if (app && merchantHandlers) return { app, merchantHandlers };
  mkdirSync(DIR, { recursive: true });
  merchantHandlers = new Map();
  const merchants: MerchantEntry[] = [];
  const gatewayKeyPath = `${DIR}/gateway-key.pem`;
  if (!existsSync(gatewayKeyPath)) writeFileSync(gatewayKeyPath, seededKey("gateway").export({ type: "pkcs8", format: "pem" }) as string, { mode: 0o600 });
  const gatewaySpki = () => Promise.resolve(spkiOf(seededKey("gateway")));
  for (const def of allDefs()) {
    const key = seededKey(def.merchantId);
    const m = createMerchant(def, { key, gatewayKeySpki: gatewaySpki });
    merchantHandlers.set(def.merchantId, m.handle);
    merchants.push(m.entry(`${origin}/api/m/${def.merchantId}`));
  }
  app = createApp({
    dbPath: `${DIR}/gateway.db`, gatewayKeyPath, anchor: new FileAnchorAdapter(ANCHORS), merchants,
    agentTokens: { [AGENT_TOKEN]: "im-mandate-agent" },
  });
  return { app, merchantHandlers };
}

// Vercel이 본문을 미리 읽어 두므로, 노드 핸들러가 다시 읽을 수 있게 스트림으로 되돌린다.
function withBody(req: IncomingMessage & { body?: unknown }, url: string): IncomingMessage {
  const raw = req.body === undefined ? "" : typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  const stream = Readable.from(raw ? [Buffer.from(raw)] : []) as unknown as IncomingMessage;
  return Object.assign(stream, { method: req.method, headers: req.headers, url });
}
const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  const origin = `https://${req.headers["x-forwarded-host"] ?? req.headers.host}`;
  const { app, merchantHandlers } = boot(origin);
  const url = new URL(req.url ?? "/", origin);
  const path = "/" + (url.searchParams.get("p") ?? "").replace(/^\/+/, "");
  url.searchParams.delete("p");
  const search = url.searchParams.toString() ? "?" + url.searchParams.toString() : "";

  if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-origin": origin, "access-control-allow-headers": "content-type,x-session,x-app-token", "access-control-allow-methods": "GET,POST,OPTIONS" }); return res.end(); }
  if (path === "/gw/anchors") return json(res, 200, readAnchors());

  if (path.startsWith("/gw/")) return app.handle(withBody(req, path.slice(3) + search), res);

  const m = path.match(/^\/m\/([\w-]+)(\/.*)$/);
  if (m && merchantHandlers.has(m[1]!)) return merchantHandlers.get(m[1]!)!(withBody(req, m[2]!), res);

  if (path === "/agent/run" || path === "/agent/resume") {
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (req.headers["x-app-token"] !== APP_TOKEN) return json(res, 401, { error: "unauthorized" });
    const b = (typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body ?? {})) as { request?: unknown; paymentId?: unknown; mode?: unknown };
    const env = { gatewayUrl: `${origin}/api/gw`, agentToken: AGENT_TOKEN };
    if (path === "/agent/resume") return typeof b.paymentId === "string" ? json(res, 200, await new AgentRun(env).resume(b.paymentId)) : json(res, 400, { error: "bad input" });
    if (typeof b.request !== "string" || b.request.length < 1 || b.request.length > 300) return json(res, 400, { error: "bad input" });
    const mode = process.env.ANTHROPIC_API_KEY && process.env.AGENT_MODE !== "mock" && b.mode !== "mock" ? "claude" : "mock";
    return json(res, 200, await runAgent(env, b.request, mode));
  }
  return json(res, 404, { error: "not found" });
}

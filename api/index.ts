// 배포용 어댑터: 게이트웨이·모의 가맹점 4곳·에이전트를 서버리스 함수 하나에 담는다. 시연용 공개 URL을 위한 것이고, 로컬 시연(scripts/demo.sh)이 정본이다.
// 로컬과 다른 점(화면에도 표시한다): ① 체인이 없다 — 위임장 상태와 앵커는 /tmp의 파일 앵커다. 그래서 분쟁 판정은 체인이 아니라 이 서버가 내준 앵커 파일을 읽는다.
// ② 저장소가 /tmp라 인스턴스가 바뀌면 위임장·결제 기록이 사라진다. ③ 에이전트는 기본이 모의 계획(AGENT_MODE=mock)이다.
// 경로: /api/gw/* 게이트웨이, /api/m/<merchantId>/* 가맹점, /api/agent/run|resume 에이전트, /api/gw/anchors 앵커 파일(읽기 전용).
// vercel.json의 rewrite가 원래 경로를 쿼리 p로 넘긴다(/api/gw/wallet → /api/index?p=gw/wallet).
import { Readable } from "node:stream";
import { createServer } from "node:http";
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
const APP_TOKEN = process.env.AGENT_APP_TOKEN ?? "demo-app-token";

// 인스턴스가 여러 개 떠도 가맹점·게이트웨이 키가 같아야 서명이 맞는다. 시연용 고정 시드에서 Ed25519 키를 만든다(비밀이 아니다. 사용자 기기 키와 무관하다).
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const seededKey = (label: string): KeyObject => {
  const seed = createHash("sha256").update(`im-mandate-deploy-demo/${label}`).digest();
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
};

// 공개 URL은 여러 사람이 동시에 연다. 방문자(브라우저)마다 자기만의 시연 공간을 준다: 기록 DB·잔액·기기 등록·고지서·가맹점 상태가 따로다.
// 브라우저는 x-session: demo-<uuid> 를 보내고(앱이 처음 열 때 만들어 저장), 에이전트는 x-agent-token: agent.<같은 값> 을 쓴다.
const VISITOR = /^demo-[0-9a-f-]{36}$/;
type World = { app: ReturnType<typeof createApp>; merchants: Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>; dir: string };
const worlds = new Map<string, World>();
const MAX_WORLDS = 300; // ponytail: 인스턴스 메모리 보호용 상한. 넘으면 가장 오래된 방문자 공간부터 버린다(배포본은 원래 초기화될 수 있다).

// 배포에서는 이 서버가 방문자 공간의 앵커 파일을 그대로 내준다. 브라우저 검증기는 그 파일에서 요약값을 읽는다(로컬 시연처럼 체인 노드에서 읽는 것이 아니다).
const readAnchors = (dir: string) => {
  const f = `${dir}/chain/anchors.json`, mf = `${dir}/chain/anchors.mandates.json`;
  return { anchors: existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : [], mandates: existsSync(mf) ? JSON.parse(readFileSync(mf, "utf8")) : {} };
};

// 에이전트가 은행·가맹점을 부를 때 공개 주소로 나가면 다른 인스턴스(다른 기록)에 닿을 수 있다. 같은 인스턴스 안의 로컬 서버로 부르게 한다.
let localBase: Promise<string> | null = null;
const local = () => (localBase ??= new Promise<string>((ok) => {
  const srv = createServer((req, res) => { void handler(req, res); });
  srv.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(srv.address() as { port: number }).port}`));
}));

function world(base: string, sid: string): World {
  const hit = worlds.get(sid);
  if (hit) return hit;
  if (worlds.size >= MAX_WORLDS) worlds.delete(worlds.keys().next().value!);
  const dir = `${DIR}/${sid}`;
  mkdirSync(dir, { recursive: true });
  const gatewayKeyPath = `${dir}/gateway-key.pem`;
  if (!existsSync(gatewayKeyPath)) writeFileSync(gatewayKeyPath, seededKey("gateway").export({ type: "pkcs8", format: "pem" }) as string, { mode: 0o600 });
  const gatewaySpki = () => Promise.resolve(spkiOf(seededKey("gateway")));
  const merchants = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>(), entries: MerchantEntry[] = [];
  for (const def of allDefs()) {
    const m = createMerchant(def, { key: seededKey(def.merchantId), gatewayKeySpki: gatewaySpki });
    merchants.set(def.merchantId, m.handle);
    entries.push(m.entry(`${base}/api/m/${sid}/${def.merchantId}`)); // 이 주소는 에이전트(서버 안)만 쓴다
  }
  const app = createApp({ dbPath: `${dir}/gateway.db`, gatewayKeyPath, anchor: new FileAnchorAdapter(`${dir}/chain/anchors.json`), merchants: entries, agentTokens: { [`agent.${sid}`]: "im-mandate-agent" } });
  const w = { app, merchants, dir };
  worlds.set(sid, w);
  return w;
}

// Vercel이 본문을 미리 읽어 두므로, 노드 핸들러가 다시 읽을 수 있게 스트림으로 되돌린다.
function withBody(req: IncomingMessage & { body?: unknown }, url: string, headers = req.headers): IncomingMessage {
  // 인스턴스 안 로컬 서버로 들어온 요청은 Vercel이 본문을 읽지 않았다. 원래 스트림을 그대로 넘긴다.
  if (req.body === undefined) return Object.assign(req, { url, headers });
  const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  const stream = Readable.from(raw ? [Buffer.from(raw)] : []) as unknown as IncomingMessage;
  return Object.assign(stream, { method: req.method, headers, url });
}
const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  const origin = `https://${req.headers["x-forwarded-host"] ?? req.headers.host}`;
  const url = new URL(req.url ?? "/", origin);
  const base = await local();
  const path = url.searchParams.has("p") ? "/" + (url.searchParams.get("p") ?? "").replace(/^\/+/, "") : url.pathname.replace(/^\/api/, "");
  url.searchParams.delete("p");
  const search = url.searchParams.toString() ? "?" + url.searchParams.toString() : "";

  if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-origin": origin, "access-control-allow-headers": "content-type,x-session,x-app-token", "access-control-allow-methods": "GET,POST,OPTIONS" }); return res.end(); }

  // 가맹점: /m/<방문자>/<가맹점>/...
  const m = path.match(/^\/m\/(demo-[0-9a-f-]{36})\/([\w-]+)(\/.*)$/);
  if (m) { const h = world(base, m[1]!).merchants.get(m[2]!); return h ? h(withBody(req, m[3]!), res) : json(res, 404, { error: "not found" }); }

  // 게이트웨이: 방문자는 x-session, 에이전트는 x-agent-token으로 자기 공간을 가리킨다. 공간 안에서는 시연 사용자 하나(demo-session-u1)로 보인다.
  if (path.startsWith("/gw/")) {
    const session = String(req.headers["x-session"] ?? ""), agentTok = String(req.headers["x-agent-token"] ?? "");
    const sid = VISITOR.test(session) ? session : agentTok.startsWith("agent.") && VISITOR.test(agentTok.slice(6)) ? agentTok.slice(6) : null;
    if (!sid) return json(res, 401, { error: "unauthorized" });
    const w = world(base, sid);
    if (path === "/gw/anchors") return json(res, 200, readAnchors(w.dir));
    const headers = VISITOR.test(session) ? { ...req.headers, "x-session": "demo-session-u1" } : req.headers;
    return w.app.handle(withBody(req, path.slice(3) + search, headers), res);
  }

  if (path === "/agent/run" || path === "/agent/resume") {
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (req.headers["x-app-token"] !== APP_TOKEN) return json(res, 401, { error: "unauthorized" });
    const sid = String(req.headers["x-session"] ?? "");
    if (!VISITOR.test(sid)) return json(res, 401, { error: "unauthorized" });
    const b = (typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body ?? {})) as { request?: unknown; paymentId?: unknown; mode?: unknown };
    const env = { gatewayUrl: `${base}/api/gw`, agentToken: `agent.${sid}` };
    if (path === "/agent/resume") return typeof b.paymentId === "string" ? json(res, 200, await new AgentRun(env).resume(b.paymentId)) : json(res, 400, { error: "bad input" });
    if (typeof b.request !== "string" || b.request.length < 1 || b.request.length > 300) return json(res, 400, { error: "bad input" });
    const mode = process.env.ANTHROPIC_API_KEY && process.env.AGENT_MODE !== "mock" && b.mode !== "mock" ? "claude" : "mock";
    return json(res, 200, await runAgent(env, b.request, mode));
  }
  return json(res, 404, { error: "not found" });
}

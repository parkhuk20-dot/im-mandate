// 배포용 어댑터: 게이트웨이·모의 가맹점 4곳·에이전트를 서버리스 함수 하나에 담는다. 시연용 공개 URL을 위한 것이고, 로컬 시연(scripts/demo.sh)이 정본이다.
// 로컬과 다른 점(화면에도 표시한다): ① 체인이 없다 — 위임장 상태와 앵커는 /tmp의 파일 앵커다. 그래서 분쟁 판정은 체인이 아니라 이 서버가 내준 앵커 파일을 읽는다.
// ② 저장소가 /tmp라 인스턴스가 바뀌면 위임장·결제 기록이 사라진다. ③ 에이전트는 기본이 모의 계획(AGENT_MODE=mock)이다.
// 경로: /api/gw/* 게이트웨이, /api/m/<merchantId>/* 가맹점, /api/agent/run|resume 에이전트, /api/gw/anchors 앵커 파일(읽기 전용).
// vercel.json의 rewrite가 원래 경로를 쿼리 p로 넘긴다(/api/gw/wallet → /api/index?p=gw/wallet).
import { Readable } from "node:stream";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, createPrivateKey, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Redis } from "@upstash/redis";
import { createApp } from "../gateway/src/server.ts";
import { FileAnchorAdapter } from "../ledger/src/anchor.ts";
import { spkiOf } from "../ledger/src/sig.ts";
import type { CartMandate, MerchantEntry } from "../ledger/src/types.ts";
import { allDefs, createMerchant } from "../merchants/src/merchants.ts";
import { runAgent } from "../agent/src/agent.ts";
import { AgentRun } from "../agent/src/tools.ts";
import { judgeEnvOf, judgeGate, MAX_BODY_BYTES } from "./llm.ts";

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
type World = { app: ReturnType<typeof createApp>; merchants: Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>; dir: string; ver: number };
const worlds = new Map<string, World>();
const MAX_WORLDS = 300; // ponytail: 인스턴스 메모리 보호용 상한. 넘으면 가장 오래된 방문자 공간부터 버린다(배포본은 원래 초기화될 수 있다).

// ---------- 서버 인스턴스끼리 기록 공유(Upstash Redis) ----------
// 서버리스는 인스턴스가 여러 개 뜨고 인스턴스마다 /tmp가 따로다. 방문자 공간의 파일(기록 DB·앵커 파일)을 Redis에 통째로 두고,
// 요청 전에 더 새 판이 있으면 받아 오고, 쓰는 요청 뒤에 올린다. Redis 환경변수가 없으면 이 계층 없이 돈다(인스턴스마다 따로).
// ponytail: 방문자 공간 하나를 통째로 덮어쓰는 방식이라 같은 방문자의 쓰기가 두 인스턴스에서 동시에 일어나면 나중 것이 이긴다. 시연 한 사람 기준으로는 드물다. 필요하면 버전 비교 후 쓰기(WATCH/Lua)로 바꾼다.
const redisUrl = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL, redisToken = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
const redis = redisUrl && redisToken ? new Redis({ url: redisUrl, token: redisToken }) : null;
const FILES = ["gateway.db", "chain/anchors.json", "chain/anchors.mandates.json"];
const TTL_SEC = 7 * 24 * 3600; // 시연 공간은 마지막 사용 후 7일 뒤 지운다
const snapKey = (sid: string) => `im-mandate:v1:${sid}`;
type Snap = { ver: number; files: Record<string, string> };
// 같은 방문자의 요청은 이 인스턴스 안에서 한 줄로 처리한다. 다시 불러오기(DB 닫고 열기)와 다른 요청이 겹치면 쓰던 DB가 닫혀 오류가 난다.
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(sid: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(sid) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(sid, next.catch(() => {}));
  return next;
}
const pushing = new Map<string, Promise<void>>(); // 같은 인스턴스에서 올리는 중이면 읽기 전에 기다린다(올리는 도중에 옛 판으로 되돌리지 않게)

async function pull(base: string, sid: string): Promise<World> {
  if (!redis) return worlds.get(sid) ?? world(base, sid);
  await pushing.get(sid);
  const w = worlds.get(sid);
  const verRaw = await redis.hget<number>(snapKey(sid), "ver");
  const ver = Number(verRaw ?? 0);
  if (w && w.ver === ver) return w;
  if (!verRaw) return w ?? world(base, sid); // Redis에 아직 없다: 새 방문자
  const raw = await redis.hget<Snap["files"] | string>(snapKey(sid), "files"); // Upstash 클라이언트가 JSON을 이미 풀어서 준다
  const files = (typeof raw === "string" ? JSON.parse(raw) : raw ?? {}) as Snap["files"];
  if (w) { try { w.app.gateway.ledger.db.close(); } catch {} worlds.delete(sid); }
  const dir = `${DIR}/${sid}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(`${dir}/chain`, { recursive: true });
  for (const [name, b64] of Object.entries(files)) writeFileSync(`${dir}/${name}`, Buffer.from(b64, "base64"));
  const fresh = world(base, sid);
  fresh.ver = ver;
  return fresh;
}
function push(w: World, sid: string): Promise<void> {
  if (!redis) return Promise.resolve();
  const p = pushNow(w, sid).finally(() => { if (pushing.get(sid) === p) pushing.delete(sid); });
  pushing.set(sid, p);
  return p;
}
async function pushNow(w: World, sid: string) {
  if (!redis) return;
  w.app.gateway.ledger.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); // WAL 내용을 본 파일로 모은 뒤 읽는다
  const files: Snap["files"] = {};
  for (const name of FILES) if (existsSync(`${w.dir}/${name}`)) files[name] = readFileSync(`${w.dir}/${name}`).toString("base64");
  const ver = Number(await redis.hincrby(snapKey(sid), "ver", 1));
  await redis.hset(snapKey(sid), { files: JSON.stringify(files) });
  await redis.expire(snapKey(sid), TTL_SEC);
  w.ver = ver;
}
// 응답을 보내기 직전에 올린다. 보낸 뒤에 올리면 브라우저의 다음 요청이 다른 인스턴스에서 옛 판을 읽는다(방금 만든 확인 요청이 안 보이는 등).
// 게이트웨이는 트랜잭션을 끝낸 뒤에 응답을 쓰므로 end 시점에 파일을 읽어도 된다.
function saveBeforeEnd(res: ServerResponse, w: World, sid: string): () => Promise<void> {
  const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
  let done: Promise<void> | null = null;
  res.end = ((...a: unknown[]) => {
    // 배포본에는 1분 주기 앵커가 없다(요청이 없을 때 도는 프로세스가 없다). 쓰기마다 바로 확정해서 분쟁 화면이 "확정 전"에 머물지 않게 한다.
    // 저장소가 멈춰도 응답·방문자 잠금이 영원히 묶이지 않게 8초에서 끊는다(그때는 다음 쓰기에서 다시 올린다)
    const limit = <T,>(p: Promise<T>) => Promise.race([p, new Promise<void>((_, no) => setTimeout(() => no(new Error("8초 초과")), 8000).unref())]);
    done = limit(w.app.gateway.ledger.anchor()).catch((e) => console.error("[deploy] 앵커 실패:", (e as Error).message)).then(() => limit(push(w, sid))).catch((e) => console.error("[deploy] Redis 저장 실패:", (e as Error).message)).then(() => { end(...a); });
    return res;
  }) as typeof res.end;
  return () => done ?? Promise.resolve();
}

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
  // 가맹점 상태(고지서 납부 여부)는 메모리에만 있어 인스턴스가 바뀌면 사라진다. 고지서 날짜는 방문자가 처음 온 시각 기준으로 고정하고,
  // 납부 여부·월 충전 누적은 아래에서 게이트웨이의 승인 기록으로 되살린다. 그러지 않으면 낸 과태료가 다시 "미납"으로 보인다.
  const dbPath = `${dir}/gateway.db`;
  let firstSeen: string | undefined;
  if (existsSync(dbPath)) { const d = new DatabaseSync(dbPath, { readOnly: true }); try { firstSeen = (d.prepare("SELECT MIN(created_at) AS t FROM device_keys").get() as { t: string | null } | undefined)?.t ?? undefined; } catch {} finally { d.close(); } }
  const defs = allDefs(firstSeen);
  for (const def of defs) {
    const m = createMerchant(def, { key: seededKey(def.merchantId), gatewayKeySpki: gatewaySpki });
    merchants.set(def.merchantId, m.handle);
    entries.push(m.entry(`${base}/api/m/${sid}/${def.merchantId}`)); // 이 주소는 에이전트(서버 안)만 쓴다
  }
  const app = createApp({ dbPath, gatewayKeyPath, anchor: new FileAnchorAdapter(`${dir}/chain/anchors.json`), merchants: entries, agentTokens: { [`agent.${sid}`]: "im-mandate-agent" } });
  for (const r of app.gateway.ledger.db.prepare("SELECT merchant_id, cart FROM payments WHERE status = 'APPROVED' ORDER BY created_at").all() as { merchant_id: string; cart: string }[])
    defs.find((d) => d.merchantId === r.merchant_id)?.onConfirmed?.(JSON.parse(r.cart) as CartMandate);
  const w = { app, merchants, dir, ver: 0 };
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
  if (m) return withLock(m[1]!, async () => { const h = (await pull(base, m[1]!)).merchants.get(m[2]!); if (!h) return json(res, 404, { error: "not found" }); await h(withBody(req, m[3]!), res); });

  // 게이트웨이: 방문자는 x-session, 에이전트는 x-agent-token으로 자기 공간을 가리킨다. 공간 안에서는 시연 사용자 하나(demo-session-u1)로 보인다.
  if (path.startsWith("/gw/")) {
    const session = String(req.headers["x-session"] ?? ""), agentTok = String(req.headers["x-agent-token"] ?? "");
    const sid = VISITOR.test(session) ? session : agentTok.startsWith("agent.") && VISITOR.test(agentTok.slice(6)) ? agentTok.slice(6) : null;
    if (!sid) return json(res, 401, { error: "unauthorized" });
    return withLock(sid, async () => {
      const w = await pull(base, sid);
      if (path === "/gw/anchors") return json(res, 200, readAnchors(w.dir));
      const headers = VISITOR.test(session) ? { ...req.headers, "x-session": "demo-session-u1" } : req.headers;
      const saved = req.method === "POST" ? saveBeforeEnd(res, w, sid) : null;
      await w.app.handle(withBody(req, path.slice(3) + search, headers), res);
      if (saved) await saved();
    });
  }

  // 심사용 모델 중계: 내려받은 코드가 ANTHROPIC_BASE_URL로 이 주소를 쓰면 진짜 키 없이 Claude를 쓴다(api/llm.ts 참고)
  if (path.startsWith("/llm/")) {
    let raw = "";
    if (req.body !== undefined) raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    else for await (const c of req) { raw += c; if (raw.length > MAX_BODY_BYTES) return json(res, 413, { error: { type: "too_large", message: "요청이 너무 크다" } }); }
    const g = judgeGate(path, req.method ?? "GET", String(req.headers["x-api-key"] ?? "") || undefined, raw, judgeEnvOf(process.env));
    if (!g.ok) return json(res, g.status, { type: "error", error: { type: "judge_relay", message: g.error } });
    if (!redis) return json(res, 503, { type: "error", error: { type: "judge_relay", message: "저장소가 없어 횟수 제한을 걸 수 없다. 중계를 쓰지 않는다" } }); // 제한 없이 열지 않는다(안전 검토 9차 M1)
    { // 접속 코드 하나에 대한 분·일 호출 횟수 제한
      const day = `im-mandate:llm:${g.day}`, min = `im-mandate:llm:${g.day}:${new Date().getUTCHours()}:${new Date().getUTCMinutes()}`;
      const [d, m] = await Promise.all([redis.incr(day), redis.incr(min)]);
      await Promise.all([redis.expire(day, 3 * 86400), redis.expire(min, 120)]);
      if (Number(d) > g.perDay) return json(res, 429, { type: "error", error: { type: "judge_relay", message: `오늘 쓸 수 있는 횟수(${g.perDay}회)를 다 썼다. 내일 다시 쓰거나 각자 API 키를 넣는다. 키 없이도 모의 모드로 돈다` } });
      if (Number(m) > g.perMinute) return json(res, 429, { type: "error", error: { type: "judge_relay", message: "잠깐 사이 호출이 너무 많다. 1분 뒤에 다시 시도한다" } });
    }
    const up = await fetch(`${process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com"}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": String(req.headers["anthropic-version"] ?? "2023-06-01") },
      body: JSON.stringify(g.body),
    });
    const text = await up.text(); // 상류 응답은 그대로 돌려준다(키는 절대 싣지 않는다)
    res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json" });
    return res.end(text);
  }

  if (path === "/agent/run" || path === "/agent/resume") {
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (req.headers["x-app-token"] !== APP_TOKEN) return json(res, 401, { error: "unauthorized" });
    const sid = String(req.headers["x-session"] ?? "");
    if (!VISITOR.test(sid)) return json(res, 401, { error: "unauthorized" });
    const b = (typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body ?? {})) as { request?: unknown; paymentId?: unknown; mode?: unknown };
    await withLock(sid, () => pull(base, sid));
    const env = { gatewayUrl: `${base}/api/gw`, agentToken: `agent.${sid}` };
    if (path === "/agent/resume") return typeof b.paymentId === "string" ? json(res, 200, await new AgentRun(env).resume(b.paymentId)) : json(res, 400, { error: "bad input" });
    if (typeof b.request !== "string" || b.request.length < 1 || b.request.length > 300) return json(res, 400, { error: "bad input" });
    // 공개 배포본은 기본이 모의 모드다. 키가 있어도 방문자마다 모델을 부르면 키 소유자에게 비용이 간다(AGENT_MODE=claude로 명시할 때만 켠다).
    const mode = process.env.ANTHROPIC_API_KEY && process.env.AGENT_MODE === "claude" && b.mode !== "mock" ? "claude" : "mock";
    return json(res, 200, await runAgent(env, b.request, mode));
  }
  return json(res, 404, { error: "not found" });
}

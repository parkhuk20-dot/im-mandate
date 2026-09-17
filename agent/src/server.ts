// POST /run { request } → RunResult,  POST /resume { paymentId } → 단계 상승 승인 뒤 가맹점 확정. 포트 8795. 모의다.
// 호출자는 앱-에이전트 토큰(AGENT_APP_TOKEN)을 가져와야 하고 CORS는 앱 출처만 허용한다. 은행 세션은 에이전트에 주지 않는다(에이전트가 사용자 행세를 할 수 없게).
// 모의: 토큰은 고정 문자열이다. 실제라면 사용자가 에이전트 서비스에 로그인해 받은 토큰이다.
// AGENT_MODE=mock | claude. 기본: ANTHROPIC_API_KEY가 있으면 claude, 없으면 mock.
import { createServer } from "node:http";
import { runAgent } from "./agent.ts";
import { AgentRun } from "./tools.ts";

const MODE = (process.env.AGENT_MODE || (process.env.ANTHROPIC_API_KEY ? "claude" : "mock")) as "mock" | "claude";
if (MODE !== "claude" && MODE !== "mock") { console.error(`[im-mandate agent] AGENT_MODE는 claude 또는 mock: ${MODE}`); process.exit(1); }
const env = { gatewayUrl: process.env.GATEWAY_URL ?? "http://127.0.0.1:8790", agentToken: process.env.AGENT_TOKEN ?? "demo-agent-token" };
const PORT = Number(process.env.AGENT_PORT ?? 8795);
const ORIGINS = (process.env.APP_ORIGINS ?? "http://127.0.0.1:5183,http://localhost:5183").split(",");
const APP_TOKEN = process.env.AGENT_APP_TOKEN ?? "demo-app-token";

createServer(async (req, res) => {
  const origin = String(req.headers.origin ?? "");
  const json = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json", ...(ORIGINS.includes(origin) ? { "access-control-allow-origin": origin, vary: "origin" } : {}), "access-control-allow-headers": "content-type,x-app-token" }); res.end(JSON.stringify(body)); };
  if (req.method === "OPTIONS") return json(204, {});
  if (req.method !== "POST" || (req.url !== "/run" && req.url !== "/resume")) return json(404, { error: "not found" });
  if (req.headers["x-app-token"] !== APP_TOKEN) return json(401, { error: "unauthorized" }); // 아무 페이지나 에이전트를 시킬 수 없다
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 8192) return json(413, { error: "too large" }); }
  let b: { request?: unknown; paymentId?: unknown; mode?: unknown };
  try { b = JSON.parse(raw); } catch { return json(400, { error: "bad input" }); }
  if (req.url === "/resume") return typeof b.paymentId === "string" && /^[\w-]{1,80}$/.test(b.paymentId) ? json(200, await new AgentRun(env).resume(b.paymentId)) : json(400, { error: "bad input" });
  if (typeof b.request !== "string" || b.request.length < 1 || b.request.length > 300) return json(400, { error: "bad input" });
  json(200, await runAgent(env, b.request, b.mode === "mock" ? "mock" : MODE)); // 시연에서 mock을 강제할 수 있다(S4). claude 강제는 안 된다.
}).listen(PORT, "127.0.0.1", () => console.log(`[im-mandate agent] mode=${MODE} http://127.0.0.1:${PORT} (모의)`));

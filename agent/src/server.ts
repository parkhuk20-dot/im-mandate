// POST /run { request } → RunResult,  POST /resume { paymentId } → 단계 상승 승인 뒤 가맹점 확정. 포트 8795. 모의다.
// AGENT_MODE=mock | openai. 기본: OPENAI_API_KEY가 있으면 openai, 없으면 mock.
import { createServer } from "node:http";
import { runAgent } from "./agent.ts";
import { AgentRun } from "./tools.ts";

const MODE = (process.env.AGENT_MODE || (process.env.OPENAI_API_KEY ? "openai" : "mock")) as "mock" | "openai";
if (MODE !== "openai" && MODE !== "mock") { console.error(`[im-mandate agent] AGENT_MODE는 openai 또는 mock: ${MODE}`); process.exit(1); }
const env = { gatewayUrl: process.env.GATEWAY_URL ?? "http://127.0.0.1:8790", agentToken: process.env.AGENT_TOKEN ?? "demo-agent-token" };
const PORT = Number(process.env.AGENT_PORT ?? 8795);

createServer(async (req, res) => {
  const json = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" }); res.end(JSON.stringify(body)); };
  if (req.method === "OPTIONS") return json(204, {});
  if (req.method !== "POST" || (req.url !== "/run" && req.url !== "/resume")) return json(404, { error: "not found" });
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 8192) return json(413, { error: "too large" }); }
  let b: { request?: unknown; paymentId?: unknown; mode?: unknown };
  try { b = JSON.parse(raw); } catch { return json(400, { error: "bad input" }); }
  if (req.url === "/resume") return typeof b.paymentId === "string" && /^[\w-]{1,80}$/.test(b.paymentId) ? json(200, await new AgentRun(env).resume(b.paymentId)) : json(400, { error: "bad input" });
  if (typeof b.request !== "string" || b.request.length < 1 || b.request.length > 300) return json(400, { error: "bad input" });
  json(200, await runAgent(env, b.request, b.mode === "mock" ? "mock" : MODE)); // 시연에서 mock을 강제할 수 있다(S4). openai 강제는 안 된다.
}).listen(PORT, () => console.log(`[im-mandate agent] mode=${MODE} http://127.0.0.1:${PORT} (모의)`));

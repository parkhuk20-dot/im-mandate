// safety-reviewer 재검토(2026-09-18): 에이전트 서버(/run, /resume)의 토큰·출처·바인딩. 보고서: docs/reviews/safety-2026-09-18-recheck.md
// 서버 파일은 import하면 바로 listen하므로 자식 프로세스로 임시 포트에 띄운다(시연 서버 8795는 건드리지 않는다). 게이트웨이는 닿지 않는 주소로 둔다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

const freePort = () => new Promise<number>((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });

test("에이전트 서버: 토큰 없으면 401, 허용되지 않은 출처에는 CORS 헤더를 주지 않는다, 127.0.0.1에만 열린다", async () => {
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL("../../src/server.ts", import.meta.url))], { env: { ...process.env, AGENT_PORT: String(port), AGENT_MODE: "mock", GATEWAY_URL: "http://127.0.0.1:1", AGENT_APP_TOKEN: "test-app-token", APP_ORIGINS: "http://127.0.0.1:5183", OPENAI_API_KEY: "" }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise<void>((ok, no) => { child.stdout.on("data", (d) => String(d).includes("mode=mock") && ok()); child.on("exit", (c) => no(new Error(`agent server exit ${c}`))); });
    const post = (path: string, headers: Record<string, string>, body: unknown = { request: "점심 시켜줘" }) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    assert.equal((await post("/run", {})).status, 401);
    assert.equal((await post("/run", { "x-app-token": "demo-app-token" })).status, 401); // 환경변수로 바꾸면 기본 토큰은 통하지 않는다
    assert.equal((await post("/resume", { "x-session": "demo-session-u1" }, { paymentId: "pay_x" })).status, 401); // 은행 세션은 에이전트 서버의 자격이 아니다
    const evil = await fetch(base + "/run", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-headers": "x-app-token" } });
    assert.equal(evil.headers.get("access-control-allow-origin"), null); // 브라우저가 사전 요청에서 막는다
    const good = await fetch(base + "/run", { method: "OPTIONS", headers: { origin: "http://127.0.0.1:5183" } });
    assert.equal(good.headers.get("access-control-allow-origin"), "http://127.0.0.1:5183");
    const ok = await post("/run", { "x-app-token": "test-app-token" });
    assert.equal(ok.status, 200);
    assert.match(((await ok.json()) as { message: string }).message, /응답하지 못했어요|위임장이 없어요/); // 게이트웨이에 닿지 않아도 기본값은 "결제 안 함"
    const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    if (lan) await assert.rejects(fetch(`http://${lan}:${port}/run`, { method: "POST", signal: AbortSignal.timeout(2000) }), "같은 네트워크의 다른 기기에서는 닿지 않아야 한다");
  } finally { child.kill(); }
});

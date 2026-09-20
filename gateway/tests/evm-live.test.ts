// 실제 로컬 EVM(Hardhat 노드)에 MandateRegistry를 올려 놓고 게이트웨이를 돌린다. 다른 테스트의 "체인"은 DB 밖 파일 대역이고, 여기서만 진짜 컨트랙트다.
// 확인: 체인 기준 철회(DB를 되돌려도 거절), 배포자 아닌 계정의 쓰기 거절, REVOKED 재등록 불가, 앵커 → 브라우저용 검증기(evmReader)가 Root·철회 시각을 체인에서 읽어 판정.
// Hardhat이 설치돼 있지 않으면 건너뛴다(npm --prefix ledger/chain install). 모의다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet } from "ethers";
import { createApp } from "../src/server.ts";
import { deploy } from "../../ledger/scripts/deploy.ts";
import { ANCHOR_ABI, EvmAnchorAdapter, HARDHAT_ACCOUNT0_KEY } from "../../ledger/src/anchor.ts";
import { keyIdOf, newKey, signDoc, spkiOf } from "../../ledger/src/sig.ts";
import { cartTotal, type CartMandateCore, type IntentMandateCore } from "../../ledger/src/types.ts";
import { evmReader, verifyEvidence, type Evidence } from "../../ledger/src/verify.ts";
const NPX = process.platform === "win32" ? "npx.cmd" : "npx"; // 윈도우는 npx.cmd로만 실행된다

const CHAIN_DIR = fileURLToPath(new URL("../../ledger/chain/", import.meta.url));
const PORT = 8547, RPC = `http://127.0.0.1:${PORT}`; // 8545·8546은 시연·다른 프로젝트가 쓴다
const HARDHAT_ACCOUNT1_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // 공개된 테스트 키(배포자가 아닌 계정)
const skip = !existsSync(join(CHAIN_DIR, "node_modules", "hardhat")) && "ledger/chain에 hardhat이 없다";

test("실제 EVM: 등록·결제 → 철회 → DB를 되돌려도 거절 → 앵커 → 체인에서 직접 읽어 판정, 배포자 아닌 계정은 쓰지 못한다", { skip, timeout: 120_000 }, async () => {
  const node = spawn(NPX, ["hardhat", "node", "--port", String(PORT)], { cwd: CHAIN_DIR, stdio: "ignore", detached: true });
  const stop = () => { try { process.kill(-node.pid!, "SIGTERM"); } catch {} };
  try {
    for (let i = 0; ; i++) { // 노드가 뜰 때까지
      try { if ((await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' })).ok) break; } catch {}
      if (i > 80) throw new Error("hardhat node 응답 없음"); await new Promise((ok) => setTimeout(ok, 500));
    }
    // 시계는 주입하지 않는다: 검증기가 체인의 철회 시각(블록 시각 = 실제 시각)과 결제 기록 시각을 비교하기 때문이다. 이용 시간은 지금 앞뒤 2시간으로 잡는다.
    const dir = mkdtempSync(join(tmpdir(), "im-mandate-evm-")), hhmm = (ms: number) => new Date(Date.now() + 9 * 3600e3 + ms).toISOString().slice(11, 16);
    const clock = { get now() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19) + "+09:00"; } };
    const chain = await deploy({ rpcUrl: RPC, out: join(dir, "chain.json") });
    const merchantKey = newKey("Ed25519"), deviceKey = newKey("ES256"), deviceKeyId = keyIdOf(spkiOf(deviceKey));
    const app = createApp({
      dbPath: join(dir, "gateway.db"), gatewayKeyPath: join(dir, "gw.pem"), agentTokens: { tok: "im-mandate-agent" },
      anchor: new EvmAnchorAdapter({ rpcUrl: RPC, address: chain.address, signerKey: HARDHAT_ACCOUNT0_KEY, chainId: chain.chainId }),
      merchants: [{ merchantId: "gov-mock", name: "모의 행정 납부", category: "public_admin", actions: ["pay_bill"], publicKeySpki: spkiOf(merchantKey), baseUrl: "http://127.0.0.1:0" }],
    });
    const srv = createServer(app.handle); await new Promise<void>((ok) => srv.listen(0, ok));
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const call = async (method: string, path: string, body: unknown, headers: Record<string, string>) => { const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
    const user = (m: string, p: string, b?: unknown) => call(m, p, b, { "x-session": "demo-session-u1" });
    try {
      assert.equal((await user("POST", "/devices", { alg: "ES256", publicKeySpki: spkiOf(deviceKey) })).status, 201);
      const mandate = signDoc<IntentMandateCore, "userSignature">({
        type: "im-mandate/intent/v1", mandateId: "mnd_" + crypto.randomUUID(), principalId: "u_demo", agentId: "im-mandate-agent", deviceKeyId,
        scope: { merchantIds: ["gov-mock"], categories: [], actions: ["pay_bill"] }, limits: { perTransactionKrw: 50_000, monthlyKrw: 100_000 },
        stepUp: { overKrw: 40_000, firstTimeMerchant: true, activeHours: { from: hhmm(-2 * 3600e3), to: hhmm(2 * 3600e3) } },
        validFrom: "2026-01-01T00:00:00+09:00", validUntil: "2099-12-31T23:59:59+09:00", issuedAt: clock.now, nonce: "0123456789abcdef0123456789abcdef",
      }, "userSignature", deviceKey, "ES256");
      const reg = await user("POST", "/mandates", { mandate });
      assert.equal(reg.status, 201); assert.match(reg.body.chainRef, /^evm:31337:0x/);
      const quote = (unitPriceKrw: number) => { const d = { items: [{ sku: "bill-1", name: "과태료", unitPriceKrw, qty: 1 }], fees: [], discountKrw: 0 }; return signDoc<CartMandateCore, "merchantSignature">({ type: "im-mandate/cart/v1", cartId: "cart_" + crypto.randomUUID(), merchantId: "gov-mock", action: "pay_bill", ...d, totalKrw: cartTotal(d), creditKrw: null, billRef: { billId: "bill-1", dueDate: "2099-01-01" }, fulfillment: { type: "none", addressRef: null }, issuedAt: clock.now, expiresAt: "2099-01-01T00:00:00+09:00", nonce: "00" }, "merchantSignature", merchantKey, "Ed25519"); };
      const pay = async (krw: number) => (await call("POST", "/payments", { mandateId: mandate.mandateId, cart: quote(krw), idempotencyKey: crypto.randomUUID(), trace: [] }, { "x-agent-token": "tok" })).body;

      const ok = await pay(32_000);
      assert.equal(ok.decision, "APPROVED");
      assert.equal((await user("POST", `/mandates/${mandate.mandateId}/revoke`, {})).status, 200);
      app.gateway.ledger.db.prepare("UPDATE mandates SET status = 'ACTIVE', revoked_at = NULL WHERE mandate_id = ?").run(mandate.mandateId); // 은행 DB만 고쳐 되살리기
      const denied = await pay(1_000);
      assert.deepEqual([denied.decision, denied.reason], ["DENIED", "MANDATE_REVOKED"]); // 진짜 컨트랙트의 상태가 기준이다
      assert.deepEqual((await user("GET", "/wallet")).body, { walletKrw: 18_000, accountKrw: 468_000 });

      // 컨트랙트: 배포자 아닌 계정은 쓰지 못하고, REVOKED는 다시 등록되지 않는다
      const stranger = new Contract(chain.address, ANCHOR_ABI, new Wallet(HARDHAT_ACCOUNT1_KEY, new JsonRpcProvider(RPC)));
      await assert.rejects(stranger.register!("0x" + "ab".repeat(32)), /not owner/);
      await assert.rejects(stranger.revoke!("0x" + mandate.hash), /not owner/);
      await assert.rejects(app.gateway.ledger.chain.registerMandate(mandate.hash));

      // 앵커 → 검증기가 체인에서 Root와 철회 시각을 직접 읽는다(레지스트리 주소는 검증자가 미리 아는 값)
      assert.equal((await user("POST", "/anchor", {})).body.count > 0, true);
      const judge = async (paymentId: string, address = chain.address) => verifyEvidence((await user("GET", `/payments/${paymentId}/evidence`)).body as Evidence, evmReader(RPC, address));
      const r1 = await judge(ok.paymentId), r2 = await judge(denied.paymentId);
      assert.equal(r1.verdict, "OK", JSON.stringify(r1.checks.filter((c) => c.ok !== true)));
      assert.deepEqual([r2.verdict, r2.reason, r2.chainMandateStatus], ["BLOCKED", "MANDATE_REVOKED", "REVOKED"]);
      assert.equal((await judge(ok.paymentId, "0x" + "11".repeat(20))).verdict, "PENDING"); // 증거가 가리키는 컨트랙트가 아는 주소와 다르면 읽지 않는다
      app.gateway.ledger.db.prepare("UPDATE records SET body = replace(body, '\"totalKrw\":32000', '\"totalKrw\":3200') WHERE payment_id = ?").run(ok.paymentId);
      assert.equal((await judge(ok.paymentId)).verdict, "TAMPERED");
    } finally { await new Promise<void>((done) => { srv.close(() => done()); srv.closeAllConnections(); }); }
  } finally { stop(); }
});

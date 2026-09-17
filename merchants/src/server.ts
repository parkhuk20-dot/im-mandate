// 모의 가맹점 4곳을 한 프로세스에서 띄우고, 게이트웨이가 읽을 등록부(공개 정보만)를 merchants/data/registry.json에 쓴다. 모의다.
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { loadOrCreateKey } from "../../ledger/src/sig.ts";
import { allDefs, createMerchant } from "./merchants.ts";

const dataDir = resolve(fileURLToPath(new URL("../data/", import.meta.url)));
const GATEWAY_URL = process.env.GATEWAY_URL ?? "http://127.0.0.1:8790";
let gatewayKey: string | null = null; // 성공한 뒤에만 기억한다. 게이트웨이가 아직 안 떠 있으면 확정 요청이 500으로 실패하고 다음에 다시 읽는다.
const gatewayKeySpki = async () => (gatewayKey ??= ((await (await fetch(`${GATEWAY_URL}/gateway-key`)).json()) as { publicKeySpki: string }).publicKeySpki);

mkdirSync(dataDir, { recursive: true });
const registry = allDefs().map((def) => {
  const m = createMerchant(def, { key: loadOrCreateKey(`${dataDir}/${def.merchantId}-key.pem`), gatewayKeySpki });
  createServer(m.handle).listen(def.port, "127.0.0.1", () => console.log(`[${def.merchantId}] http://127.0.0.1:${def.port} ${def.name} (모의)`));
  return m.entry(`http://127.0.0.1:${def.port}`);
});
writeFileSync(`${dataDir}/registry.json`, JSON.stringify(registry, null, 2) + "\n");
console.log(`[merchants] 등록부 ${dataDir}/registry.json (${registry.length}곳)`);

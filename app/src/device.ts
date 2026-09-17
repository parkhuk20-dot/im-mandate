// 사용자 기기 키. WebCrypto ECDSA P-256, extractable:false → 개인키는 이 브라우저 밖으로 나갈 수 없다. IndexedDB에 CryptoKey 그대로 보관한다.
// 서명 규칙은 docs/spec.md 3절: hash = sha256(canonical(core)), 서명은 해시 hex 문자열의 UTF-8 바이트에. 모의다.
export type Signature = { alg: "ES256"; publicKeyId: string; sig: string };

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const utf8 = (s: string) => new TextEncoder().encode(s);

// ledger/src/canon.ts의 canonical과 같은 규칙: 키 코드포인트 정렬, undefined 제외, 공백 없음.
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(v).sort()) { const x = (v as Record<string, unknown>)[k]; if (x !== undefined) out[k] = sortKeys(x); }
    return out;
  }
  return v;
}
export const canonical = (v: unknown) => JSON.stringify(sortKeys(v));
export const sha256Hex = async (s: string | ArrayBuffer) => hex(await crypto.subtle.digest("SHA-256", typeof s === "string" ? utf8(s) : s));
export const hashCanonical = (v: unknown) => sha256Hex(canonical(v));

const DB = "im-mandate-device", STORE = "keys";
function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((ok, no) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => no(open.error);
    open.onsuccess = () => { const r = fn(open.result.transaction(STORE, mode).objectStore(STORE)); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); };
  });
}

export type DeviceKey = { pair: CryptoKeyPair; publicKeySpki: string; publicKeyId: string };
export async function loadOrCreateDeviceKey(): Promise<DeviceKey> {
  let pair = (await idb<CryptoKeyPair | undefined>("readonly", (s) => s.get("device"))) ?? null;
  if (!pair) {
    pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    await idb("readwrite", (s) => s.put(pair, "device"));
  }
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  return { pair, publicKeySpki: b64(spki), publicKeyId: "k_" + (await sha256Hex(spki)).slice(0, 16) };
}

export async function signHash(key: DeviceKey, hash: string): Promise<Signature> {
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.pair.privateKey, utf8(hash));
  return { alg: "ES256", publicKeyId: key.publicKeyId, sig: b64(sig) };
}
// core에 hash와 userSignature를 붙인다.
export async function signMandate<T extends object>(key: DeviceKey, core: T) {
  const hash = await hashCanonical(core);
  return { ...core, hash, userSignature: await signHash(key, hash) };
}

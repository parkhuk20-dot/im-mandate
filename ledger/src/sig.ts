// 서명 공통. 규칙은 docs/spec.md 3절: hash = sha256(canonical(core)), 서명은 해시 hex 문자열의 UTF-8 바이트에 한다.
// 기기 키 = ES256(WebCrypto, IEEE P1363 서명). 가맹점·게이트웨이 = Ed25519. 모의다.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hashCanonical, sha256 } from "./canon.ts";

export type Alg = "ES256" | "Ed25519";
export type Signature = { alg: Alg; publicKeyId: string; sig: string };

// 공개키는 SPKI DER의 base64로 주고받는다(브라우저 exportKey("spki")와 같은 바이트).
export const spkiOf = (key: KeyObject) => (createPublicKey(key).export({ type: "spki", format: "der" }) as Buffer).toString("base64");
export const keyIdOf = (spkiB64: string) => "k_" + sha256(Buffer.from(spkiB64, "base64")).slice(0, 16);
const pubFromSpki = (spkiB64: string) => createPublicKey({ key: Buffer.from(spkiB64, "base64"), format: "der", type: "spki" });

export function signHash(hash: string, key: KeyObject, alg: Alg): Signature {
  const data = Buffer.from(hash);
  const sig = alg === "Ed25519" ? sign(null, data, key) : sign("sha256", data, { key, dsaEncoding: "ieee-p1363" });
  return { alg, publicKeyId: keyIdOf(spkiOf(key)), sig: sig.toString("base64") };
}

// 형식이 틀렸거나 키가 깨졌으면 예외가 아니라 false. 기본값은 "검증 실패"다.
export function verifyHash(hash: string, s: Signature, spkiB64: string): boolean {
  try {
    if (s.publicKeyId !== keyIdOf(spkiB64)) return false;
    const pub = pubFromSpki(spkiB64), data = Buffer.from(hash), sig = Buffer.from(s.sig, "base64");
    if (s.alg === "Ed25519") return pub.asymmetricKeyType === "ed25519" && verify(null, data, pub, sig);
    if (s.alg === "ES256") return pub.asymmetricKeyType === "ec" && verify("sha256", data, { key: pub, dsaEncoding: "ieee-p1363" }, sig);
    return false;
  } catch { return false; }
}

// core에 hash와 서명을 붙인다. sigField = "userSignature" | "merchantSignature" | "gatewaySignature".
export function signDoc<T extends object, F extends string>(core: T, sigField: F, key: KeyObject, alg: Alg) {
  const hash = hashCanonical(core);
  return { ...core, hash, [sigField]: signHash(hash, key, alg) } as T & { hash: string } & Record<F, Signature>;
}
// 문서에서 hash·서명 필드를 뺀 core를 다시 해시해 비교하고 서명을 검증한다.
export function verifyDoc(doc: Record<string, unknown>, sigField: string, spkiB64: string): boolean {
  const { hash, [sigField]: s, ...core } = doc;
  if (typeof hash !== "string" || !s || typeof s !== "object") return false;
  return hashCanonical(core) === hash && verifyHash(hash, s as Signature, spkiB64);
}

export function loadOrCreateKey(path: string, alg: Alg = "Ed25519"): KeyObject {
  if (existsSync(path)) return createPrivateKey(readFileSync(path, "utf8"));
  const { privateKey } = alg === "Ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("ec", { namedCurve: "P-256" });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }) as string, { mode: 0o600 });
  return privateKey;
}
export const newKey = (alg: Alg): KeyObject => (alg === "Ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("ec", { namedCurve: "P-256" })).privateKey;

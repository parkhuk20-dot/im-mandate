// 서명 공통 검사. 브라우저 WebCrypto(ES256, P1363)로 만든 서명을 node:crypto로 검증할 수 있어야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hashCanonical } from "../src/canon.ts";
import { keyIdOf, newKey, signDoc, verifyDoc, verifyHash } from "../src/sig.ts";
import { spkiOf } from "../src/sig.ts";

test("Ed25519·ES256 문서 서명 왕복, 필드 변조·다른 키는 실패", () => {
  for (const alg of ["Ed25519", "ES256"] as const) {
    const key = newKey(alg), spki = spkiOf(key);
    const doc = signDoc({ a: 1, nested: { z: 1, b: [3, 2] } }, "userSignature", key, alg);
    assert.equal(verifyDoc(doc, "userSignature", spki), true);
    assert.equal(verifyDoc({ ...doc, a: 2 }, "userSignature", spki), false);
    assert.equal(verifyDoc(doc, "userSignature", spkiOf(newKey(alg))), false);
    assert.equal(verifyDoc({ ...doc, userSignature: { ...doc.userSignature, sig: "AAAA" } }, "userSignature", spki), false);
  }
});

test("WebCrypto 내보낼 수 없는 P-256 키의 서명을 node:crypto가 검증한다", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
  await assert.rejects(crypto.subtle.exportKey("pkcs8", pair.privateKey)); // 개인키는 내보낼 수 없다
  const hash = hashCanonical({ mandateId: "mnd_x", limits: { perTransactionKrw: 20000 } });
  const sig = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(hash))).toString("base64");
  assert.equal(verifyHash(hash, { alg: "ES256", publicKeyId: keyIdOf(spki), sig }, spki), true);
  const other = hashCanonical({ mandateId: "mnd_x", limits: { perTransactionKrw: 200000 } }); // 한도를 고친 위임장
  assert.equal(verifyHash(other, { alg: "ES256", publicKeyId: keyIdOf(spki), sig }, spki), false);
});

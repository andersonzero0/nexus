import { mkdtempSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CryptoService } from "../../src/infra/crypto/crypto.service.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "nexus-crypto-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("CryptoService (AES-256-GCM)", () => {
  it("generates a 32-byte master key with mode 0600 on first use and reuses it", () => {
    const dir = tmp();
    const a = new CryptoService(dir);
    const path = join(dir, "secrets", "master.key");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path).length).toBe(32);
    const sealed = a.encrypt("sk-ant-secret-value");
    const b = new CryptoService(dir);
    expect(b.decrypt(sealed)).toBe("sk-ant-secret-value");
  });

  it("round-trips and records the current key_version", () => {
    const c = new CryptoService(tmp());
    const sealed = c.encrypt("hello world");
    expect(sealed.keyVersion).toBe(c.currentKeyVersion);
    expect(c.decrypt(sealed)).toBe("hello world");
  });

  it("uses a fresh nonce per encryption (same plaintext → different ciphertext)", () => {
    const c = new CryptoService(tmp());
    expect(c.encrypt("same").ciphertext.equals(c.encrypt("same").ciphertext)).toBe(false);
  });

  it("does not contain the plaintext in the ciphertext", () => {
    const c = new CryptoService(tmp());
    const sealed = c.encrypt("canary-plaintext-123456");
    expect(sealed.ciphertext.includes(Buffer.from("canary-plaintext-123456"))).toBe(false);
  });

  it("detects tampering with ciphertext, tag, and nonce", () => {
    const c = new CryptoService(tmp());
    const sealed = c.encrypt("do not tamper");
    for (const idx of [0, 5, sealed.ciphertext.length - 1]) {
      const bad = Buffer.from(sealed.ciphertext);
      bad[idx] = (bad[idx] ?? 0) ^ 0xff;
      expect(() => c.decrypt({ ...sealed, ciphertext: bad })).toThrow();
    }
  });

  it("rejects a blob that is too short", () => {
    const c = new CryptoService(tmp());
    expect(() => c.decrypt({ ciphertext: Buffer.alloc(10), keyVersion: 1 })).toThrow();
  });

  it("fails to decrypt under a different master key", () => {
    const sealed = new CryptoService(tmp()).encrypt("x-secret-y");
    expect(() => new CryptoService(tmp()).decrypt(sealed)).toThrow();
  });

  it("rotation: old key versions stay readable, new writes use the new version", () => {
    const dir = tmp();
    const c1 = new CryptoService(dir);
    const old = c1.encrypt("before-rotation");
    const c2 = new CryptoService(dir);
    const newVersion = c2.rotateKey();
    expect(newVersion).toBe(old.keyVersion + 1);
    expect(c2.decrypt(old)).toBe("before-rotation");
    const fresh = c2.encrypt("after-rotation");
    expect(fresh.keyVersion).toBe(newVersion);
    expect(new CryptoService(dir).decrypt(fresh)).toBe("after-rotation");
    expect(new CryptoService(dir).decrypt(old)).toBe("before-rotation");
  });

  it("rejects an unknown key version", () => {
    const c = new CryptoService(tmp());
    const sealed = c.encrypt("abc-def-ghi");
    expect(() => c.decrypt({ ...sealed, keyVersion: 99 })).toThrow(/key version/i);
  });
});

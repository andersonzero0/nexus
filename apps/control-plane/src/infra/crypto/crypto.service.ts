import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** DI token for the CryptoService (kept here so feature modules need not import app.module). */
export const CRYPTO = Symbol("NEXUS_CRYPTO");

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface Sealed {
  /** Layout: nonce(12) | authTag(16) | ciphertext. */
  readonly ciphertext: Buffer;
  readonly keyVersion: number;
}

/**
 * AES-256-GCM secret encryption (research R12). Key material lives in `$NEXUS_DATA/secrets/master.key`
 * (mode 0600). The file holds one 32-byte key per version, concatenated; version N is bytes [(N-1)*32, N*32).
 * Rotation appends a new key: old versions stay readable, new writes use the newest.
 */
export class CryptoService {
  private readonly keyPath: string;
  private keys: Buffer[] = [];

  constructor(dataDir: string) {
    this.keyPath = join(dataDir, "secrets", "master.key");
    this.load();
  }

  get currentKeyVersion(): number {
    return this.keys.length;
  }

  encrypt(plaintext: string): Sealed {
    const keyVersion = this.currentKeyVersion;
    const key = this.keyFor(keyVersion);
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, nonce);
    const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { ciphertext: Buffer.concat([nonce, tag, enc]), keyVersion };
  }

  decrypt(sealed: Sealed): string {
    const key = this.keyFor(sealed.keyVersion);
    const buf = sealed.ciphertext;
    if (buf.length < NONCE_BYTES + TAG_BYTES) throw new Error("Ciphertext too short");
    const nonce = buf.subarray(0, NONCE_BYTES);
    const tag = buf.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
    const data = buf.subarray(NONCE_BYTES + TAG_BYTES);
    const decipher = createDecipheriv(ALGORITHM, key, nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }

  /** Adds a new key version and returns it. Existing ciphertexts remain decryptable. */
  rotateKey(): number {
    this.keys.push(randomBytes(KEY_BYTES));
    this.persist();
    return this.currentKeyVersion;
  }

  private keyFor(version: number): Buffer {
    const key = this.keys[version - 1];
    if (!key) throw new Error(`Unknown key version ${String(version)}`);
    return key;
  }

  private load(): void {
    if (existsSync(this.keyPath)) {
      const raw = readFileSync(this.keyPath);
      if (raw.length === 0 || raw.length % KEY_BYTES !== 0) throw new Error("master.key is corrupt (unexpected length)");
      for (let i = 0; i < raw.length; i += KEY_BYTES) this.keys.push(Buffer.from(raw.subarray(i, i + KEY_BYTES)));
      return;
    }
    this.keys = [randomBytes(KEY_BYTES)];
    this.persist();
  }

  private persist(): void {
    mkdirSync(dirname(this.keyPath), { recursive: true, mode: 0o700 });
    const tmp = `${this.keyPath}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, Buffer.concat(this.keys), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.keyPath);
  }
}

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";

/**
 * The few cryptographic building blocks Hearth uses, all from
 * Node's built-in crypto (no native add-ons):
 *
 * - scrypt for passwords and recovery keys (memory-hard, so guessing is slow);
 * - AES-256-GCM for everything encrypted at rest (tamper-evident);
 * - X25519 + HKDF so protected secrets can be added without unlocking,
 *   but only read with a key you hold.
 */

/** scrypt's cost: N (memory and time) and p (repeats, time only); r is always 8. */
export interface KdfCost {
  N: number;
  p: number;
}

/**
 * Security checklist F6: OWASP's minimum for scrypt, in the form that keeps memory at 32 MB
 * (N=2^15, r=8, p=3; the same strength as N=2^17 with p=1), so small home servers manage it.
 * About 300 ms per password check.
 */
export const DEFAULT_KDF: KdfCost = { N: 1 << 15, p: 3 };
/** What Hearth used before (N=2^15, p=1): still read, and upgraded at the next sign-in. */
export const LEGACY_KDF: KdfCost = { N: 1 << 15, p: 1 };

const b64 = (b: Buffer) => b.toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url");

/** A cost as stored beside a wrapped key: "32768:3". */
export const kdfText = (c: KdfCost) => `${c.N}:${c.p}`;

/** A stored cost, or undefined for one that isn't readable or sensible. */
export function parseKdf(text: string | null | undefined): KdfCost | undefined {
  const m = /^(\d{1,8}):(\d{1,2})$/.exec(text ?? "");
  if (!m) return undefined;
  const c = { N: Number(m[1]), p: Number(m[2]) };
  return c.N >= 2 && (c.N & (c.N - 1)) === 0 && c.N <= 1 << 22 && c.p >= 1 ? c : undefined;
}

/** Whether a stored cost is weaker than the one Hearth uses now (so it is upgraded). */
export const weaker = (stored: KdfCost, now: KdfCost) => stored.N * stored.p < now.N * now.p;

export function kdf(secret: string | Buffer, salt: Buffer, cost: KdfCost): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(
      secret,
      salt,
      32,
      { N: cost.N, r: 8, p: cost.p, maxmem: 256 * cost.N * 8 + 1024 * 1024 },
      (e, k) => (e ? reject(e) : resolve(k)),
    ),
  );
}

/** A one-way hash for checking a password later: "scrypt$N$p$salt$hash". */
export async function hashSecret(secret: string, cost: KdfCost): Promise<string> {
  const salt = randomBytes(16);
  const hash = await kdf(secret, salt, cost);
  return `scrypt$${cost.N}$${cost.p}$${b64(salt)}$${b64(hash)}`;
}

/** The cost a stored hash was made with: "scrypt$N$p$salt$hash", or the older "scrypt$N$salt$hash" (p=1). */
export function hashCost(stored: string): KdfCost | undefined {
  const parts = stored.split("$");
  if (parts[0] !== "scrypt") return undefined;
  if (parts.length === 4) return parseKdf(`${parts[1]}:1`);
  if (parts.length === 5) return parseKdf(`${parts[1]}:${parts[2]}`);
  return undefined;
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const cost = hashCost(stored);
  const parts = stored.split("$");
  const [salt, hash] = parts.slice(-2);
  if (!cost || !salt || !hash) return false;
  const expected = unb64(hash);
  const actual = await kdf(secret, unb64(salt), cost);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const randomToken = (bytes = 32) => b64(randomBytes(bytes));

/**
 * Whether two secrets (or their hashes) match, in constant time. Both are hashed first, so
 * neither their contents nor their lengths change how long the check takes.
 */
export function sameSecret(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}
export const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");
export const newSalt = () => b64(randomBytes(16));
export const saltBytes = (s: string) => unb64(s);

/** AES-256-GCM. `aad` binds the ciphertext to its context (e.g. the secret's id). */
export function seal(key: Buffer, plaintext: Buffer, aad = ""): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return b64(Buffer.concat([nonce, cipher.getAuthTag(), ct]));
}

export function open(key: Buffer, blob: string, aad = ""): Buffer {
  const raw = unb64(blob);
  // 12-byte nonce + 16-byte tag at least; the tag length is fixed so a cut-short value is refused.
  if (raw.length < 28) throw new Error("Stored secret is damaged");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
}

/* ---------- Protected secrets: encrypt to a public key ---------- */

export function newKeyPair(): { publicKey: string; privateKey: Buffer } {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: b64(publicKey.export({ type: "spki", format: "der" })),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }),
  };
}

function sharedKey(shared: Buffer, epk: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", shared, epk, "dragon-control protected secret", 32));
}

export function sealTo(publicKey: string, plaintext: Buffer, aad = ""): string {
  const recipient = createPublicKey({ key: unb64(publicKey), format: "der", type: "spki" });
  const eph = generateKeyPairSync("x25519");
  const epk = eph.publicKey.export({ type: "spki", format: "der" });
  const key = sharedKey(diffieHellman({ privateKey: eph.privateKey, publicKey: recipient }), epk);
  return `${b64(epk)}.${seal(key, plaintext, aad)}`;
}

export function openWith(privateKey: Buffer, blob: string, aad = ""): Buffer {
  const [epkPart, body] = blob.split(".");
  if (!epkPart || !body) throw new Error("Malformed protected secret");
  const epk = unb64(epkPart);
  const priv = createPrivateKey({ key: privateKey, format: "der", type: "pkcs8" });
  const pub = createPublicKey({ key: epk, format: "der", type: "spki" });
  const key = sharedKey(diffieHellman({ privateKey: priv, publicKey: pub }), epk);
  return open(key, body, aad);
}

/** A key from a passkey's PRF output, for wrapping the protected private key. */
export function prfKey(prfOutput: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", prfOutput, Buffer.alloc(0), "dragon-control passkey", 32));
}

/** Recovery keys: 120 random bits, as six groups of four easy-to-read characters. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newRecoveryKey(): string {
  const bytes = randomBytes(24);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return chars.match(/.{4}/g)!.join("-");
}
/** Accepts what people type: any case, with or without dashes and spaces. */
export function normaliseRecoveryKey(input: string): string {
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return (clean.match(/.{1,4}/g) ?? []).join("-");
}

/** One-time setup code: short enough to type, long enough not to guess (40 bits, rate limited). */
export function newSetupCode(): string {
  const bytes = randomBytes(8);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

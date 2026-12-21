import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  hashSecret,
  newRecoveryKey,
  newSetupCode,
  randomToken,
  sameSecret,
  verifySecret,
} from "./crypto";

// docs/SECURITY_CHECKLIST.md, section 2: what the sign-in building blocks promise.
describe("security checklist: passwords, tokens and codes", () => {
  it("hashes a password alone with scrypt and a random salt, never joined to a name", async () => {
    const a = await hashSecret("correct horse battery staple", { N: 1 << 10, p: 1 });
    const b = await hashSecret("correct horse battery staple", { N: 1 << 10, p: 1 });
    expect(a).toMatch(/^scrypt\$1024\$1\$[\w-]{22}\$[\w-]{43}$/);
    // A fresh salt each time: the same password never gives the same hash.
    expect(a).not.toBe(b);
    expect(await verifySecret("correct horse battery staple", a)).toBe(true);
    // The name is not part of it: a name in front of the password does not match.
    expect(await verifySecret("alexcorrect horse battery staple", a)).toBe(false);
    expect(await verifySecret("correct horse battery stapl", a)).toBe(false);
    // Only the one scheme is accepted; anything else is refused, never trusted.
    expect(await verifySecret("x", "plain$x")).toBe(false);
    expect(await verifySecret("x", "")).toBe(false);
  });

  it("compares secrets in constant time, whatever their length", () => {
    expect(sameSecret("ABCD-EFGH", "ABCD-EFGH")).toBe(true);
    expect(sameSecret("ABCD-EFGH", "ABCD-EFGX")).toBe(false);
    expect(sameSecret("ABCD-EFGH", "ABCD")).toBe(false);
    expect(sameSecret("", "")).toBe(true);
  });

  it("makes tokens and codes from the system's random source, with enough of it", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => randomToken()));
    expect(tokens.size).toBe(200);
    // 32 random bytes: 43 base64url characters, 256 bits.
    for (const t of tokens) expect(t).toMatch(/^[\w-]{43}$/);
    // Setup and device codes: 8 characters from 32 (40 bits, and rate limited). 32 divides 256,
    // so each character is equally likely.
    const codes = new Set(Array.from({ length: 200 }, () => newSetupCode()));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    // Recovery keys: 24 characters from 32 (120 bits).
    expect(newRecoveryKey()).toMatch(/^([A-HJ-NP-Z2-9]{4}-){5}[A-HJ-NP-Z2-9]{4}$/);
  });
});

/**
 * Math.random is predictable, so nothing that makes a token, code, key or link may use it. The
 * few uses left in the server make names nobody has to guess (listed with why). A new one fails
 * here until it is either moved to node:crypto or added below with its reason.
 */
const MATH_RANDOM_ALLOWED: Record<string, string> = {
  "apps/http.ts": "a multipart boundary, which is sent in the clear anyway",
  "apps/manual-sort.ts": "an id for a sorting rule the owner made",
  "apps/service.ts": "shuffles which titles are shown",
  "recommend/service.ts": "shuffles suggestions",
  "speaker-agent.ts": "the speaker's name in Music Assistant",
};

describe("security checklist: no Math.random where a secret is made", () => {
  it("is only in the few places listed, none of which make a secret", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (
          /\.ts$/.test(name) &&
          !/\.test\.ts$/.test(name) &&
          !/^fake-/.test(name) &&
          readFileSync(full, "utf8").includes("Math.random")
        )
          found.push(path.relative(root, full).split(path.sep).join("/"));
      }
    };
    walk(root);
    expect(found.filter((f) => !(f in MATH_RANDOM_ALLOWED))).toEqual([]);
  });
});

import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { open, seal } from "./crypto";

describe("vault decryption checks the whole tag (security checklist F18)", () => {
  const key = randomBytes(32);

  it("opens what it sealed", () => {
    expect(open(key, seal(key, Buffer.from("hello"), "id"), "id").toString()).toBe("hello");
  });

  it("refuses a value cut short, even when the shorter tag would match", () => {
    const sealed = Buffer.from(seal(key, Buffer.from(""), "id"), "base64url");
    // Nonce plus the first 4 bytes of the tag: GCM would accept a 4-byte tag if it were not fixed.
    const cut = sealed.subarray(0, 16).toString("base64url");
    expect(() => open(key, cut, "id")).toThrow();
  });
});

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { rootChallenge, type OwnerApproval, type OwnerKey, type RootItem } from "./protocol";

/**
 * A stand-in passkey for tests: it makes WebAuthn assertions the way an authenticator does
 * (authenticator data, client data, an ES256 signature over both), so the executor's check runs
 * on the real format. Tests only.
 */
export function testPasskey(rpId = "hearth.example", name = "Test passkey") {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(16).toString("base64url");
  const key: OwnerKey = {
    id,
    name,
    rpId,
    alg: -7,
    jwk: publicKey.export({ format: "jwk" }) as Record<string, unknown>,
    addedAt: "2026-12-20T00:00:00.000Z",
  };
  return {
    key,
    privateKey,
    /** The owner taps: a signature over exactly these items. */
    approve(
      items: RootItem[],
      over: {
        challenge?: string;
        origin?: string;
        type?: string;
        flags?: number;
        rpId?: string;
        signer?: KeyObject;
        credentialId?: string;
      } = {},
    ): OwnerApproval {
      const client = Buffer.from(
        JSON.stringify({
          type: over.type ?? "webauthn.get",
          challenge: over.challenge ?? rootChallenge(items),
          origin: over.origin ?? `https://${rpId}`,
          crossOrigin: false,
        }),
      );
      const authData = Buffer.concat([
        createHash("sha256")
          .update(over.rpId ?? rpId)
          .digest(),
        Buffer.from([over.flags ?? 0x05]),
        Buffer.from([0, 0, 0, 1]),
      ]);
      const signature = sign(
        "sha256",
        Buffer.concat([authData, createHash("sha256").update(client).digest()]),
        over.signer ?? privateKey,
      );
      return {
        items,
        assertion: {
          credentialId: over.credentialId ?? id,
          authenticatorData: authData.toString("base64url"),
          clientDataJSON: client.toString("base64url"),
          signature: signature.toString("base64url"),
        },
      };
    },
  };
}

import { writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { cose, decodeCredentialPublicKey } from "@simplewebauthn/server/helpers";
import type { OwnerKey } from "../elevated/protocol";

/**
 * F31: the passkeys Hearth offers to the root setup step, which lets the owner pick the ones that
 * may approve root actions. Only public keys, in the plain JWK form the root helper reads with
 * Node's built-ins. Hearth writes the list; root checks every entry and the owner chooses, so a
 * passkey added here is never trusted by itself.
 */

export const ROOT_PASSKEYS_FILE = "root-passkeys.json";

export interface PasskeyRow {
  id: string;
  name: string;
  publicKey: string;
  rpId: string;
  createdAt: string;
}

const b64u = (b: Uint8Array | undefined) => (b ? Buffer.from(b).toString("base64url") : undefined);

/** A stored passkey (its COSE public key) as the root helper reads it, or undefined for a kind it doesn't take. */
export function ownerKeyOf(row: PasskeyRow): OwnerKey | undefined {
  let key: ReturnType<typeof decodeCredentialPublicKey>;
  try {
    key = decodeCredentialPublicKey(Buffer.from(row.publicKey, "base64url"));
  } catch {
    return undefined;
  }
  if (!(key instanceof Map)) return undefined;
  const alg = key.get(cose.COSEKEYS.alg);
  const base = { id: row.id, name: row.name, rpId: row.rpId, addedAt: row.createdAt };
  if (alg === cose.COSEALG.ES256 && cose.isCOSEPublicKeyEC2(key)) {
    if (key.get(cose.COSEKEYS.crv) !== cose.COSECRV.P256) return undefined;
    const x = b64u(key.get(cose.COSEKEYS.x));
    const y = b64u(key.get(cose.COSEKEYS.y));
    return x && y ? { ...base, alg: -7, jwk: { kty: "EC", crv: "P-256", x, y } } : undefined;
  }
  if (alg === cose.COSEALG.EdDSA && cose.isCOSEPublicKeyOKP(key)) {
    if (key.get(cose.COSEKEYS.crv) !== cose.COSECRV.ED25519) return undefined;
    const x = b64u(key.get(cose.COSEKEYS.x));
    return x ? { ...base, alg: -8, jwk: { kty: "OKP", crv: "Ed25519", x } } : undefined;
  }
  if (alg === cose.COSEALG.RS256 && cose.isCOSEPublicKeyRSA(key)) {
    const n = b64u(key.get(cose.COSEKEYS.n));
    const e = b64u(key.get(cose.COSEKEYS.e));
    return n && e ? { ...base, alg: -257, jwk: { kty: "RSA", n, e } } : undefined;
  }
  return undefined;
}

/** Writes the list into Hearth's data folder, whole (the setup step reads it as root). */
export async function writeRootPasskeys(dataDir: string, rows: PasskeyRow[]): Promise<void> {
  const keys = rows.map(ownerKeyOf).filter((k): k is OwnerKey => Boolean(k));
  const file = path.join(dataDir, ROOT_PASSKEYS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o644 });
  await rename(tmp, file);
}

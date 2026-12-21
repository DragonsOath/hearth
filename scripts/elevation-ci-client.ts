/**
 * Talks to an installed elevated executor the way Hearth's backend does (CI only, run as the
 * service account by scripts/test-elevation-install.sh). Node runs this TypeScript directly.
 *
 *   node scripts/elevation-ci-client.ts <socket> <key file> <passkey file> <command> [args...]
 *
 * The passkey file is a stand-in for the owner's passkey (a P-256 private key): requests carry
 * its signature the way a browser's passkey assertion does (security checklist F31).
 *
 * Commands print the executor's answer as JSON and exit 0 when it says ok:
 *   passkey <list file>                         makes the stand-in passkey; writes its public key
 *                                               where Hearth offers passkeys to the setup step
 *   write <path> <backup key> <new content>    file.write from the file's current content
 *   unsigned <path> <backup key> <new content> the same without the owner's signature
 *   replay                                      sends the last request again, same authorization
 *   revert <receipt>                            undoes an earlier operation
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import {
  PROTOCOL_VERSION,
  fingerprint,
  rootChallenge,
  sha256hex,
  signAuthorization,
  type ElevatedRequest,
  type OperationName,
  type Params,
  type RootItem,
} from "../apps/server/src/elevated/protocol.ts";

const [sock, keyFile, passkeyFile, cmd, ...args] = process.argv.slice(2);
const last = "/tmp/hearth-elevation-ci-last.json";
const RP = "hearth.test";

if (cmd === "passkey") {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(16).toString("base64url");
  fs.writeFileSync(
    passkeyFile!,
    JSON.stringify({ id, pem: privateKey.export({ type: "pkcs8", format: "pem" }) }),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    args[0]!,
    JSON.stringify([
      {
        id,
        name: "CI passkey",
        rpId: RP,
        alg: -7,
        jwk: publicKey.export({ format: "jwk" }),
        addedAt: new Date().toISOString(),
      },
    ]),
  );
  process.stdout.write(`${id}\n`);
  process.exit(0);
}

const key = fs.readFileSync(keyFile!);
const passkey = JSON.parse(fs.readFileSync(passkeyFile!, "utf8")) as { id: string; pem: string };

function send(req: ElevatedRequest): Promise<{ ok: boolean }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(sock!);
    let out = "";
    s.on("connect", () => s.write(`${JSON.stringify(req)}\n`));
    s.on("data", (d) => (out += d));
    s.on("error", reject);
    s.on("close", () => resolve(JSON.parse(out)));
  });
}

/** What an authenticator returns when the owner taps: a signature over exactly these items. */
function ownerSignature(items: RootItem[]) {
  const client = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: rootChallenge(items),
      origin: `https://${RP}`,
    }),
  );
  const authData = Buffer.concat([
    createHash("sha256").update(RP).digest(),
    Buffer.from([0x05, 0, 0, 0, 1]),
  ]);
  const signature = sign(
    "sha256",
    Buffer.concat([authData, createHash("sha256").update(client).digest()]),
    passkey.pem,
  );
  return {
    items,
    assertion: {
      credentialId: passkey.id,
      authenticatorData: authData.toString("base64url"),
      clientDataJSON: client.toString("base64url"),
      signature: signature.toString("base64url"),
    },
  };
}

function request(op: OperationName, params: Params, signed = true): ElevatedRequest {
  const now = Date.now();
  const auth = signAuthorization(key, {
    id: randomBytes(16).toString("hex"),
    op,
    fingerprint: fingerprint(op, params),
    jobId: "ci",
    step: 1,
    approvedBy: "you",
    approvedAt: new Date(now).toISOString(),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 5 * 60_000).toISOString(),
  });
  const item: RootItem = {
    op,
    fingerprint: auth.fingerprint,
    jobId: "ci",
    step: 1,
    expiresAt: auth.expiresAt,
  };
  return {
    v: PROTOCOL_VERSION,
    op,
    params,
    auth,
    ...(signed ? { owner: ownerSignature([item]) } : {}),
  };
}

function writeParams(path: string, backupKey: string, content: string): Params {
  return {
    path,
    key: backupKey,
    beforeHash: sha256hex(fs.readFileSync(path)),
    afterHash: sha256hex(content),
    content: Buffer.from(content).toString("base64"),
  };
}

let req: ElevatedRequest;
if (cmd === "write" || cmd === "unsigned") {
  const [path, backupKey, content] = args as [string, string, string];
  req = request("file.write", writeParams(path, backupKey, content), cmd === "write");
} else if (cmd === "replay") {
  req = JSON.parse(fs.readFileSync(last, "utf8")) as ElevatedRequest;
} else if (cmd === "revert") {
  req = request("revert", { receipt: args[0] });
} else throw new Error(`Unknown command ${cmd}`);
fs.writeFileSync(last, JSON.stringify(req));
const res = await send(req);
process.stdout.write(`${JSON.stringify(res)}\n`);
process.exit(res.ok ? 0 : 1);

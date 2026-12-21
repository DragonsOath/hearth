import { createHash, createHmac, createPublicKey, timingSafeEqual, verify } from "node:crypto";

/**
 * The elevated executor's wire format, shared by Hearth's server (which asks) and the executor
 * (which checks and acts). Node built-ins only: the executor is shipped as one small file and must
 * not pull in Hearth's dependencies.
 *
 * Every operation that changes something carries an authorization: issued by Hearth's backend for
 * exactly one approved plan step, for exactly these parameters (by fingerprint), usable once, for
 * at most 15 minutes, and signed with a key only Hearth's service and root can read. The model
 * never sees the key, the socket, or a request.
 */

export const PROTOCOL_VERSION = 1;
/** The longest an authorization may live. */
export const MAX_AUTH_MS = 15 * 60_000;
/** Largest file content one request may carry. */
export const MAX_CONTENT_BYTES = 1024 * 1024;

export type OperationName =
  | "file.write"
  | "file.restore"
  | "file.permissions"
  | "dir.create"
  | "file.remove"
  | "dir.remove"
  | "compose.apply"
  | "compose.down"
  | "unit.control"
  | "revert"
  | "smart.read"
  | "file.rename"
  | "file.copy"
  | "raid.member"
  | "raid.sync"
  | "raid.speed"
  | "raid.grow"
  | "raid.create"
  | "zfs.member"
  | "zfs.scrub"
  | "zfs.clear"
  | "zfs.grow"
  | "zfs.create"
  | "btrfs.member"
  | "btrfs.scrub"
  | "btrfs.balance"
  | "btrfs.clear"
  | "btrfs.create"
  | "snapraid.run"
  | "spaces.member"
  | "spaces.repair"
  | "spaces.grow"
  | "spaces.create"
  | "storage.read"
  | "docker.install"
  | "tailscale.install"
  | "drive.health.read"
  | "drive.health.list"
  | "drive.test"
  | "drive.speed"
  | "drive.monitor";

export const OPERATION_NAMES: readonly OperationName[] = [
  "file.write",
  "file.restore",
  "file.permissions",
  "dir.create",
  "file.remove",
  "dir.remove",
  "compose.apply",
  "compose.down",
  "unit.control",
  "revert",
  "smart.read",
  "file.rename",
  "file.copy",
  "raid.member",
  "raid.sync",
  "raid.speed",
  "raid.grow",
  "raid.create",
  "zfs.member",
  "zfs.scrub",
  "zfs.clear",
  "zfs.grow",
  "zfs.create",
  "btrfs.member",
  "btrfs.scrub",
  "btrfs.balance",
  "btrfs.clear",
  "btrfs.create",
  "snapraid.run",
  "spaces.member",
  "spaces.repair",
  "spaces.grow",
  "spaces.create",
  "storage.read",
  "docker.install",
  "tailscale.install",
  "drive.health.read",
  "drive.health.list",
  "drive.test",
  "drive.speed",
  "drive.monitor",
];

/**
 * Installing software a beginner's homelab plan needs (switched on together with
 * "--add-operation build"): Docker and Tailscale, each from its vendor's own repository, for the
 * scope's serviceUser only. Protected steps: approving one asks the owner to confirm it's them.
 */
export const BUILD_OPERATIONS: readonly OperationName[] = ["docker.install", "tailscale.install"];

/** Linux software RAID (mdadm). */
export const MDADM_OPERATIONS: readonly OperationName[] = [
  "raid.member",
  "raid.sync",
  "raid.speed",
  "raid.grow",
  "raid.create",
];

/**
 * Everything the RAID / Arrays tab changes on Linux (mdadm, ZFS, Btrfs, SnapRAID) and the reads
 * that need root: switched on together ("--add-operation raid"), or one by one.
 */
export const RAID_OPERATIONS: readonly OperationName[] = [
  ...MDADM_OPERATIONS,
  "zfs.member",
  "zfs.scrub",
  "zfs.clear",
  "zfs.grow",
  "zfs.create",
  "btrfs.member",
  "btrfs.scrub",
  "btrfs.balance",
  "btrfs.clear",
  "btrfs.create",
  "snapraid.run",
  "storage.read",
];

/** Windows Storage Spaces (the Windows executor's storage catalog; SnapRAID runs as Hearth there). */
export const WINDOWS_RAID_OPERATIONS: readonly OperationName[] = [
  "spaces.member",
  "spaces.repair",
  "spaces.grow",
  "spaces.create",
];

/**
 * Operations that only read, so they need no per-request authorization: switching one on in the
 * root-owned scope file is the owner's approval. Each read is still recorded in the log.
 */
export const READ_OPERATIONS: readonly OperationName[] = [
  "smart.read",
  "storage.read",
  "drive.health.read",
  "drive.health.list",
];

/**
 * Drive Health ("--add-operation drive-health"): reading every drive's SMART (the two reads), and
 * the approved plan steps that start a drive's own self-test, run a read-only speed test, or set up
 * smartd. smart.read is the older name of drive.health.read, still honoured.
 */
export const DRIVE_OPERATIONS: readonly OperationName[] = [
  "drive.health.read",
  "drive.health.list",
  "drive.test",
  "drive.speed",
  "drive.monitor",
];

export type Params = Record<string, unknown>;

export interface Authorization {
  /** 32 hex characters, never reused. */
  id: string;
  op: OperationName;
  /** fingerprint(op, params) of the exact request it allows. */
  fingerprint: string;
  /** The plan and step it was issued for (for the record). */
  jobId: string;
  step: number;
  /** Who approved the plan, and when (for the record). */
  approvedBy: string;
  approvedAt?: string;
  issuedAt: string;
  expiresAt: string;
  mac: string;
}

export interface ElevatedRequest {
  v: number;
  op: OperationName | "status";
  params?: Params;
  auth?: Authorization;
  /** The owner's passkey signature over this action (and any others approved with it). */
  owner?: OwnerApproval;
}

/* ---------- the owner's passkey (F31) ---------- */

/**
 * One root action as the owner's passkey signs it: the operation, the exact request (by
 * fingerprint), the plan and step, and until when the signature may be used.
 */
export interface RootItem {
  op: OperationName;
  fingerprint: string;
  jobId: string;
  step: number;
  expiresAt: string;
}

/** A WebAuthn assertion, each part base64url, as the browser returned it. */
export interface PasskeyAssertion {
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

export interface OwnerApproval {
  items: RootItem[];
  assertion: PasskeyAssertion;
}

/**
 * A passkey the owner trusted for root actions, written only by the root setup step into a
 * root-owned file. Hearth's account can read it (to ask for the right passkey) but never change it.
 */
export interface OwnerKey {
  /** The credential id, base64url. */
  id: string;
  name: string;
  /** The site the passkey belongs to (WebAuthn's relying party id). */
  rpId: string;
  /** COSE algorithm: -7 (ES256), -8 (EdDSA) or -257 (RS256). */
  alg: number;
  jwk: Record<string, unknown>;
  addedAt: string;
}

/** The longest a passkey signature over root actions may be used for. */
export const MAX_OWNER_MS = 60 * 60_000;
/** The most root actions one passkey tap may cover. */
export const MAX_OWNER_ITEMS = 50;

const b64u = (s: string) => Buffer.from(s, "base64url");

/** What the passkey signs: a hash of exactly these root actions (WebAuthn's challenge). */
export function rootChallenge(items: RootItem[]): string {
  return createHash("sha256")
    .update(canonical({ purpose: "hearth-root-approval", v: 1, items }))
    .digest("base64url");
}

/** Whether this host is the passkey's site or one of its subdomains. */
function hostMatches(origin: string, rpId: string): boolean {
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && u.hostname === "localhost"))
      return false;
    return u.hostname === rpId || u.hostname.endsWith(`.${rpId}`);
  } catch {
    return false;
  }
}

/**
 * Whether the owner's passkey signed this exact action. Returns why not, or the id that spends
 * this one signed action (so a signature covers each action once, however many authorizations
 * Hearth makes for it).
 */
export function checkOwnerApproval(
  keys: OwnerKey[],
  approval: OwnerApproval | undefined,
  auth: Authorization,
  now = Date.now(),
): { why: string } | { spend: string } {
  const no = (why: string) => ({ why });
  if (!keys.length)
    return no(
      "No passkey is trusted for root actions yet. Run the root setup step again to choose yours.",
    );
  if (!approval || typeof approval !== "object" || !Array.isArray(approval.items))
    return no("This root action has no passkey signature from you.");
  const { items, assertion } = approval;
  if (!items.length || items.length > MAX_OWNER_ITEMS)
    return no("The passkey signature covers no actions, or too many.");
  const a = assertion as Partial<PasskeyAssertion> | undefined;
  if (
    !a ||
    typeof a.credentialId !== "string" ||
    typeof a.authenticatorData !== "string" ||
    typeof a.clientDataJSON !== "string" ||
    typeof a.signature !== "string"
  )
    return no("The passkey signature is incomplete.");
  const i = items.findIndex(
    (x) =>
      x &&
      x.op === auth.op &&
      x.fingerprint === auth.fingerprint &&
      x.jobId === auth.jobId &&
      x.step === auth.step,
  );
  if (i < 0) return no("Your passkey signed other actions, not this one.");
  const expires = Date.parse(items[i]!.expiresAt);
  if (!Number.isFinite(expires)) return no("The signed action has no valid time.");
  if (now > expires)
    return no("Your passkey approval for this action has expired. Approve it again.");
  if (expires - now > MAX_OWNER_MS) return no("The signed action is valid for too long.");
  const key = keys.find((k) => k.id === a.credentialId);
  if (!key) return no("That passkey isn't one the root setup step trusted.");
  let client: { type?: unknown; challenge?: unknown; origin?: unknown };
  const clientBytes = b64u(a.clientDataJSON);
  try {
    client = JSON.parse(clientBytes.toString("utf8"));
  } catch {
    return no("The passkey signature is not readable.");
  }
  if (client.type !== "webauthn.get")
    return no("The passkey signature is not a sign-in assertion.");
  const challenge = rootChallenge(items);
  if (client.challenge !== challenge) return no("Your passkey signed different actions.");
  if (typeof client.origin !== "string" || !hostMatches(client.origin, key.rpId))
    return no("The passkey was used on a site other than Hearth's.");
  const authData = b64u(a.authenticatorData);
  if (authData.length < 37) return no("The passkey signature is incomplete.");
  const rpHash = createHash("sha256").update(key.rpId).digest();
  if (!timingSafeEqual(authData.subarray(0, 32), rpHash))
    return no("The passkey signature is for another site.");
  const flags = authData[32]!;
  if (!(flags & 0x01)) return no("The passkey signature was made without a touch.");
  if (!(flags & 0x04))
    return no("The passkey signature was made without your PIN, face or fingerprint.");
  const signed = Buffer.concat([authData, createHash("sha256").update(clientBytes).digest()]);
  let ok: boolean;
  try {
    const pub = createPublicKey({ key: key.jwk as never, format: "jwk" });
    const sig = b64u(a.signature);
    ok =
      key.alg === -8
        ? verify(null, signed, pub, sig)
        : key.alg === -7 || key.alg === -257
          ? verify("sha256", signed, pub, sig)
          : false;
  } catch {
    ok = false;
  }
  if (!ok) return no("The passkey signature does not match: it was not made by your passkey.");
  return { spend: sha256hex(`${challenge}:${i}`) };
}

export interface Evidence {
  label: string;
  value: string;
}

export interface ElevatedResponse {
  ok: boolean;
  /** Plain words: what was done and how it was checked, or why nothing was done. */
  result: string;
  /**
   * refused: nothing was done (scope, authorization, a precondition). stale: the target is no
   * longer as approved. failed: it was tried and did not verify (and was put back when possible).
   */
  outcome: "done" | "refused" | "stale" | "failed";
  evidence?: Evidence[];
  /** For undo: an id the executor accepts in a later `revert` (and the backup it made). */
  receipt?: string;
  backup?: string;
  /** Present for `status`. */
  status?: ExecutorStatus;
  /** Present for a read operation: what was read (smartctl's JSON for smart.read). */
  data?: unknown;
}

export interface ExecutorStatus {
  version: number;
  operations: OperationName[];
  roots: string[];
  units: string[];
  backupRoot: string;
  auditLog: string;
  /** Problems with the executor's own setup (ownership, modes), which make it refuse everything. */
  problems: string[];
  /** The passkeys trusted for root actions (never their keys' secrets: there are none here). */
  ownerKeys?: { id: string; name: string; rpId: string }[];
}

/** JSON with keys sorted at every level, so the same values always give the same text. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(",")}}`;
}

export const sha256hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/**
 * What an authorization is bound to. File content is covered through its hash (afterHash), so the
 * fingerprint leaves the bulky content out.
 */
export function fingerprint(op: string, params: Params = {}): string {
  const { content: _content, ...rest } = params;
  return sha256hex(canonical({ op, params: rest }));
}

function macOf(key: Buffer, a: Omit<Authorization, "mac">): string {
  return createHmac("sha256", key)
    .update(
      canonical({
        id: a.id,
        op: a.op,
        fingerprint: a.fingerprint,
        jobId: a.jobId,
        step: a.step,
        approvedBy: a.approvedBy,
        approvedAt: a.approvedAt,
        issuedAt: a.issuedAt,
        expiresAt: a.expiresAt,
      }),
    )
    .digest("hex");
}

export function signAuthorization(key: Buffer, a: Omit<Authorization, "mac">): Authorization {
  return { ...a, mac: macOf(key, a) };
}

/** Why an authorization does not allow this request, or undefined when it does. */
export function checkAuthorization(
  key: Buffer,
  auth: Authorization | undefined,
  op: string,
  params: Params,
  now = Date.now(),
): string | undefined {
  if (!auth || typeof auth !== "object") return "No authorization came with the request.";
  if (typeof auth.id !== "string" || !/^[0-9a-f]{32}$/.test(auth.id))
    return "The authorization has no valid id.";
  if (typeof auth.mac !== "string" || !/^[0-9a-f]{64}$/.test(auth.mac))
    return "The authorization is not signed.";
  const want = Buffer.from(macOf(key, auth), "hex");
  if (!timingSafeEqual(want, Buffer.from(auth.mac, "hex")))
    return "The authorization's signature does not match: it was not issued by this Hearth.";
  if (auth.op !== op) return `The authorization is for ${auth.op}, not ${op}.`;
  if (auth.fingerprint !== fingerprint(op, params))
    return "The request is not exactly what was authorized (its fingerprint differs).";
  const issued = Date.parse(auth.issuedAt);
  const expires = Date.parse(auth.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires))
    return "The authorization has no valid times.";
  if (expires - issued > MAX_AUTH_MS) return "The authorization is valid for too long.";
  if (now < issued - 60_000) return "The authorization was issued in the future.";
  if (now > expires) return "The authorization has expired; the step must be authorized again.";
  return undefined;
}

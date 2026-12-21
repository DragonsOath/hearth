import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { passkeyCandidates } from "../elevated/executor";
import {
  checkOwnerApproval,
  fingerprint,
  type ElevatedRequest,
  type ElevatedResponse,
  type ExecutorStatus,
} from "../elevated/protocol";
import { testPasskey } from "../elevated/test-passkey";
import { Elevation } from "./elevation";
import { RootApprovals, rootPreview } from "./root-approvals";
import { ownerKeyOf } from "./root-passkeys";

/** Security checklist F31, Hearth's side: asking for the owner's tap and passing it on. */

const STATUS: ExecutorStatus = {
  version: 1,
  operations: ["file.write", "docker.install"],
  roots: ["/srv/compose"],
  units: [],
  backupRoot: "/srv/backups",
  auditLog: "/var/log/hearth/elevated.jsonl",
  problems: [],
};

function harness(ownerKeys: ExecutorStatus["ownerKeys"]) {
  const sent: ElevatedRequest[] = [];
  const elevation = new Elevation({
    key: Buffer.alloc(32, 7),
    transport: {
      async send(req): Promise<ElevatedResponse> {
        if (req.op === "status")
          return { ok: true, outcome: "done", result: "", status: { ...STATUS, ownerKeys } };
        sent.push(req);
        return { ok: true, outcome: "done", result: "Done." };
      },
    },
  });
  const approvals = new RootApprovals({} as never, () => elevation.trustedPasskeys(), {
    waitMs: 50,
  });
  elevation.useApprovals(approvals);
  return { elevation, approvals, sent };
}

const step = { job: { id: "job-1", seq: 2, approvedAt: "2026-12-20T12:00:00.000Z" } };
const PARAMS = { path: "/srv/compose/app/compose.yml", afterHash: "ab" };

describe("security checklist (F31): Hearth asks for the owner's passkey", () => {
  it("waits for the tap, shows the action in plain words, and passes the signature on", async () => {
    const passkey = testPasskey();
    const { elevation, approvals, sent } = harness([passkey.key]);
    const done = elevation.perform("file.write", PARAMS, step);
    await new Promise((r) => setTimeout(r, 5));
    const [waiting] = approvals.list();
    expect(waiting).toMatchObject({ jobId: "job-1", step: 2 });
    expect(waiting!.what).toEqual(["Write a file: /srv/compose/app/compose.yml"]);
    expect(sent).toHaveLength(0);
    // The owner taps (the browser's part is checked against Hearth's passkeys in the route).
    (approvals as unknown as { settle(id: string, r: unknown): void }).settle(
      waiting!.id,
      passkey.approve(waiting!.items),
    );
    expect(await done).toMatchObject({ ok: true });
    expect(sent[0]!.owner?.items[0]).toMatchObject({
      op: "file.write",
      fingerprint: fingerprint("file.write", PARAMS),
      jobId: "job-1",
      step: 2,
    });
    // The root helper would accept exactly that.
    expect(
      checkOwnerApproval([passkey.key], sent[0]!.owner, sent[0]!.auth!, Date.now()),
    ).toHaveProperty("spend");
  });

  it("does nothing when the owner declines or doesn't come", async () => {
    const { elevation, approvals, sent } = harness([testPasskey().key]);
    const declined = elevation.perform("file.write", PARAMS, step);
    await new Promise((r) => setTimeout(r, 5));
    approvals.decline(approvals.list()[0]!.id);
    expect(await declined).toMatchObject({ ok: false, result: /You declined/ });
    expect(await elevation.perform("file.write", PARAMS, step)).toMatchObject({
      ok: false,
      result: /waited/,
    });
    expect(sent).toHaveLength(0);
    expect(approvals.list()).toEqual([]);
  });

  it("refuses with the way forward when no passkey is trusted yet", async () => {
    const { elevation, sent } = harness([]);
    expect(await elevation.perform("file.write", PARAMS, step)).toMatchObject({
      ok: false,
      result: /none is trusted yet. Run the root setup step again/,
    });
    expect(sent).toHaveLength(0);
    expect((await elevation.state(true)).summary).toMatch(/refuses every change/);
  });

  it("an older root helper that doesn't ask still works, and says to update it", async () => {
    const { elevation, sent } = harness(undefined);
    expect(await elevation.perform("file.write", PARAMS, step)).toMatchObject({ ok: true });
    expect(sent[0]!.owner).toBeUndefined();
    expect((await elevation.state(true)).summary).toMatch(/older version/);
  });

  it("one tap at approval covers the actions known then; others still ask", async () => {
    const passkey = testPasskey();
    const { elevation, approvals, sent } = harness([passkey.key]);
    const staged = approvals.stage("job-1", [
      { seq: 1, kind: "build-docker", status: "pending" },
      { seq: 2, kind: "config-edit", status: "pending" },
      { seq: 3, kind: "build-tailscale", status: "succeeded" },
    ]);
    expect(staged.what).toEqual(["Install Docker"]);
    approvals.remember("job-1", passkey.approve(staged.items));
    const r = await elevation.perform("docker.install", {}, { job: { ...step.job, seq: 1 } });
    expect(r).toMatchObject({ ok: true });
    expect(approvals.list()).toEqual([]);
    expect(sent[0]!.owner?.items).toEqual(staged.items);
    // The same signature never covers another step's action.
    const other = elevation.perform("docker.install", {}, { job: { ...step.job, seq: 9 } });
    await new Promise((res) => setTimeout(res, 5));
    expect(approvals.list()).toHaveLength(1);
    await other;
    expect(rootPreview("build-docker")).toEqual([{ op: "docker.install", params: {} }]);
    expect(rootPreview("config-edit")).toEqual([]);
  });

  it("offers Hearth's passkeys to the root setup step as public keys it can check", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const cose = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, "base64url")],
        [-3, Buffer.from(jwk.y!, "base64url")],
      ]),
    );
    const key = ownerKeyOf({
      id: "A".repeat(22),
      name: "Phone",
      publicKey: Buffer.from(cose).toString("base64url"),
      rpId: "hearth.example",
      createdAt: "2026-12-20T00:00:00.000Z",
    })!;
    expect(key).toMatchObject({ alg: -7, rpId: "hearth.example", jwk: { kty: "EC", x: jwk.x } });
    expect(JSON.stringify(key)).not.toContain('"d"');
    // The root helper takes it, and checks a signature made by that passkey.
    const [taken] = passkeyCandidates(JSON.stringify([key]));
    expect(taken!.id).toBe(key.id);
    const p = testPasskey();
    const items = [
      {
        op: "docker.install" as const,
        fingerprint: fingerprint("docker.install", {}),
        jobId: "j",
        step: 1,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    ];
    const signed = p.approve(items, { signer: privateKey, credentialId: key.id });
    const auth = { ...items[0]!, id: "x", approvedBy: "you", issuedAt: "", mac: "" };
    expect(checkOwnerApproval([taken!], signed, auth)).toHaveProperty("spend");
    expect(ownerKeyOf({ ...key, publicKey: "bm90LWNvc2U", createdAt: "" })).toBeUndefined();
  });
});

import path from "node:path";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  sortVaultFolders,
  vaultActivityWords,
  vaultInviteMessage,
  type VaultFolder,
} from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import type { CredentialBroker } from "../credentials/broker";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import type { PlannedStep } from "../jobs/operations";
import { FAKE_JORDAN, FAKE_SAM, fakeImmich } from "../apps/fake-immich";
import { ImmichOperations } from "../apps/immich";
import { hashToken, latestActivity, SharedVault } from "./service";

/**
 * Shared Vault against the stand-in Immich and a real (in-memory) database: folders are shared
 * albums made through approved plans, invites keep only a hash of their token, and the panel's
 * view reads who added what.
 */

const BASE = "http://10.0.0.9:2283";
const KEY = "e2e-im-key";
const service = { id: "im", name: "Immich", localUrl: BASE };
const NOW = new Date("2026-12-20T12:00:00.000Z");
const broker = {
  use: (_s: unknown, fn: (c: { value: string }) => unknown) => fn({ value: KEY }),
} as unknown as CredentialBroker;
const base: PlannedStep = {
  label: "",
  serviceName: "",
  changes: true,
  policy: "approve-first",
  policyReason: "",
};

async function setup(opts: { inviteBase?: string } = {}) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const im = fakeImmich();
  const ops = new ImmichOperations(handle, broker, im.fetch);
  const vault = new SharedVault({
    handle,
    immichServices: async () => [{ id: service.id, name: service.name }],
    immichWith: (_id, _purpose, fn) => fn(im.fetch, BASE, KEY),
    inviteBase: async () => opts.inviteBase,
    ownerName: async () => "Alex",
    now: () => NOW,
  });
  const go = async (params: PlannedStep["params"]) => {
    const planned = await ops.plan(service, params, base);
    const outcome = await ops.run(
      { kind: "app-immich-control", serviceId: "im", requestedBy: "you", params: planned.params! },
      service,
    );
    return { planned, outcome };
  };
  return { handle, im, ops, vault, go };
}

describe("Shared Vault folders", () => {
  it("makes a folder as a shared album, records it, and shows it on the panel", async () => {
    const { vault, go, handle } = await setup();
    const { planned, outcome } = await go({
      op: "vault-folder-create",
      name: "  Lake   trip ",
      color: "sky",
      body: `${FAKE_SAM},${FAKE_JORDAN}`,
    });
    expect(planned.label).toBe(
      'Make the Shared Vault folder "Lake trip" in Immich, shared with Sam, Jordan',
    );
    expect(outcome).toMatchObject({ ok: true, verified: true });
    const rows = await handle.db.select().from(t.vaultFolders).all();
    expect(rows).toMatchObject([{ name: "Lake trip", color: "sky", status: "active" }]);
    const view = await vault.view();
    expect(view.immich).toEqual({ serviceId: "im", name: "Immich" });
    expect(view.folders).toHaveLength(1);
    expect(view.folders[0]!.members.map((m) => m.name)).toEqual(["Alex", "Sam", "Jordan"]);
    expect(view.folders[0]!.members[0]!.owner).toBe(true);
  });

  it("refuses a second folder with the same name, and people Immich does not know", async () => {
    const { ops, go } = await setup();
    await go({ op: "vault-folder-create", name: "Lake trip" });
    await expect(
      ops.plan(service, { op: "vault-folder-create", name: "lake TRIP" }, base),
    ).rejects.toThrow(/already a Shared Vault folder called "lake TRIP"/);
    await expect(
      ops.plan(
        service,
        { op: "vault-folder-create", name: "Other", body: "11111111-0000-4000-8000-00000000ffff" },
        base,
      ),
    ).rejects.toThrow(/no account in Immich/);
  });

  it("renames, adds and removes a member, and deletes, each read back from Immich", async () => {
    const { vault, go, handle } = await setup();
    await go({ op: "vault-folder-create", name: "Lake trip", body: FAKE_SAM });
    const albumId = (await handle.db.select().from(t.vaultFolders).get())!.albumId;

    expect(
      (await go({ op: "vault-folder-rename", albumId, name: "Lake trip 2026" })).outcome,
    ).toMatchObject({ ok: true, verified: true });
    expect(
      (await go({ op: "vault-member-add", albumId, userId: FAKE_JORDAN })).outcome,
    ).toMatchObject({ ok: true, verified: true });
    expect((await vault.view()).folders[0]).toMatchObject({ name: "Lake trip 2026" });
    expect((await vault.view()).folders[0]!.members).toHaveLength(3);

    const out = await go({ op: "vault-member-remove", albumId, userId: FAKE_SAM });
    expect(out.planned.change?.settings[0]?.after).toMatch(/stays in their own Immich library/);
    expect(out.outcome).toMatchObject({ ok: true, verified: true });
    expect((await vault.view()).folders[0]!.members.map((m) => m.name)).toEqual(["Alex", "Jordan"]);

    expect((await go({ op: "vault-folder-delete", albumId })).outcome).toMatchObject({ ok: true });
    expect(await handle.db.select().from(t.vaultFolders).all()).toEqual([]);
  });

  it("reads who added what: 'Sam added 12 photos and 2 videos'", async () => {
    const { vault, im, handle } = await setup();
    const albumId = im.seedVault(NOW);
    await handle.db
      .insert(t.vaultFolders)
      .values({
        id: crypto.randomUUID(),
        serviceId: "im",
        albumId,
        name: "Beach weekend",
        createdAt: NOW.toISOString(),
      })
      .run();
    const f = (await vault.view()).folders[0]!;
    expect(f).toMatchObject({ photos: 15, videos: 2 });
    expect(f.latest).toMatchObject({ who: "Sam", photos: 12, videos: 2 });
    expect(vaultActivityWords(f.latest!)).toBe("Sam added 12 photos and 2 videos");

    const page = await vault.items(f.id, { userId: FAKE_JORDAN });
    expect(page.items.map((i) => i.by)).toEqual(["Jordan", "Jordan", "Jordan"]);
    const vids = await vault.items(f.id, { videos: true });
    expect(vids.items.map((i) => i.type)).toEqual(["video", "video"]);
  });

  it("marks a folder done and back, and orders active folders first", async () => {
    const { vault, go, handle } = await setup();
    await go({ op: "vault-folder-create", name: "Birthday" });
    await go({ op: "vault-folder-create", name: "Everyday", isDefault: true });
    const birthday = (await handle.db.select().from(t.vaultFolders).all()).find(
      (r) => r.name === "Birthday",
    )!;
    await vault.setDone(birthday.id, true, "you");
    let view = await vault.view();
    expect(view.folders.map((f) => [f.name, f.status])).toEqual([
      ["Everyday", "active"],
      ["Birthday", "done"],
    ]);
    await vault.setDone(birthday.id, false, "you");
    view = await vault.view();
    expect(view.folders.find((f) => f.name === "Birthday")?.status).toBe("active");
    const audit = await handle.db.select().from(t.auditLog).all();
    expect(audit.map((a) => a.action)).toContain('Shared Vault: marked "Birthday" as done');
  });

  it("changes a person's space and never removes the owner's own account", async () => {
    const { ops, go } = await setup();
    expect((await go({ op: "vault-quota", userId: FAKE_SAM, quotaGB: 80 })).outcome).toMatchObject({
      ok: true,
      verified: true,
    });
    await expect(
      ops.plan(
        service,
        { op: "vault-person-remove", userId: "11111111-0000-4000-8000-000000000001" },
        base,
      ),
    ).rejects.toThrow(/your own Immich account/);
    expect((await go({ op: "vault-person-remove", userId: FAKE_JORDAN })).outcome).toMatchObject({
      ok: true,
      verified: true,
    });
  });
});

describe("Shared Vault invites", () => {
  it("keeps only the token's hash, and the link works once outside access is set up", async () => {
    const { vault, go, handle } = await setup({ inviteBase: "https://vault.example.com/" });
    await go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await handle.db.select().from(t.vaultFolders).get())!;
    const made = await vault.invite({ name: " Mindy ", folderId: folder.id }, "you");
    expect(made.person).toMatchObject({ name: "Mindy", status: "invited", quotaGB: 50 });
    expect(made.invite).toMatchObject({ status: "pending", folderName: "Lake trip" });
    expect(Date.parse(made.invite.expiresAt) - NOW.getTime()).toBe(7 * 86_400_000);
    const token = made.link!.split("/join/")[1]!;
    expect(made.link).toBe(`https://vault.example.com/join/${token}`);
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(made.message).toBe(vaultInviteMessage("Alex", "Lake trip", made.link!));
    const row = (await handle.db.select().from(t.vaultInvites).get())!;
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    const audit = await handle.db.select().from(t.auditLog).all();
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it("has no link until outside access is set up, and a resend cancels the older invite", async () => {
    const { vault, go, handle } = await setup();
    await go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await handle.db.select().from(t.vaultFolders).get())!;
    const first = await vault.invite({ name: "Mindy", folderId: folder.id }, "you");
    expect(first.link).toBeUndefined();
    await vault.invite({ personId: first.person.id, folderId: folder.id }, "you");
    const view = await vault.view();
    expect(view.invites.map((i) => i.status).sort()).toEqual(["cancelled", "pending"]);
  });

  it("cancelling the only invite of someone who never joined removes them", async () => {
    const { vault, go, handle } = await setup();
    await go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await handle.db.select().from(t.vaultFolders).get())!;
    const made = await vault.invite({ name: "Mindy", folderId: folder.id }, "you");
    await vault.cancelInvite(made.invite.id, "you");
    const person = await handle.db
      .select()
      .from(t.vaultPeople)
      .where(eq(t.vaultPeople.id, made.person.id))
      .get();
    expect(person?.status).toBe("removed");
  });

  it("refuses an invite to a finished folder", async () => {
    const { vault, go, handle } = await setup();
    await go({ op: "vault-folder-create", name: "Birthday" });
    const folder = (await handle.db.select().from(t.vaultFolders).get())!;
    await vault.setDone(folder.id, true, "you");
    await expect(vault.invite({ name: "Mindy", folderId: folder.id }, "you")).rejects.toThrow(
      /finished. Reopen it/,
    );
  });
});

describe("Shared Vault helpers", () => {
  it("groups the newest batch by one person", () => {
    const names = new Map([["a", "Sam"]]);
    const at = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
    expect(
      latestActivity(
        [
          { id: "1", ownerId: "a", createdAt: at(1) },
          { id: "2", ownerId: "a", createdAt: at(2), type: "VIDEO" },
          { id: "3", ownerId: "b", createdAt: at(3) },
          { id: "4", ownerId: "a", createdAt: at(30) },
        ],
        names,
      ),
    ).toEqual({ who: "Sam", photos: 1, videos: 1, at: at(1) });
    expect(latestActivity([], names)).toBeUndefined();
  });

  it("sorts finished folders after active ones, the everyday folder last of the active", () => {
    const f = (name: string, extra: Partial<VaultFolder>): VaultFolder => ({
      id: name,
      albumId: name,
      name,
      color: "plain",
      status: "active",
      photos: 0,
      videos: 0,
      members: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      ...extra,
    });
    expect(
      sortVaultFolders([
        f("Old", { status: "done", doneAt: "2026-12-02T00:00:00.000Z" }),
        f("Everyday", { isDefault: true, lastAddedAt: "2026-12-19T00:00:00.000Z" }),
        f("Lake", { lastAddedAt: "2026-12-10T00:00:00.000Z" }),
        f("Beach", { lastAddedAt: "2026-12-18T00:00:00.000Z" }),
      ]).map((x) => x.name),
    ).toEqual(["Beach", "Lake", "Everyday", "Old"]);
  });
});

describe("Shared Vault: Free up space", () => {
  async function seeded() {
    const s = await setup();
    const albumId = s.im.seedVault(NOW);
    await s.handle.db
      .insert(t.vaultFolders)
      .values({
        id: crypto.randomUUID(),
        serviceId: "im",
        albumId,
        name: "Beach weekend",
        createdAt: NOW.toISOString(),
      })
      .run();
    return s;
  }

  it("lists the vault's files biggest first, by person and folder, with Immich's duplicates", async () => {
    const { vault } = await seeded();
    const space = await vault.space();
    expect(space.files).toHaveLength(17);
    expect(space.files[0]!.type).toBe("video");
    expect(space.files.map((f) => f.bytes)).toEqual(
      [...space.files.map((f) => f.bytes)].sort((a, b) => b - a),
    );
    expect(space.people.map((p) => p.name)).toEqual(["Sam", "Jordan"]);
    expect(space.people[0]!.files).toBe(14);
    expect(space.folders).toMatchObject([{ name: "Beach weekend", files: 17 }]);
    expect(space.totalBytes).toBe(space.files.reduce((n, f) => n + f.bytes, 0));
    expect(space.duplicates).toHaveLength(1);
    expect(space.disk?.size).toBeGreaterThan(0);
  });

  it("deletes only what is in the vault, records each so a phone never sends it again", async () => {
    const { vault, ops, go, handle } = await seeded();
    const space = await vault.space();
    // A photo in the owner's own library, not in Shared Vault: refused.
    await expect(
      ops.plan(
        service,
        { op: "vault-items-delete", body: "00000000-0000-4000-8000-000000000001" },
        base,
      ),
    ).rejects.toThrow(/not in a Shared Vault folder/);

    const two = space.files.slice(0, 2);
    const { planned, outcome } = await go({
      op: "vault-items-delete",
      body: two.map((f) => f.id).join(","),
    });
    expect(planned.label).toMatch(/^Delete 2 videos from Shared Vault/);
    expect(planned.change?.settings[1]?.after).toMatch(/untouched, and never sent again/);
    expect(outcome).toMatchObject({ ok: true, verified: true });
    expect(outcome.freedBytes).toBe(two[0]!.bytes + two[1]!.bytes);

    const removed = await handle.db.select().from(t.vaultRemoved).all();
    expect(removed.map((r) => r.assetId).sort()).toEqual(two.map((f) => f.id).sort());
    expect(removed.every((r) => r.checksum && r.ownerId === FAKE_SAM)).toBe(true);
    expect((await vault.space()).files).toHaveLength(15);
    expect((await vault.view()).folders[0]).toMatchObject({ videos: 0 });
  });
});

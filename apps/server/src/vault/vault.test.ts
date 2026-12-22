import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  sortVaultFolders,
  vaultActivityWords,
  VAULT_APP_PERMISSIONS,
  VAULT_IPHONE_PERMISSIONS,
  vaultDeviceOf,
  vaultInviteMessage,
  type StepParams,
  type VaultFolder,
} from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import type { CredentialBroker } from "../credentials/broker";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import type { PlannedStep } from "../jobs/operations";
import { FAKE_JORDAN, FAKE_PHOTOS, FAKE_SAM, fakeImmich } from "../apps/fake-immich";
import { ImmichOperations } from "../apps/immich";
import { buildJoinServer } from "./join-server";
import { vaultEmail } from "./join";
import { containerPathOf, hashToken, latestActivity, SharedVault } from "./service";
import { copyFileName } from "./copies";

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

/** Hearth's secret store, in memory: what the iPhone keys go into. */
function memorySecrets() {
  const kept = new Map<string, { name: string; value: string }>();
  let n = 0;
  return {
    kept,
    store: {
      keep: async (name: string, value: string) => {
        const id = `secret-${++n}`;
        kept.set(id, { name, value });
        return id;
      },
      use: async (id: string) => {
        const k = kept.get(id);
        if (!k) throw new Error("No such secret");
        return k.value;
      },
      drop: async (id: string) => {
        kept.delete(id);
      },
    },
  };
}

async function setup(
  opts: {
    inviteBase?: string;
    photosBase?: string;
    breakKeys?: number;
    secrets?: ReturnType<typeof memorySecrets>["store"];
    /** More of SharedVault's needs (drives, media servers) for one test. */
    extra?: Partial<ConstructorParameters<typeof SharedVault>[0]>;
    /** Stands in front of the fake Immich (an iPhone's own album, say). */
    wrap?: (next: ReturnType<typeof fakeImmich>["fetch"]) => ReturnType<typeof fakeImmich>["fetch"];
  } = {},
) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const clock = { now: NOW };
  const im = fakeImmich();
  // Immich failing part way through a join (making the app's key), as many times as asked.
  let broken = opts.breakKeys ?? 0;
  const inner = opts.wrap ? opts.wrap(im.fetch) : im.fetch;
  const fetchImpl: typeof im.fetch = async (url, init) => {
    if (broken > 0 && url.endsWith("/api/api-keys")) {
      broken--;
      return inner(url.replace("/api/api-keys", "/api/nowhere"), init);
    }
    return inner(url, init);
  };
  const ops = new ImmichOperations(handle, broker, im.fetch);
  const vault = new SharedVault({
    handle,
    immichServices: async () => [{ id: service.id, name: service.name }],
    immichWith: (_id, _purpose, fn) => fn(fetchImpl, BASE, KEY),
    inviteBase: async () => opts.inviteBase,
    ownerName: async () => "Alex",
    photosBase: async () => opts.photosBase,
    ...(opts.secrets ? { secrets: opts.secrets } : {}),
    ...opts.extra,
    now: () => clock.now,
  });
  const go = async (params: PlannedStep["params"]) => {
    const planned = await ops.plan(service, params, base);
    const outcome = await ops.run(
      { kind: "app-immich-control", serviceId: "im", requestedBy: "you", params: planned.params! },
      service,
    );
    return { planned, outcome };
  };
  return { handle, im, ops, vault, go, clock };
}

/** Someone who joined Shared Vault (only their accounts are Hearth's to change). */
async function addPerson(
  handle: Awaited<ReturnType<typeof setup>>["handle"],
  userId: string,
  name: string,
) {
  await handle.db
    .insert(t.vaultPeople)
    .values({
      id: `p-${name.toLowerCase()}`,
      name,
      status: "active",
      userId,
      quotaGb: 50,
      createdAt: NOW.toISOString(),
    })
    .run();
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
    // The stand-in's drive is about half full: read, and no warning yet.
    expect(view.disk).toEqual({ usedPercent: 52, available: "1.7 TiB" });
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

  it("two plans for the same folder made before either ran: only the first makes it", async () => {
    const { ops, handle, im } = await setup();
    const albums = async () =>
      (
        (await (
          await im.fetch(`${BASE}/api/albums`, {
            headers: { "x-api-key": KEY },
            signal: AbortSignal.timeout(5_000),
          })
        ).json()) as unknown[]
      ).length;
    const first = await ops.plan(service, { op: "vault-folder-create", name: "Test" }, base);
    const second = await ops.plan(service, { op: "vault-folder-create", name: "Test" }, base);
    const run = (p: PlannedStep) =>
      ops.run(
        { kind: "app-immich-control", serviceId: "im", requestedBy: "you", params: p.params! },
        service,
      );
    expect(await run(first)).toMatchObject({ ok: true });
    const made = await albums();
    expect(await run(second)).toMatchObject({
      ok: false,
      result: expect.stringMatching(/already a Shared Vault folder called "Test"/),
    });
    expect(await handle.db.select().from(t.vaultFolders).all()).toHaveLength(1);
    expect(await albums()).toBe(made);
  });

  it("renames, adds and removes a member, and deletes, each read back from Immich", async () => {
    const { vault, go, handle } = await setup();
    await addPerson(handle, FAKE_SAM, "Sam");
    await addPerson(handle, FAKE_JORDAN, "Jordan");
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

  it("counts drop as soon as a phone removes photos, though Immich's album count lags", async () => {
    // 12-21: the panel said 2 photos after the phone removed both (they sit in Immich's trash,
    // which the album's own assetCount still counts).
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
    const jordans = (
      await vault.items((await vault.view()).folders[0]!.id, { userId: FAKE_JORDAN })
    ).items;
    await im.fetch(`${BASE}/api/assets`, {
      method: "DELETE",
      headers: { "x-api-key": KEY, "content-type": "application/json" },
      body: JSON.stringify({ ids: jordans.slice(0, 2).map((i) => i.id), force: false }),
      signal: AbortSignal.timeout(5_000),
    });
    const album = (await (
      await im.fetch(`${BASE}/api/albums/${albumId}`, {
        headers: { "x-api-key": KEY },
        signal: AbortSignal.timeout(5_000),
      })
    ).json()) as { assetCount: number };
    expect(album.assetCount).toBe(17);
    expect((await vault.view()).folders[0]).toMatchObject({ photos: 13, videos: 2 });
  });

  it("says when Immich is too old for long videos from outside (before 4.0)", async () => {
    const { vault, im } = await setup();
    expect((await vault.view()).immichOld).toEqual({ version: "3.2.4" });
    im.setVersion("4.0.1");
    expect((await vault.view()).immichOld).toBeUndefined();
  });

  it("gives each photo a readable name, and the owner's own name sticks until cleared", async () => {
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
    const first = (await vault.items(f.id, { userId: FAKE_JORDAN })).items[0]!;
    expect(first.title).toMatch(
      /^\d{4}-\d{2}-\d{2} \w{3} \d{1,2}\.\d{2}(am|pm) · Jordan · (Photo|Video|Lakeside)/,
    );
    expect(first.named).toBeUndefined();

    await vault.setItemName(f.id, first.id, "  Cutting   the cake ", "you");
    const again = (await vault.items(f.id, { userId: FAKE_JORDAN })).items[0]!;
    expect(again).toMatchObject({ title: "Cutting the cake", named: true, name: first.name });
    const audit = await handle.db.select().from(t.auditLog).all();
    expect(audit.map((a) => a.action)).toContain('Shared Vault: named a photo "Cutting the cake"');

    await vault.setItemName(f.id, first.id, null, "you");
    expect((await vault.items(f.id, { userId: FAKE_JORDAN })).items[0]!.title).toBe(first.title);
    // Only a photo in that folder.
    await expect(
      vault.setItemName(f.id, "99999999-0000-4000-8000-000000000999", "x", "you"),
    ).rejects.toThrow(/No such photo/);
  });

  it("groups a folder into events in Hearth, saved images apart, and an event's name sticks", async () => {
    const { vault, im, handle } = await setup();
    const albumId = im.seedVault(NOW);
    await handle.db
      .insert(t.vaultFolders)
      .values({
        id: crypto.randomUUID(),
        serviceId: "im",
        albumId,
        name: "Family",
        isDefault: true,
        createdAt: NOW.toISOString(),
      })
      .run();
    const f = (await vault.view()).folders[0]!;
    const { events } = await vault.events(f.id);
    // The stand-in's photos are hours apart: Everyday by month, and its PNGs as saved images.
    expect(events.length).toBeGreaterThan(0);
    expect(events.reduce((n, e) => n + e.count, 0)).toBe(f.photos + f.videos);
    expect(events.at(-1)).toMatchObject({ kind: "saved", name: "Screenshots and saved" });
    expect(events[0]!.name).toMatch(/^Everyday · \w+$/);

    await vault.setEventName(events[0]!.id, "  Autumn  at home ", "you");
    const again = (await vault.events(f.id)).events[0]!;
    expect(again).toMatchObject({ id: events[0]!.id, name: "Autumn at home", named: true });
    await vault.setEventName(events[0]!.id, null, "you");
    expect((await vault.events(f.id)).events[0]!.name).toBe(events[0]!.name);
    await expect(vault.setEventName("ev-../x", "x", "you")).rejects.toThrow(/No such event/);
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
    const { ops, go, handle } = await setup();
    await addPerson(handle, FAKE_SAM, "Sam");
    await addPerson(handle, FAKE_JORDAN, "Jordan");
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

describe("Shared Vault changes only its own folders and people", () => {
  it("refuses the owner's other albums and accounts not in the vault, when planned and when run", async () => {
    const { ops, im, go, handle } = await setup();
    // An album the owner made in Immich, not through Shared Vault.
    const privateAlbum = im.seedVault(NOW);
    for (const params of <StepParams[]>[
      { op: "vault-folder-rename", albumId: privateAlbum, name: "Mine now" },
      { op: "vault-folder-cover", albumId: privateAlbum, assetId: FAKE_PHOTOS[0]!.id },
      { op: "vault-folder-delete", albumId: privateAlbum },
      { op: "vault-member-remove", albumId: privateAlbum, userId: FAKE_SAM },
    ])
      await expect(ops.plan(service, params, base)).rejects.toThrow(/not a Shared Vault folder/);
    // Sam and Jordan have Immich accounts but never joined Shared Vault.
    await go({ op: "vault-folder-create", name: "Lake trip" });
    const albumId = (await handle.db.select().from(t.vaultFolders).get())!.albumId;
    for (const params of <StepParams[]>[
      { op: "vault-member-add", albumId, userId: FAKE_SAM },
      { op: "vault-quota", userId: FAKE_SAM, quotaGB: 1 },
      { op: "vault-person-remove", userId: FAKE_JORDAN },
    ])
      await expect(ops.plan(service, params, base)).rejects.toThrow(/not someone in Shared Vault/);

    // Approved while it was in the vault, run after it left: nothing changes.
    await addPerson(handle, FAKE_JORDAN, "Jordan");
    const planned = await ops.plan(
      service,
      { op: "vault-person-remove", userId: FAKE_JORDAN },
      base,
    );
    await handle.db.update(t.vaultPeople).set({ status: "removed" }).run();
    const run = (params: PlannedStep["params"]) =>
      ops.run(
        { kind: "app-immich-control", serviceId: "im", requestedBy: "you", params: params! },
        service,
      );
    expect(await run(planned.params)).toMatchObject({
      ok: false,
      result: /not someone in Shared Vault/,
    });
    const users = (await (
      await im.fetch(`${BASE}/api/admin/users`, {
        headers: { "x-api-key": KEY },
        signal: AbortSignal.timeout(5_000),
      })
    ).json()) as { id: string }[];
    expect(users.map((u) => u.id)).toContain(FAKE_JORDAN);
    const rename = await ops.plan(
      service,
      { op: "vault-folder-rename", albumId, name: "Gone" },
      base,
    );
    await handle.db.delete(t.vaultFolders).run();
    expect(await run(rename.params)).toMatchObject({
      ok: false,
      result: /not a Shared Vault folder/,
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

  it("makes no invite before outside access is set up (its link could never be shown)", async () => {
    const { vault, go, handle } = await setup();
    await go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await handle.db.select().from(t.vaultFolders).get())!;
    await expect(vault.invite({ name: "Mindy", folderId: folder.id }, "you")).rejects.toThrow(
      /Set up outside access first/,
    );
    // Nothing was kept: no person, no invite, no token's hash.
    expect(await handle.db.select().from(t.vaultPeople).all()).toEqual([]);
    expect(await handle.db.select().from(t.vaultInvites).all()).toEqual([]);
  });

  it("a resend cancels the older invite", async () => {
    const { vault, go, handle } = await setup({ inviteBase: "https://vault.example.com" });
    await go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await handle.db.select().from(t.vaultFolders).get())!;
    const first = await vault.invite({ name: "Mindy", folderId: folder.id }, "you");
    await vault.invite({ personId: first.person.id, folderId: folder.id }, "you");
    const view = await vault.view();
    expect(view.invites.map((i) => i.status).sort()).toEqual(["cancelled", "pending"]);
  });

  it("cancelling the only invite of someone who never joined removes them", async () => {
    const { vault, go, handle } = await setup({ inviteBase: "https://vault.example.com" });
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

describe("Shared Vault: accepting an invite", () => {
  const PHOTOS = "https://photos.example.com";
  async function invited(opts: { photosBase?: string; breakKeys?: number } = {}) {
    const x = await setup({ inviteBase: "https://join.example.com", photosBase: PHOTOS, ...opts });
    await x.go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await x.handle.db.select().from(t.vaultFolders).get())!;
    const made = await x.vault.invite({ name: "Mindy", folderId: folder.id }, "you");
    const token = made.link!.split("/join/")[1]!;
    return { ...x, folder, made, token };
  }

  it("makes their Immich account and a limited key once, then the link stops working", async () => {
    const { vault, im, handle, folder, made, token } = await invited();
    expect(await vault.joinInfo(token)).toEqual({
      status: "ready",
      owner: "Alex",
      person: "Mindy",
      folder: "Lake trip",
    });
    const joined = await vault.redeem(token);
    expect(joined).toMatchObject({
      server: PHOTOS,
      name: "Mindy",
      folder: { albumId: folder.albumId, name: "Lake trip" },
    });
    // The key is the person's own, limited to the app's permissions; Hearth signed out again.
    expect(im.appKey(joined.apiKey)).toMatchObject({
      userId: joined.userId,
      permissions: [...VAULT_APP_PERMISSIONS],
      name: "Hearth Camera",
    });
    expect(im.openSessions()).toBe(0);
    expect(im.albumMembers(folder.albumId)).toContain(joined.userId);
    const person = (await handle.db
      .select()
      .from(t.vaultPeople)
      .where(eq(t.vaultPeople.id, made.person.id))
      .get())!;
    expect(person).toMatchObject({ status: "active", userId: joined.userId });
    const users = await (
      await im.fetch(`${BASE}/api/admin/users`, {
        method: "GET",
        headers: { "x-api-key": KEY },
        signal: AbortSignal.timeout(5_000),
      })
    ).json();
    expect(users).toContainEqual(
      expect.objectContaining({
        id: joined.userId,
        email: vaultEmail("Mindy", made.person.id),
        quotaSizeInBytes: 50 * 1024 ** 3,
      }),
    );
    // Once only.
    expect((await vault.joinInfo(token))?.status).toBe("used");
    await expect(vault.redeem(token)).rejects.toThrow(/already used/);
    // Nothing secret in Hearth's records.
    const audit = JSON.stringify(await handle.db.select().from(t.auditLog).all());
    expect(audit).toContain("Mindy joined");
    expect(audit).not.toContain(joined.apiKey);
    expect(audit).not.toContain(token);
  });

  it("refuses expired, cancelled and made-up links", async () => {
    const { vault, clock, made, token } = await invited();
    expect(await vault.joinInfo("x".repeat(43))).toBeUndefined();
    expect(await vault.joinInfo("../../etc")).toBeUndefined();
    await expect(vault.redeem("x".repeat(43))).rejects.toMatchObject({ statusCode: 404 });
    clock.now = new Date(NOW.getTime() + 8 * 86_400_000);
    expect((await vault.joinInfo(token))?.status).toBe("expired");
    await expect(vault.redeem(token)).rejects.toThrow(/expired/);
    clock.now = NOW;
    await vault.cancelInvite(made.invite.id, "you");
    expect((await vault.joinInfo(token))?.status).toBe("cancelled");
    await expect(vault.redeem(token)).rejects.toThrow(/cancelled/);
  });

  it("waits for outside access, and the link still works once it is set up", async () => {
    const { vault, token } = await invited({ photosBase: "" });
    await expect(vault.redeem(token)).rejects.toThrow(/isn't set up yet/);
    expect((await vault.joinInfo(token))?.status).toBe("ready");
  });

  it("after a failure part way, a second try reuses the account instead of making another", async () => {
    const { vault, im, handle, made, token } = await invited({ breakKeys: 1 });
    await expect(vault.redeem(token)).rejects.toThrow();
    const half = (await handle.db
      .select()
      .from(t.vaultPeople)
      .where(eq(t.vaultPeople.id, made.person.id))
      .get())!;
    expect(half.userId).toBeTruthy();
    expect(half.status).toBe("invited");
    expect((await vault.joinInfo(token))?.status).toBe("ready");
    const joined = await vault.redeem(token);
    expect(joined.userId).toBe(half.userId);
    const users = (await (
      await im.fetch(`${BASE}/api/admin/users`, {
        method: "GET",
        headers: { "x-api-key": KEY },
        signal: AbortSignal.timeout(5_000),
      })
    ).json()) as { email: string }[];
    expect(users.filter((u) => u.email === vaultEmail("Mindy", made.person.id))).toHaveLength(1);
  });

  it("someone already in the vault invited to another folder keeps their one account", async () => {
    const { vault, go, im, handle, made, token } = await invited();
    const first = await vault.redeem(token);
    await go({ op: "vault-folder-create", name: "Birthday" });
    const birthday = (await handle.db.select().from(t.vaultFolders).all()).find(
      (f) => f.name === "Birthday",
    )!;
    const again = await vault.invite({ personId: made.person.id, folderId: birthday.id }, "you");
    const second = await vault.redeem(again.link!.split("/join/")[1]!);
    expect(second.userId).toBe(first.userId);
    expect(im.albumMembers(birthday.albumId)).toContain(first.userId);
  });

  it("reads which phone opened the link", () => {
    expect(vaultDeviceOf("Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBe("android");
    expect(vaultDeviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)")).toBe("iphone");
    expect(vaultDeviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("computer");
    expect(vaultDeviceOf(undefined)).toBe("computer");
  });
});

describe("Shared Vault's invite page (its own server, what the tunnel reaches)", () => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile";
  async function page(
    opts: { photosBase?: string } = {},
    extra: { androidApp?: () => Promise<string | undefined> } = {},
  ) {
    const x = await setup({
      inviteBase: "https://join.example.com",
      photosBase: "https://photos.example.com",
      ...opts,
    });
    await x.go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await x.handle.db.select().from(t.vaultFolders).get())!;
    const made = await x.vault.invite({ name: "Mindy", folderId: folder.id }, "you");
    const token = made.link!.split("/join/")[1]!;
    const server = buildJoinServer(x.vault, {
      inviteBase: async () => "https://join.example.com",
      hosts: async () => ["join.example.com"],
      ...extra,
    });
    return { ...x, server, token };
  }

  it("shows the right steps for the phone, and opening it never uses the invite up", async () => {
    const { server, vault, token } = await page();
    const android = await server.inject({
      url: `/join/${token}`,
      headers: { "user-agent": ANDROID },
    });
    expect(android.statusCode).toBe(200);
    expect(android.body).toContain("Alex invited you to Lake trip");
    expect(android.body).toContain('data-device="android"');
    expect(android.body).toContain(
      `intent://join.example.com/join/${token}#Intent;scheme=hearthcamera;package=com.dragonsoath.hearthcamera;end`,
    );
    expect(android.body).toContain("Not your phone? Switch");
    const iphone = await server.inject({ url: `/join/${token}?as=iphone` });
    expect(iphone.body).toContain("Get the photo app");
    expect(iphone.body).not.toContain("intent://");
    const computer = await server.inject({ url: `/join/${token}` });
    expect(computer.body).toContain("Scan this with your phone");
    expect(computer.body).toContain("<svg");
    // A messaging app previewing the link (any number of times) leaves it working.
    expect((await vault.joinInfo(token))?.status).toBe("ready");
  });

  it("tells Hearth Camera who is inviting, before it accepts, without using the invite up", async () => {
    const { server, vault, token } = await page();
    const r = await server.inject({
      url: `/join/${token}`,
      headers: { accept: "application/json" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      status: "ready",
      owner: "Alex",
      person: "Mindy",
      folder: "Lake trip",
    });
    expect(r.headers["cache-control"]).toBe("no-store");
    expect((await vault.joinInfo(token))?.status).toBe("ready");
    const none = await server.inject({
      url: `/join/${"z".repeat(43)}`,
      headers: { accept: "application/json" },
    });
    expect(none.statusCode).toBe(404);
    expect(none.json().message).toMatch(/doesn't work/);
  });

  it("Download also copies the invite, so the app finds it after installing", async () => {
    // 12-21: after installing, the app opened on "paste your invite" with nothing to paste.
    const app =
      "https://github.com/DragonsOath/hearth/releases/download/v0.118.0/hearth-camera.apk";
    const { server, token, vault } = await page({}, { androidApp: async () => app });
    const r = await server.inject({ url: `/join/${token}?as=android` });
    expect(r.body).toContain(`href="${app}"`);
    const nonce = /<script nonce="([^"]+)">/.exec(r.body)![1]!;
    expect(String(r.headers["content-security-policy"])).toContain(`script-src 'nonce-${nonce}'`);
    expect(r.body.match(/<script/g)).toHaveLength(1);
    expect(r.body).toContain(`writeText(t)`);
    expect(r.body).toContain(`"https://join.example.com/join/${token}"`);
    expect(r.body).toContain("Your invite is copied. Open the app after it installs");
    expect(r.body).toContain('id="join-step-open"');
    // Opening the page still never uses the invite up.
    expect((await vault.joinInfo(token))?.status).toBe("ready");
    // Other phones' pages still run no script at all.
    const iphone = await server.inject({ url: `/join/${token}?as=iphone` });
    expect(iphone.body).not.toMatch(/<script/i);
    expect(String(iphone.headers["content-security-policy"])).not.toMatch(/script-src/);
  });

  it("keeps the token private and runs no scripts", async () => {
    const { server, token } = await page();
    const r = await server.inject({ url: `/join/${token}` });
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-robots-tag"]).toMatch(/noindex/);
    const csp = String(r.headers["content-security-policy"]);
    expect(csp).toMatch(/default-src 'none'/);
    expect(csp).not.toMatch(/script-src/);
    expect(r.body).not.toMatch(/<script/i);
  });

  it("has nothing but the invite: Hearth's own pages and API are not here", async () => {
    const { server } = await page();
    for (const url of ["/", "/api/health", "/api/auth/status", "/api/shared-vault", "/join"]) {
      const r = await server.inject({ url });
      expect(r.statusCode, url).toBe(404);
    }
    expect((await server.inject({ url: `/join/${"x".repeat(43)}` })).statusCode).toBe(404);
  });

  it("answers only at the invite address the owner set up (DNS rebinding)", async () => {
    const { server, vault, token } = await page();
    // Someone else's domain that resolves to this machine: refused before anything is read.
    for (const host of ["evil.example.net", "join.example.com.evil.example.net"]) {
      const r = await server.inject({ url: `/join/${token}`, headers: { host } });
      expect(r.statusCode, host).toBe(403);
      expect(r.body).not.toContain("Lake trip");
      const post = await server.inject({
        method: "POST",
        url: `/join/${token}/accept`,
        headers: { host },
      });
      expect(post.statusCode, host).toBe(403);
    }
    expect((await vault.joinInfo(token))?.status).toBe("ready");
    // The tunnel's name (the owner's own setting) and this machine's own addresses answer.
    for (const host of ["join.example.com", "JOIN.example.com:443", "127.0.0.1:7461"]) {
      const r = await server.inject({ url: `/join/${token}`, headers: { host } });
      expect(r.statusCode, host).toBe(200);
    }
  });

  it("believes Cloudflare's address only through the tunnel, so a faked one can't dodge the limit", async () => {
    const { server } = await page();
    const tries = (host: string, n: number, fake: boolean) =>
      Promise.all(
        Array.from({ length: n }, (_, i) =>
          server.inject({
            method: "POST",
            url: `/join/${"y".repeat(43)}/accept`,
            headers: { host, ...(fake ? { "cf-connecting-ip": `198.51.100.${i}` } : {}) },
          }),
        ),
      );
    // Another program on this machine, writing a new cf-connecting-ip each time: still one caller.
    const local = await tries("127.0.0.1:7461", 12, true);
    expect(local.filter((r) => r.statusCode === 429).length).toBe(2);
    // Through the tunnel, each person is counted on their own.
    const tunnel = await tries("join.example.com", 12, true);
    expect(tunnel.every((r) => r.statusCode !== 429)).toBe(true);
  });

  it("the app accepts the invite once", async () => {
    const { server, token } = await page();
    const r = await server.inject({ method: "POST", url: `/join/${token}/accept` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ server: "https://photos.example.com", name: "Mindy" });
    const again = await server.inject({ method: "POST", url: `/join/${token}/accept` });
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toMatch(/already used/);
    const page2 = await server.inject({ url: `/join/${token}` });
    expect(page2.body).toContain("already used");
  });

  it("never shows Hearth's or Immich's own errors to the person joining", async () => {
    const { server, token, im } = await page();
    // Immich no longer has the folder's album: an internal problem, said plainly and generally.
    im.reset();
    const r = await server.inject({ method: "POST", url: `/join/${token}/accept` });
    expect(r.statusCode).toBe(502);
    expect(r.json()).toEqual({ message: "Joining didn't work just now. Try again in a minute." });
  });

  it("a database or setup problem on the invite page is logged, never shown", async () => {
    const { vault, token } = await page();
    const logged: string[] = [];
    // The vault failing underneath (its database, say), with words that must stay at home.
    const broken = Object.create(vault) as typeof vault;
    broken.joinInfo = async () => {
      throw new Error("SQLITE_BUSY: database is locked at /data/hearth.db");
    };
    const server = buildJoinServer(broken, {
      inviteBase: async () => "https://join.example.com",
      hosts: async () => ["join.example.com"],
      warn: (_e, what) => logged.push(what),
    });
    const r = await server.inject({
      url: `/join/${token}`,
      headers: { host: "join.example.com" },
    });
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toMatch(/SQLITE|hearth\.db/);
    expect(r.json()).toEqual({ message: "Something went wrong. Try again in a minute." });
    expect(logged).toEqual(["Shared Vault invite page failed"]);
  });

  it("slows down anyone trying link after link", async () => {
    const { server } = await page();
    let last = 0;
    for (let i = 0; i < 12; i++)
      last = (
        await server.inject({
          method: "POST",
          url: `/join/${"y".repeat(43)}/accept`,
          headers: { host: "join.example.com", "cf-connecting-ip": "203.0.113.9" },
        })
      ).statusCode;
    expect(last).toBe(429);
    // Someone else is not held up by it.
    const other = await server.inject({
      method: "POST",
      url: `/join/${"y".repeat(43)}/accept`,
      headers: { host: "join.example.com", "cf-connecting-ip": "203.0.113.10" },
    });
    expect(other.statusCode).toBe(404);
  });
});

describe("Hearth Camera's folders (the + in the camera, and Who can see this)", () => {
  async function joined() {
    const x = await setup({
      inviteBase: "https://join.example.com",
      photosBase: "https://photos.example.com",
    });
    await x.go({ op: "vault-folder-create", name: "Lake trip", body: FAKE_SAM });
    const lake = (await x.handle.db.select().from(t.vaultFolders).get())!;
    // Sam is someone Hearth invited earlier, so the app may show their name.
    await x.handle.db
      .insert(t.vaultPeople)
      .values({
        id: "p-sam",
        name: "Sam",
        status: "active",
        userId: FAKE_SAM,
        quotaGb: 50,
        createdAt: NOW.toISOString(),
      })
      .run();
    const made = await x.vault.invite({ name: "Mindy", folderId: lake.id }, "you");
    const server = buildJoinServer(x.vault, {
      inviteBase: async () => "https://join.example.com",
      hosts: async () => ["join.example.com"],
    });
    const accept = await server.inject({
      method: "POST",
      url: `/join/${made.link!.split("/join/")[1]!}/accept`,
    });
    const me = accept.json() as { appKey: string; userId: string };
    const as = (key: string) => ({ authorization: `Bearer ${key}` });
    return { ...x, lake, server, me, auth: as(me.appKey), as };
  }

  it("answers only to the app key it gave when the invite was accepted, and keeps only its hash", async () => {
    const { server, handle, me, auth, as } = await joined();
    expect(me.appKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const kept = await handle.db.select().from(t.vaultAppKeys).all();
    expect(kept).toEqual([expect.objectContaining({ keyHash: hashToken(me.appKey) })]);
    expect(JSON.stringify(kept)).not.toContain(me.appKey);

    expect((await server.inject({ url: "/vault/folders" })).statusCode).toBe(401);
    expect(
      (await server.inject({ url: "/vault/folders", headers: as("z".repeat(43)) })).statusCode,
    ).toBe(401);
    const r = await server.inject({ url: "/vault/folders", headers: auth });
    expect(r.statusCode).toBe(200);
    expect(r.json().folders).toEqual([
      expect.objectContaining({ name: "Lake trip", mine: false, done: false }),
    ]);
  });

  it("+ makes a folder with the same people as the one they were in, once per name", async () => {
    const { server, im, handle, vault, lake, me, auth } = await joined();
    const r = await server.inject({
      method: "POST",
      url: "/vault/folders",
      headers: auth,
      payload: { name: "  Beach   day ", from: lake.albumId },
    });
    expect(r.statusCode).toBe(200);
    const beach = r.json();
    expect(beach).toMatchObject({ name: "Beach day", mine: true, done: false, isDefault: false });
    expect(beach.color).not.toBe("plain");
    expect(im.albumMembers(beach.albumId).sort()).toEqual([FAKE_SAM, me.userId].sort());
    const row = (await handle.db.select().from(t.vaultFolders).all()).find(
      (f) => f.albumId === beach.albumId,
    )!;
    expect(row.createdBy).toBe(me.userId);
    const card = (await vault.view()).folders.find((f) => f.albumId === beach.albumId)!;
    expect(card.madeBy).toBe("Mindy");
    expect(
      (await vault.view()).folders.find((f) => f.albumId === lake.albumId)!.madeBy,
    ).toBeUndefined();
    const audit = await handle.db.select().from(t.auditLog).all();
    expect(audit.map((a) => a.action)).toContain(
      'Shared Vault: Mindy made the folder "Beach day" from Hearth Camera, shared with 2 people',
    );

    // Tapping + again with the same name gives the same folder, not a second one.
    const again = await server.inject({
      method: "POST",
      url: "/vault/folders",
      headers: auth,
      payload: { name: "beach DAY", from: lake.albumId },
    });
    expect(again.json().albumId).toBe(beach.albumId);
    expect((await handle.db.select().from(t.vaultFolders).all()).length).toBe(2);
  });

  it("refuses a name someone else's folder has, a folder they're not in, and too many in a day", async () => {
    const { server, go, handle, vault, lake, auth, me } = await joined();
    await go({ op: "vault-folder-create", name: "Private" });
    const priv = (await handle.db.select().from(t.vaultFolders).all()).find(
      (f) => f.name === "Private",
    )!;
    const taken = await server.inject({
      method: "POST",
      url: "/vault/folders",
      headers: auth,
      payload: { name: "private", from: lake.albumId },
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().message).toMatch(/already a folder called "private"/);
    const notIn = await server.inject({
      method: "POST",
      url: "/vault/folders",
      headers: auth,
      payload: { name: "Sneaky", from: priv.albumId },
    });
    expect(notIn.statusCode).toBe(403);
    const blank = await server.inject({
      method: "POST",
      url: "/vault/folders",
      headers: auth,
      payload: { name: "   ", from: lake.albumId },
    });
    expect(blank.statusCode).toBe(400);

    const person = (await vault.appPerson(me.appKey))!;
    for (let i = 0; i < 10; i++) await vault.appMakeFolder(person, `Day ${i}`, lake.albumId);
    await expect(vault.appMakeFolder(person, "Day 11", lake.albumId)).rejects.toThrow(
      /10 new folders today/,
    );
  });

  it("Who can see this: the maker chooses from people they already share with, and stays in", async () => {
    const { server, im, lake, me, auth } = await joined();
    const beach = (
      await server.inject({
        method: "POST",
        url: "/vault/folders",
        headers: auth,
        payload: { name: "Beach day", from: lake.albumId },
      })
    ).json();
    const url = `/vault/folders/${beach.albumId}/people`;
    expect((await server.inject({ url, headers: auth })).json()).toEqual({
      members: [{ userId: FAKE_SAM, name: "Sam" }],
      others: [],
      fixed: [],
    });

    const just = await server.inject({
      method: "PUT",
      url,
      headers: auth,
      payload: { userIds: [] },
    });
    expect(just.json()).toEqual({
      members: [],
      others: [{ userId: FAKE_SAM, name: "Sam" }],
      fixed: [],
    });
    expect(im.albumMembers(beach.albumId)).toEqual([me.userId]);

    // Jordan has never shared a folder with Mindy: not someone she can add.
    const stranger = await server.inject({
      method: "PUT",
      url,
      headers: auth,
      payload: { userIds: [FAKE_JORDAN] },
    });
    expect(stranger.statusCode).toBe(400);

    const back = await server.inject({
      method: "PUT",
      url,
      headers: auth,
      payload: { userIds: [FAKE_SAM] },
    });
    expect(back.json().members).toEqual([{ userId: FAKE_SAM, name: "Sam" }]);

    // The owner's folder is not hers to change.
    const notHers = await server.inject({
      method: "PUT",
      url: `/vault/folders/${lake.albumId}/people`,
      headers: auth,
      payload: { userIds: [] },
    });
    expect(notHers.statusCode).toBe(403);
    expect(im.albumMembers(lake.albumId)).toContain(FAKE_SAM);
  });

  it("Who can see this never takes out someone the owner added in Immich", async () => {
    const { server, im, lake, me, auth } = await joined();
    // The owner added Jordan to the folder in Immich itself; Jordan isn't in Shared Vault.
    await im.fetch(`${BASE}/api/albums/${lake.albumId}/users`, {
      method: "PUT",
      headers: { "x-api-key": KEY, "content-type": "application/json" },
      body: JSON.stringify({ albumUsers: [{ userId: FAKE_JORDAN, role: "editor" }] }),
      signal: AbortSignal.timeout(5_000),
    });
    const beach = (
      await server.inject({
        method: "POST",
        url: "/vault/folders",
        headers: auth,
        payload: { name: "Beach day", from: lake.albumId },
      })
    ).json();
    const url = `/vault/folders/${beach.albumId}/people`;
    const shown = (await server.inject({ url, headers: auth })).json();
    expect(shown.fixed).toEqual([{ userId: FAKE_JORDAN, name: "Jordan" }]);
    expect(shown.others.map((p: { userId: string }) => p.userId)).not.toContain(FAKE_JORDAN);

    const none = await server.inject({
      method: "PUT",
      url,
      headers: auth,
      payload: { userIds: [] },
    });
    expect(none.statusCode).toBe(200);
    expect(im.albumMembers(beach.albumId).sort()).toEqual([FAKE_JORDAN, me.userId].sort());
    // Keeping them is fine too (the app may send back everyone it showed as ticked).
    const keep = await server.inject({
      method: "PUT",
      url,
      headers: auth,
      payload: { userIds: [FAKE_JORDAN, FAKE_SAM] },
    });
    expect(keep.statusCode).toBe(200);
    expect(im.albumMembers(beach.albumId)).toContain(FAKE_JORDAN);
  });

  it("a person the owner removes loses their app key too", async () => {
    const { server, go, me, auth } = await joined();
    expect((await go({ op: "vault-person-remove", userId: me.userId })).outcome).toMatchObject({
      ok: true,
    });
    const r = await server.inject({ url: "/vault/folders", headers: auth });
    expect(r.statusCode).toBe(401);
    expect(r.json().message).toBe("This phone isn't in the vault any more.");
  });
});

describe("Shared Vault on an iPhone (the Immich app, and Hearth moving photos into the folder)", () => {
  const PHONE_ALBUM = "44444444-0000-4000-8000-000000000001";
  async function iphone(opts: { phoneAlbum?: boolean } = {}) {
    const secrets = memorySecrets();
    // What the Immich iPhone app made on the server with Sync albums: their own Hearth Shared
    // album, with what they put in it on the phone. Only calls with Hearth's key for them land here.
    const phone = { userId: "", ids: FAKE_PHOTOS.slice(80, 83).map((a) => a.id) };
    const ref: { im?: ReturnType<typeof fakeImmich> } = {};
    const wrap =
      (next: ReturnType<typeof fakeImmich>["fetch"]): ReturnType<typeof fakeImmich>["fetch"] =>
      async (url, init) => {
        const key = ((init.headers ?? {}) as Record<string, string>)["x-api-key"] ?? "";
        const mine = ref.im?.appKey(key);
        if (mine && mine.permissions.join() === VAULT_IPHONE_PERMISSIONS.join()) {
          phone.userId = mine.userId;
          const p = new URL(url).pathname;
          if (p === "/api/albums" && (init.method ?? "GET") === "GET")
            return new Response(
              JSON.stringify(
                opts.phoneAlbum === false
                  ? []
                  : [{ id: PHONE_ALBUM, albumName: "Hearth Shared", ownerId: mine.userId }],
              ),
              { status: 200, headers: { "content-type": "application/json" } },
            ) as unknown as Awaited<ReturnType<typeof next>>;
          if (p === "/api/search/metadata") {
            const q = JSON.parse(String(init.body)) as { albumIds?: string[] };
            const items = q.albumIds?.includes(PHONE_ALBUM)
              ? phone.ids.map((id) => ({ id, ownerId: mine.userId, isTrashed: false }))
              : [];
            return new Response(JSON.stringify({ assets: { items, nextPage: null } }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }) as unknown as Awaited<ReturnType<typeof next>>;
          }
        }
        return next(url, init);
      };
    const x = await setup({
      inviteBase: "https://join.example.com",
      photosBase: "https://photos.example.com",
      secrets: secrets.store,
      wrap,
    });
    ref.im = x.im;
    await x.go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await x.handle.db.select().from(t.vaultFolders).get())!;
    const made = await x.vault.invite({ name: "Mindy", folderId: folder.id }, "you");
    const token = made.link!.split("/join/")[1]!;
    const server = buildJoinServer(x.vault, {
      inviteBase: async () => "https://join.example.com",
      hosts: async () => ["join.example.com"],
    });
    return { ...x, secrets, phone, folder, token, server };
  }
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)";

  it("after a passing problem, the page's Show my sign-in button can try again", async () => {
    const { server, token, vault } = await iphone();
    // Immich away for a moment: the invite page comes back with the problem said plainly.
    const flaky = Object.create(vault) as typeof vault;
    flaky.redeemIphone = async () => {
      throw new Error("Immich answered 503");
    };
    const once = buildJoinServer(flaky, {
      inviteBase: async () => "https://join.example.com",
      hosts: async () => ["join.example.com"],
    });
    const failed = await once.inject({
      method: "POST",
      url: `/join/${token}/iphone`,
      headers: { host: "join.example.com", "user-agent": IPHONE },
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.body).toContain('data-testid="iphone-problem"');
    expect(failed.body).toContain(`action="/join/${token}/iphone"`);
    // Its form may post back here (the sign-in page itself posts nowhere and runs its buttons).
    const csp = String(failed.headers["content-security-policy"]);
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toContain("script-src");
    const ok = await server.inject({
      method: "POST",
      url: `/join/${token}/iphone`,
      headers: { host: "join.example.com", "user-agent": IPHONE },
    });
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers["content-security-policy"])).toContain("form-action 'none'");
  });

  it("the page shows an iPhone the album, the photo app, and a sign-in button that uses nothing up", async () => {
    const { server, token, vault } = await iphone();
    const r = await server.inject({ url: `/join/${token}`, headers: { "user-agent": IPHONE } });
    expect(r.body).toContain('data-testid="join-make-album"');
    expect(r.body).toContain('data-testid="join-get-immich"');
    expect(r.body).toContain(`action="/join/${token}/iphone"`);
    expect(r.headers["content-security-policy"]).toContain("form-action 'self'");
    expect(r.body).toContain("Delete something in the photo app");
    expect(r.body).not.toContain("Take something out of the folder");
    expect((await vault.joinInfo(token))!.status).toBe("ready");
  });

  it("Show my sign-in accepts once: their Immich sign-in shown, Hearth's own limited key kept", async () => {
    const { server, token, im, handle, secrets, vault, folder } = await iphone();
    const r = await server.inject({
      method: "POST",
      url: `/join/${token}/iphone`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "",
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('data-testid="iphone-signin"');
    expect(r.body).toContain("https://photos.example.com");
    expect(r.body).toMatch(/mindy-[0-9a-f]{8}@hearth\.invalid/);
    expect(r.body).toContain("Sync albums");
    // Round two (B1): four steps with a progress bar, and the folder opens straight in Immich
    // (its app handles immich://album?id=...; it has no sign-in link, so Copy is the fast way in).
    expect(r.body).toContain('data-testid="iphone-progress"');
    for (const n of [1, 2, 3, 4]) expect(r.body).toContain(`data-testid="iphone-done-${n}"`);
    expect(r.body).toContain(`href="immich://album?id=${folder.albumId}"`);
    expect(r.body).toMatch(/already in your Immich, under <b>Albums<\/b>/);
    // B2: their account is in the folder's album the moment they join, so Immich shows it.
    const album = (await (
      await im.fetch(`${BASE}/api/albums/${folder.albumId}`, {
        headers: { "x-api-key": KEY },
        signal: AbortSignal.timeout(5_000),
      })
    ).json()) as { albumUsers: { user: { email?: string; name?: string } }[] };
    expect(album.albumUsers.some((u) => /mindy/i.test(`${u.user.email} ${u.user.name}`))).toBe(
      true,
    );
    const csp = String(r.headers["content-security-policy"]);
    expect(csp).toMatch(/script-src 'nonce-[^']+'/);
    expect(r.headers["cache-control"]).toBe("no-store");

    // The key Hearth keeps can only read albums and add to them; it lives in the secret store.
    expect(secrets.kept.size).toBe(1);
    const [secretId, kept] = [...secrets.kept][0]!;
    expect(kept.name).toBe("Shared Vault: Mindy's iPhone sharing");
    expect(im.appKey(kept.value)?.permissions).toEqual([...VAULT_IPHONE_PERMISSIONS]);
    const row = (await handle.db.select().from(t.vaultIphones).get())!;
    expect(row).toMatchObject({ secretId, albumId: folder.albumId });
    expect(JSON.stringify(await handle.db.select().from(t.vaultIphones).all())).not.toContain(
      kept.value,
    );
    // No app key: that is Android's.
    expect(await handle.db.select().from(t.vaultAppKeys).all()).toEqual([]);

    const again = await server.inject({
      method: "POST",
      url: `/join/${token}/iphone`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "",
    });
    expect(again.statusCode).toBe(409);
    expect(again.body).toContain("already used");
    expect(again.body).not.toContain("hearth.invalid");
    expect((await vault.joinInfo(token))!.status).toBe("used");
  });

  it("moves what their phone's Hearth Shared album sends into the folder, once each", async () => {
    const { vault, token, im, folder, phone, handle } = await iphone();
    await vault.redeemIphone(token);
    expect(await vault.syncIphones()).toEqual({ sent: 3 });
    expect(im.albumIds(folder.albumId)).toEqual(expect.arrayContaining(phone.ids));
    expect(await vault.syncIphones()).toEqual({ sent: 0 });

    // A new photo on the phone, and one the owner removed to free up space: only the new one goes.
    phone.ids.push(FAKE_PHOTOS[83]!.id, FAKE_PHOTOS[84]!.id);
    await handle.db
      .insert(t.vaultRemoved)
      .values({ assetId: FAKE_PHOTOS[84]!.id, ownerId: phone.userId, removedAt: NOW.toISOString() })
      .run();
    expect(await vault.syncIphones()).toEqual({ sent: 1 });
    expect(im.albumIds(folder.albumId)).not.toContain(FAKE_PHOTOS[84]!.id);
    expect((await handle.db.select().from(t.vaultIphones).get())!.problem).toBeNull();
  });

  it("says plainly when Sync albums isn't on, and shares nothing else of theirs", async () => {
    const { vault, token, handle } = await iphone({ phoneAlbum: false });
    await vault.redeemIphone(token);
    expect(await vault.syncIphones()).toEqual({ sent: 0 });
    expect((await handle.db.select().from(t.vaultIphones).get())!.problem).toMatch(
      /no Hearth Shared album of theirs \(Sync albums may be off\)/,
    );
    const mindy = (await vault.view()).people.find((p) => p.name === "Mindy")!;
    expect(mindy.iphone?.problem).toMatch(/Sync albums may be off/);
  });

  it("a person the owner removes loses Hearth's key for their iPhone", async () => {
    const { vault, token, go, secrets, handle } = await iphone();
    const joined = await vault.redeemIphone(token);
    const userId = (await handle.db.select().from(t.vaultIphones).get())!.userId;
    expect(joined.name).toBe("Mindy");
    await go({ op: "vault-person-remove", userId });
    await vault.syncIphones();
    expect(secrets.kept.size).toBe(0);
    expect(await handle.db.select().from(t.vaultIphones).all()).toEqual([]);
  });
});

describe("Shared Vault: a lost phone, a removed person, and quick double taps", () => {
  async function joinedTwice() {
    const x = await setup({
      inviteBase: "https://join.example.com",
      photosBase: "https://photos.example.com",
    });
    await x.go({ op: "vault-folder-create", name: "Lake trip" });
    const folder = (await x.handle.db.select().from(t.vaultFolders).get())!;
    const first = await x.vault.invite({ name: "Mindy", folderId: folder.id }, "you");
    const old = await x.vault.redeem(first.link!.split("/join/")[1]!);
    const again = await x.vault.invite({ personId: first.person.id, folderId: folder.id }, "you");
    const fresh = await x.vault.redeem(again.link!.split("/join/")[1]!);
    return { ...x, folder, old, fresh };
  }

  it("joining again (a new phone) cancels the old phone's keys, in Immich and in Hearth", async () => {
    const { im, vault, old, fresh } = await joinedTwice();
    expect(im.appKey(old.apiKey)).toBeUndefined();
    expect(im.appKey(fresh.apiKey)).toBeDefined();
    expect(await vault.appPerson(old.appKey)).toBeUndefined();
    expect(await vault.appPerson(fresh.appKey)).toMatchObject({ name: "Mindy" });
  });

  it("removing a person cancels every key Hearth made for them before the account goes", async () => {
    const { im, go, fresh } = await joinedTwice();
    expect((await go({ op: "vault-person-remove", userId: fresh.userId })).outcome).toMatchObject({
      ok: true,
    });
    expect(im.appKey(fresh.apiKey)).toBeUndefined();
    expect(im.openSessions()).toBe(0);
  });

  it("two quick taps on + make one folder, and a name loses hidden characters", async () => {
    const { vault, folder, fresh, handle } = await joinedTwice();
    const me = (await vault.appPerson(fresh.appKey))!;
    const both = await Promise.allSettled([
      vault.appMakeFolder(me, "Beach‮day\u0007", folder.albumId),
      vault.appMakeFolder(me, "Beach day", folder.albumId),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const made = both.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{
      name: string;
    }>;
    expect(made.value.name).toBe("Beach day");
    expect((await handle.db.select().from(t.vaultFolders).all()).length).toBe(2);
  });
});

describe("Shared Vault copies on a drive (Studio and Show on TV)", () => {
  async function copied() {
    const drive = await mkdtemp(path.join(tmpdir(), "hearth-vault-copy-"));
    const x = await setup({
      extra: {
        files: { absolute: async (_root, rel) => path.join(drive, ...(rel ?? "").split("/")) },
        download: async (_base, _key, id, to) => writeFile(to, `original of ${id}`, { flag: "wx" }),
        mediaServers: async () => [
          {
            id: "jf",
            name: "Jellyfin",
            app: "jellyfin",
            mounts: [{ source: drive, destination: "/media/drive" }],
          },
          { id: "plex", name: "Plex", app: "plex", mounts: [] },
        ],
      },
    });
    const albumId = x.im.seedVault(NOW);
    await x.handle.db
      .insert(t.vaultFolders)
      .values({
        id: crypto.randomUUID(),
        serviceId: "im",
        albumId,
        name: "Lake: trip?",
        createdAt: NOW.toISOString(),
      })
      .run();
    const f = (await x.vault.view()).folders[0]!;
    return { ...x, drive, f };
  }

  it("copies a folder with readable names, keeps it in step, and removes only what it wrote", async () => {
    const { vault, f, drive, im } = await copied();
    const started = await vault.startCopy(f.id, "vol-1", "you");
    expect(started.path).toBe("Shared Vault/Lake trip");
    const dir = path.join(drive, "Shared Vault", "Lake trip");
    await vault.syncCopies();
    const files = await readdir(dir);
    expect(files).toHaveLength(f.photos + f.videos);
    expect(files.every((n) => / · /.test(n) && !n.endsWith(".part"))).toBe(true);
    expect((await vault.view()).folders[0]!.copy).toMatchObject({
      files: files.length,
      hostPath: dir,
    });

    // Something of the owner's own in that folder is never touched; a photo that left goes.
    await writeFile(path.join(dir, "my notes.txt"), "mine");
    const gone = (await vault.items(f.id, {})).items[0]!;
    im.reset();
    const again = await vault.syncCopies();
    expect(again.removed).toBe(files.length);
    expect(await readdir(dir)).toEqual(["my notes.txt"]);
    expect(gone.id).toBeTruthy();
  });

  it("stopping keeps the files, and Show on TV says where each server sees them", async () => {
    const { vault, f, drive } = await copied();
    await vault.startCopy(f.id, "vol-1", "you");
    await vault.syncCopies();
    const tv = await vault.tvTargets(f.id);
    expect(tv.servers).toEqual([
      {
        serviceId: "jf",
        name: "Jellyfin",
        app: "jellyfin",
        path: "/media/drive/Shared Vault/Lake trip",
      },
      { serviceId: "plex", name: "Plex", app: "plex" },
    ]);
    const dir = path.join(drive, "Shared Vault", "Lake trip");
    const before = (await readdir(dir)).length;
    await vault.stopCopy(f.id, "you");
    expect((await readdir(dir)).length).toBe(before);
    expect((await vault.view()).folders[0]!.copy).toBeUndefined();
  });

  it("never replaces a file already there: after a stop and restart, or one edited in Studio", async () => {
    const { vault, f, drive } = await copied();
    await vault.startCopy(f.id, "vol-1", "you");
    await vault.syncCopies();
    const dir = path.join(drive, "Shared Vault", "Lake trip");
    const first = (await readdir(dir)).sort();
    // The owner edits one in Studio, then stops the copy and starts it again.
    await writeFile(path.join(dir, first[0]!), "edited in Studio");
    await vault.stopCopy(f.id, "you");
    await vault.startCopy(f.id, "vol-1", "you");
    await vault.syncCopies();
    expect(await readFile(path.join(dir, first[0]!), "utf8")).toBe("edited in Studio");
    const after = await readdir(dir);
    expect(after.filter((n) => first.includes(n))).toHaveLength(first.length);
    expect(after.some((n) => n.endsWith(".part"))).toBe(false);
  });

  it("names files safely and once each, and maps paths into a container", () => {
    const taken = new Set(["a · b.jpg"]);
    expect(copyFileName("a · b.jpg", taken)).toBe("a · b (2).jpg");
    expect(copyFileName('x/y:z*?"<>|.png', new Set())).toBe("x y z .png".replace("  ", " "));
    expect(copyFileName("...", new Set())).toBe("Photo");
    expect(copyFileName(String.raw`a\b.jpg`, new Set())).toBe("a b.jpg");
    expect(
      containerPathOf("/mnt/f/Shared Vault/Lake", [{ source: "/mnt/f", destination: "/media" }]),
    ).toBe("/media/Shared Vault/Lake");
    expect(
      containerPathOf("/mnt/f2/x", [{ source: "/mnt/f", destination: "/media" }]),
    ).toBeUndefined();
    expect(
      containerPathOf(String.raw`E:\Photos\Lake`, [
        { source: "E:/Photos", destination: "/photos" },
      ]),
    ).toBe("/photos/Lake");
  });
});

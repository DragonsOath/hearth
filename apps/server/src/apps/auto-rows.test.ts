import path from "node:path";
import { describe, expect, it } from "vitest";
import { libraryOrder, lineupByLibrary, type AutoRowTitle } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import type { CredentialBroker } from "../credentials/broker";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import { AutoRows, schemeVersion } from "./auto-rows";
import { fakePlex } from "./fake-plex";
import { HomeRows, type ManagedRow } from "./home-rows";

// Ember Automated Rows (owner spec 12-28): editing never touches Plex; only the approved plan
// puts the lineup on Plex; the morning refresh changes only Hearth's own rows, on their
// schedules, records what it replaced, and leaves Plex as it was when it fails.

const DAY = 86_400_000;

function library(n = 600): AutoRowTitle[] {
  const genres = [
    ["Comedy"],
    ["Action", "Comedy"],
    ["Drama", "Romance"],
    ["Horror"],
    ["Science Fiction", "Thriller"],
    ["Animation", "Family", "Adventure"],
    ["Crime", "Thriller"],
    ["Fantasy", "Adventure"],
    ["Mystery"],
  ];
  return Array.from({ length: n }, (_, i) => ({
    id: String(1000 + i),
    title: `Title ${i}`,
    libraryId: i % 5 === 0 ? "2" : "1",
    kind: (i % 5 === 0 ? "show" : "movie") as "show" | "movie",
    year: 1970 + (i % 56),
    genres: genres[i % genres.length]!,
    rating: 5 + (i % 50) / 10,
    minutes: 75 + (i % 90),
    watched: i % 3 === 0,
    lastViewedAt: new Date(Date.UTC(2024, 0, 1) - (i % 400) * DAY).toISOString(),
    addedAt: new Date(Date.UTC(2026, 11, 1) - (i % 300) * DAY).toISOString(),
    contentRating: i % 2 ? "PG" : "R",
  }));
}

async function setup(opts: { failPublish?: boolean } = {}) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  let clock = new Date("2026-12-28T18:00:00Z");
  const published: { want: ManagedRow[]; drop: { libraryId: string; collectionKey: string }[] }[] =
    [];
  const proposed: { title: string; params: Record<string, string> }[] = [];
  let sheets = 0;
  let pool = library();
  let failPublish = opts.failPublish ?? false;
  let next = 5000;
  const auto = new AutoRows(handle, {
    pool: async () => pool,
    publish: async (_id, want, drop) => {
      published.push({ want, drop });
      if (failPublish) throw new Error("Plex did not answer");
      const placed: Record<string, { libraryId: string; collectionKey: string; hubId: string }> =
        {};
      for (const w of want) {
        const key = w.collectionKey ?? String(next++);
        placed[w.key] = {
          libraryId: w.libraryId,
          collectionKey: key,
          hubId: `custom.collection.${w.libraryId}.${key}`,
        };
      }
      return { placed, problems: [] };
    },
    name: async () => "Living Room Plex",
    sheet: async () => ({ id: `sheet-${++sheets}` }),
    sheetExists: async () => true,
    propose: async (title, _s, params) => {
      proposed.push({ title, params });
      return `job-${proposed.length}`;
    },
    now: () => clock,
    timeZone: "America/Los_Angeles",
  });
  return {
    handle,
    auto,
    published,
    proposed,
    setPool: (p: AutoRowTitle[]) => (pool = p),
    setFail: (v: boolean) => (failPublish = v),
    advance: (ms: number) => (clock = new Date(clock.getTime() + ms)),
    now: () => clock,
  };
}

/** Turned on, a starting lineup, approved and live. */
async function live(s: Awaited<ReturnType<typeof setup>>) {
  await s.auto.enable("plex");
  await s.auto.surprise("plex");
  const { jobId } = await s.auto.approve("plex");
  expect(jobId).toBe("job-1");
  const out = await s.auto.runApproved("plex", s.proposed[0]!.params.version!);
  expect(out.ok).toBe(true);
  return (await s.auto.view("plex")).approved!;
}

describe("Ember Automated Rows: setup changes nothing on Plex", () => {
  it("off until turned on; turning on opens the Forge sheet once and changes nothing", async () => {
    const s = await setup();
    expect((await s.auto.view("plex")).state).toBe("off");
    const a = await s.auto.enable("plex");
    expect(a.view.state).toBe("setup");
    expect(a.workspaceId).toBe("sheet-1");
    // Reopening resumes the same sheet and draft.
    const b = await s.auto.enable("plex");
    expect(b.workspaceId).toBe("sheet-1");
    expect(s.published).toHaveLength(0);
    expect(s.proposed).toHaveLength(0);
  });

  it("a whole lineup is made, replaced, refreshed, moved and undone without typing, all as a draft", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    let v = await s.auto.surprise("plex");
    expect(v.draft!.rows.length).toBe(7);
    for (const r of v.draft!.rows)
      expect(Object.values(r.titles ?? {}).flat().length).toBeGreaterThan(0);
    for (const r of v.draft!.rows) expect(v.counts![r.id]).toBeGreaterThanOrEqual(5);

    const target = v.draft!.rows[3]!;
    const others = v.draft!.rows.filter((r) => r.id !== target.id).map((r) => [r.name, r.titles]);
    v = await s.auto.replace("plex", target.id);
    const replaced = v.draft!.rows.find((r) => r.id === target.id)!;
    expect(replaced.id).toBe(target.id);
    expect(replaced.name).not.toBe(target.name);
    expect(v.draft!.rows.filter((r) => r.id !== target.id).map((r) => [r.name, r.titles])).toEqual(
      others,
    );

    v = await s.auto.refresh("plex", target.id);
    const byId = () => v.draft!.rows.find((r) => r.id === target.id)!;
    expect(byId().name).toBe(replaced.name);
    expect(byId().titles).not.toEqual(replaced.titles);

    // A move is within one library (Plex keeps each library's rows together).
    const ids = v.draft!.rows.map((r) => r.id);
    const movies = libraryOrder(v.draft!, "1");
    const tv = libraryOrder(v.draft!, "2");
    v = await s.auto.reorder("plex", [movies.at(-1)!, movies[0]!], "1");
    expect(libraryOrder(v.draft!, "1").slice(0, 2)).toEqual([movies.at(-1), movies[0]]);
    expect(libraryOrder(v.draft!, "2")).toEqual(tv);
    expect(v.note).toBeUndefined();

    v = await s.auto.undo("plex");
    expect(v.draft!.rows.map((r) => r.id)).toEqual(ids);
    v = await s.auto.undo("plex");
    expect(byId().name).toBe(replaced.name);
    v = await s.auto.undo("plex");
    expect(byId().name).toBe(target.name);
    expect(s.published).toHaveLength(0);
  });

  it("Surprise me on a tiny library says why instead of leaving an empty lineup", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    s.setPool(library(4));
    await expect(s.auto.surprise("plex")).rejects.toThrow(/Ask Ember to pick titles by hand/);
  });

  it("Ember's own list keeps only real titles of the library", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    await expect(
      s.auto.addRow("plex", {
        name: "Small Towns, Big Secrets",
        source: { curated: ["1001", "999999", "888888", "777777", "666666"] },
      }),
    ).rejects.toThrow(/at least 5 titles/);
    const v = await s.auto.addRow("plex", {
      name: "Small Towns, Big Secrets",
      source: { curated: ["1001", "1002", "1003", "1004", "1006", "424242"] },
    });
    const row = v.draft!.rows.at(-1)!;
    expect(row.source).toEqual({ curated: ["1001", "1002", "1003", "1004", "1006"] });
    expect(
      Object.values(row.titles!)
        .flat()
        .every((id) => id !== "424242"),
    ).toBe(true);
  });

  it("a pinned row survives Surprise me", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    let v = await s.auto.surprise("plex");
    const keep = v.draft!.rows[2]!;
    await s.auto.editRow("plex", keep.id, { pinned: true });
    v = await s.auto.surprise("plex");
    expect(v.draft!.rows.some((r) => r.id === keep.id && r.name === keep.name)).toBe(true);
  });
});

describe("Ember Automated Rows: approval puts it on Plex", () => {
  it("Approve proposes a plan; only running that plan publishes, and only the draft it was made from", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    await s.auto.surprise("plex");
    const { summary } = await s.auto.approve("plex");
    expect(s.proposed[0]!.title).toBe("Turn on automated rows on Living Room Plex");
    expect(summary.every((l) => l.startsWith("Add “"))).toBe(true);
    expect(s.published).toHaveLength(0);
    // The draft changed after the plan was made: the old plan does nothing.
    const v = await s.auto.view("plex");
    await s.auto.replace("plex", v.draft!.rows[0]!.id);
    const stale = await s.auto.runApproved("plex", s.proposed[0]!.params.version!);
    expect(stale.ok).toBe(false);
    expect(stale.result).toMatch(/changed after this plan/);
    expect(s.published).toHaveLength(0);
    // A fresh approval of the new draft works.
    await s.auto.approve("plex");
    const ok = await s.auto.runApproved("plex", s.proposed[1]!.params.version!);
    expect(ok.ok).toBe(true);
    const after = await s.auto.view("plex");
    expect(after.state).toBe("active");
    expect(after.nextContentAt).toBeDefined();
    // One managed row per row and library it has titles in, by name.
    const want = s.published[0]!.want;
    expect(want.length).toBeGreaterThanOrEqual(after.approved!.rows.length);
    for (const w of want) expect(after.approved!.rows.some((r) => r.name === w.name)).toBe(true);
  });

  it("the next refresh is the coming 05:00 in the owner's time zone", async () => {
    const s = await setup();
    await live(s);
    const v = await s.auto.view("plex");
    // 18:00 UTC is 10:00 in Los Angeles; the next 05:00 there is 13:00 UTC the next day.
    expect(v.nextContentAt).toBe("2026-12-29T13:00:00.000Z");
  });
});

describe("Ember Automated Rows: the morning refresh", () => {
  it("does nothing before it is due", async () => {
    const s = await setup();
    await live(s);
    await s.auto.tick();
    expect(s.published).toHaveLength(1);
  });

  it("each morning: fresh titles in every row, same categories, the same collections, no duplicates", async () => {
    const s = await setup();
    const before = await live(s);
    s.advance(20 * 3_600_000); // 2026-12-29 14:00 UTC, past 05:00 in Los Angeles
    await s.auto.tick();
    expect(s.published).toHaveLength(2);
    const after = (await s.auto.view("plex")).approved!;
    expect(after.rows.map((r) => r.name)).toEqual(before.rows.map((r) => r.name));
    expect(after.rows.map((r) => r.titles)).not.toEqual(before.rows.map((r) => r.titles));
    // The same Plex collections are updated, none dropped.
    const run = s.published[1]!;
    expect(run.drop).toHaveLength(0);
    expect(run.want.every((w) => w.collectionKey)).toBe(true);
    // A second tick the same morning does nothing.
    await s.auto.tick();
    expect(s.published).toHaveLength(2);
  });

  it("after a week, rotating rows get a new category; pinned and steady rows keep theirs", async () => {
    const s = await setup();
    const before = await live(s);
    const pinned = before.rows.find((r) => r.categoryEvery !== "never")!;
    // Pin one through the draft and approve it.
    await s.auto.editRow("plex", pinned.id, { pinned: true });
    await s.auto.approve("plex");
    await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!);
    for (let d = 0; d < 7; d++) {
      s.advance(DAY);
      await s.auto.tick();
    }
    const after = (await s.auto.view("plex")).approved!;
    const steady = before.rows.filter((r) => r.categoryEvery === "never").map((r) => r.name);
    for (const n of steady) expect(after.rows.map((r) => r.name)).toContain(n);
    expect(after.rows.find((r) => r.id === pinned.id)!.name).toBe(pinned.name);
    const rotated = after.rows.filter(
      (r) =>
        r.id !== pinned.id && before.rows.find((b) => b.id === r.id)!.categoryEvery !== "never",
    );
    expect(rotated.some((r) => r.name !== before.rows.find((b) => b.id === r.id)!.name)).toBe(true);
    // Every row is still in the lineup, in the same places.
    expect(after.rows.map((r) => r.id)).toEqual(before.rows.map((r) => r.id));
  });

  it("a refresh that fails leaves the approved lineup and Plex as they were", async () => {
    const s = await setup();
    const before = await live(s);
    s.setFail(true);
    s.advance(20 * 3_600_000);
    await s.auto.tick();
    const v = await s.auto.view("plex");
    expect(v.approved!.rows.map((r) => r.titles)).toEqual(before.rows.map((r) => r.titles));
    expect(v.lastRunResult).toMatch(/could not be updated/);
    // It tries again the next morning, not every ten minutes.
    expect(Date.parse(v.nextContentAt!)).toBeGreaterThan(s.now().getTime());
  });

  it("paused: no refreshes; resumed: the next morning, not a backlog", async () => {
    const s = await setup();
    await live(s);
    await s.auto.pause("plex");
    s.advance(5 * DAY);
    await s.auto.tick();
    expect(s.published).toHaveLength(1);
    const v = await s.auto.resume("plex");
    expect(v.state).toBe("active");
    expect(Date.parse(v.nextContentAt!)).toBeGreaterThan(s.now().getTime());
    await s.auto.tick();
    expect(s.published).toHaveLength(1);
  });

  it("history keeps what each refresh did, and Restore is a plan to approve", async () => {
    const s = await setup();
    await live(s);
    s.advance(20 * 3_600_000);
    await s.auto.tick();
    const h = await s.auto.history("plex");
    expect(h.map((x) => x.kind)).toEqual(["content", "publish"]);
    const jobId = await s.auto.proposeRollback("plex", h[1]!.index);
    expect(jobId).toBe("job-2");
    expect(s.proposed[1]!.params).toMatchObject({
      op: "auto-rows-publish",
      run: String(h[1]!.index),
    });
  });
});

describe("Ember Automated Rows: turning it off", () => {
  it("keep: scheduled work stops and the rows stay on Plex as they are", async () => {
    const s = await setup();
    await live(s);
    const out = await s.auto.disable("plex", false);
    expect(out.view.state).toBe("off");
    expect(out.jobId).toBeUndefined();
    s.advance(3 * DAY);
    await s.auto.tick();
    expect(s.published).toHaveLength(1);
  });

  it("remove: a plan, and running it deletes only Hearth's own collections", async () => {
    const s = await setup();
    await live(s);
    const placed = s.published[0]!.want.length;
    const out = await s.auto.disable("plex", true);
    expect(out.jobId).toBe("job-2");
    expect(s.proposed[1]!.params.op).toBe("auto-rows-remove");
    const r = await s.auto.runRemove("plex");
    expect(r.ok).toBe(true);
    expect(s.published[1]!.want).toHaveLength(0);
    expect(s.published[1]!.drop).toHaveLength(placed);
  });
});

describe("Ember Automated Rows on the stand-in Plex", () => {
  const broker = {
    use: (_s: unknown, fn: (c: { value: string }) => unknown) => fn({ value: "e2e-plex-token" }),
  } as unknown as CredentialBroker;

  async function plexSetup() {
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    await handle.db.insert(t.hosts).values({
      id: "h1",
      name: "Home Server",
      role: "server",
      os: "Linux",
      address: "127.0.0.1",
      cpuModel: "x",
      cpuCores: 8,
      cpuUsagePct: 0,
      memTotalGb: 32,
      memUsedGb: 8,
      uptimeHours: 1,
      connection: "this-machine",
      docker: true,
      health: "healthy",
      lastSeenAt: "2026-12-28T00:00:00Z",
    });
    await handle.db.insert(t.services).values({
      id: "plex",
      name: "Plex",
      category: "media",
      hostId: "h1",
      kind: "container",
      image: "plexinc/pms-docker",
      localUrl: "http://10.0.0.9:32400",
      health: "healthy",
      autonomyArea: "media",
    });
    const plex = fakePlex();
    const rows = new HomeRows(handle, broker, plex.fetch);
    return { plex, rows };
  }

  it("reads the library with what rows choose by", async () => {
    const { rows } = await plexSetup();
    const pool = await rows.pool("plex");
    const quiet = pool.find((x) => x.id === "102")!;
    expect(quiet).toMatchObject({
      kind: "movie",
      year: 2021,
      genres: ["Drama", "Mystery"],
      rating: 8.1,
      watched: true,
      minutes: 100,
    });
    expect(quiet.lastViewedAt).toBeDefined();
    expect(pool.find((x) => x.id === "101")!.watched).toBe(false);
  });

  it("makes a row on Home with exactly its titles, updates it in place, and takes it off", async () => {
    const { plex, rows } = await plexSetup();
    const first = await rows.publishManaged(
      "plex",
      [
        {
          key: "ar-a|1",
          libraryId: "1",
          kind: "movie",
          name: "Harbor Nights",
          titles: ["101", "102"],
        },
      ],
      [],
    );
    expect(first.problems).toEqual([]);
    const placed = first.placed["ar-a|1"]!;
    expect(placed.hubId).toBe(`custom.collection.1.${placed.collectionKey}`);
    expect(plex.homeTruth("1")).toContain(`${placed.hubId}:h`);
    let opts = await rows.options("plex");
    expect(opts.collections["1"]!.find((c) => c.key === placed.collectionKey)).toMatchObject({
      title: "Harbor Nights",
      count: 2,
    });

    // The next morning: new name and titles, same collection.
    const second = await rows.publishManaged(
      "plex",
      [
        {
          key: "ar-a|1",
          libraryId: "1",
          kind: "movie",
          name: "Lakes and Harbors",
          titles: ["103", "101"],
          collectionKey: placed.collectionKey,
        },
      ],
      [],
    );
    expect(second.problems).toEqual([]);
    expect(second.placed["ar-a|1"]!.collectionKey).toBe(placed.collectionKey);
    opts = await rows.options("plex");
    expect(opts.collections["1"]!.find((c) => c.key === placed.collectionKey)).toMatchObject({
      title: "Lakes and Harbors",
      count: 2,
    });

    // Off: Hearth's collection goes, the titles stay.
    const off = await rows.publishManaged(
      "plex",
      [],
      [{ libraryId: "1", collectionKey: placed.collectionKey }],
    );
    expect(off.problems).toEqual([]);
    opts = await rows.options("plex");
    expect(opts.collections["1"]!.some((c) => c.key === placed.collectionKey)).toBe(false);
    expect((await rows.pool("plex", true)).some((x) => x.id === "101")).toBe(true);
  });

  it("places a library's rows on Home in the lineup order it is given, and follows a new one", async () => {
    const { plex, rows } = await plexSetup();
    const row = (
      key: string,
      name: string,
      titles: string[],
      collectionKey?: string,
    ): ManagedRow => ({
      key,
      libraryId: "1",
      kind: "movie",
      name,
      titles,
      ...(collectionKey ? { collectionKey } : {}),
    });
    const first = await rows.publishManaged(
      "plex",
      [row("ar-a|1", "Harbor Nights", ["101", "102"]), row("ar-b|1", "Quiet Hours", ["103"])],
      [],
    );
    expect(first.problems).toEqual([]);
    const a = first.placed["ar-a|1"]!;
    const b = first.placed["ar-b|1"]!;
    const ours = () =>
      plex
        .homeTruth("1")
        .map((x) => x.split(":")[0])
        .filter((id) => id === a.hubId || id === b.hubId);
    expect(ours()).toEqual([a.hubId, b.hubId]);
    const second = await rows.publishManaged(
      "plex",
      [
        row("ar-b|1", "Quiet Hours", ["103"], b.collectionKey),
        row("ar-a|1", "Harbor Nights", ["101", "102"], a.collectionKey),
      ],
      [],
    );
    expect(second.problems).toEqual([]);
    expect(ours()).toEqual([b.hubId, a.hubId]);
  });

  it("a version is the same for the same lineup", () => {
    const s = { rows: [], categoryCooldownDays: 28, titleCooldownDays: 30, timezone: "UTC" };
    expect(schemeVersion(s)).toBe(schemeVersion(structuredClone(s)));
  });
});

// 12-29: Plex keeps each library's rows together on Home, so the lineup is one ordered list per
// library, and an order that mixes Movies and TV rows is never claimed or tried.
describe("Ember Automated Rows: each library in its own order", () => {
  // Library 1 is movies (ids not divisible by 5 from 1000), library 2 shows (1000, 1005, ...).
  const movieIds = (from: number) =>
    Array.from({ length: 6 }, (_, i) => String(1001 + from + i * 5));
  const showIds = (from: number) =>
    Array.from({ length: 6 }, (_, i) => String(1000 + from * 5 + i * 5));
  const curated = (name: string, kinds: ("movie" | "show")[], ids: string[]) => ({
    name,
    purpose: "",
    kinds,
    source: { curated: ids },
    contentEvery: "never",
    categoryEvery: "never",
  });

  async function mixed() {
    const s = await setup();
    s.setPool(library().map((x) => ({ ...x, library: x.libraryId === "1" ? "Films" : "Series" })));
    await s.auto.enable("plex");
    // Ember's whole draft, Movies, TV, Movies: a mix Plex can't show.
    const v = await s.auto.setDraft("plex", {
      rows: [
        curated("Movie One", ["movie"], movieIds(0)),
        curated("Show One", ["show"], showIds(0)),
        curated("Movie Two", ["movie"], movieIds(40)),
        curated("Both", ["movie", "show"], [...movieIds(80), ...showIds(20)]),
      ],
    });
    return { s, v };
  }
  const names = (v: { draft?: { rows: { name: string }[] } }, lib: string) =>
    lineupByLibrary(v.draft as never)
      .find((g) => g.libraryId === lib)!
      .rows.map((r) => r.name);

  it("a draft that mixes libraries is kept library by library, and the answer says so", async () => {
    const { v } = await mixed();
    expect(names(v, "1")).toEqual(["Movie One", "Movie Two", "Both"]);
    expect(names(v, "2")).toEqual(["Show One", "Both"]);
    expect(v.draft!.rows.map((r) => r.name)).toEqual([
      "Movie One",
      "Movie Two",
      "Both",
      "Show One",
    ]);
    expect(v.libraries).toEqual({
      "1": { name: "Films", kind: "movie" },
      "2": { name: "Series", kind: "show" },
    });
    expect(v.note).toMatch(/Plex can't show one library's rows between another library's/);
    expect(v.note).toContain(
      "Films: “Movie One”, “Movie Two”, “Both”. Series: “Show One”, “Both”.",
    );
  });

  it("a mixed order asked for ends grouped by library, with a note instead of a failure", async () => {
    const { s, v } = await mixed();
    const id = (n: string) => v.draft!.rows.find((r) => r.name === n)!.id;
    const out = await s.auto.reorder("plex", [
      id("Movie Two"),
      id("Show One"),
      id("Movie One"),
      id("Both"),
    ]);
    expect(names(out, "1")).toEqual(["Movie Two", "Movie One", "Both"]);
    expect(names(out, "2")).toEqual(["Show One", "Both"]);
    expect(out.note).toMatch(/Plex can't show one library's rows between another library's/);
    expect(out.note).toContain("rows are ordered within their library");
    // Asking the same again changes nothing and still answers plainly (no loop to fall into).
    const again = await s.auto.reorder("plex", [
      id("Movie Two"),
      id("Show One"),
      id("Movie One"),
      id("Both"),
    ]);
    expect(again.draft!.order).toEqual(out.draft!.order);
  });

  it("a row named for a library it is not in stays in its own, and the answer says why", async () => {
    const { s, v } = await mixed();
    const id = (n: string) => v.draft!.rows.find((r) => r.name === n)!.id;
    const out = await s.auto.reorder("plex", [id("Show One"), id("Movie Two")], "1");
    expect(names(out, "1")).toEqual(["Movie Two", "Movie One", "Both"]);
    expect(names(out, "2")).toEqual(["Show One", "Both"]);
    expect(out.note).toBe(
      "“Show One” is not in Films, so it stays in its own library. Plex keeps each library's rows together on Home, so rows are ordered within their library.",
    );
    await expect(s.auto.reorder("plex", [id("Movie One")], "9")).rejects.toThrow(
      "None of the lineup's rows are in that library.",
    );
  });

  it("publish puts each library's rows in that library's lineup order", async () => {
    const { s, v } = await mixed();
    const id = (n: string) => v.draft!.rows.find((r) => r.name === n)!.id;
    // A row in two libraries has its own place in each: first in Series, last in Films.
    await s.auto.reorder("plex", [id("Movie Two"), id("Movie One"), id("Both")], "1");
    const moved = await s.auto.reorder("plex", [id("Both"), id("Show One")], "2");
    expect(moved.note).toBeUndefined();
    await s.auto.approve("plex");
    const out = await s.auto.runApproved("plex", s.proposed[0]!.params.version!);
    expect(out.ok).toBe(true);
    const want = s.published.at(-1)!.want;
    const inLib = (lib: string) => want.filter((w) => w.libraryId === lib).map((w) => w.name);
    expect(inLib("1")).toEqual(["Movie Two", "Movie One", "Both"]);
    expect(inLib("2")).toEqual(["Both", "Show One"]);
    // Each copy holds only its own library's titles.
    for (const w of want)
      for (const t of w.titles) expect(Number(t) % 5 === 0 ? "2" : "1").toBe(w.libraryId);
  });

  it("a reorder alone is a change to approve", async () => {
    const { s, v } = await mixed();
    await s.auto.approve("plex");
    await s.auto.runApproved("plex", s.proposed[0]!.params.version!);
    expect((await s.auto.view("plex")).changed).toBe(false);
    const id = (n: string) => v.draft!.rows.find((r) => r.name === n)!.id;
    const out = await s.auto.reorder("plex", [id("Both")], "2");
    expect(out.changed).toBe(true);
  });

  it("a lineup saved before per-library order publishes in its list's order, library by library", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    const v = await s.auto.setDraft("plex", {
      rows: [
        curated("Show One", ["show"], showIds(0)),
        curated("Movie One", ["movie"], movieIds(0)),
        curated("Show Two", ["show"], showIds(20)),
      ],
    });
    // As it was stored before 12-29: one list, no order.
    const by = (n: string) => v.draft!.rows.find((r) => r.name === n)!;
    const old = { ...v.draft!, rows: [by("Show Two"), by("Movie One"), by("Show One")] };
    delete old.order;
    await s.handle.db.update(t.autoRows).set({ draft: old });
    expect((await s.auto.view("plex")).draft!.order).toBeUndefined();
    await s.auto.approve("plex");
    await s.auto.runApproved("plex", s.proposed[0]!.params.version!);
    const want = s.published.at(-1)!.want;
    expect(want.filter((w) => w.libraryId === "2").map((w) => w.name)).toEqual([
      "Show Two",
      "Show One",
    ]);
  });
});

describe("Ember Automated Rows: the Schedule tab's switches (12-30)", () => {
  it("saves both switches on the live lineup at once, with no plan, and the Forge's draft says the same", async () => {
    const s = await setup();
    await live(s);
    const v = await s.auto.setSchedule("plex", { content: "weekly", category: "daily" });
    expect(v.schedule).toEqual({ content: "weekly", category: "daily" });
    expect(s.proposed).toHaveLength(1); // only the first approval
    const full = await s.auto.view("plex");
    expect(full.changed).toBe(false);
    for (const r of full.draft!.rows) expect(r.contentEvery).toBe("weekly");
    for (const r of full.approved!.rows.filter((x) => !x.pinned))
      expect(r.categoryEvery).toBe("daily");
    expect(full.nextTitlesAt).toBeTruthy();
    expect(full.nextRowsAt).toBeTruthy();
  });

  it("on: new rows go on Plex by themselves on the schedule, said by name; off: nothing changes them", async () => {
    const s = await setup();
    const before = await live(s);
    await s.auto.setSchedule("plex", { category: "daily" });
    s.advance(DAY);
    await s.auto.tick();
    const v = await s.auto.view("plex");
    expect(s.proposed).toHaveLength(1); // no approval card for it
    expect(v.lastRunResult).toMatch(/^New rows: “.+” is now “.+”/);
    const names = (x: typeof before) => x.rows.map((r) => r.name).join("|");
    expect(names(v.approved!)).not.toBe(names(before));
    expect(s.published.at(-1)!.want.length).toBeGreaterThan(0);

    // Off: the rows keep their categories, whatever the days.
    await s.auto.setSchedule("plex", { category: "never", content: "never" });
    const kept = names((await s.auto.view("plex")).approved!);
    const runs = s.published.length;
    for (let d = 0; d < 10; d++) {
      s.advance(DAY);
      await s.auto.tick();
    }
    expect(names((await s.auto.view("plex")).approved!)).toBe(kept);
    expect(s.published).toHaveLength(runs);
    expect((await s.auto.view("plex")).nextRowsAt).toBeUndefined();
  });

  it("monthly titles wait a month", async () => {
    const s = await setup();
    await live(s);
    await s.auto.setSchedule("plex", { content: "monthly", category: "never" });
    const runs = s.published.length;
    for (let d = 0; d < 20; d++) {
      s.advance(DAY);
      await s.auto.tick();
    }
    expect(s.published).toHaveLength(runs);
    for (let d = 0; d < 12; d++) {
      s.advance(DAY);
      await s.auto.tick();
    }
    expect(s.published.length).toBe(runs + 1);
  });

  it("needs automated rows turned on first", async () => {
    const s = await setup();
    await expect(s.auto.setSchedule("plex", { content: "daily" })).rejects.toThrow(/first/);
  });
});

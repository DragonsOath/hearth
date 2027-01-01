import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  libraryLineup,
  libraryOrder,
  lineupByLibrary,
  type AutoRowTitle,
} from "@dragon-control/core";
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
  const published: {
    want: ManagedRow[];
    drop: { libraryId: string; collectionKey: string }[];
    layout?: Record<string, string[]>;
  }[] = [];
  // Each library's rows on Home, as Plex lists them (none unless a test sets some).
  let home: Record<string, { id: string; title: string }[]> | undefined = {};
  const proposed: { title: string; params: Record<string, string> }[] = [];
  // Where the lineup's Forge sheet was put: beside which conversation, and whether opened.
  const moved: { id: string; conversationId: string; open: boolean }[] = [];
  let sheets = 0;
  let pool = library();
  let failPublish = opts.failPublish ?? false;
  let next = 5000;
  const auto = new AutoRows(handle, {
    pool: async () => pool,
    home: async (_id, libs) => {
      if (!home) throw new Error("Plex did not answer");
      return Object.fromEntries(libs.map((l) => [l, home![l] ?? []]));
    },
    publish: async (_id, want, drop, layout) => {
      published.push({ want, drop, ...(layout ? { layout } : {}) });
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
    beside: async (id, conversationId, open) => {
      moved.push({ id, conversationId, open });
    },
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
    moved,
    setPool: (p: AutoRowTitle[]) => (pool = p),
    setHome: (h: typeof home) => (home = h),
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

  it("lists a library's rows on Home, and only those, for the lineup's locked rows", async () => {
    const { rows } = await plexSetup();
    const home = await rows.homeNow("plex", ["1", "2"]);
    // Recently Released, Time Loop Movies and Seasonal Movies are not on Home in the stand-in.
    expect(home["1"]).toEqual([
      { id: "movie.inprogress.1", title: "Continue Watching" },
      { id: "movie.recentlyadded.1", title: "Recently Added Movies" },
    ]);
    expect(home["2"]!.map((h) => h.id)).toEqual([
      "tv.inprogress.2",
      "tv.recentlyadded.2",
      "tv.ondeck.2",
    ]);
  });

  it("puts the lineup's rows where the order says among Plex's own rows, and changes nothing else about those", async () => {
    const { plex, rows } = await plexSetup();
    const row = (key: string, name: string, titles: string[], collectionKey?: string) =>
      ({
        key,
        libraryId: "2",
        kind: "show",
        name,
        titles,
        ...(collectionKey ? { collectionKey } : {}),
      }) as ManagedRow;
    // The stand-in's big library: enough shows for two rows.
    plex.reset({ big: true });
    const shows = (await rows.pool("plex")).filter((x) => x.libraryId === "2").map((x) => x.id);
    expect(shows.length).toBeGreaterThanOrEqual(2);
    const before = (await rows.options("plex")).rows["2"]!;
    const want = [
      row("ar-binge001|2", "Your Next Binge", [shows[0]!]),
      row("ar-laugh001|2", "Need a Good Laugh?", [shows[1]!]),
    ];
    // No order asked: after the library's other rows on Home, as it always was.
    const first = await rows.publishManaged("plex", want, []);
    expect(first.problems).toEqual([]);
    const a = first.placed["ar-binge001|2"]!;
    const b = first.placed["ar-laugh001|2"]!;
    const onHome = () =>
      plex
        .homeTruth("2")
        .filter((x) => x.endsWith(":h"))
        .map((x) => x.split(":")[0]);
    expect(onHome()).toEqual([
      "tv.inprogress.2",
      "tv.recentlyadded.2",
      "tv.ondeck.2",
      a.hubId,
      b.hubId,
    ]);
    // The owner's order: one row above Recently Added, On Deck next, the other row last.
    const again = want.map((w) => ({ ...w, collectionKey: first.placed[w.key]!.collectionKey }));
    const second = await rows.publishManaged("plex", again, [], {
      "2": ["ar-binge001", "tv.recentlyadded.2", "tv.ondeck.2", "ar-laugh001"],
    });
    expect(second.problems).toEqual([]);
    // Continue Watching is not the lineup's to move: it keeps its place.
    expect(onHome()).toEqual([
      "tv.inprogress.2",
      a.hubId,
      "tv.recentlyadded.2",
      "tv.ondeck.2",
      b.hubId,
    ]);
    // Plex's own rows are only ever moved: same names, same places they show.
    const after = (await rows.options("plex")).rows["2"]!;
    for (const h of before) expect(after.find((x) => x.id === h.id)).toEqual(h);
    expect((await rows.homeNow("plex", ["2"]))["2"]!.map((h) => h.id)).toEqual(onHome());
    // Moved again: Plex's rows above, a locked row between the lineup's two.
    const third = await rows.publishManaged("plex", again, [], {
      "2": ["tv.ondeck.2", "ar-laugh001", "tv.recentlyadded.2", "ar-binge001"],
    });
    expect(third.problems).toEqual([]);
    expect(onHome()).toEqual([
      "tv.inprogress.2",
      "tv.ondeck.2",
      b.hubId,
      "tv.recentlyadded.2",
      a.hubId,
    ]);
  });

  it("rows that are not on Home keep their order, and a locked row that left Home is left out of the order", async () => {
    const { plex, rows } = await plexSetup();
    const row = (key: string, name: string, titles: string[]): ManagedRow => ({
      key,
      libraryId: "1",
      kind: "movie",
      name,
      titles,
    });
    const place = () => plex.homeTruth("1").map((x) => x.split(":")[0]);
    const was = place();
    // Recently Released is in Library Recommended only (not on Home) in the stand-in.
    const out = await rows.publishManaged(
      "plex",
      [
        row("ar-harbor01|1", "Harbor Nights", ["101", "102"]),
        row("ar-quiet001|1", "Quiet", ["103"]),
      ],
      [],
      {
        "1": ["ar-harbor01", "movie.recentlyreleased.1", "movie.recentlyadded.1", "ar-quiet001"],
      },
    );
    expect(out.problems).toEqual([]);
    const a = out.placed["ar-harbor01|1"]!.hubId;
    const b = out.placed["ar-quiet001|1"]!.hubId;
    // The whole list: the lineup's rows around Recently Added, then the rows off Home in the
    // order they had (Continue Watching still first).
    expect(place()).toEqual([
      "movie.inprogress.1",
      a,
      "movie.recentlyadded.1",
      b,
      ...was.filter((id) => id !== "movie.inprogress.1" && id !== "movie.recentlyadded.1"),
    ]);
    // On Home: the first row, Recently Added, the second row.
    const home = plex
      .homeTruth("1")
      .filter((x) => x.endsWith(":h"))
      .map((x) => x.split(":")[0]);
    expect(home).toEqual(["movie.inprogress.1", a, "movie.recentlyadded.1", b]);
    // Recently Released was not put on Home by the publish.
    expect(plex.homeTruth("1")).toContain("movie.recentlyreleased.1:-");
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

// 12-31, the owner: "I want certain rows pinned and never changed. You should have that option."
describe("Ember Automated Rows: a pinned row never changes (12-31)", () => {
  const titlesOf = (r: { titles?: Record<string, string[]> }) => JSON.stringify(r.titles);

  /** A live lineup with one rotating row pinned (through the draft, then approved). */
  async function pinnedLive() {
    const s = await setup();
    const before = await live(s);
    const pick = before.rows.find((r) => r.categoryEvery !== "never")!;
    await s.auto.editRow("plex", pick.id, { pinned: true });
    await s.auto.approve("plex");
    await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!);
    const pin = (await s.auto.view("plex")).approved!.rows.find((r) => r.id === pick.id)!;
    expect(pin.pinned).toBe(true);
    return { s, pin };
  }

  it("keeps its category and its titles through every morning refresh, while the others change", async () => {
    const { s, pin } = await pinnedLive();
    const start = (await s.auto.view("plex")).approved!;
    for (let d = 0; d < 9; d++) {
      s.advance(DAY);
      await s.auto.tick();
    }
    const after = (await s.auto.view("plex")).approved!;
    const now = after.rows.find((r) => r.id === pin.id)!;
    expect(now.name).toBe(pin.name);
    expect(now.source).toEqual(pin.source);
    expect(titlesOf(now)).toBe(titlesOf(pin));
    // What went to Plex for it each morning was the same titles too.
    for (const run of s.published)
      for (const w of run.want.filter((x) => x.key.startsWith(`${pin.id}|`)))
        expect(w.titles).toEqual(pin.titles![w.libraryId]);
    // The other rows did get fresh titles.
    const others = after.rows.filter((r) => r.id !== pin.id);
    expect(
      others.some((r) => titlesOf(r) !== titlesOf(start.rows.find((x) => x.id === r.id)!)),
    ).toBe(true);
  });

  it("Refresh now leaves it alone too, and says so when every row is pinned", async () => {
    const { s, pin } = await pinnedLive();
    await s.auto.refreshNow("plex");
    let now = (await s.auto.view("plex")).approved!;
    expect(titlesOf(now.rows.find((r) => r.id === pin.id)!)).toBe(titlesOf(pin));
    for (const r of now.rows) await s.auto.editRow("plex", r.id, { pinned: true });
    await s.auto.approve("plex");
    await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!);
    now = (await s.auto.view("plex")).approved!;
    const runs = s.published.length;
    const out = await s.auto.refreshNow("plex");
    expect(out).toEqual({ ok: true, result: "Every row is pinned, so nothing was changed." });
    expect(s.published).toHaveLength(runs);
    expect((await s.auto.view("plex")).approved).toEqual(now);
    // And no morning does anything.
    for (let d = 0; d < 40; d++) {
      s.advance(DAY);
      await s.auto.tick();
    }
    expect(s.published).toHaveLength(runs);
    const v = await s.auto.view("plex");
    expect(v.nextTitlesAt).toBeUndefined();
    expect(v.nextRowsAt).toBeUndefined();
  });

  it("Replace, Refresh titles and an edit of its rules are refused in plain words until it is unpinned", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    const v = await s.auto.surprise("plex");
    const row = v.draft!.rows[1]!;
    await s.auto.editRow("plex", row.id, { pinned: true });
    const says = `“${row.name}” is pinned, so it never changes. Unpin it first, then change it.`;
    await expect(s.auto.replace("plex", row.id)).rejects.toThrow(says);
    await expect(s.auto.refresh("plex", row.id)).rejects.toThrow(says);
    await expect(s.auto.editRow("plex", row.id, { name: "Something Else" })).rejects.toThrow(says);
    await expect(s.auto.editRow("plex", row.id, { size: 10 })).rejects.toThrow(says);
    const kept = (await s.auto.view("plex")).draft!.rows.find((r) => r.id === row.id)!;
    expect(kept).toMatchObject({ name: row.name, source: row.source, size: row.size });
    expect(titlesOf(kept)).toBe(titlesOf(row));
    // Unpinned, it changes again.
    await s.auto.editRow("plex", row.id, { pinned: false });
    const fresh = await s.auto.refresh("plex", row.id);
    expect(titlesOf(fresh.draft!.rows.find((r) => r.id === row.id)!)).not.toBe(titlesOf(row));
    await expect(s.auto.replace("plex", row.id)).resolves.toBeDefined();
  });

  it("Surprise me keeps its titles as well as its category", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    const v = await s.auto.surprise("plex");
    const row = v.draft!.rows[2]!;
    await s.auto.editRow("plex", row.id, { pinned: true });
    const again = await s.auto.surprise("plex");
    const kept = again.draft!.rows.find((r) => r.id === row.id)!;
    expect(kept.name).toBe(row.name);
    expect(titlesOf(kept)).toBe(titlesOf(row));
  });

  it("Ember's whole draft can't change it, drop it or unpin it by leaving the pin out", async () => {
    const s = await setup();
    await s.auto.enable("plex");
    const v = await s.auto.surprise("plex");
    const row = v.draft!.rows[0]!;
    const other = v.draft!.rows[1]!;
    await s.auto.editRow("plex", row.id, { pinned: true });
    // A draft that renames it, gives it another idea and says nothing about the pin.
    let out = await s.auto.setDraft("plex", {
      rows: [
        { ...other, name: "Renamed Fine" },
        { id: row.id, name: "Changed", source: { template: "space-and-beyond" }, kinds: ["movie"] },
      ],
    });
    let kept = out.draft!.rows.find((r) => r.id === row.id)!;
    expect(kept).toMatchObject({ pinned: true, name: row.name, source: row.source });
    expect(titlesOf(kept)).toBe(titlesOf(row));
    expect(out.draft!.rows.find((r) => r.id === other.id)!.name).toBe("Renamed Fine");
    expect(out.note).toContain(`“${row.name}” is pinned, so Hearth kept it exactly as it is.`);
    // A draft without it: it stays.
    out = await s.auto.setDraft("plex", { rows: [{ ...other, name: "Renamed Fine" }] });
    kept = out.draft!.rows.find((r) => r.id === row.id)!;
    expect(kept).toMatchObject({ pinned: true, name: row.name });
    expect(titlesOf(kept)).toBe(titlesOf(row));
    expect(out.note).toContain("pinned");
    // The same draft sent back untouched says nothing.
    out = await s.auto.setDraft("plex", { rows: out.draft!.rows });
    expect(out.note).toBeUndefined();
    // Unpinned in so many words (the owner asked): then it can change.
    out = await s.auto.setDraft("plex", {
      rows: [{ ...kept, pinned: false, name: "Now Changed" }],
    });
    expect(out.draft!.rows.find((r) => r.id === row.id)).toMatchObject({
      pinned: false,
      name: "Now Changed",
    });
  });

  it("the approval says it never changes, and pinning alone is a change to approve", async () => {
    const s = await setup();
    const before = await live(s);
    const row = before.rows[0]!;
    const v = await s.auto.editRow("plex", row.id, { pinned: true });
    expect(v.changed).toBe(true);
    const { summary } = await s.auto.approve("plex");
    expect(summary).toContain(
      `Keep “${row.name}” (${Object.values(row.titles!).flat().length} titles; pinned: never changes)`,
    );
    // The plan is for this draft only: unpinning after makes it stale.
    const version = s.proposed.at(-1)!.params.version!;
    await s.auto.editRow("plex", row.id, { pinned: false });
    expect((await s.auto.runApproved("plex", version)).ok).toBe(false);
  });

  it("a title that left the library comes off a pinned row; the rest of it stays as it was", async () => {
    const { s, pin } = await pinnedLive();
    const [lib, ids] = Object.entries(pin.titles!)[0]!;
    const gone = ids[0]!;
    s.setPool(library().filter((x) => x.id !== gone));
    s.advance(DAY);
    await s.auto.tick();
    const sent = s.published.at(-1)!.want.find((w) => w.key === `${pin.id}|${lib}`)!;
    expect(sent.titles).toEqual(ids.slice(1));
    // Approving a draft drops only the title that is gone, never a new pick.
    await s.auto.editRow("plex", pin.id, { contentEvery: "monthly" });
    await s.auto.approve("plex");
    const draft = (await s.auto.view("plex")).draft!.rows.find((r) => r.id === pin.id)!;
    expect(draft.titles![lib]).toEqual(ids.slice(1));
  });
});

// 12-31, the owner, in the lineup: "Why don't I see Continue Watching and Recently Released or
// Recently Added as category options?" They are Plex's own rows: shown as locked rows, never
// changed, and movable within their library so the lineup's rows sit where the owner wants.
describe("Ember Automated Rows: Plex's own rows are locked rows in the lineup (12-31)", () => {
  const HOME = {
    "1": [
      { id: "movie.inprogress.1", title: "Continue Watching" },
      { id: "movie.recentlyadded.1", title: "Recently Added Movies" },
      { id: "movie.recentlyreleased.1", title: "Recently Released Movies" },
      { id: "custom.collection.1.9001", title: "Time Loop Movies" },
    ],
    "2": [{ id: "tv.recentlyadded.2", title: "Recently Added TV" }],
  };
  const ADDED = "movie.recentlyadded.1";
  const RELEASED = "movie.recentlyreleased.1";
  const OWN = "custom.collection.1.9001";

  async function lineup() {
    const s = await setup();
    s.setHome(HOME);
    await s.auto.enable("plex");
    const v = await s.auto.surprise("plex");
    const movies = libraryOrder(v.draft!, "1");
    expect(movies.length).toBeGreaterThanOrEqual(2);
    return { s, v, movies };
  }

  it("shows each library's rows on Home as locked rows, Continue Watching as the fixed first line", async () => {
    const { v } = await lineup();
    expect(v.continueWatching).toBe(true);
    expect(v.home).toEqual({
      "1": [
        { id: ADDED, title: "Recently Added Movies", plex: true },
        { id: RELEASED, title: "Recently Released Movies", plex: true },
        { id: OWN, title: "Time Loop Movies", plex: false },
      ],
      "2": [{ id: "tv.recentlyadded.2", title: "Recently Added TV", plex: true }],
    });
    // Until the owner moves them, they are above the lineup's rows, as Plex has them.
    expect(
      libraryLineup(
        v.draft!,
        "1",
        v.home!["1"]!.map((x) => x.id),
      ).slice(0, 3),
    ).toEqual([ADDED, RELEASED, OWN]);
  });

  it("when Plex's rows can't be read, the lineup still opens with its own rows", async () => {
    const { s } = await lineup();
    s.setHome(undefined);
    const v = await s.auto.view("plex");
    expect(v.home).toBeUndefined();
    expect(v.continueWatching).toBeUndefined();
    expect(v.draft!.rows.length).toBeGreaterThan(0);
  });

  it("a locked row moves within its library, the order is kept, and it is a change to approve", async () => {
    const { s, movies } = await lineup();
    await s.auto.approve("plex");
    await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!);
    // Before any move, publishing names no locked row: Plex's rows stay above, as they were.
    expect(s.published.at(-1)!.layout!["1"]).toEqual(movies);
    expect((await s.auto.view("plex")).changed).toBe(false);

    const asked = [movies[0]!, ADDED, ...movies.slice(1), RELEASED, OWN];
    const out = await s.auto.reorder("plex", asked, "1");
    expect(out.note).toBeUndefined();
    expect(out.draft!.order!["1"]).toEqual(asked);
    expect(libraryOrder(out.draft!, "1")).toEqual(movies);
    expect(out.changed).toBe(true);

    await s.auto.approve("plex");
    const ok = await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!);
    expect(ok.ok).toBe(true);
    const sent = s.published.at(-1)!;
    expect(sent.layout!["1"]).toEqual(asked);
    // Only the lineup's own rows are ever written or dropped.
    expect(sent.want.every((w) => w.key.startsWith("ar-"))).toBe(true);
    expect(sent.drop).toEqual([]);
    // The morning refresh keeps the same places.
    s.advance(DAY);
    await s.auto.tick();
    expect(s.published.at(-1)!.layout!["1"]).toEqual(asked);
  });

  it("a row that is not on that library's Home, or Continue Watching, is never put in the order", async () => {
    const { s, movies } = await lineup();
    const out = await s.auto.reorder(
      "plex",
      ["tv.recentlyadded.2", "movie.inprogress.1", "movie.madeup.1", movies[1]!, movies[0]!],
      "1",
    );
    expect(out.draft!.order!["1"]!.filter((id) => id.includes("."))).toEqual([
      ADDED,
      RELEASED,
      OWN,
    ]);
    expect(libraryOrder(out.draft!, "1").slice(0, 2)).toEqual([movies[1], movies[0]]);
  });

  it("Ember ordering only the lineup's rows leaves the locked rows where the owner put them", async () => {
    const { s, v, movies } = await lineup();
    const placed = [movies[0]!, ADDED, ...movies.slice(1), RELEASED, OWN];
    await s.auto.reorder("plex", placed, "1");
    const flipped = [movies[1]!, movies[0]!, ...movies.slice(2)];
    const expected = [flipped[0]!, ADDED, ...flipped.slice(1), RELEASED, OWN];
    // The order call with the lineup's rows only.
    let out = await s.auto.reorder("plex", flipped, "1");
    expect(out.draft!.order!["1"]).toEqual(expected);
    // A whole draft with no order, the rows back as they were.
    const byId = new Map(out.draft!.rows.map((r) => [r.id, r]));
    const rest = v.draft!.rows.filter((r) => !movies.includes(r.id)).map((r) => byId.get(r.id)!);
    out = await s.auto.setDraft("plex", { rows: [...movies.map((id) => byId.get(id)!), ...rest] });
    expect(out.draft!.order!["1"]).toEqual(placed);
    // Undo steps back through it.
    out = await s.auto.undo("plex");
    expect(out.draft!.order!["1"]).toEqual(expected);
  });

  it("the approval lists each library's Home top to bottom, naming the rows it never changes", async () => {
    const { s, v, movies } = await lineup();
    await s.auto.reorder("plex", [movies[0]!, ADDED, ...movies.slice(1), RELEASED, OWN], "1");
    const draft = (await s.auto.view("plex")).draft!;
    const lines = await s.auto.homeLines("plex", draft);
    const name = (id: string) => `“${v.draft!.rows.find((r) => r.id === id)!.name}”`;
    expect(lines[0]).toBe(
      `Movies: ${[
        name(movies[0]!),
        "Recently Added Movies (Plex's own row, not changed)",
        ...movies.slice(1).map(name),
        "Recently Released Movies (Plex's own row, not changed)",
        "Time Loop Movies (your own row, not changed)",
      ].join(", ")}`,
    );
    expect(lines[1]).toMatch(/^TV Shows: Recently Added TV \(Plex's own row, not changed\), “/);
  });

  it("its own rows on Plex are never listed as locked rows", async () => {
    const { s } = await lineup();
    await s.auto.approve("plex");
    await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!);
    // Plex now lists the lineup's rows on Home too (the stand-in publish numbers them from 5000).
    const mine = s.published
      .at(-1)!
      .want.map((w, i) => ({ ...w, hub: `custom.collection.${w.libraryId}.${5000 + i}` }))
      .filter((w) => w.libraryId === "1");
    expect(mine.length).toBeGreaterThan(0);
    s.setHome({
      ...HOME,
      "1": [...HOME["1"], ...mine.map((w) => ({ id: w.hub, title: w.name }))],
    });
    const v = await s.auto.view("plex");
    expect(v.home!["1"]!.map((x) => x.id)).toEqual([ADDED, RELEASED, OWN]);
  });
});

// 12-31, from Ember's own account of "add 6 rows to my lineup": a 13th row was refused with a bare
// "Error", rows spilled into Cartoons and Stand Up Specials without a word, and a row's titles
// could not be curated. All of it is the draft: nothing here reaches Plex.
describe("Ember Automated Rows: the draft, edited directly (12-31)", () => {
  /** Movies (1), TV Shows (2) and a stand-up library (9), each with Plex's name. */
  const named = (): AutoRowTitle[] => [
    ...library().map((x) => ({ ...x, library: x.libraryId === "1" ? "Movies" : "TV Shows" })),
    ...Array.from({ length: 40 }, (_, i) => ({
      id: String(9000 + i),
      title: `Special ${i}`,
      libraryId: "9",
      library: "Stand Up Specials",
      kind: "movie" as const,
      year: 2010 + (i % 10),
      genres: ["Comedy"],
      rating: 7,
      minutes: 60,
      watched: false,
    })),
  ];
  const on = async () => {
    const s = await setup();
    s.setPool(named());
    await s.auto.enable("plex");
    return s;
  };
  const rowOf = (v: { draft?: { rows: { id: string; name: string }[] } }, name: string) =>
    v.draft!.rows.find((r) => r.name === name)!;

  it("a 13th row is accepted, 24 is the most, and the refusal says so in plain words", async () => {
    const s = await on();
    const ideas = (await s.auto.ideas("plex")).filter((i) => !i.tooSmall).map((i) => i.id);
    expect(ideas.length).toBeGreaterThanOrEqual(24);
    let v = await s.auto.view("plex");
    for (const id of ideas.slice(0, 13)) v = await s.auto.addRow("plex", { template: id });
    expect(v.draft!.rows).toHaveLength(13);
    expect(v.note).not.toMatch(/room for/);
    for (const id of ideas.slice(13, 24)) v = await s.auto.addRow("plex", { template: id });
    expect(v.draft!.rows).toHaveLength(24);
    expect(v.note).toMatch(/The lineup is now full \(24 rows\)\./);
    await expect(s.auto.addRow("plex", { template: "hidden-gems" })).rejects.toThrow(
      "The lineup is full: it has 24 rows and a lineup holds at most 24. Remove or replace a row first.",
    );
    // Near the cap the answer says how much room is left.
    v = await s.auto.removeRow("plex", v.draft!.rows[0]!.id);
    await s.auto.removeRow("plex", v.draft!.rows[0]!.id);
    v = await s.auto.addRow("plex", { template: "hidden-gems" });
    expect(v.note).toMatch(/room for 1 more row \(at most 24\)/);
    expect(s.published).toHaveLength(0);
  });

  it("every refusal gives its reason: an unknown idea, a wrong field, a row that is gone", async () => {
    const s = await on();
    await expect(s.auto.addRow("plex", { template: "hiden-gems" })).rejects.toThrow(
      /There is no row idea called "hiden-gems"\. GET \/api\/home-rows\/auto\/ideas lists every idea/,
    );
    await expect(s.auto.addRow("plex", { template: "hidden-gems", size: 400 })).rejects.toThrow(
      /size is how many titles the row shows: a whole number from 5 to 40/,
    );
    await expect(s.auto.addRow("plex", { name: "Mine" })).rejects.toThrow(
      /Say where "Mine" gets its titles/,
    );
    await expect(s.auto.addRow("plex", "hidden-gems")).rejects.toThrow(/Send the row as an object/);
    const v = await s.auto.addRow("plex", { template: "hidden-gems" });
    const id = v.draft!.rows[0]!.id;
    await expect(s.auto.editRow("plex", id, { categoryEvery: "hourly" })).rejects.toThrow(
      "categoryEvery is one of never, daily, weekly, biweekly, monthly.",
    );
    await expect(s.auto.editRow("plex", id, { titel: "x" })).rejects.toThrow(
      /A row has no field called "titel"/,
    );
    await expect(s.auto.editRow("plex", "ar-gone1", { name: "x" })).rejects.toThrow(
      /not in the lineup any more/,
    );
    await expect(s.auto.removeRow("plex", "ar-gone1")).rejects.toThrow(
      /not in the lineup any more/,
    );
    // Off: the reason is that, not a missing row.
    const off = await setup();
    await expect(off.auto.addRow("plex", { template: "hidden-gems" })).rejects.toThrow(
      /Automated rows are off for this server/,
    );
  });

  it("adding a row says which libraries it landed in, and a new lineup starts out of stand-up", async () => {
    const s = await on();
    const v = await s.auto.addRow("plex", { template: "need-a-laugh" });
    // The stand-up library is left out from the start, and the lineup says so.
    expect(v.draft!.skipLibraries).toEqual(["9"]);
    expect(v.added).toMatchObject({
      name: "Need a Good Laugh?",
      libraries: [
        { id: "1", name: "Movies" },
        { id: "2", name: "TV Shows" },
      ],
    });
    expect(v.note).toMatch(
      /“Need a Good Laugh\?” is a row in 2 libraries: Movies \(library 1\) and TV Shows \(library 2\)\. To take it out of one: POST \/api\/home-rows\/auto\/rows\/ar-[a-z0-9]+\/libraries/,
    );
    // The idea pool counts the same way.
    const idea = (await s.auto.ideas("plex")).find((i) => i.id === "need-a-laugh")!;
    expect(idea.count).toBe(v.counts![v.added!.id]);
    // A row in one library says just that.
    const one = await s.auto.addRow("plex", { template: "crowd-pleasers" });
    expect(one.note).toBe("“Crowd Pleasers” is in Movies (library 1).");
  });

  it("a library is put back and left out again for the whole lineup, and it is a change to approve", async () => {
    const s = await on();
    let v = await s.auto.addRow("plex", { template: "need-a-laugh" });
    const id = v.added!.id;
    const before = structuredClone(rowOf(v, "Need a Good Laugh?")) as { titles?: unknown };
    v = await s.auto.lineupLibrary("plex", "9", true);
    expect(v.draft!.skipLibraries).toEqual([]);
    expect(v.note).toBe("Stand Up Specials is back in the lineup: 1 row has titles there again.");
    const back = v.draft!.rows.find((r) => r.id === id)!;
    expect(Object.keys(back.titles!).sort()).toEqual(["1", "2", "9"]);
    // Its titles in the other libraries did not change.
    expect({ "1": back.titles!["1"], "2": back.titles!["2"] }).toEqual(before.titles);
    await expect(s.auto.lineupLibrary("plex", "9", true)).rejects.toThrow(
      "The lineup does not leave Stand Up Specials out.",
    );

    // Live with the stand-up rows, then left out: a change the owner approves, and the morning
    // refresh never puts a row idea back there.
    await s.auto.approve("plex");
    expect((await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!)).ok).toBe(true);
    expect(
      s.published
        .at(-1)!
        .want.map((w) => w.libraryId)
        .sort(),
    ).toEqual(["1", "2", "9"]);
    v = await s.auto.lineupLibrary("plex", "9", false);
    expect(v.note).toMatch(/The lineup leaves Stand Up Specials out: 1 row left it/);
    expect(v.changed).toBe(true);
    expect(Object.keys(v.draft!.rows[0]!.titles!).sort()).toEqual(["1", "2"]);
    expect(await s.auto.leftOutLine("plex", v.draft!)).toBe(
      "Stand Up Specials: rows from the idea pool stay out",
    );
    const n = s.published.length;
    await s.auto.approve("plex");
    expect(s.published).toHaveLength(n);
    expect((await s.auto.runApproved("plex", s.proposed.at(-1)!.params.version!)).ok).toBe(true);
    expect(
      s.published
        .at(-1)!
        .want.map((w) => w.libraryId)
        .sort(),
    ).toEqual(["1", "2"]);
    expect(s.published.at(-1)!.drop).toHaveLength(1);
    s.advance(DAY);
    await s.auto.tick();
    expect(
      s.published
        .at(-1)!
        .want.map((w) => w.libraryId)
        .sort(),
    ).toEqual(["1", "2"]);
    await expect(s.auto.lineupLibrary("plex", "77", false)).rejects.toThrow(
      /Plex has no library number 77 with movies or shows\. Its libraries: Movies \(1\), TV Shows \(2\) and Stand Up Specials \(9\)\./,
    );
  });

  it("one row leaves one library and the others keep theirs; a hand-picked row is never moved out by the lineup", async () => {
    const s = await on();
    await s.auto.lineupLibrary("plex", "9", true);
    let v = await s.auto.addRow("plex", { template: "need-a-laugh" });
    const id = v.added!.id;
    expect(v.added!.libraries.map((l) => l.id)).toEqual(["1", "2", "9"]);
    const was = structuredClone(v.draft!.rows[0]!.titles!);
    v = await s.auto.rowLibrary("plex", id, "9", false);
    expect(v.note).toBe(
      "“Need a Good Laugh?” is out of Stand Up Specials and stays out. It is still in Movies and TV Shows.",
    );
    expect(v.draft!.rows[0]!.skipLibraries).toEqual(["9"]);
    expect(v.draft!.rows[0]!.titles).toEqual({ "1": was["1"], "2": was["2"] });
    // Refresh titles and a new category keep it out.
    v = await s.auto.refresh("plex", id);
    expect(Object.keys(v.draft!.rows[0]!.titles!).sort()).toEqual(["1", "2"]);
    await expect(s.auto.rowLibrary("plex", id, "9", false)).rejects.toThrow(
      "“Need a Good Laugh?” is already out of Stand Up Specials.",
    );
    // Back in: only that library gets titles.
    const kept = structuredClone(v.draft!.rows[0]!.titles!);
    v = await s.auto.rowLibrary("plex", id, "9", true);
    expect(v.note).toMatch(/is back in Stand Up Specials with \d+ titles\./);
    expect(v.draft!.rows[0]!.skipLibraries).toBeUndefined();
    expect({ "1": v.draft!.rows[0]!.titles!["1"], "2": v.draft!.rows[0]!.titles!["2"] }).toEqual(
      kept,
    );
    // Its last library: the reason says to remove the row instead.
    v = await s.auto.addRow("plex", { template: "crowd-pleasers" });
    await expect(s.auto.rowLibrary("plex", v.added!.id, "1", false)).rejects.toThrow(
      /is only in Movies, so taking it out would leave it nowhere\. Remove the row instead/,
    );
    // A pinned row never changes, not even which libraries it is in.
    await s.auto.editRow("plex", id, { pinned: true });
    await expect(s.auto.rowLibrary("plex", id, "9", false)).rejects.toThrow(/is pinned/);
    // The lineup leaving a library out takes its row ideas, never a pinned or hand-picked row.
    v = await s.auto.addRow("plex", {
      name: "Best Specials",
      kinds: ["movie"],
      source: { curated: ["9000", "9001", "9002", "9003", "9004", "9005"] },
    });
    expect(v.note).toBe("“Best Specials” is in Stand Up Specials (library 9).");
    v = await s.auto.lineupLibrary("plex", "9", false);
    expect(v.note).toMatch(
      /“Need a Good Laugh\?” and “Best Specials” stay there \(pinned or hand-picked rows are not changed\)/,
    );
    expect(rowOf(v, "Best Specials")).toMatchObject({ titles: { "9": expect.any(Array) } });
    expect(s.published).toHaveLength(0);
  });

  it("a title is vetoed for good, its place filled, and the veto survives a refresh and a whole-draft edit", async () => {
    const s = await on();
    let v = await s.auto.addRow("plex", { template: "need-a-laugh", kinds: ["movie"] });
    const id = v.added!.id;
    const shown = v.draft!.rows[0]!.titles!["1"]!;
    const veto = [shown[0]!, shown[3]!];
    v = await s.auto.setTitles("plex", id, { remove: veto });
    const now = v.draft!.rows[0]!;
    expect(v.note).toMatch(
      /2 titles will never show in “Need a Good Laugh\?” again \(2 were showing, replaced by the next that fit\)/,
    );
    expect(now.never).toEqual(veto);
    expect(now.titles!["1"]).toHaveLength(shown.length);
    for (const x of veto) expect(now.titles!["1"]).not.toContain(x);
    // Every title that was not vetoed keeps its place.
    expect(now.titles!["1"]!.slice(0, shown.length - 2)).toEqual(
      shown.filter((x) => !veto.includes(x)),
    );
    for (let i = 0; i < 5; i++) {
      v = await s.auto.refresh("plex", id);
      for (const x of veto) expect(v.draft!.rows[0]!.titles!["1"]).not.toContain(x);
    }
    // Ember sending the rows back without the veto does not undo it.
    const sent = v.draft!.rows.map(({ never: _never, titles: _titles, ...r }) => r);
    v = await s.auto.setDraft("plex", { rows: sent });
    expect(v.draft!.rows[0]!.never).toEqual(veto);
    // The row with its titles by name, for curating.
    const detail = await s.auto.rowDetail("plex", id);
    expect(detail.libraries).toHaveLength(1);
    expect(detail.libraries[0]).toMatchObject({ id: "1", name: "Movies" });
    expect(detail.libraries[0]!.titles[0]).toMatchObject({
      id: expect.stringMatching(/^\d+$/),
      title: expect.stringMatching(/^Title \d+$/),
      genres: expect.arrayContaining(["Comedy"]),
    });
    expect(detail.never?.map((x) => x.id)).toEqual(veto);
    expect(detail.fits).toBe(v.counts![id]);
    expect(detail.how).toMatch(/POST \/api\/home-rows\/auto\/rows\/ar-[a-z0-9]+\/titles/);
    // Ids that are not in the library are said, never guessed at.
    await expect(s.auto.setTitles("plex", id, { remove: ["424242"] })).rejects.toThrow(
      /None of those ids is a title in this library\. 1 id is not in this library and was left out: 424242\./,
    );
    await expect(s.auto.setTitles("plex", id, {})).rejects.toThrow(/Send one of: "titles"/);
    await expect(s.auto.setTitles("plex", id, { add: [shown[1]!] })).rejects.toThrow(
      /follows a row idea, so its rules pick its titles/,
    );
    expect(s.published).toHaveLength(0);
  });

  it("a row's titles are replaced by a hand-picked list, which Ember can add to and take from", async () => {
    const s = await on();
    let v = await s.auto.addRow("plex", { template: "hidden-gems" });
    const id = v.added!.id;
    const movies = named()
      .filter((x) => x.libraryId === "1")
      .slice(0, 8)
      .map((x) => x.id);
    v = await s.auto.setTitles("plex", id, { titles: [...movies, "424242"] });
    let row = v.draft!.rows.find((r) => r.id === id)!;
    expect(row.source).toEqual({ curated: movies });
    expect(row.name).toBe("Hidden Gems");
    expect(row.kinds).toEqual(["movie"]);
    expect(row.titles).toEqual({ "1": movies });
    expect(v.note).toMatch(
      /“Hidden Gems” is now a hand-picked row of 8 titles \(it no longer follows its row idea, so its category does not rotate\)\. 1 id is not in this library and was left out: 424242\./,
    );
    const more = named()
      .filter((x) => x.libraryId === "1")
      .slice(8, 10)
      .map((x) => x.id);
    v = await s.auto.setTitles("plex", id, { add: more });
    row = v.draft!.rows.find((r) => r.id === id)!;
    expect(row.titles).toEqual({ "1": [...movies, ...more] });
    v = await s.auto.setTitles("plex", id, { remove: [movies[0]!] });
    row = v.draft!.rows.find((r) => r.id === id)!;
    expect(row.source).toEqual({ curated: [...movies.slice(1), ...more] });
    expect(row.titles).toEqual({ "1": [...movies.slice(1), ...more] });
    // Too few left: the reason has the numbers.
    await expect(
      s.auto.setTitles("plex", id, { remove: [...movies.slice(1), more[0]!].slice(0, 6) }),
    ).rejects.toThrow(/would be left with 3 titles, and a row needs at least 5/);
    await expect(s.auto.setTitles("plex", id, { titles: movies.slice(0, 3) })).rejects.toThrow(
      /A row needs at least 5 titles from the library, and this list has 3\./,
    );
    // Pinned: nothing about its titles changes.
    await s.auto.editRow("plex", id, { pinned: true });
    await expect(s.auto.setTitles("plex", id, { remove: [movies[2]!] })).rejects.toThrow(
      /is pinned, so it never changes/,
    );
    expect(s.published).toHaveLength(0);
  });

  it("the lineup's sheet follows the conversation it is worked on in, and never turns the feature on", async () => {
    const off = await setup();
    await expect(off.auto.show("plex", "conv-2", true)).rejects.toThrow(
      /Automated rows are off for this server/,
    );
    expect(off.moved).toEqual([]);
    const s = await on();
    const a = await s.auto.show("plex", "conv-2", true);
    expect(a.workspaceId).toBe("sheet-1");
    expect(a.view.conversationId).toBe("conv-2");
    expect(s.moved).toEqual([{ id: "sheet-1", conversationId: "conv-2", open: true }]);
    // The owner's screen linking another conversation moves it too, without reopening it.
    await s.auto.linkConversation("plex", "conv-3");
    expect(s.moved.at(-1)).toEqual({ id: "sheet-1", conversationId: "conv-3", open: false });
    expect((await s.auto.view("plex")).state).toBe("setup");
    expect(s.published).toHaveLength(0);
    expect(s.proposed).toHaveLength(0);
  });
});

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActionKind, Job, StepParams, WatchedDrive } from "@dragon-control/core";
import { emberRefusal } from "../agent/hearth-api";
import { SERVER_ROOT } from "../config";
import type { CredentialBroker } from "../credentials/broker";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { Jobs } from "../jobs/engine";
import type { JobOperations, PlannedStep } from "../jobs/operations";
import { fakeMedia } from "../watches/fake-media";
import { WorkspacePlans } from "../workspaces/plans";
import { Workspaces } from "../workspaces/service";
import { ArrResourceOperations } from "./arr-resource-operations";
import { fakeSonarr } from "./fake-sonarr";
import type { Fetch } from "./http";
import { MediaOperations } from "./media-operations";
import type { FollowServer } from "./season-follows";
import { SeerrOperations } from "./seerr-ops";
import { StaleShows } from "./stale-shows";

// Season following, part 3 (docs/design/SEASON_FOLLOWING.md): the look for shows nobody is
// watching, the ONE sheet in the Forge, the Kept list, the low-space trigger, and the plan the
// owner approves, run by the real job engine and the real step code against the stand-in Sonarr
// and Seerr.
//
// The stand-in Sonarr: Night Harbor (two seasons, 12 files), The Copper Line (downloading an
// episode now), Small Hours (seasons 1 and 2 on disk, season 3 not) and Northwind (one season,
// not monitored). All four were added most of a year ago.

const DAY = 86_400_000;
const GB = 1024 ** 3;
const PLEX: FollowServer = { id: "plex-1", name: "Living Room Plex", app: "plex" };
const JELLYFIN: FollowServer = { id: "jf-1", name: "Den Jellyfin", app: "jellyfin" };
const SONARR = { id: "sonarr-1", name: "Sonarr" };
const SEERR = { id: "seerr-1", name: "Seerr" };
const sonarrSvc = { ...SONARR, localUrl: "http://10.0.0.6:8990", hostId: "h1" };
const seerrSvc = { ...SEERR, localUrl: "http://10.0.0.5:5055" };
const HARBOR = {
  tvdb: 70001,
  tmdb: 5001,
  title: "Night Harbor",
  year: 2019,
  id: "stale:sonarr-1:1",
};
const COPPER = {
  tvdb: 70002,
  tmdb: 5002,
  title: "The Copper Line",
  year: 2023,
  id: "stale:sonarr-1:2",
};
const SMALL = { tvdb: 70003, tmdb: 5003, title: "Small Hours", year: 2021, id: "stale:sonarr-1:3" };
const NORTH = { tvdb: 70004, tmdb: 5004, title: "Northwind", year: 2016, id: "stale:sonarr-1:4" };

const broker = {
  use: (_s: unknown, fn: (c: { value: string }) => unknown) => fn({ value: "e2e-key" }),
} as unknown as CredentialBroker;
const base: PlannedStep = {
  label: "",
  serviceName: "",
  changes: true,
  policy: "approve-first",
  policyReason: "",
};

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
});

async function setup(opts: { servers?: FollowServer[]; drives?: () => WatchedDrive[] } = {}) {
  const handle = openDatabase(":memory:");
  handles.push(handle);
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const sonarr = fakeSonarr();
  const media = fakeMedia();
  const servers = opts.servers ?? [PLEX];
  let clock = 0;
  const now = () => Date.now() + clock;
  /** Series Sonarr is downloading for, beside the stand-in's own (The Copper Line). */
  const grabbing = new Set<number>();
  let sonarrDown = false;
  const unreadable: string[] = [];
  let syncs = 0;

  // Sonarr's queue with whatever a test says is downloading now.
  const sonarrFetch: Fetch = async (url, init) => {
    const r = await sonarr.fetch(url, init);
    if (new URL(url).pathname !== "/api/v3/queue" || (init.method ?? "GET") !== "GET") return r;
    const data = (await r.json()) as { records: Record<string, unknown>[] };
    for (const seriesId of grabbing)
      data.records.push({ id: 9000 + seriesId, seriesId, status: "downloading" });
    return { ...r, json: async () => data };
  };
  const read =
    (fetchImpl: Fetch, origin: string) =>
    async <T>(_id: string, p: string) => {
      if (sonarrDown && origin.endsWith("8990")) throw new Error("Sonarr answered 502.");
      const r = await fetchImpl(`${origin}${p}`, {
        method: "GET",
        headers: {},
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`It answered ${r.status}.`);
      return (await r.json()) as T;
    };

  // Hearth's plans, run by the real engine; each step planned and run by the real step code.
  const mediaOps = new MediaOperations(
    handle,
    broker,
    sonarrFetch,
    undefined,
    async () => undefined,
  );
  const arr = new ArrResourceOperations(handle, broker, sonarrFetch);
  const seerrOps = new SeerrOperations(handle, broker, media.fetch);
  const isArr = (k: ActionKind) => k === "app-arr-delete" || k === "app-arr-edit";
  const ops: JobOperations = {
    plan: async (step) =>
      step.kind === "app-seerr-remove"
        ? seerrOps.plan(step.kind, seerrSvc, step.params, base)
        : isArr(step.kind)
          ? arr.plan(step.kind, "sonarr", sonarrSvc, step.params, base)
          : mediaOps.plan(step.kind, sonarrSvc, step.params, base),
    run: async (step) =>
      step.kind === "app-seerr-remove"
        ? seerrOps.run(step, seerrSvc)
        : isArr(step.kind)
          ? arr.run(step, "sonarr", sonarrSvc)
          : mediaOps.run(step, sonarrSvc),
  };
  const jobs = new Jobs(handle, ops);
  const workspaces = new Workspaces(handle);
  const plans = new WorkspacePlans(handle, workspaces, jobs);

  const stale = new StaleShows(handle, {
    servers: async () => servers,
    sonarrs: async () => [SONARR],
    arrGet: read(sonarrFetch, "http://10.0.0.6:8990"),
    seerrs: async () => [SEERR],
    seerrGet: read(media.fetch, "http://10.0.0.5:5055"),
    texted: async () => texted,
    drives: async () => opts.drives?.() ?? [],
    sync: async () => {
      syncs++;
      return [...unreadable];
    },
    sheets: {
      create: (spec) => workspaces.createStaleShows(spec),
      rewrite: (id, spec) => workspaces.rewriteStaleShows(id, spec),
      get: (id) => workspaces.get(id),
      select: (id, changes) => workspaces.select(id, changes),
      submit: (id) => workspaces.submit(id),
      remove: (id) => workspaces.remove(id),
    },
    jobs: { create: (input) => jobs.create(input), supersede: (id, by) => jobs.supersede(id, by) },
    now,
  });
  jobs.itemCheck = async (job, step) =>
    (await plans.check(job, step)) ?? (await stale.check(job, step));
  const texted: { tmdbId: number; by: string; at: string; poster?: string }[] = [];

  /** Part 1 read this server a moment ago, without trouble. */
  const read1 = async (server: FollowServer, o: { hoursAgo?: number; error?: string } = {}) => {
    const at = new Date(now() - (o.hoursAgo ?? 0) * 3_600_000).toISOString();
    const values = {
      serviceId: server.id,
      cursor: {},
      lastTriedAt: at,
      lastSyncAt: at,
      error: o.error ?? null,
      updatedAt: at,
    };
    await handle.db
      .insert(t.seasonFollowSync)
      .values(values)
      .onConflictDoUpdate({ target: t.seasonFollowSync.serviceId, set: values });
  };
  for (const s of servers) await read1(s);

  /** An account's standing in one season, as part 1 keeps it. */
  const play = async (
    show: { tvdb: number; tmdb: number; title: string; year: number },
    account: string,
    season: number,
    o: {
      server?: FollowServer;
      state?: "following" | "watching" | "stopped";
      daysAgo?: number;
      episodes?: number[];
      unmatched?: boolean;
    } = {},
  ) => {
    const server = o.server ?? PLEX;
    const at = new Date(now() - (o.daysAgo ?? 120) * DAY).toISOString();
    const state = o.state ?? "stopped";
    const plays = Object.fromEntries((o.episodes ?? [1, 2, 3]).map((e) => [e, Date.parse(at)]));
    const values = {
      serviceId: server.id,
      app: server.app,
      accountId: account,
      accountName: account,
      // A show the server matched to nothing is known there by the server's own id.
      showKey: o.unmatched ? `server:${server.id}:${show.tvdb}` : `tvdb:${show.tvdb}`,
      serverShowId: String(show.tvdb),
      title: show.title,
      year: show.year,
      tvdb: o.unmatched ? null : show.tvdb,
      tmdb: o.unmatched ? null : show.tmdb,
      imdb: null,
      season,
      state,
      finishedBy: state === "following" ? ("last-episode" as const) : null,
      finishedAt: state === "following" ? at : null,
      lastPlayedAt: at,
      plays,
      watched: Object.keys(plays).length,
      total: 10,
      source: server.app === "plex" ? ("plex-history" as const) : ("jellyfin-played" as const),
      updatedAt: at,
    };
    await handle.db
      .insert(t.seasonFollows)
      .values(values)
      .onConflictDoUpdate({
        target: [
          t.seasonFollows.serviceId,
          t.seasonFollows.accountId,
          t.seasonFollows.showKey,
          t.seasonFollows.season,
        ],
        set: values,
      });
  };
  /** Who asked for what in the stand-in Seerr. */
  const asked = (
    list: { show: typeof HARBOR; by: string; daysAgo: number; seasons?: number[] }[],
  ) =>
    media.control({
      showRequests: list.map((r) => ({
        tvdbId: r.show.tvdb,
        tmdbId: r.show.tmdb,
        title: r.show.title,
        by: r.by,
        daysAgo: r.daysAgo,
        ...(r.seasons ? { seasons: r.seasons } : {}),
      })),
    });
  const sonarrSeries = (title: string) => sonarr.series().find((s) => s.title === title);
  const files = async (seriesId: number) =>
    (await (
      await sonarr.fetch(`http://10.0.0.6:8990/api/v3/episodefile?seriesId=${seriesId}`, {
        method: "GET",
        headers: {},
        signal: AbortSignal.timeout(5000),
      })
    ).json()) as { id: number; seasonNumber: number; size: number }[];
  const seerrHas = async (requestId: number) =>
    (
      await media.fetch(`http://10.0.0.5:5055/api/v1/request/${requestId}`, {
        method: "GET",
        headers: {},
        signal: AbortSignal.timeout(5000),
      })
    ).ok;
  const sheet = async () => {
    const v = await stale.view();
    return v.sheet ? workspaces.get(v.sheet.workspaceId) : undefined;
  };
  /** The owner's yes to the plan, then the engine runs it to the end. */
  const approveAndRun = async (jobId: string): Promise<Job> => {
    const job = await jobs.get(jobId);
    await jobs.decide(jobId, "approve", job.approval!.fingerprint);
    await jobs.idle();
    return jobs.get(jobId);
  };
  return {
    handle,
    sonarr,
    media,
    stale,
    jobs,
    workspaces,
    texted,
    play,
    asked,
    read1,
    sheet,
    files,
    seerrHas,
    sonarrSeries,
    approveAndRun,
    grabbing,
    unreadable,
    syncs: () => syncs,
    later: (ms: number) => (clock += ms),
    down: (v: boolean) => (sonarrDown = v),
  };
}

/** The usual scene: two shows asked for and never started, one dropped, one downloading. */
async function scene(opts: Parameters<typeof setup>[0] = {}) {
  const s = await setup(opts);
  s.asked([
    { show: HARBOR, by: "jordan_p", daysAgo: 200 },
    { show: COPPER, by: "jordan_p", daysAgo: 200 },
    { show: NORTH, by: "Morgan", daysAgo: 150 },
  ]);
  // Somebody got three episodes into Small Hours four months ago and stopped.
  await s.play(SMALL, "kim_w", 1);
  return s;
}

describe("the look", () => {
  it("lays the stale shows out in ONE sheet: who asked, counts of who watched, what comes back", async () => {
    const s = await scene();
    const out = await s.stale.look();
    expect(out.shows).toBe(3);
    const sheet = (await s.sheet())!;
    expect(sheet.id).toBe(out.workspaceId);
    expect(sheet.conversationId).toBeUndefined();
    expect(sheet.spec.layout).toEqual({ kind: "stale-shows" });
    expect(sheet.spec.title).toBe("Shows nobody is watching");
    // The most space first.
    expect(sheet.spec.items.map((i) => i.values.title)).toEqual([
      "Night Harbor",
      "Small Hours",
      "Northwind",
    ]);
    const harbor = sheet.spec.items.find((i) => i.id === HARBOR.id)!;
    expect(harbor.values).toMatchObject({
      title: "Night Harbor",
      year: 2019,
      requester: "jordan_p (Seerr)",
      lastWatched: null,
      accounts: 0,
      episodes: 0,
      bytes: Math.round(4.2 * GB) * 12,
      reason: "never-started",
      showKey: "tvdb:70001",
      sonarr: SONARR.id,
      seriesId: 1,
    });
    expect(String(harbor.values.added)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const small = sheet.spec.items.find((i) => i.id === SMALL.id)!;
    expect(small.values).toMatchObject({
      requester: null,
      accounts: 1,
      episodes: 3,
      reason: "dropped",
      // Season 1 was started; season 2 is on disk and nobody reached it; season 3 has no files.
      unreached: "2",
      unreachedBytes: Math.round(1.1 * GB) * 9,
    });
    expect(String(small.values.lastWatched)).toMatch(/^\d{4}-/);
    // The whole show when nobody started it, the seasons nobody reached when somebody did.
    expect(sheet.spec.suggested).toEqual({
      [HARBOR.id]: "whole",
      [SMALL.id]: "seasons",
      [NORTH.id]: "whole",
    });
    expect(sheet.spec.description).toMatch(
      /^3 shows nobody is watching, about 65\.5 GB to get back\. Untick a show to keep it/,
    );
    expect(sheet.spec.description).toContain("Nothing is removed before that.");
    // Counts, never who watched: the account's name is nowhere in what is laid out.
    expect(JSON.stringify(sheet)).not.toContain("kim_w");
    expect(JSON.stringify(await s.stale.view())).not.toContain("kim_w");
    // The Copper Line was asked for and never started too, but Sonarr is downloading it now.
    expect(sheet.spec.items.some((i) => i.id === COPPER.id)).toBe(false);
    // Nothing on any app changed.
    expect(s.sonarr.series()).toHaveLength(4);
    expect(await s.seerrHas(700)).toBe(true);
  });

  it("fills the same sheet again while no plan was made from it, keeping the owner's choices", async () => {
    const s = await scene();
    const first = await s.stale.look();
    await s.stale.choose(first.workspaceId!, NORTH.id, "files");
    // Somebody starts Night Harbor: it leaves the sheet at the next look.
    await s.play(HARBOR, "sam", 1, { state: "watching", daysAgo: 1 });
    const again = await s.stale.look();
    expect(again.workspaceId).toBe(first.workspaceId);
    const sheet = (await s.sheet())!;
    expect(sheet.spec.items.map((i) => i.id)).toEqual([SMALL.id, NORTH.id]);
    expect(sheet.selections).toEqual({ [NORTH.id]: "files" });
    expect((await s.workspaces.list()).length).toBe(1);
  });

  it("takes an untouched sheet away when nothing is stale any more", async () => {
    const s = await scene();
    const first = await s.stale.look();
    for (const show of [HARBOR, SMALL, NORTH])
      await s.play(show, "sam", 1, { state: "watching", daysAgo: 1 });
    const out = await s.stale.look();
    expect(out).toMatchObject({ shows: 0 });
    expect(out.result).toMatch(/^Nothing stale/);
    await expect(s.workspaces.get(first.workspaceId!)).rejects.toThrow(/gone/);
    expect((await s.stale.view()).sheet).toBeUndefined();
  });

  it("decides nothing when a media server has not been read lately, or could not be", async () => {
    const s = await scene({ servers: [PLEX, JELLYFIN] });
    await s.read1(JELLYFIN, { hoursAgo: 50 });
    const out = await s.stale.look();
    expect(out).toMatchObject({ shows: 0 });
    expect(out.result).toBe(
      "Hearth has not read Den Jellyfin's watch history lately, so it cannot say what nobody is watching.",
    );
    expect(await s.sheet()).toBeUndefined();
    await s.read1(JELLYFIN, { error: "It answered 502." });
    expect((await s.stale.look()).shows).toBe(0);
    await s.read1(JELLYFIN);
    expect((await s.stale.look()).shows).toBe(3);
  });

  it("leaves a Sonarr that does not answer out, and says so", async () => {
    const s = await scene();
    s.down(true);
    const out = await s.stale.look();
    expect(out.shows).toBe(0);
    expect(out.result).toContain("Sonarr did not answer");
    expect(await s.sheet()).toBeUndefined();
  });

  it("names whoever texted for a show on the Request line", async () => {
    const s = await scene();
    s.texted.push({
      tmdbId: NORTH.tmdb,
      by: "Dana",
      at: new Date(Date.now() - 150 * DAY).toISOString(),
      poster: "/north.jpg",
    });
    await s.stale.look();
    const north = (await s.sheet())!.spec.items.find((i) => i.id === NORTH.id)!;
    expect(north.values.requester).toBe("Dana (Request line), Morgan (Seerr)");
    expect(north.values.poster).toBe("/north.jpg");
    // The others get TMDB's poster through the request app.
    const harbor = (await s.sheet())!.spec.items.find((i) => i.id === HARBOR.id)!;
    expect(harbor.values.poster).toBe("/poster5001.jpg");
  });
});

describe("what is never on the sheet", () => {
  const titles = async (s: Awaited<ReturnType<typeof scene>>) => {
    await s.stale.look();
    return ((await s.sheet())?.spec.items ?? []).map((i) => String(i.values.title));
  };

  it("a show anybody is watching, on any server, under any account", async () => {
    const s = await scene({ servers: [PLEX, JELLYFIN] });
    await s.play(HARBOR, "owner", 1, { server: JELLYFIN, state: "watching", daysAgo: 3 });
    expect(await titles(s)).toEqual(["Small Hours", "Northwind"]);
  });

  it("a show a media server knows only by name, when somebody is watching it there", async () => {
    const s = await scene();
    await s.play(NORTH, "sam", 1, { state: "watching", daysAgo: 2, unmatched: true });
    expect(await titles(s)).toEqual(["Night Harbor", "Small Hours"]);
  });

  it("a show asked for again within the grace period, and one nobody asked for", async () => {
    const s = await scene();
    s.asked([
      { show: HARBOR, by: "jordan_p", daysAgo: 5 },
      { show: COPPER, by: "jordan_p", daysAgo: 200 },
    ]);
    // Northwind is not asked for any more: the owner's own show, never started, is left alone.
    expect(await titles(s)).toEqual(["Small Hours"]);
  });

  it("a show with a new season waiting for the owner's OK, or approved", async () => {
    const s = await scene();
    const at = new Date().toISOString();
    await s.handle.db.insert(t.seasonNews).values({
      showKey: "tvdb:70003",
      season: 3,
      title: "Small Hours",
      tvdb: 70003,
      lastFollowed: 2,
      status: "ask",
      card: "waiting",
      checkedAt: at,
      updatedAt: at,
    });
    expect(await titles(s)).toEqual(["Night Harbor", "Northwind"]);
  });

  it("a show somebody finished the latest season of", async () => {
    const s = await scene();
    await s.play(SMALL, "sam", 2, { state: "following", daysAgo: 200 });
    expect(await titles(s)).toEqual(["Night Harbor", "Northwind"]);
  });

  it("anything downloading now", async () => {
    const s = await scene();
    s.grabbing.add(4);
    expect(await titles(s)).toEqual(["Night Harbor", "Small Hours"]);
  });
});

describe("Keep", () => {
  it("is remembered at once, never suggested again, and undone from the Kept list", async () => {
    const s = await scene();
    const out = await s.stale.look();
    const view = await s.stale.choose(out.workspaceId!, HARBOR.id, "keep");
    expect(view.selections).toEqual({ [HARBOR.id]: "keep" });
    expect((await s.stale.view()).kept).toMatchObject([
      { showKey: "tvdb:70001", title: "Night Harbor", year: 2019 },
    ]);
    // The next look: it is not suggested again.
    await s.stale.look();
    expect((await s.sheet())!.spec.items.map((i) => i.id)).toEqual([SMALL.id, NORTH.id]);
    s.later(8 * DAY);
    await s.read1(PLEX);
    await s.stale.tick();
    expect((await s.sheet())!.spec.items.map((i) => i.id)).toEqual([SMALL.id, NORTH.id]);
    // Undone in the Kept list: suggested again.
    await s.stale.setKept({ showKey: "tvdb:70001" }, false);
    expect((await s.stale.view()).kept).toEqual([]);
    await s.stale.look();
    expect((await s.sheet())!.spec.items.map((i) => i.id)).toContain(HARBOR.id);
  });

  it("ticking a show again takes it off the Kept list, and the list's undo resets the sheet's row", async () => {
    const s = await scene();
    const out = await s.stale.look();
    await s.stale.choose(out.workspaceId!, NORTH.id, "keep");
    await s.stale.choose(out.workspaceId!, NORTH.id, "files");
    expect((await s.stale.view()).kept).toEqual([]);
    await s.stale.choose(out.workspaceId!, NORTH.id, "keep");
    await s.stale.setKept({ showKey: "tvdb:70004" }, false);
    // Back to the sheet's own suggestion.
    expect((await s.sheet())!.selections).toEqual({});
  });

  it("refuses the seasons nobody reached when every season on disk was started", async () => {
    const s = await scene();
    const out = await s.stale.look();
    await expect(s.stale.choose(out.workspaceId!, HARBOR.id, "seasons")).rejects.toThrow(
      /no season nobody reached/,
    );
    await expect(s.stale.choose(out.workspaceId!, "stale:sonarr-1:99", "whole")).rejects.toThrow(
      /not on the sheet/,
    );
  });
});

describe("the settings", () => {
  it("keep each number in its range, and the days decide what is stale", async () => {
    const s = await scene();
    await expect(s.stale.setSettings({ neverStartedDays: 20 })).rejects.toThrow(/30 to 365/);
    await expect(s.stale.setSettings({ lowSpacePercent: 60 })).rejects.toThrow(/0 to 50/);
    await expect(s.stale.setSettings({ graceDays: 3 })).rejects.toThrow(/7 to 180/);
    // Northwind was asked for 150 days ago; with 365 days nothing asked for is stale yet... but
    // the days run from when the show was added, most of a year ago.
    expect(await s.stale.setSettings({ droppedDays: 180 })).toMatchObject({
      neverStartedDays: 90,
      droppedDays: 180,
    });
    await s.stale.look();
    // Small Hours was last watched 120 days ago: not dropped yet with 180 days.
    expect((await s.sheet())!.spec.items.map((i) => i.id)).toEqual([HARBOR.id, NORTH.id]);
  });
});

describe("the timer", () => {
  it("looks once a week", async () => {
    const s = await scene();
    expect(await s.stale.tick()).toMatch(/^3 shows nobody is watching/);
    const first = (await s.stale.view()).lastLookAt!;
    // Ten minutes later: nothing to do.
    s.later(10 * 60_000);
    expect(await s.stale.tick()).toBeUndefined();
    s.later(6 * DAY);
    expect(await s.stale.tick()).toBeUndefined();
    s.later(DAY);
    await s.read1(PLEX);
    expect(await s.stale.tick()).toMatch(/^3 shows/);
    expect((await s.stale.view()).lastLookAt! > first).toBe(true);
    // One sheet all along.
    expect((await s.workspaces.list()).length).toBe(1);
  });

  it("tries again later, not every ten minutes, when it could not look", async () => {
    const s = await scene();
    await s.read1(PLEX, { hoursAgo: 60 });
    expect(await s.stale.tick()).toMatch(/has not read Living Room Plex/);
    s.later(10 * 60_000);
    await s.read1(PLEX);
    expect(await s.stale.tick()).toBeUndefined();
    s.later(6 * 3_600_000);
    await s.read1(PLEX);
    expect(await s.stale.tick()).toMatch(/^3 shows/);
  });

  it("looks when a watched drive drops below the free-space line, after two low readings", async () => {
    let used = 12;
    const s = await scene({
      drives: () => [
        { label: "Film", mount: "/mnt/film", totalTb: 16, usedTb: used },
        { label: "System", mount: "/", totalTb: 1, usedTb: 0.3 },
      ],
    });
    // The weekly look, with room to spare: nothing about a drive.
    await s.stale.tick();
    expect((await s.sheet())!.spec.description).not.toContain("Opened because");
    expect((await s.stale.view()).low).toEqual([]);

    used = 15.2;
    s.later(10 * 60_000);
    // One low reading opens nothing.
    expect(await s.stale.tick()).toBeUndefined();
    expect((await s.stale.view()).low).toEqual([
      { label: "Film", mount: "/mnt/film", freePercent: 5 },
    ]);
    s.later(10 * 60_000);
    expect(await s.stale.tick()).toMatch(/^3 shows/);
    expect((await s.sheet())!.spec.description).toContain(
      "Opened because Film is down to 5% free.",
    );
    // Still low: not again until it has been back above the line.
    s.later(10 * 60_000);
    expect(await s.stale.tick()).toBeUndefined();
    used = 10;
    s.later(10 * 60_000);
    expect(await s.stale.tick()).toBeUndefined();
    used = 15.5;
    s.later(10 * 60_000);
    expect(await s.stale.tick()).toBeUndefined();
    s.later(10 * 60_000);
    expect(await s.stale.tick()).toMatch(/^3 shows/);
    expect((await s.workspaces.list()).length).toBe(1);

    // The owner's line: 3% free is not reached, and 0 switches it off.
    await s.stale.setSettings({ lowSpacePercent: 3 });
    expect((await s.stale.view()).low).toEqual([]);
    await s.stale.setSettings({ lowSpacePercent: 0 });
    expect((await s.stale.view()).low).toEqual([]);
  });
});

describe("the plan", () => {
  it("is ONE plan of the owner's own that waits; each action's steps, in order", async () => {
    const s = await scene();
    const out = await s.stale.look();
    const ws = out.workspaceId!;
    // Night Harbor: the default, the whole show. Small Hours: the default, season 2 only.
    // Northwind: its files only, kept in Sonarr.
    await s.stale.choose(ws, NORTH.id, "files");
    const res = await s.stale.approve(ws);
    expect(res.left).toEqual([]);
    expect(res.summary).toEqual([
      "Night Harbor: removed from Sonarr with its files (50.4 GB).",
      "Small Hours: season 2 deleted (9.9 GB) and no longer monitored; the rest stays.",
      "Northwind: its files deleted (5.2 GB); it stays listed in Sonarr, not monitored.",
    ]);
    const job = await s.jobs.get(res.jobId!);
    expect(job).toMatchObject({
      title: "Remove 3 shows nobody is watching (65.5 GB)",
      requestedBy: "you",
      status: "awaiting-approval",
      workspace: { id: ws },
    });
    expect(job.reason).toBe(
      "You went through the shows nobody is watching in the Forge: 3 to remove. About 65.5 GB comes back.",
    );
    expect(job.impact).toContain("checked again just before it goes");
    expect(job.steps.map((x) => [x.itemId, x.kind, x.label])).toEqual([
      [HARBOR.id, "app-arr-delete", "Remove Night Harbor (2019) from Sonarr and delete its files"],
      [HARBOR.id, "app-seerr-remove", "Clear Night Harbor in Seerr, so it can be requested again"],
      [SMALL.id, "app-arr-edit", 'Change the series "Small Hours (2021)" in Sonarr'],
      [
        SMALL.id,
        "app-sonarr-delete-file",
        "Delete 9 episode files (9.9 GB) of Small Hours: season 2, in Sonarr",
      ],
      // Northwind is not monitored already, so there is nothing to stop monitoring.
      [
        NORTH.id,
        "app-sonarr-delete-file",
        "Delete 4 episode files (5.2 GB) of Northwind: all its files, in Sonarr",
      ],
      [NORTH.id, "app-seerr-remove", "Clear Northwind in Seerr, so it can be requested again"],
    ]);
    const edit = job.steps[2]!.change!.settings;
    expect(edit).toEqual([
      expect.objectContaining({ name: "Small Hours (2021): Monitored seasons" }),
    ]);
    // Nothing is removed without the approval.
    expect(s.sonarr.series()).toHaveLength(4);
    expect(await s.files(3)).toHaveLength(19);
    expect(await s.seerrHas(700)).toBe(true);

    const done = await s.approveAndRun(res.jobId!);
    expect(done.status).toBe("succeeded");
    expect(done.steps.every((x) => x.status === "succeeded")).toBe(true);
    // Whole show: gone from Sonarr with its files, and Seerr has no request for it any more.
    expect(s.sonarrSeries("Night Harbor")).toBeUndefined();
    expect(await s.files(1)).toEqual([]);
    expect(await s.seerrHas(700)).toBe(false);
    // The seasons nobody reached: season 2's files gone and unticked; season 1 untouched.
    const small = await s.files(3);
    expect(small.map((f) => f.seasonNumber)).toEqual(Array.from({ length: 10 }, () => 1));
    expect(
      (
        s.sonarrSeries("Small Hours")!.seasons as { seasonNumber: number; monitored: boolean }[]
      ).map((x) => [x.seasonNumber, x.monitored]),
    ).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    // Files only: still listed, not monitored, nothing on disk, and requestable again.
    expect(s.sonarrSeries("Northwind")).toMatchObject({ monitored: false });
    expect(await s.files(4)).toEqual([]);
    expect(await s.seerrHas(702)).toBe(false);
    // The Copper Line was never on the sheet: untouched, its request too.
    expect(await s.files(2)).toHaveLength(13);
    expect(await s.seerrHas(701)).toBe(true);
    // The sheet shows each show's result, and the space really freed.
    const sheet = await s.workspaces.get(ws);
    expect(sheet.plans?.[0]).toMatchObject({
      status: "succeeded",
      counts: expect.objectContaining({ done: 3 }),
      // Night Harbor's 12 files went with the show; season 2 of Small Hours; Northwind's 4.
      freedBytes: Math.round(4.2 * GB) * 12 + Math.round(1.1 * GB) * 9 + Math.round(1.3 * GB) * 4,
    });
  });

  it("stops monitoring a monitored show first when only its files go", async () => {
    const s = await scene();
    const out = await s.stale.look();
    await s.stale.choose(out.workspaceId!, HARBOR.id, "files");
    await s.stale.choose(out.workspaceId!, SMALL.id, "keep");
    await s.stale.choose(out.workspaceId!, NORTH.id, "keep");
    const res = await s.stale.approve(out.workspaceId!);
    const job = await s.jobs.get(res.jobId!);
    expect(job.reason).toContain("1 to remove, 2 kept");
    expect(job.steps.map((x) => x.label)).toEqual([
      "Stop monitoring Night Harbor in Sonarr",
      "Delete 12 episode files (50.4 GB) of Night Harbor: all its files, in Sonarr",
      "Clear Night Harbor in Seerr, so it can be requested again",
    ]);
    const done = await s.approveAndRun(res.jobId!);
    expect(done.status).toBe("succeeded");
    expect(s.sonarrSeries("Night Harbor")).toMatchObject({ monitored: false });
    expect(await s.files(1)).toEqual([]);
    // The kept ones are untouched and on the Kept list.
    expect(await s.files(3)).toHaveLength(19);
    expect((await s.stale.view()).kept.map((k) => k.title).sort()).toEqual([
      "Northwind",
      "Small Hours",
    ]);
  });

  it("clears only a request for the seasons that went, when seasons go", async () => {
    const s = await scene();
    s.asked([
      { show: SMALL, by: "Morgan", daysAgo: 300, seasons: [1] },
      { show: SMALL, by: "jordan_p", daysAgo: 250, seasons: [2] },
    ]);
    const out = await s.stale.look();
    expect((await s.sheet())!.spec.items.map((i) => i.id)).toEqual([SMALL.id]);
    const res = await s.stale.approve(out.workspaceId!);
    const job = await s.jobs.get(res.jobId!);
    expect(job.steps.map((x) => x.label)).toEqual([
      'Change the series "Small Hours (2021)" in Sonarr',
      "Delete 9 episode files (9.9 GB) of Small Hours: season 2, in Sonarr",
      "Remove jordan_p's request for Small Hours from Seerr, so it can be requested again",
    ]);
    expect((await s.approveAndRun(res.jobId!)).status).toBe("succeeded");
    // Season 1's request stays; season 2's is gone, so season 2 can be asked for again.
    expect(await s.seerrHas(700)).toBe(true);
    expect(await s.seerrHas(701)).toBe(false);
  });

  it("refuses when every show is unticked, and leaves out a show watched before Approve", async () => {
    const s = await scene();
    const out = await s.stale.look();
    const ws = out.workspaceId!;
    for (const id of [HARBOR.id, SMALL.id, NORTH.id]) await s.stale.choose(ws, id, "keep");
    await expect(s.stale.approve(ws)).rejects.toThrow(/nothing to remove/);
    await s.stale.choose(ws, HARBOR.id, "whole");
    await s.stale.choose(ws, NORTH.id, "whole");
    // Somebody starts Night Harbor before the owner presses Approve.
    await s.play(HARBOR, "sam", 1, { state: "watching", daysAgo: 0 });
    const before = s.syncs();
    const res = await s.stale.approve(ws);
    // The media servers were read first.
    expect(s.syncs()).toBe(before + 1);
    expect(res.left).toEqual([
      "Night Harbor: left alone, because it was watched since the sheet was made.",
    ]);
    const job = await s.jobs.get(res.jobId!);
    expect(job.title).toBe("Remove 1 show nobody is watching (5.2 GB)");
    expect(job.steps.every((x) => x.itemId === NORTH.id)).toBe(true);
    // A media server that cannot be read: no plan is made at all.
    s.unreadable.push("Living Room Plex");
    await expect(s.stale.approve(ws)).rejects.toThrow(/could not read Living Room Plex/);
  });

  it("checks each show again before its step: watched since or downloading now is skipped, and said", async () => {
    const s = await scene();
    const out = await s.stale.look();
    const res = await s.stale.approve(out.workspaceId!);
    // After the plan was made and before it runs: sam watches an episode of Night Harbor, and
    // Sonarr starts downloading Northwind.
    await s.play(HARBOR, "sam", 1, { state: "stopped", daysAgo: 0, episodes: [1] });
    s.grabbing.add(4);
    const done = await s.approveAndRun(res.jobId!);
    expect(done.status).toBe("partial");
    const by = (id: string) => done.steps.filter((x) => x.itemId === id);
    expect(by(HARBOR.id).map((x) => [x.status, x.result])).toEqual([
      ["skipped", "Skipped: It was watched since the sheet was made. Nothing was done to it."],
      [
        "skipped",
        "Skipped: An earlier step for this item did not complete. Nothing was done to it.",
      ],
    ]);
    expect(by(SMALL.id).every((x) => x.status === "succeeded")).toBe(true);
    expect(by(NORTH.id)[0]).toMatchObject({
      status: "skipped",
      result: "Skipped: It is downloading now. Nothing was done to it.",
    });
    expect(done.summary).toMatch(/2 of 6 done and verified, 4 skipped \(nothing done to them\)/);
    // The skipped shows are exactly as they were, their requests too.
    expect(s.sonarrSeries("Night Harbor")).toBeDefined();
    expect(await s.files(1)).toHaveLength(12);
    expect(await s.files(4)).toHaveLength(4);
    expect(await s.seerrHas(700)).toBe(true);
    expect(await s.files(3)).toHaveLength(10);
    // The sheet says which were skipped and why.
    const sheet = await s.workspaces.get(out.workspaceId!);
    expect(sheet.plans?.[0]?.items[HARBOR.id]).toMatchObject({ status: "skipped" });
    expect(sheet.plans?.[0]?.items[HARBOR.id]?.result).toContain("watched since the sheet");
    expect(sheet.plans?.[0]?.items[SMALL.id]).toMatchObject({ status: "done" });
  });

  it("skips a show the owner kept, or one with a new season approved, after the plan was made", async () => {
    const s = await scene();
    const out = await s.stale.look();
    const res = await s.stale.approve(out.workspaceId!);
    await s.stale.choose(out.workspaceId!, HARBOR.id, "keep");
    const at = new Date().toISOString();
    await s.handle.db.insert(t.seasonNews).values({
      showKey: "tvdb:70004",
      season: 2,
      title: "Northwind",
      tvdb: 70004,
      lastFollowed: 1,
      status: "ask",
      card: "approved",
      checkedAt: at,
      updatedAt: at,
    });
    const done = await s.approveAndRun(res.jobId!);
    expect(done.status).toBe("partial");
    expect(done.steps.find((x) => x.itemId === HARBOR.id)!.result).toBe(
      'Skipped: You changed it to "Keep" after this plan was made. Nothing was done to it.',
    );
    expect(done.steps.find((x) => x.itemId === NORTH.id)!.result).toBe(
      "Skipped: A new season of it is waiting for your OK or was approved. Nothing was done to it.",
    );
    expect(s.sonarr.series()).toHaveLength(4);
  });

  it("skips everything when a media server cannot be read as the plan starts", async () => {
    const s = await scene();
    const out = await s.stale.look();
    const res = await s.stale.approve(out.workspaceId!);
    s.unreadable.push("Living Room Plex");
    const before = s.syncs();
    const done = await s.approveAndRun(res.jobId!);
    expect(done.status).toBe("failed");
    expect(done.steps[0]!.result).toContain(
      "Hearth could not read Living Room Plex just now, so it cannot be sure nobody watched it since.",
    );
    // Read once for the plan, not once a show.
    expect(s.syncs()).toBe(before + 1);
    expect(s.sonarr.series()).toHaveLength(4);
    expect(await s.files(3)).toHaveLength(19);
  });

  it("is one review at a time: a second Approve replaces a waiting plan, and a look waits for it", async () => {
    const s = await scene();
    const out = await s.stale.look();
    const first = await s.stale.approve(out.workspaceId!);
    await s.stale.choose(out.workspaceId!, NORTH.id, "keep");
    const second = await s.stale.approve(out.workspaceId!);
    expect((await s.jobs.get(first.jobId!)).status).toBe("cancelled");
    expect((await s.jobs.get(second.jobId!)).status).toBe("awaiting-approval");
    // While that plan waits, a look leaves the list alone, and the card still opens it.
    const waiting = await s.stale.look();
    expect(waiting).toMatchObject({ workspaceId: out.workspaceId, blocked: true });
    expect(waiting.result).toMatch(/has a plan waiting for you/);
    expect((await s.stale.view()).sheet?.workspaceId).toBe(out.workspaceId);
    expect((await s.workspaces.list()).length).toBe(1);
    // Declined: nothing changed, and the next look makes a new list.
    await s.jobs.decide(second.jobId!, "decline");
    expect(s.sonarr.series()).toHaveLength(4);
    const again = await s.stale.look();
    expect(again.workspaceId).not.toBe(out.workspaceId);
    expect(again.shows).toBe(2);
  });
});

describe("the season files step (app-sonarr-delete-file by series and seasons)", () => {
  const ops = () => {
    const sonarr = fakeSonarr();
    const handle = {
      db: { insert: () => ({ values: async () => undefined }) },
    } as unknown as DbHandle;
    return { sonarr, media: new MediaOperations(handle, broker, sonarr.fetch) };
  };
  const step = (params: StepParams | undefined, change: PlannedStep["change"]) => ({
    kind: "app-sonarr-delete-file" as const,
    serviceId: SONARR.id,
    requestedBy: "you" as const,
    params,
    change,
  });

  it("states what goes and where, deletes in one call, and reads back", async () => {
    const { sonarr, media } = ops();
    const p = await media.plan(
      "app-sonarr-delete-file",
      sonarrSvc,
      { seriesId: 3, seasons: "2" },
      base,
    );
    expect(p.label).toBe("Delete 9 episode files (9.9 GB) of Small Hours: season 2, in Sonarr");
    expect(p.change?.settings).toEqual([
      { name: "Small Hours: season 2", before: "9 episode files, 9.9 GB", after: "Deleted" },
      {
        name: "Where they go",
        before: "On disk",
        after: "none: Sonarr deletes files permanently",
      },
      {
        name: "Afterwards",
        before: "On disk",
        after:
          "No files, and Sonarr still monitors some of these episodes, so it will search for them again",
      },
    ]);
    expect(p.params).toMatchObject({ seriesId: 3, title: "Small Hours", seasons: "2" });
    const out = await media.run(step(p.params, p.change), sonarrSvc);
    expect(out).toMatchObject({ ok: true, freedBytes: Math.round(1.1 * GB) * 9 });
    expect(out.result).toMatch(
      /^Deleted 9 episode files \(9\.9 GB\) of Small Hours, season 2, verified: Sonarr no longer has them\./,
    );
    const eps = sonarr.episodes().filter((e) => e.seriesId === 3);
    expect(eps.filter((e) => e.seasonNumber === 2 && e.hasFile)).toEqual([]);
    expect(eps.filter((e) => e.seasonNumber === 1 && e.hasFile)).toHaveLength(10);
    // Run again: nothing left to delete, and nothing breaks.
    expect(await media.run(step(p.params, p.change), sonarrSvc)).toMatchObject({
      ok: true,
      result: expect.stringMatching(/already has no files in season 2/),
    });
  });

  it("takes every file with seasons all, and says when Sonarr will not look again", async () => {
    const { sonarr, media } = ops();
    const p = await media.plan(
      "app-sonarr-delete-file",
      sonarrSvc,
      { seriesId: 4, seasons: "all" },
      base,
    );
    expect(p.label).toBe("Delete 4 episode files (5.2 GB) of Northwind: all its files, in Sonarr");
    expect(p.change?.settings[2]?.after).toBe(
      "No files, and Sonarr does not search for them (not monitored). Northwind stays listed",
    );
    expect(await media.run(step(p.params, p.change), sonarrSvc)).toMatchObject({ ok: true });
    expect(sonarr.series().find((x) => x.id === 4)).toMatchObject({
      statistics: expect.objectContaining({ episodeFileCount: 0 }),
    });
  });

  it("deletes nothing when a file arrived in those seasons since the plan", async () => {
    const { sonarr, media } = ops();
    const p = await media.plan(
      "app-sonarr-delete-file",
      sonarrSvc,
      { seriesId: 3, seasons: "2,3" },
      base,
    );
    // Season 2's missing episode is downloaded and imported meanwhile.
    sonarr.importEpisode(70003, 2, 10);
    const out = await media.run(step(p.params, p.change), sonarrSvc);
    expect(out).toMatchObject({ ok: false, stale: true });
    expect(out.result).toBe(
      "1 episode file of Small Hours arrived in seasons 2 and 3 since this plan was approved. Nothing was deleted; plan it again.",
    );
    expect(sonarr.episodes().filter((e) => e.seriesId === 3 && e.hasFile)).toHaveLength(20);
  });

  it("refuses a plan for seasons with no files, an unknown series, or no seasons", async () => {
    const { media } = ops();
    await expect(
      media.plan("app-sonarr-delete-file", sonarrSvc, { seriesId: 3, seasons: "3" }, base),
    ).rejects.toThrow("Small Hours has no files in season 3 in Sonarr.");
    await expect(
      media.plan("app-sonarr-delete-file", sonarrSvc, { seriesId: 99, seasons: "1" }, base),
    ).rejects.toThrow("Sonarr has no series #99.");
    // Without seasons it is the one-file step, which needs its file.
    await expect(
      media.plan("app-sonarr-delete-file", sonarrSvc, { seriesId: 3 }, base),
    ).rejects.toThrow(/Say which file/);
  });

  it("a series that was renamed or removed since is left alone", async () => {
    const { sonarr, media } = ops();
    const p = await media.plan(
      "app-sonarr-delete-file",
      sonarrSvc,
      { seriesId: 4, seasons: "all" },
      base,
    );
    await sonarr.fetch("http://10.0.0.6:8990/api/v3/series/4", {
      method: "DELETE",
      headers: {},
      signal: AbortSignal.timeout(5000),
    });
    expect(await media.run(step(p.params, p.change), sonarrSvc)).toMatchObject({
      ok: false,
      stale: true,
      result: "Northwind is no longer in Sonarr. Nothing was deleted.",
    });
  });
});

describe("clearing a title in Seerr so it can be requested again (app-seerr-remove, clear)", () => {
  const handle = {
    db: { insert: () => ({ values: async () => undefined }) },
  } as unknown as DbHandle;
  const scene2 = () => {
    const media = fakeMedia();
    media.control({
      showRequests: [
        { tvdbId: 70001, tmdbId: 5001, title: "Night Harbor", by: "jordan_p", daysAgo: 200 },
        {
          tvdbId: 70003,
          tmdbId: 5003,
          title: "Small Hours",
          by: "Morgan",
          daysAgo: 90,
          seasons: [2],
        },
      ],
    });
    const ops = new SeerrOperations(handle, broker, media.fetch);
    const has = async (id: number) =>
      (
        await media.fetch(`http://10.0.0.5:5055/api/v1/request/${id}`, {
          method: "GET",
          headers: {},
          signal: AbortSignal.timeout(5000),
        })
      ).ok;
    const run = (params: StepParams | undefined) =>
      ops.run(
        { kind: "app-seerr-remove", serviceId: SEERR.id, requestedBy: "you", params },
        seerrSvc,
      );
    return { media, ops, has, run };
  };

  it("clears the title with its requests (Seerr's Clear Data), marking nothing as in the library", async () => {
    const { ops, has, run } = scene2();
    const p = await ops.plan(
      "app-seerr-remove",
      seerrSvc,
      { requestId: 700, clear: "title" },
      base,
    );
    expect(p.label).toBe("Clear Night Harbor in Seerr, so it can be requested again");
    expect(p.params).toEqual({
      requestId: 700,
      title: "Night Harbor",
      clear: "title",
      mediaId: 900,
    });
    expect(p.change?.settings).toEqual([
      {
        name: "Night Harbor in Seerr",
        before: "Already in the library (asked for by jordan_p)",
        after:
          "Cleared, with every request for it: Seerr shows it as not requested, so anyone can ask for it again",
      },
    ]);
    expect(await run(p.params)).toMatchObject({
      ok: true,
      result:
        "Cleared Night Harbor in Seerr, verified: its requests are gone, so it can be requested again.",
    });
    expect(await has(700)).toBe(false);
    // The other show's request is untouched.
    expect(await has(701)).toBe(true);
    // Run again: already gone, and nothing breaks.
    expect(await run(p.params)).toMatchObject({ ok: true });
  });

  it("removes one request without marking the title as in the library", async () => {
    const { ops, has, run } = scene2();
    const p = await ops.plan(
      "app-seerr-remove",
      seerrSvc,
      { requestId: 701, clear: "request" },
      base,
    );
    expect(p.label).toBe(
      "Remove Morgan's request for Small Hours from Seerr, so it can be requested again",
    );
    expect(p.params).toEqual({ requestId: 701, title: "Small Hours", clear: "request" });
    expect(await run(p.params)).toMatchObject({ ok: true });
    expect(await has(701)).toBe(false);
  });
});

describe("who may read and change it", () => {
  it("Ember reads the counts, changes a setting or the Kept list only through a plan, and never reads who watched", () => {
    expect(emberRefusal("GET", "/api/stale-shows")).toBeUndefined();
    // Looking fills the Forge sheet and changes nothing on any app: Ember may do it when asked.
    expect(emberRefusal("POST", "/api/stale-shows/look")).toBeUndefined();
    for (const path of ["settings", "keep", "choose", "approve"])
      expect(emberRefusal("POST", `/api/stale-shows/${path}`)).toMatch(/plan the owner approves/);
    expect(emberRefusal("GET", "/api/season-follows")).toBeDefined();
  });
});

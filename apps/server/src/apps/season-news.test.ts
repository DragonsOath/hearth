import path from "node:path";
import { describe, expect, it } from "vitest";
import { NEW_SEASONS, type ActionKind, type Job } from "@dragon-control/core";
import { emberRefusal, planRefusal } from "../agent/hearth-api";
import { SERVER_ROOT } from "../config";
import type { CredentialBroker } from "../credentials/broker";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import type { NewJob } from "../jobs/engine";
import type { PlannedStep } from "../jobs/operations";
import { friendlyDate, type TitleDetails } from "../texts/service";
import { ArrResourceOperations } from "./arr-resource-operations";
import { fakeJellyfin } from "./fake-jellyfin";
import { fakePlex } from "./fake-plex";
import { fakeSonarr } from "./fake-sonarr";
import { HomeRows } from "./home-rows";
import { jellyfinCall } from "./jellyfin";
import { MediaOperations } from "./media-operations";
import type { FollowServer } from "./season-follows";
import { SeasonNews, seasonCard } from "./season-news";
import { publishCollectionRow, type RowCall } from "./season-row-jellyfin";

// Season following, part 2 (docs/design/SEASON_FOLLOWING.md): the daily check of followed shows,
// the owner's one approval card per new season, and the New seasons row. Against the stand-in
// Sonarr, Plex, Jellyfin and Emby; the card's steps are planned and run by the real step code.

const DAY = 86_400_000;
const HOUR = 3_600_000;
const PLEX: FollowServer = { id: "plex-1", name: "Living Room Plex", app: "plex" };
const JELLYFIN: FollowServer = { id: "jf-1", name: "Den Jellyfin", app: "jellyfin" };
const EMBY: FollowServer = { id: "emby-1", name: "Attic Emby", app: "emby" };
const SONARR = { id: "sonarr-1", name: "Sonarr" };
const svc = { ...SONARR, localUrl: "http://10.0.0.6:8990", hostId: "h1" };

interface Show {
  showKey: string;
  serverShowId: string;
  title: string;
  year: number;
  tvdb: number;
  tmdb: number;
}
/** In the stand-in Sonarr: two seasons on disk and a third, aired, with no files. */
const SMALL: Show = {
  showKey: "tvdb:70003",
  serverShowId: "300",
  title: "Small Hours",
  year: 2021,
  tvdb: 70003,
  tmdb: 5003,
};
/** In the stand-in Sonarr: two seasons, still running. */
const COPPER: Show = {
  showKey: "tvdb:70002",
  serverShowId: "301",
  title: "The Copper Line",
  year: 2023,
  tvdb: 70002,
  tmdb: 5002,
};
/** In the stand-in Sonarr: two seasons, ended. */
const HARBOR: Show = {
  showKey: "tvdb:70001",
  serverShowId: "302",
  title: "Night Harbor",
  year: 2019,
  tvdb: 70001,
  tmdb: 5001,
};
/** On the stand-in Plex (seasons 1 and 2), and not in Sonarr: its search finds three seasons. */
const SIGNAL: Show = {
  showKey: "tvdb:990200",
  serverShowId: "200",
  title: "Signal Hill",
  year: 2018,
  tvdb: 990200,
  tmdb: 880200,
};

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
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The owner's date, as the service works it out. */
const localDay = (ms = Date.now()) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const details = (seasons: (string | null)[], showStatus = "Returning Series"): TitleDetails => ({
  title: "A show",
  status: "partly available",
  showStatus,
  seasons: seasons.map((airDate, i) => ({
    number: i + 1,
    status: "unknown",
    ...(airDate ? { airDate } : {}),
  })),
});

async function setup(
  opts: { servers?: FollowServer[]; sonarr?: boolean; homeRows?: string[] } = {},
) {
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
    id: PLEX.id,
    name: PLEX.name,
    category: "media",
    hostId: "h1",
    kind: "container",
    image: "plexinc/pms-docker",
    localUrl: "http://10.0.0.9:32400",
    health: "healthy",
    autonomyArea: "media",
  });
  const sonarr = fakeSonarr();
  const plex = fakePlex();
  const jellyfin = fakeJellyfin();
  const emby = fakeJellyfin({ emby: true });
  const homeRows = new HomeRows(
    handle,
    {
      use: (_s: unknown, fn: (c: { value: string }) => unknown) => fn({ value: "e2e-plex-token" }),
    } as unknown as CredentialBroker,
    plex.fetch,
  );
  const servers = opts.servers ?? [PLEX];
  const setUp = new Set(opts.homeRows ?? servers.map((s) => s.id));
  const tmdb = new Map<number, TitleDetails>();
  let clock = 0;
  let sonarrDown = false;
  const arrCalls: string[] = [];

  // Hearth's plans, small: each step is planned and run by the real step code, in order.
  const media = new MediaOperations(handle, broker, sonarr.fetch, undefined, async () => undefined);
  const arr = new ArrResourceOperations(handle, broker, sonarr.fetch);
  const isMedia = (kind: ActionKind) => kind === "app-sonarr-set-monitored";
  const made: (Job & { input: NewJob; planned: PlannedStep[] })[] = [];
  const jobs = {
    create: async (input: NewJob) => {
      const planned: PlannedStep[] = [];
      for (const st of input.steps)
        planned.push(
          isMedia(st.kind)
            ? await media.plan(st.kind, svc, st.params, base)
            : await arr.plan(st.kind, "sonarr", svc, st.params, base),
        );
      const job = {
        id: `job-${made.length + 1}`,
        title: input.title,
        reason: input.reason,
        impact: input.impact,
        requestedBy: input.requestedBy,
        status: "awaiting-approval",
        createdAt: new Date().toISOString(),
        steps: planned.map((p, i) => ({ seq: i + 1, label: p.label, ...input.steps[i]! })),
        input,
        planned,
      } as unknown as (typeof made)[number];
      made.push(job);
      return job;
    },
    get: async (id: string) => {
      const job = made.find((j) => j.id === id);
      if (!job) throw new Error("No such plan.");
      return job;
    },
    withdraw: async (id: string, why: string) => {
      const job = made.find((j) => j.id === id);
      if (job?.status !== "awaiting-approval") return;
      job.status = "cancelled";
      job.summary = `${why} Nothing was changed.`;
    },
  };
  const news = new SeasonNews(handle, {
    servers: async () => servers,
    known: async () => servers.map((s) => s.id),
    sonarrs: async () => (opts.sonarr === false ? [] : [SONARR]),
    arrGet: async <T>(_id: string, p: string) => {
      arrCalls.push(p);
      if (sonarrDown) throw new Error("Sonarr answered 502.");
      const r = await sonarr.fetch(`http://10.0.0.6:8990${p}`, {
        method: "GET",
        headers: {},
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`Sonarr answered ${r.status}.`);
      return (await r.json()) as T;
    },
    details: async (id) => tmdb.get(id),
    jobs,
    plexGet: async <T>(_id: string, p: string) => {
      const r = await plex.fetch(`http://plex.test:32400${p}`, {
        method: "GET",
        headers: { Accept: "application/json", "X-Plex-Token": "e2e-season" },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`Plex answered ${r.status} for ${p.split("?")[0]}.`);
      return (await r.json()) as T;
    },
    jellyfinGet: async <T>(id: string, p: string) => {
      const f = id === EMBY.id ? emby : jellyfin;
      const r = await jellyfinCall<T>(f.fetch, "http://jf.test:8096", "e2e-season", "GET", p);
      if (!r.ok) throw new Error(`It answered ${r.status} for ${p.split("?")[0]}.`);
      return r.data;
    },
    plexLibraries: async (id) =>
      new Map(
        (await homeRows.pool(id, true))
          .filter((x) => x.kind === "show")
          .map((x) => [x.id, x.libraryId]),
      ),
    plexPublish: (id, want, drop) => homeRows.publishManaged(id, want, drop),
    jellyfinChange: (id, _purpose, work) => work(callFor(id === EMBY.id ? emby : jellyfin)),
    homeRowsSetUp: async (server) => setUp.has(server.id),
    now: () => Date.now() + clock,
  });

  /** An account's standing in one season, as part 1 keeps it. */
  const follow = async (
    show: Show,
    account: string,
    season: number,
    o: { server?: FollowServer; state?: "following" | "watching"; daysAgo?: number } = {},
  ) => {
    const server = o.server ?? PLEX;
    const at = new Date(Date.now() - (o.daysAgo ?? 5) * DAY).toISOString();
    const state = o.state ?? "following";
    await handle.db.insert(t.seasonFollows).values({
      serviceId: server.id,
      app: server.app,
      accountId: account,
      accountName: account,
      showKey: show.showKey,
      serverShowId: show.serverShowId,
      title: show.title,
      year: show.year,
      tvdb: show.tvdb,
      tmdb: show.tmdb,
      imdb: null,
      season,
      state,
      finishedBy: state === "following" ? "last-episode" : null,
      finishedAt: state === "following" ? at : null,
      lastPlayedAt: at,
      plays: { "1": Date.parse(at) },
      watched: 1,
      total: 1,
      source: server.app === "plex" ? "plex-history" : "jellyfin-played",
      updatedAt: at,
    });
  };
  const run = async (job: (typeof made)[number]) => {
    job.status = "running";
    for (const [i, p] of job.planned.entries()) {
      const kind = job.input.steps[i]!.kind;
      const step = {
        kind,
        serviceId: SONARR.id,
        requestedBy: "you" as const,
        params: p.params,
        change: p.change,
      };
      const out = isMedia(kind) ? await media.run(step, svc) : await arr.run(step, "sonarr", svc);
      if (!out.ok) {
        job.status = "failed";
        job.summary = out.result;
        return;
      }
    }
    job.status = "succeeded";
  };
  return {
    handle,
    sonarr,
    plex,
    jellyfin,
    emby,
    homeRows,
    news,
    tmdb,
    jobs: made,
    arrCalls,
    follow,
    later: (ms: number) => (clock += ms),
    now: () => Date.now() + clock,
    down: (v: boolean) => (sonarrDown = v),
    /** The owner's answer, then the card catches up as it does when a plan changes. */
    async approve(job: (typeof made)[number]) {
      await run(job);
      await news.jobsChanged();
    },
    async decline(job: (typeof made)[number]) {
      job.status = "cancelled";
      job.summary = "You declined it. Nothing was changed.";
      await news.jobsChanged();
    },
    async expire(job: (typeof made)[number]) {
      job.status = "expired";
      await news.jobsChanged();
    },
    /** Sonarr stops monitoring a series: its seasons keep their ticks, as in Sonarr. */
    async unmonitor(id: number) {
      const show = sonarr.series().find((x) => x.id === id)!;
      await sonarr.fetch(`http://10.0.0.6:8990/api/v3/series/${id}`, {
        method: "PUT",
        headers: {},
        body: JSON.stringify({ ...show, monitored: false }),
        signal: AbortSignal.timeout(5000),
      });
    },
    show: async (s: Show) => (await news.view(true)).shows.find((x) => x.showKey === s.showKey),
    row: async (server: FollowServer) =>
      (await news.view(true)).rows.find((x) => x.serviceId === server.id)!,
  };
}

function callFor(f: ReturnType<typeof fakeJellyfin>): RowCall {
  return async <R>(method: "GET" | "POST" | "DELETE", p: string, body?: unknown) => {
    const r = await jellyfinCall<R>(f.fetch, "http://jf.test:8096", "e2e-rows", method, p, body);
    if (!r.ok) throw new Error(`It answered ${r.status} for ${p.split("?")[0]}.`);
    return r.data;
  };
}

describe("a followed show's new season: the owner's card", () => {
  it("asks once, in the owner's words, about a season that has premiered", async () => {
    const s = await setup();
    await s.unmonitor(3);
    // The first to finish is named first.
    await s.follow(SMALL, "Alex", 2, { daysAgo: 4 });
    await s.follow(SMALL, "jordan_p", 2, { daysAgo: 9 });
    await s.follow(SMALL, "Kids", 1);
    const aired = dayOf(Date.now() - 20 * DAY);
    s.tmdb.set(SMALL.tmdb, details(["2021-01-10", "2022-01-09", aired]));

    expect(await s.news.checkAll()).toEqual([]);
    expect(s.jobs).toHaveLength(1);
    const job = s.jobs[0]!;
    expect(job.title).toBe("Monitor and grab season 3 of Small Hours");
    expect(job.reason).toBe(
      `jordan_p and Alex finished Season 2 of Small Hours. Season 3 premiered ${friendlyDate(aired)} (not monitored in Sonarr). Monitor and grab it?`,
    );
    expect(job.impact).toBe(
      "Sonarr monitors season 3 of Small Hours and searches for it now. If you decline, nothing changes and Hearth does not ask about season 3 again.",
    );
    // The owner's own plan: it waits for them whatever Ember is allowed to do alone.
    expect(job.requestedBy).toBe("you");
    expect(job.steps.map((x) => x.label)).toEqual([
      "Monitor season 3 of Small Hours in Sonarr",
      "Search for the season in Sonarr: Small Hours (2021), season 3",
    ]);
    expect(await s.show(SMALL)).toMatchObject({
      season: 3,
      status: "ask",
      phase: "premiered",
      card: "waiting",
      jobId: "job-1",
      followers: ["jordan_p", "Alex"],
      words: `Season 3 premiered ${friendlyDate(aired)}`,
      state: "Waiting for your OK",
    });

    // Never a second card for the same season, however often Hearth looks.
    await s.news.checkAll();
    s.later(DAY);
    await s.news.tick();
    expect(s.jobs).toHaveLength(1);
  });

  it("asks about a season announced with a date: monitor only, nothing to search for yet", async () => {
    const s = await setup();
    await s.follow(COPPER, "sam", 2);
    expect(s.sonarr.addSeason(COPPER.tvdb, { daysOut: 65 })).toBe(3);
    const date = dayOf(Date.now() + 65 * DAY);
    s.tmdb.set(COPPER.tmdb, details(["2023-02-01", "2024-02-07", date]));

    await s.news.checkAll();
    expect(s.jobs).toHaveLength(1);
    expect(s.jobs[0]!.title).toBe("Monitor season 3 of The Copper Line");
    expect(s.jobs[0]!.reason).toBe(
      `sam finished Season 2 of The Copper Line. Season 3 comes out ${friendlyDate(date)} (not monitored in Sonarr). Monitor it so it downloads when it comes out?`,
    );
    expect(s.jobs[0]!.steps.map((x) => x.label)).toEqual([
      "Monitor season 3 of The Copper Line in Sonarr",
    ]);
    expect(await s.show(COPPER)).toMatchObject({
      status: "ask",
      phase: "announced",
      airDate: date,
      words: `Season 3 comes out ${friendlyDate(date)}`,
    });
  });

  it("asks about a season announced with no date yet", async () => {
    const s = await setup();
    await s.follow(COPPER, "sam", 2);
    s.sonarr.addSeason(COPPER.tvdb);
    s.tmdb.set(COPPER.tmdb, details(["2023-02-01", "2024-02-07", null]));
    await s.news.checkAll();
    expect(s.jobs[0]!.reason).toBe(
      "sam finished Season 2 of The Copper Line. Season 3 is announced, with no date yet (not monitored in Sonarr). Monitor it so it downloads when it comes out?",
    );
    expect(s.jobs[0]!.steps).toHaveLength(1);
  });

  it("says premiered today on the day", async () => {
    const s = await setup();
    await s.follow(COPPER, "sam", 2);
    s.sonarr.addSeason(COPPER.tvdb, { daysOut: 0 });
    s.tmdb.set(COPPER.tmdb, details(["2023-02-01", "2024-02-07", localDay()]));
    await s.news.checkAll();
    expect(s.jobs[0]!.reason).toBe(
      "sam finished Season 2 of The Copper Line. Season 3 premiered today (not monitored in Sonarr). Monitor and grab it?",
    );
    expect(s.jobs[0]!.title).toBe("Monitor and grab season 3 of The Copper Line");
  });

  it("makes no card when the season is monitored already, or in the library already", async () => {
    const s = await setup();
    // Small Hours as the stand-in has it: the series and season 3 are monitored.
    await s.follow(SMALL, "Alex", 2);
    // Season 2 of it is on disk: someone who has only finished season 1 needs nothing.
    await s.follow(COPPER, "sam", 1);
    await s.news.checkAll();
    expect(s.jobs).toHaveLength(0);
    expect(await s.show(SMALL)).toMatchObject({
      season: 3,
      status: "monitored",
      state: "Monitored in Sonarr",
    });
    expect(await s.show(COPPER)).toMatchObject({
      season: 2,
      status: "on-disk",
      state: "In your library",
    });
    // It was there before Hearth looked: nothing new about it for the row.
    expect((await s.row(PLEX)).tiles).toEqual([]);
  });

  it("makes no card for a show that ended or was cancelled with no new season", async () => {
    const s = await setup();
    await s.follow(HARBOR, "Alex", 2);
    s.tmdb.set(HARBOR.tmdb, details(["2019-03-01", "2020-03-06"], "Canceled"));
    await s.news.checkAll();
    expect(s.jobs).toHaveLength(0);
    expect(await s.show(HARBOR)).toMatchObject({
      status: "ended",
      state: "Ended",
      words: "Ended or cancelled, with no new season",
    });
  });

  it("waits for Sonarr to list an announced season, and says so without a Sonarr", async () => {
    const s = await setup();
    await s.follow(COPPER, "sam", 2);
    const date = dayOf(Date.now() + 65 * DAY);
    s.tmdb.set(COPPER.tmdb, details(["2023-02-01", "2024-02-07", date]));
    await s.news.checkAll();
    expect(s.jobs).toHaveLength(0);
    expect(await s.show(COPPER)).toMatchObject({
      status: "not-listed",
      state: "Sonarr does not list it yet",
    });
    // Sonarr's next refresh lists it: now it can be monitored, so now the owner is asked.
    s.sonarr.addSeason(COPPER.tvdb, { daysOut: 65 });
    s.later(DAY);
    await s.news.tick();
    expect(s.jobs).toHaveLength(1);

    const bare = await setup({ sonarr: false });
    await bare.follow(COPPER, "sam", 2);
    bare.tmdb.set(COPPER.tmdb, details(["2023-02-01", "2024-02-07", date]));
    await bare.news.checkAll();
    expect(bare.jobs).toHaveLength(0);
    expect(await bare.show(COPPER)).toMatchObject({
      status: "no-sonarr",
      note: "No Sonarr is linked, so there is nothing to monitor it with.",
    });
  });

  it("remembers a no for that season, and asks again about the season after", async () => {
    const s = await setup();
    await s.follow(COPPER, "sam", 2);
    s.sonarr.addSeason(COPPER.tvdb, { daysOut: 65 });
    await s.news.checkAll();
    await s.decline(s.jobs[0]!);
    expect(await s.show(COPPER)).toMatchObject({
      season: 3,
      status: "declined",
      card: "declined",
      state: "Declined",
    });
    // Not asked again: not the next day, not in a month.
    for (const days of [1, 7, 30]) {
      s.later(days * DAY);
      await s.news.tick();
    }
    expect(s.jobs).toHaveLength(1);
    expect(s.sonarr.series().find((x) => x.id === 2)!.seasons).toContainEqual(
      expect.objectContaining({ seasonNumber: 3, monitored: false }),
    );

    // sam watches season 3 anyway (it came some other way), and a fourth is announced.
    await s.follow(COPPER, "sam", 3);
    s.sonarr.addSeason(COPPER.tvdb, { daysOut: 200 });
    s.later(DAY);
    await s.news.tick();
    expect(s.jobs).toHaveLength(2);
    expect(s.jobs[1]!.title).toBe("Monitor season 4 of The Copper Line");
    expect(await s.show(COPPER)).toMatchObject({ season: 4, status: "ask", card: "waiting" });
  });

  it("brings an unanswered card back after a week, never sooner", async () => {
    const s = await setup();
    await s.follow(COPPER, "sam", 2);
    s.sonarr.addSeason(COPPER.tvdb, { daysOut: 200 });
    await s.news.checkAll();
    await s.expire(s.jobs[0]!);
    expect(await s.show(COPPER)).toMatchObject({
      card: "expired",
      state: "Not answered: Hearth asks again",
    });
    s.later(3 * DAY);
    await s.news.tick();
    expect(s.jobs).toHaveLength(1);
    s.later(NEW_SEASONS.reaskDays * DAY);
    await s.news.tick();
    expect(s.jobs).toHaveLength(2);
    expect(s.jobs[1]!.status).toBe("awaiting-approval");
  });

  it("takes the card back when the season gets monitored some other way", async () => {
    const s = await setup();
    await s.unmonitor(3);
    await s.follow(SMALL, "Alex", 2);
    await s.news.checkAll();
    expect(s.jobs[0]!.status).toBe("awaiting-approval");
    // The owner monitors it in Sonarr themselves.
    const show = s.sonarr.series().find((x) => x.id === 3)!;
    await s.sonarr.fetch("http://10.0.0.6:8990/api/v3/series/3", {
      method: "PUT",
      headers: {},
      body: JSON.stringify({ ...show, monitored: true }),
      signal: AbortSignal.timeout(5000),
    });
    s.later(DAY);
    await s.news.tick();
    expect(s.jobs[0]).toMatchObject({
      status: "cancelled",
      summary: "Season 3 of Small Hours is monitored in Sonarr already. Nothing was changed.",
    });
    // Hearth taking its own card back is not the owner's no.
    expect(await s.show(SMALL)).toMatchObject({ status: "monitored" });
    expect((await s.show(SMALL))!.card).toBeUndefined();
  });

  it("decides nothing while Sonarr does not answer", async () => {
    const s = await setup();
    await s.unmonitor(3);
    await s.follow(SMALL, "Alex", 2);
    s.down(true);
    expect(await s.news.checkAll()).toEqual(["Small Hours: Sonarr did not answer."]);
    expect(s.jobs).toHaveLength(0);
    s.down(false);
    await s.news.checkAll();
    expect(s.jobs).toHaveLength(1);
  });

  it("looks once a day, and reads Sonarr twice per followed show", async () => {
    const s = await setup();
    await s.follow(SMALL, "Alex", 2);
    await s.news.tick();
    expect(s.arrCalls).toEqual(["/api/v3/series?tvdbId=70003", "/api/v3/episode?seriesId=3"]);
    s.arrCalls.length = 0;
    s.later(6 * HOUR);
    await s.news.tick();
    // The season is out, monitored and not here yet: that one is looked for every hour.
    expect(s.arrCalls).toHaveLength(2);
    await s.follow(HARBOR, "Alex", 2);
    s.arrCalls.length = 0;
    s.later(HOUR);
    await s.news.tick();
    // A show with nothing awaited waits for the daily look.
    expect(s.arrCalls.some((c) => c.includes("70001"))).toBe(false);
    s.later(DAY);
    await s.news.tick();
    expect(s.arrCalls.some((c) => c.includes("70001"))).toBe(true);
  });
});

describe("a show Sonarr has not got yet, from the card to the New seasons row", () => {
  it("adds it monitoring only the new season, searches, and shows it on Plex when it arrives", async () => {
    const s = await setup();
    await s.follow(SIGNAL, "Alex", 2, { daysAgo: 6 });
    await s.follow(SIGNAL, "sam", 2, { daysAgo: 5 });
    const aired = dayOf(Date.now() - DAY);
    s.tmdb.set(SIGNAL.tmdb, details(["2018-03-01", "2019-03-01", aired]));

    await s.news.checkAll();
    expect(s.jobs).toHaveLength(1);
    const job = s.jobs[0]!;
    expect(job.reason).toBe(
      `Alex and sam finished Season 2 of Signal Hill. Season 3 premiered ${friendlyDate(aired)} (not in Sonarr yet). Monitor and grab it?`,
    );
    // The folder and quality profile the owner's series use most.
    expect(job.impact).toBe(
      "Signal Hill is added to Sonarr first (in /tv, HD-1080p), monitoring nothing else. Sonarr monitors season 3 of Signal Hill and searches for it now. If you decline, nothing changes and Hearth does not ask about season 3 again.",
    );
    expect(job.steps.map((x) => x.label)).toEqual([
      "Add Signal Hill (2018) to Sonarr",
      "Monitor season 3 of Signal Hill in Sonarr",
      "Search for the season in Sonarr: Signal Hill (2018), season 3",
    ]);
    // Nothing happens until the owner says yes.
    expect(s.sonarr.series().some((x) => x.tvdbId === SIGNAL.tvdb)).toBe(false);

    await s.approve(job);
    expect(job.status).toBe("succeeded");
    const added = s.sonarr.series().find((x) => x.tvdbId === SIGNAL.tvdb)!;
    expect(added).toMatchObject({ monitored: true, rootFolderPath: "/tv", qualityProfileId: 1 });
    expect(
      (added.seasons as { seasonNumber: number; monitored: boolean }[]).map((x) => [
        x.seasonNumber,
        x.monitored,
      ]),
    ).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    expect(await s.show(SIGNAL)).toMatchObject({
      season: 3,
      status: "monitored",
      card: "approved",
      state: "Monitored in Sonarr",
    });
    // Not in the row yet: nothing has arrived.
    await s.news.tick();
    expect(s.plex.collections().some((c) => c.title === "New seasons")).toBe(false);

    // Sonarr imports the first episode, and Plex lists it.
    s.sonarr.importEpisode(SIGNAL.tvdb, 3, 1);
    s.plex.addEpisode("200", 3, 1);
    s.later(HOUR + 60_000);
    expect(await s.news.tick()).toEqual([]);
    expect(await s.show(SIGNAL)).toMatchObject({ status: "on-disk", state: "In your library" });
    const row = await s.row(PLEX);
    expect(row).toMatchObject({
      enabled: true,
      ok: true,
      lastResult: "1 show in the row (read back).",
    });
    expect(row.tiles).toMatchObject([{ showId: "200", title: "Signal Hill", season: 3 }]);
    // On Plex: a collection Hearth made, in the show's library, in Hearth's order.
    const made = s.plex.collections().find((c) => c.title === "New seasons")!;
    expect(made).toMatchObject({ section: 2, members: ["200"], sort: 2 });
    // Its row shows on Home, in Library Recommended and on Friends' Home: everyone sees it.
    const hub = (await s.homeRows.options(PLEX.id)).rows["2"]!.find(
      (h) => h.id === `custom.collection.2.${made.key}`,
    );
    expect(hub).toMatchObject({
      title: "New seasons",
      home: true,
      recommended: true,
      shared: true,
    });

    // Nothing changed: Plex is left alone.
    const before = JSON.stringify(s.plex.collections());
    s.later(HOUR);
    await s.news.tick();
    expect(JSON.stringify(s.plex.collections())).toBe(before);

    // Four weeks on, the show leaves the row, and with nothing left the row goes too.
    s.later(NEW_SEASONS.rowWeeks * 7 * DAY);
    await s.news.tick();
    expect(s.plex.collections().some((c) => c.title === "New seasons")).toBe(false);
    expect((await s.row(PLEX)).tiles).toEqual([]);
    // The show itself is untouched.
    expect((await s.homeRows.pool(PLEX.id, true)).some((x) => x.id === "200")).toBe(true);
  });
});

describe("the New seasons row", () => {
  const tile = (show: Show, days: number, at = Date.now()) => ({
    showId: show.serverShowId,
    showKey: show.showKey,
    title: show.title,
    season: 2,
    at: new Date(at - days * DAY).toISOString(),
  });

  it("is off where Home rows is not set up, until the owner switches it on", async () => {
    const s = await setup({ homeRows: [] });
    await s.handle.db
      .insert(t.seasonRows)
      .values({ serviceId: PLEX.id, tiles: [tile(SIGNAL, 1)], updatedAt: "" });
    await s.news.publishRows();
    expect(await s.row(PLEX)).toMatchObject({ enabled: false, chosen: false });
    expect(s.plex.collections().some((c) => c.title === "New seasons")).toBe(false);

    await s.news.setRow(PLEX.id, true);
    expect(await s.row(PLEX)).toMatchObject({ enabled: true, chosen: true, ok: true });
    expect(s.plex.collections().find((c) => c.title === "New seasons")!.members).toEqual(["200"]);

    // Off again: Hearth's collection goes, the show stays.
    await s.news.setRow(PLEX.id, false);
    expect(s.plex.collections().some((c) => c.title === "New seasons")).toBe(false);
    expect((await s.row(PLEX)).lastResult).toBe("Nothing new now, so the row is off the server.");
    await expect(s.news.setRow("nope", true)).rejects.toThrow(/not one Hearth reads/);
  });

  it("keeps a show for as many weeks as the owner chose", async () => {
    const s = await setup();
    await s.handle.db
      .insert(t.seasonRows)
      .values({ serviceId: PLEX.id, tiles: [tile(SIGNAL, 10)], updatedAt: "" });
    await s.news.publishRows();
    expect(s.plex.collections().some((c) => c.title === "New seasons")).toBe(true);
    await s.news.setWeeks(1);
    expect((await s.news.view(false)).rowWeeks).toBe(1);
    expect(s.plex.collections().some((c) => c.title === "New seasons")).toBe(false);
    await expect(s.news.setWeeks(0)).rejects.toThrow(/1 to 26 weeks/);
    await expect(s.news.setWeeks(99)).rejects.toThrow(/1 to 26 weeks/);
  });

  it("is a collection on Jellyfin, which has no home rows of collections of its own", async () => {
    const s = await setup({ servers: [JELLYFIN] });
    await s.handle.db.insert(t.seasonRows).values({
      serviceId: JELLYFIN.id,
      tiles: [{ ...tile(SIGNAL, 2), showId: "series-ferry", title: "Night Ferry" }],
      updatedAt: "",
    });
    expect(await s.news.publishRows()).toEqual([]);
    expect(s.jellyfin.collections()).toEqual([
      { Id: "box1", Name: "New seasons", Items: ["series-ferry"] },
    ]);
    expect(await s.row(JELLYFIN)).toMatchObject({
      enabled: true,
      ok: true,
      where:
        "A collection called New seasons (this server has no home rows of its own for collections)",
    });
    // Four weeks on: the collection is deleted, the show stays.
    s.later(NEW_SEASONS.rowWeeks * 7 * DAY);
    await s.news.tick();
    expect(s.jellyfin.collections()).toEqual([]);
  });

  it("is a row of that collection on everyone's home screen on Emby", async () => {
    const s = await setup({ servers: [EMBY] });
    await s.handle.db.insert(t.seasonRows).values({
      serviceId: EMBY.id,
      tiles: [{ ...tile(SIGNAL, 2), showId: "series-ferry", title: "Night Ferry" }],
      updatedAt: "",
    });
    expect(await s.news.publishRows()).toEqual([]);
    expect(s.emby.collections()).toEqual([
      { Id: "box1", Name: "New seasons", Items: ["series-ferry"] },
    ]);
    for (const user of ["u1", "u2"])
      expect(s.emby.homeRows(user)).toContainEqual({
        SectionType: "boxset",
        ParentId: "box1",
        Name: "New seasons",
      });
    expect((await s.row(EMBY)).where).toBe("A row on everyone's Emby home screen");
    // Asked again, nothing is added twice.
    await s.news.setRow(EMBY.id, true);
    expect(s.emby.homeRows("u1").filter((x) => x.SectionType === "boxset")).toHaveLength(1);
    // Off: the rows and the collection go.
    await s.news.setRow(EMBY.id, false);
    expect(s.emby.collections()).toEqual([]);
    expect(s.emby.homeRows("u1").some((x) => x.SectionType === "boxset")).toBe(false);
  });
});

describe("the collection behind the row, on Jellyfin and Emby", () => {
  it("adds and removes titles in the collection it made, found by its id", async () => {
    const jf = fakeJellyfin();
    const call = callFor(jf);
    const first = await publishCollectionRow(call, {
      name: "New seasons",
      titles: ["series-ferry"],
      emby: false,
    });
    expect(first).toEqual({ placed: { collectionId: "box1" }, problems: [], rows: false });
    const second = await publishCollectionRow(call, {
      name: "New seasons",
      titles: ["series-harbor", "series-ferry"],
      placed: first.placed,
      emby: false,
    });
    expect(second.placed.collectionId).toBe("box1");
    expect(jf.collections()[0]!.Items.sort()).toEqual(["series-ferry", "series-harbor"]);
    await publishCollectionRow(call, {
      name: "New seasons",
      titles: ["series-harbor"],
      placed: second.placed,
      emby: false,
    });
    expect(jf.collections()).toEqual([
      { Id: "box1", Name: "New seasons", Items: ["series-harbor"] },
    ]);
    // Someone deleted it in Jellyfin: Hearth makes it again rather than fail.
    await call("DELETE", "/Items/box1");
    const again = await publishCollectionRow(call, {
      name: "New seasons",
      titles: ["series-harbor"],
      placed: second.placed,
      emby: false,
    });
    expect(again.placed.collectionId).toBe("box2");
  });
});

describe("Plex keeps a managed row's titles in the order given", () => {
  it("sets the collection to its custom order and moves the titles into place", async () => {
    const s = await setup();
    const row = {
      key: "new-seasons|1",
      libraryId: "1",
      kind: "movie" as const,
      name: "New seasons",
      titles: ["102", "101"],
      shared: true,
      ordered: true,
      keepPlace: true,
    };
    const first = await s.homeRows.publishManaged(PLEX.id, [row], []);
    expect(first.problems).toEqual([]);
    const key = first.placed[row.key]!.collectionKey;
    expect(s.plex.collections().find((c) => c.key === key)).toMatchObject({
      members: ["102", "101"],
      sort: 2,
    });
    // A newer title goes in front; the others keep their order behind it.
    const second = await s.homeRows.publishManaged(
      PLEX.id,
      [{ ...row, titles: ["103", "102", "101"], collectionKey: key }],
      [],
    );
    expect(second.problems).toEqual([]);
    expect(s.plex.collections().find((c) => c.key === key)!.members).toEqual(["103", "102", "101"]);
    // The owner moved the row up: a later update leaves it where they put it.
    const hubs = (await s.homeRows.options(PLEX.id)).rows["1"]!.map((h) => h.id);
    const mine = first.placed[row.key]!.hubId;
    const moved = [mine, ...hubs.filter((h) => h !== mine)];
    await s.plex.fetch(
      `http://plex.test:32400/hubs/sections/1/manage/${encodeURIComponent(mine)}/move?after=`,
      {
        method: "PUT",
        headers: { "X-Plex-Token": "e2e-plex-token" },
        signal: AbortSignal.timeout(5000),
      },
    );
    expect((await s.homeRows.options(PLEX.id)).rows["1"]!.map((h) => h.id)).toEqual(moved);
    await s.homeRows.publishManaged(
      PLEX.id,
      [{ ...row, titles: ["101", "103"], collectionKey: key }],
      [],
    );
    expect((await s.homeRows.options(PLEX.id)).rows["1"]!.map((h) => h.id)).toEqual(moved);
  });
});

describe("what Ember may see of it", () => {
  it("reads the seasons and the rows without anyone's name, and never the list of followers", async () => {
    const s = await setup();
    await s.unmonitor(3);
    await s.follow(SMALL, "jordan_p", 2);
    await s.news.checkAll();
    const view = await s.news.view(false);
    expect(view.shows[0]).toMatchObject({ title: "Small Hours", season: 3, card: "waiting" });
    expect(JSON.stringify(view)).not.toContain("jordan_p");
    expect((await s.news.view(true)).shows[0]!.followers).toEqual(["jordan_p"]);
    // The door: the seasons under Home rows are readable, the followers are not.
    expect(emberRefusal("GET", "/api/home-rows/new-seasons")).toBeUndefined();
    expect(emberRefusal("GET", "/api/season-follows")).toBeDefined();
    // The row's switch is a plan the owner approves, like any other setting.
    expect(emberRefusal("POST", "/api/home-rows/new-seasons")).toMatch(/plan the owner approves/);
    expect(planRefusal("POST", "/api/home-rows/new-seasons")).toBeUndefined();
    expect(planRefusal("POST", "/api/season-follows/check")).toBeDefined();
  });
});

describe("the card's words", () => {
  const base = {
    title: "The Stick",
    followers: ["jordan_p", "Alex"],
    lastFollowed: 1,
    season: 2,
    today: "2026-12-29",
    inSonarr: true,
  };
  it("says who finished, when it comes out, where Sonarr stands, and asks", () => {
    expect(seasonCard({ ...base, phase: "announced", airDate: "2027-03-04" })).toEqual({
      title: "Monitor season 2 of The Stick",
      reason:
        "jordan_p and Alex finished Season 1 of The Stick. Season 2 comes out March 4, 2027 (not monitored in Sonarr). Monitor it so it downloads when it comes out?",
      impact:
        "Sonarr monitors season 2 of The Stick, so it downloads when it comes out. If you decline, nothing changes and Hearth does not ask about season 2 again.",
    });
    expect(seasonCard({ ...base, phase: "premiered", airDate: "2026-12-29" }).reason).toBe(
      "jordan_p and Alex finished Season 1 of The Stick. Season 2 premiered today (not monitored in Sonarr). Monitor and grab it?",
    );
    expect(seasonCard({ ...base, phase: "premiered" }).reason).toBe(
      "jordan_p and Alex finished Season 1 of The Stick. Season 2 is out (not monitored in Sonarr). Monitor and grab it?",
    );
    expect(
      seasonCard({ ...base, phase: "announced", inSonarr: false, followers: ["Alex"] }).reason,
    ).toBe(
      "Alex finished Season 1 of The Stick. Season 2 is announced, with no date yet (not in Sonarr yet). Monitor it so it downloads when it comes out?",
    );
  });
});

import { describe, expect, it } from "vitest";
import type { ActionKind, StepParams } from "@dragon-control/core";
import type { CredentialBroker } from "../credentials/broker";
import type { DbHandle } from "../db/client";
import type { PlannedStep } from "../jobs/operations";
import { ArrResourceOperations } from "./arr-resource-operations";
import { fakeSonarr } from "./fake-sonarr";
import type { Fetch } from "./http";
import { MediaOperations } from "./media-operations";

// Season following, part 2: the approval card's steps against the stand-in Sonarr 4, in Sonarr's
// own v3 API: POST /api/v3/series to add a show (monitoring nothing), PUT /api/v3/series/{id}
// with seasons[].monitored to monitor one season, POST /api/v3/command SeasonSearch to search.

const broker = {
  use: (_s: unknown, fn: (c: { value: string }) => unknown) => fn({ value: "key" }),
} as unknown as CredentialBroker;
const handle = { db: { insert: () => ({ values: async () => undefined }) } } as unknown as DbHandle;
const base: PlannedStep = {
  label: "",
  serviceName: "",
  changes: true,
  policy: "approve-first",
  policyReason: "",
};
const svc = { id: "sonarr", name: "Sonarr", localUrl: "http://10.0.0.6:8990", hostId: "h" };
type Json = Record<string, unknown>;

function setup(wrap?: (f: Fetch) => Fetch) {
  const app = fakeSonarr();
  const sent: { method: string; path: string; body?: Json }[] = [];
  const naps: number[] = [];
  const inner = wrap ? wrap(app.fetch) : app.fetch;
  const fetchImpl: Fetch = (url, init) => {
    const u = new URL(url);
    if ((init.method ?? "GET") !== "GET")
      sent.push({
        method: init.method!,
        path: `${u.pathname}${u.search}`,
        ...(init.body ? { body: JSON.parse(init.body) as Json } : {}),
      });
    return inner(url, init);
  };
  const media = new MediaOperations(handle, broker, fetchImpl, undefined, async (ms) => {
    naps.push(ms);
  });
  const arr = new ArrResourceOperations(handle, broker, fetchImpl);
  const step = (kind: ActionKind, planned: PlannedStep) => ({
    kind,
    serviceId: "sonarr",
    requestedBy: "you" as const,
    params: planned.params,
    change: planned.change,
  });
  const isMedia = (kind: ActionKind) => kind === "app-sonarr-set-monitored";
  return {
    app,
    sent,
    naps,
    plan: (kind: ActionKind, params: StepParams) =>
      isMedia(kind)
        ? media.plan(kind, svc, params, base)
        : arr.plan(kind, "sonarr", svc, params, base),
    run: (kind: ActionKind, planned: PlannedStep) =>
      isMedia(kind)
        ? media.run(step(kind, planned), svc)
        : arr.run(step(kind, planned), "sonarr", svc),
    undo: (planned: PlannedStep) => media.undo(step("app-sonarr-set-monitored", planned), svc),
    /** Sonarr stops monitoring a series: its seasons keep their ticks, as in Sonarr. */
    async unmonitor(id: number) {
      const show = app.series().find((x) => x.id === id)!;
      await app.fetch(`http://10.0.0.6:8990/api/v3/series/${id}`, {
        method: "PUT",
        headers: {},
        body: JSON.stringify({ ...show, monitored: false }),
        signal: AbortSignal.timeout(5000),
      });
    },
    ticked: (id: number) =>
      (
        app.series().find((x) => x.id === id)!.seasons as {
          seasonNumber: number;
          monitored: boolean;
        }[]
      )
        .filter((s) => s.monitored)
        .map((s) => s.seasonNumber),
  };
}

describe("monitoring one season in Sonarr", () => {
  it("turns an unmonitored series on for that season only, and puts it back", async () => {
    const s = setup();
    // Small Hours (TVDB 70003): seasons 2 and 3 ticked, and the owner stopped monitoring it.
    await s.unmonitor(3);
    expect(s.ticked(3)).toEqual([2, 3]);
    const planned = await s.plan("app-sonarr-set-monitored", {
      tvdbId: 70003,
      seasonNumber: 1,
      monitored: true,
    });
    expect(planned.label).toBe("Monitor season 1 of Small Hours in Sonarr");
    expect(planned.change!.settings).toEqual([
      { name: "Small Hours: season 1 monitored", before: "No", after: "Yes" },
      { name: "Small Hours: monitored", before: "No", after: "Yes, for season 1 only" },
      {
        name: "Small Hours: other seasons",
        before:
          "Season 2, Season 3 ticked (Sonarr grabs nothing while the series is not monitored)",
        after: "Not monitored, so only season 1 downloads",
      },
    ]);
    // Nothing changed by planning.
    expect(s.sent).toEqual([]);

    expect(await s.run("app-sonarr-set-monitored", planned)).toMatchObject({
      ok: true,
      result: expect.stringMatching(/Monitoring season 1 of Small Hours, verified/),
    });
    // One save, in Sonarr's own shape: the series with each season's monitored flag.
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({
      method: "PUT",
      path: "/api/v3/series/3?moveFiles=false",
      body: {
        id: 3,
        tvdbId: 70003,
        monitored: true,
        seasons: [
          expect.objectContaining({ seasonNumber: 1, monitored: true }),
          expect.objectContaining({ seasonNumber: 2, monitored: false }),
          expect.objectContaining({ seasonNumber: 3, monitored: false }),
        ],
      },
    });
    expect(s.app.series().find((x) => x.id === 3)!.monitored).toBe(true);
    expect(s.ticked(3)).toEqual([1]);
    // Sonarr switches a season's episodes with it: only season 1's are wanted now.
    const eps = s.app.episodes().filter((e) => e.seriesId === 3);
    expect(eps.filter((e) => e.monitored).every((e) => e.seasonNumber === 1)).toBe(true);
    expect(eps.filter((e) => e.seasonNumber === 1).every((e) => e.monitored)).toBe(true);

    // A later step failed: the series and its seasons are as the plan found them.
    expect(await s.undo(planned)).toMatchObject({ ok: true });
    expect(s.app.series().find((x) => x.id === 3)!.monitored).toBe(false);
    expect(s.ticked(3)).toEqual([2, 3]);
  });

  it("leaves the other seasons of a monitored series as they are", async () => {
    const s = setup();
    const planned = await s.plan("app-sonarr-set-monitored", {
      tvdbId: 70003,
      seasonNumber: 1,
      monitored: true,
    });
    expect(planned.change!.settings).toEqual([
      { name: "Small Hours: season 1 monitored", before: "No", after: "Yes" },
    ]);
    expect(await s.run("app-sonarr-set-monitored", planned)).toMatchObject({ ok: true });
    expect(s.ticked(3)).toEqual([1, 2, 3]);
  });

  it("refuses what makes no sense, before anything is asked of the owner", async () => {
    const s = setup();
    const plan = (p: StepParams) => s.plan("app-sonarr-set-monitored", p);
    await expect(plan({ tvdbId: 70003, seasonNumber: 2, monitored: true })).rejects.toThrow(
      /already monitored/,
    );
    await expect(plan({ tvdbId: 70003, seasonNumber: 9, monitored: true })).rejects.toThrow(
      /no season 9 in Sonarr yet/,
    );
    await expect(plan({ tvdbId: 99000, seasonNumber: 2, monitored: true })).rejects.toThrow(
      /does not have that show/,
    );
    await expect(
      plan({ tvdbId: 99000, seasonNumber: 7, monitored: true, afterAdd: true }),
    ).rejects.toThrow(/does not list a season 7 of Lantern Bay/);
    await expect(plan({ tvdbId: 70003, seasonNumber: 1, monitored: false })).rejects.toThrow(
      /monitors a season/,
    );
    expect(s.sent).toEqual([]);
  });

  it("stops when the series changed after the plan was made", async () => {
    const s = setup();
    await s.unmonitor(3);
    const planned = await s.plan("app-sonarr-set-monitored", {
      tvdbId: 70003,
      seasonNumber: 1,
      monitored: true,
    });
    // The owner unticks season 3 in Sonarr meanwhile.
    const show = s.app.series().find((x) => x.id === 3)!;
    await s.app.fetch("http://10.0.0.6:8990/api/v3/series/3", {
      method: "PUT",
      headers: {},
      body: JSON.stringify({
        ...show,
        seasons: (show.seasons as { seasonNumber: number }[]).map((x) => ({
          ...x,
          monitored: x.seasonNumber === 2,
        })),
      }),
      signal: AbortSignal.timeout(5000),
    });
    expect(await s.run("app-sonarr-set-monitored", planned)).toMatchObject({
      ok: false,
      stale: true,
      result: expect.stringMatching(/changed in Sonarr since this plan was approved/),
    });
    expect(s.sent).toEqual([]);
    expect(s.ticked(3)).toEqual([2]);
  });
});

describe("a followed show Sonarr does not have yet", () => {
  const add = JSON.stringify({
    tvdbId: 99000,
    qualityProfileId: 1,
    rootFolderPath: "/tv",
    monitor: "none",
    searchForMissingEpisodes: false,
  });

  it("is added monitoring nothing, then its new season is monitored and searched for", async () => {
    const s = setup();
    // The whole plan is made before anything runs: the show is not in Sonarr yet.
    const steps = [
      await s.plan("app-arr-create", { resource: "series", body: add }),
      await s.plan("app-sonarr-set-monitored", {
        tvdbId: 99000,
        seasonNumber: 2,
        monitored: true,
        afterAdd: true,
      }),
      await s.plan("app-arr-command", {
        command: "SeasonSearch",
        tvdbId: 99000,
        seasonNumber: 2,
        afterAdd: true,
      }),
    ];
    expect(steps.map((p) => p.label)).toEqual([
      "Add Lantern Bay (2024) to Sonarr",
      "Monitor season 2 of Lantern Bay in Sonarr",
      "Search for the season in Sonarr: Lantern Bay (2024), season 2",
    ]);
    expect(steps[1]!.change!.settings).toEqual([
      {
        name: "Lantern Bay: season 2 monitored",
        before: "Not in Sonarr yet",
        after: "Yes (the only season monitored)",
      },
    ]);
    expect(s.sent).toEqual([]);

    expect(await s.run("app-arr-create", steps[0]!)).toMatchObject({ ok: true });
    expect(await s.run("app-sonarr-set-monitored", steps[1]!)).toMatchObject({ ok: true });
    expect(await s.run("app-arr-command", steps[2]!)).toMatchObject({ ok: true });

    const show = s.app.series().find((x) => x.tvdbId === 99000)!;
    expect(s.sent.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /api/v3/series",
      `PUT /api/v3/series/${String(show.id)}?moveFiles=false`,
      "POST /api/v3/command",
    ]);
    // Added with the owner's folder and profile, monitoring nothing, searching for nothing.
    expect(s.sent[0]!.body).toMatchObject({
      tvdbId: 99000,
      title: "Lantern Bay",
      qualityProfileId: 1,
      rootFolderPath: "/tv",
      monitored: false,
      addOptions: { monitor: "none", searchForMissingEpisodes: false },
    });
    expect(s.sent[1]!.body).toMatchObject({
      monitored: true,
      seasons: [
        expect.objectContaining({ seasonNumber: 1, monitored: false }),
        expect.objectContaining({ seasonNumber: 2, monitored: true }),
      ],
    });
    expect(s.sent[2]!.body).toEqual({
      name: "SeasonSearch",
      seriesId: show.id,
      seasonNumber: 2,
    });
    expect(show.monitored).toBe(true);
    expect(s.ticked(Number(show.id))).toEqual([2]);

    // Had the search step failed, the show would stay as it was added: monitoring nothing.
    expect(await s.undo(steps[1]!)).toMatchObject({ ok: true });
    expect(s.app.series().find((x) => x.tvdbId === 99000)).toMatchObject({ monitored: false });
    expect(s.ticked(Number(show.id))).toEqual([]);
  });

  it("waits until Sonarr has finished reading the new show before ticking the season", async () => {
    // Sonarr applies "monitor nothing" at the end of its first read of a new show, so a season
    // ticked during that read would be unticked again.
    let reads = 0;
    const s = setup((f) => async (url, init) => {
      const u = new URL(url);
      if (u.pathname === "/api/v3/command" && (init.method ?? "GET") === "GET") {
        reads += 1;
        const id = Number(s.app.series().find((x) => x.tvdbId === 99000)?.id);
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              id: 1,
              name: "RefreshSeries",
              status: reads < 3 ? "started" : "completed",
              body: { seriesIds: [id], isNewSeries: true },
            },
          ],
        };
      }
      return f(url, init);
    });
    const create = await s.plan("app-arr-create", { resource: "series", body: add });
    const planned = await s.plan("app-sonarr-set-monitored", {
      tvdbId: 99000,
      seasonNumber: 2,
      monitored: true,
      afterAdd: true,
    });
    await s.run("app-arr-create", create);
    expect(await s.run("app-sonarr-set-monitored", planned)).toMatchObject({ ok: true });
    expect(reads).toBe(3);
    expect(s.naps).toEqual([2000, 2000]);
  });

  it("changes nothing when the show never arrived", async () => {
    const s = setup();
    const monitor = await s.plan("app-sonarr-set-monitored", {
      tvdbId: 99000,
      seasonNumber: 2,
      monitored: true,
      afterAdd: true,
    });
    const search = await s.plan("app-arr-command", {
      command: "SeasonSearch",
      tvdbId: 99000,
      seasonNumber: 2,
      afterAdd: true,
    });
    expect(await s.run("app-sonarr-set-monitored", monitor)).toMatchObject({
      ok: false,
      stale: true,
      result: "Lantern Bay is not in Sonarr. Nothing was changed.",
    });
    expect(await s.run("app-arr-command", search)).toMatchObject({ ok: false, stale: true });
    expect(s.sent).toEqual([]);
  });
});

describe("searching for a season by the show's TVDB id", () => {
  it("finds the series when the plan is made", async () => {
    const s = setup();
    const planned = await s.plan("app-arr-command", {
      command: "SeasonSearch",
      tvdbId: 70003,
      seasonNumber: 3,
    });
    expect(planned.label).toBe("Search for the season in Sonarr: Small Hours (2021), season 3");
    expect(await s.run("app-arr-command", planned)).toMatchObject({ ok: true });
    expect(s.sent).toEqual([
      {
        method: "POST",
        path: "/api/v3/command",
        body: { name: "SeasonSearch", seriesId: 3, seasonNumber: 3 },
      },
    ]);
    await expect(
      s.plan("app-arr-command", { command: "SeasonSearch", tvdbId: 99000, seasonNumber: 1 }),
    ).rejects.toThrow(/does not have that show/);
  });
});

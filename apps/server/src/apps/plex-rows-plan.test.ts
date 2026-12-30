import path from "node:path";
import { describe, expect, it } from "vitest";
import type { JobStepInput } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import type { CredentialBroker } from "../credentials/broker";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import { Jobs } from "../jobs/engine";
import type { PlannedStep, StepRun } from "../jobs/operations";
import { fakePlex } from "./fake-plex";
import type { Fetch } from "./http";
import { PlexOperations } from "./plex-control";

// 12-29, the owner's "Build your Plex Home rows": a reorder of Movies and TV Shows, then seven new
// rows, in one plan. Each step was checked against the rows as they were when the plan was made,
// so step 3 took step 1's own reorder for a change made in Plex, and the other six never ran.

const BASE = "http://10.0.0.9:32400";
const service = { id: "plex", name: "Plex", localUrl: BASE };
const TOKEN = { "X-Plex-Token": "e2e-plex-token" };
const broker = {
  use: (_s: unknown, fn: (c: { value: string }) => unknown) => fn({ value: "e2e-plex-token" }),
} as unknown as CredentialBroker;
const base: PlannedStep = {
  label: "",
  serviceName: "",
  changes: true,
  policy: "approve-first",
  policyReason: "",
};

async function setup(
  opts: {
    fetchWrap?: (f: Fetch) => Fetch;
    between?: (seq: number) => Promise<unknown> | void;
  } = {},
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
    lastSeenAt: "2026-12-29T00:00:00Z",
  });
  await handle.db.insert(t.services).values({
    id: "plex",
    name: "Plex",
    category: "media",
    hostId: "h1",
    kind: "container",
    image: "plexinc/pms-docker",
    localUrl: BASE,
    health: "healthy",
    autonomyArea: "media",
  });
  const plex = fakePlex();
  const fetchImpl = opts.fetchWrap ? opts.fetchWrap(plex.fetch) : plex.fetch;
  const ops = new PlexOperations(handle, broker, fetchImpl);
  // The real engine, with Plex's operations as the only ones.
  const jobs = new Jobs(handle, {
    plan: (step) => ops.plan(service, step.params, base),
    run: async (step: StepRun) => {
      const out = await ops.run(step, service);
      await opts.between?.(step.job?.seq ?? 0);
      return out;
    },
  });
  const ids = async (library: string) => {
    const r = (await (
      await plex.fetch(`${BASE}/hubs/sections/${library}/manage`, {
        method: "GET",
        headers: TOKEN,
        signal: AbortSignal.timeout(5000),
      })
    ).json()) as { MediaContainer: { Hub: { identifier: string; title: string }[] } };
    return r.MediaContainer.Hub.map((h) => h.title);
  };
  const idOf = async (library: string, title: string) => {
    const r = (await (
      await plex.fetch(`${BASE}/hubs/sections/${library}/manage`, {
        method: "GET",
        headers: TOKEN,
        signal: AbortSignal.timeout(5000),
      })
    ).json()) as { MediaContainer: { Hub: { identifier: string; title: string }[] } };
    return r.MediaContainer.Hub.find((h) => h.title === title)!.identifier;
  };
  const plan = async (title: string, steps: JobStepInput[]) => {
    const job = await jobs.create({ title, steps, requestedBy: "you" });
    await jobs.decide(job.id, "approve", job.approval!.fingerprint);
    await jobs.idle();
    return jobs.get(job.id);
  };
  return { plex, ops, jobs, ids, idOf, plan };
}

const plexStep = (params: JobStepInput["params"]): JobStepInput => ({
  kind: "app-plex-control",
  serviceId: "plex",
  params,
});
const newRow = (name: string, libraryId: string, titles: string[], after = "") =>
  plexStep({
    op: "home-row-apply",
    row: JSON.stringify({ name, libraryId, rules: { titles }, placement: { home: true }, after }),
  });
const MOVIES_ORDER = [
  "movie.recentlyadded.1",
  "movie.inprogress.1",
  "movie.recentlyreleased.1",
  "custom.collection.1.9001",
  "custom.collection.1.9002",
];
const reorderMovies = plexStep({
  op: "set-rows",
  libraryId: "1",
  order: JSON.stringify(MOVIES_ORDER),
  rows: JSON.stringify({ "movie.recentlyreleased.1": { recommended: true, home: true } }),
});
const reorderTv = plexStep({
  op: "set-rows",
  libraryId: "2",
  order: JSON.stringify(["tv.ondeck.2", "tv.inprogress.2", "tv.recentlyadded.2"]),
});
const FIVE = ["Date Night", "Rainy Day", "Cult Classics", "Actually Funny", "Short and Sweet"];

describe("a plan with several Plex Home row changes (12-29)", () => {
  it("reorders, then adds five rows to Movies and two to TV Shows, all in one plan, in plan order", async () => {
    const { plan, ids } = await setup();
    const job = await plan("Build your Plex Home rows", [
      reorderMovies,
      reorderTv,
      ...FIVE.map((n, i) => newRow(n, "1", [String(101 + (i % 3))], "movie.recentlyadded.1")),
      newRow("Binge Worthy", "2", ["200"]),
      newRow("Mystery Box", "2", ["200"]),
    ]);
    expect(job.steps.map((s) => s.status)).toEqual(Array(9).fill("succeeded"));
    expect(job.status).toBe("succeeded");
    // Rows given the same place keep the plan's order, after the reorder.
    expect(await ids("1")).toEqual([
      "Recently Added Movies",
      ...FIVE,
      "Continue Watching",
      "Recently Released Movies",
      "Time Loop Movies",
      "Seasonal Movies",
    ]);
    expect(await ids("2")).toEqual([
      "Binge Worthy",
      "Mystery Box",
      "On Deck",
      "Continue Watching",
      "Recently Added TV",
    ]);
    // Each step was read back on Plex's live Home too.
    expect(job.steps.slice(2).every((s) => s.verified)).toBe(true);
    expect(job.steps.at(-1)!.result).toMatch(/Plex's live Home shows it in that order/);
  });

  it("still stops when something outside the plan changes the rows mid-plan, and the rest can be planned again", async () => {
    const outside: { change?: () => Promise<unknown> } = {};
    const ctx = await setup({
      // After step 2, someone takes a row off Library Recommended in Plex itself.
      between: (seq) => (seq === 2 ? outside.change?.() : undefined),
    });
    outside.change = () =>
      ctx.plex.fetch(
        `${BASE}/hubs/sections/1/manage/custom.collection.1.9001?promotedToRecommended=0`,
        { method: "PUT", headers: TOKEN, signal: AbortSignal.timeout(5000) },
      );
    const rest = FIVE.map((n) => newRow(n, "1", ["101"], "movie.recentlyadded.1"));
    const job = await ctx.plan("Build your Plex Home rows", [
      reorderMovies,
      rest[0]!,
      ...rest.slice(1),
    ]);
    expect(job.steps.map((s) => s.status)).toEqual([
      "succeeded",
      "succeeded",
      "failed",
      "skipped",
      "skipped",
      "skipped",
    ]);
    expect(job.steps[2]!.result).toMatch(
      /rows were changed in Plex during this plan, by something other than this plan/,
    );
    expect(job.status).toBe("failed");
    // What was not done is offered again on its own, planned from the rows as they are now
    // (as Ember proposes "a corrected plan for only what is left"), after the row that was made.
    const made = await ctx.idOf("1", "Date Night");
    const again = await ctx.plan(
      "The rest of your Plex Home rows",
      FIVE.slice(1).map((n) => newRow(n, "1", ["101"], made)),
    );
    expect(again.status).toBe("succeeded");
    expect((await ctx.ids("1")).slice(0, 6)).toEqual(["Recently Added Movies", ...FIVE]);
  });

  it("reports plainly when Plex's live Home does not show the order the library's settings say", async () => {
    // Plex's Home answers with the library's rows in another order than its settings list.
    const { plan } = await setup({
      fetchWrap: (f) => async (url, init) => {
        const r = await f(url, init);
        if (!url.includes("/hubs/promoted")) return r;
        const body = (await r.json()) as { MediaContainer: { Hub: unknown[] } };
        body.MediaContainer.Hub.reverse();
        return { ok: true, status: 200, json: async () => body } as Awaited<ReturnType<Fetch>>;
      },
    });
    const job = await plan("One row", [newRow("Date Night", "1", ["101"])]);
    const s = job.steps[0]!;
    expect(s.status).toBe("succeeded");
    expect(s.verified).toBe(false);
    expect(s.result).toMatch(/But Plex's live Home shows this library's rows as .*not as set/);
    expect(job.summary).toMatch(/not verified by a read-back/);
  });

  it("catches same-library steps that cannot both be right before approval", async () => {
    const { jobs } = await setup();
    const ask = (steps: JobStepInput[]) =>
      jobs.create({ title: "Rows", steps, requestedBy: "you" });
    // A reorder after a new row in the same library would leave the new row out of its order.
    await expect(ask([newRow("Date Night", "1", ["101"]), reorderMovies])).rejects.toThrow(
      /Put the reorder \(step 2\) before the new rows/,
    );
    await expect(ask([reorderMovies, reorderMovies])).rejects.toThrow(/one set-rows step/);
    await expect(
      ask([newRow("Date Night", "1", ["101"]), newRow("Date Night", "1", ["102"])]),
    ).rejects.toThrow(/Keep one step per row/);
    // Another library, or the reorder first, is fine.
    await expect(
      ask([reorderMovies, newRow("Date Night", "1", ["101"]), reorderTv]),
    ).resolves.toMatchObject({
      status: "awaiting-approval",
    });
  });
});

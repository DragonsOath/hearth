import type { StepChange, StepParams } from "@dragon-control/core";
import type { StepOutcome } from "../jobs/operations";
import type { MediaLibrary, SonarrSeries } from "./media-library";

/**
 * Monitoring one season of a show in Sonarr (season following, part 2): the season variant of
 * the app-sonarr-set-monitored step, named by the show's TVDB id and the season's number.
 *
 * Sonarr grabs nothing for a series it does not monitor, whatever its seasons say. So when the
 * series itself is not monitored, the step turns it on with only this season ticked: any other
 * season still ticked is unticked in the same save, so nothing but the approved season can
 * download. A series Sonarr already monitors keeps its other seasons exactly as they are.
 *
 * `afterAdd`: an earlier step of the same plan adds the show (app-arr-create, monitoring
 * nothing), so it is not there yet when the plan is made. When the step runs it waits for Sonarr
 * to finish reading the new show first: Sonarr applies "monitor nothing" at the end of that
 * first read, which would undo a season ticked too early.
 *
 * Same contract as every step: the plan reads and states before and after, the run reads again
 * and stops if things changed, one save (PUT /api/v3/series/{id}), read back.
 */

type Service = { id: string; name: string; localUrl: string; hostId: string };
type Json = Record<string, unknown>;
type Season = { seasonNumber: number; monitored: boolean; [k: string]: unknown };

export class SeasonPlanError extends Error {}

const yes = (b: boolean) => (b ? "Yes" : "No");
const whole = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v)
    ? v
    : typeof v === "string" && /^\d+$/.test(v)
      ? Number(v)
      : undefined;
const seasonsOf = (s: SonarrSeries | Json | undefined): Season[] =>
  Array.isArray(s?.seasons) ? (s.seasons as Season[]) : [];
const named = (numbers: number[]) =>
  numbers.map((n) => (n === 0 ? "Specials" : `Season ${n}`)).join(", ");

/** Whether these step params name a season (rather than an episode or a whole series). */
export const isSeasonStep = (p: StepParams | undefined) =>
  whole(p?.seasonNumber) !== undefined && whole(p?.tvdbId) !== undefined;

async function seriesByTvdb(
  lib: MediaLibrary,
  service: Service,
  tvdbId: number,
  what: string,
): Promise<SonarrSeries | undefined> {
  const r = await lib.arr<SonarrSeries[]>(service, "GET", `/api/v3/series?tvdbId=${tvdbId}`, what);
  if (!r.ok) throw new SeasonPlanError(`${service.name} answered ${r.status}.`);
  return Array.isArray(r.data) ? r.data[0] : undefined;
}

export async function planSeason(
  lib: MediaLibrary,
  service: Service,
  params: StepParams | undefined,
): Promise<[StepChange, StepParams]> {
  const tvdbId = whole(params?.tvdbId);
  const season = whole(params?.seasonNumber);
  if (!tvdbId || season === undefined || season < 1)
    throw new SeasonPlanError("Say which show and season (params.tvdbId, params.seasonNumber).");
  if (params?.monitored !== true)
    throw new SeasonPlanError(
      "This step monitors a season (params.monitored: true). To stop monitoring one, edit the series' monitored seasons.",
    );
  const show = await seriesByTvdb(lib, service, tvdbId, "find the series (plan)");
  if (!show) {
    if (params.afterAdd !== true)
      throw new SeasonPlanError(
        `${service.name} does not have that show (TVDB ${tvdbId}). Add it first.`,
      );
    // Added by an earlier step: Sonarr's own search says what it is and which seasons it has.
    const found = await lib.arr<Json[]>(
      service,
      "GET",
      `/api/v3/series/lookup?term=tvdb:${tvdbId}`,
      "look the series up (plan)",
    );
    const hit = Array.isArray(found.data) ? found.data[0] : undefined;
    if (!hit?.title)
      throw new SeasonPlanError(`${service.name} found no series with TVDB id ${tvdbId}.`);
    const title = String(hit.title);
    if (!seasonsOf(hit).some((s) => s.seasonNumber === season))
      throw new SeasonPlanError(`${service.name} does not list a season ${season} of ${title}.`);
    return [
      {
        summary: `Monitor season ${season} of ${title} in ${service.name}`,
        settings: [
          {
            name: `${title}: season ${season} monitored`,
            before: `Not in ${service.name} yet`,
            after: "Yes (the only season monitored)",
          },
        ],
      },
      { tvdbId, seasonNumber: season, monitored: true, title, afterAdd: true },
    ];
  }
  const title = show.title;
  const seasons = seasonsOf(show);
  const mine = seasons.find((s) => s.seasonNumber === season);
  if (!mine)
    throw new SeasonPlanError(
      `${title} has no season ${season} in ${service.name} yet. It can be monitored once ${service.name} lists it.`,
    );
  if (show.monitored && mine.monitored)
    throw new SeasonPlanError(
      `Season ${season} of ${title} is already monitored in ${service.name}.`,
    );
  const others = show.monitored
    ? []
    : seasons.filter((s) => s.monitored && s.seasonNumber !== season).map((s) => s.seasonNumber);
  const settings: StepChange["settings"] = [
    { name: `${title}: season ${season} monitored`, before: yes(mine.monitored), after: "Yes" },
  ];
  if (!show.monitored)
    settings.push({
      name: `${title}: monitored`,
      before: "No",
      after: `Yes, for season ${season} only`,
    });
  if (others.length)
    settings.push({
      name: `${title}: other seasons`,
      before: `${named(others)} ticked (${service.name} grabs nothing while the series is not monitored)`,
      after: `Not monitored, so only season ${season} downloads`,
    });
  return [
    { summary: `Monitor season ${season} of ${title} in ${service.name}`, settings },
    {
      tvdbId,
      seriesId: show.id,
      seasonNumber: season,
      monitored: true,
      title,
      wasSeries: show.monitored,
      wasSeason: mine.monitored,
      wasSeasons: seasons
        .filter((s) => s.monitored)
        .map((s) => s.seasonNumber)
        .join(","),
    },
  ];
}

export interface SeasonRunResult {
  result: string;
  verified: boolean;
  detail: Record<string, unknown>;
}

/** How long to wait for Sonarr to finish reading a show it has just been given. */
const SETTLE_TRIES = 45;

/**
 * A show added a moment ago, once Sonarr has finished its first read of it: the season is listed
 * and no refresh of the show is queued or running (GET /api/v3/command).
 */
async function settled(
  lib: MediaLibrary,
  service: Service,
  tvdbId: number,
  season: number,
  sleep: (ms: number) => Promise<void>,
): Promise<SonarrSeries | undefined> {
  let show: SonarrSeries | undefined;
  for (let i = 0; i < SETTLE_TRIES; i++) {
    show = await seriesByTvdb(lib, service, tvdbId, "read the series");
    if (show && seasonsOf(show).some((s) => s.seasonNumber === season)) {
      const cmds = await lib.arr<Json[]>(
        service,
        "GET",
        "/api/v3/command",
        "see whether the new show is still being read",
      );
      const id = show.id;
      const busy = (Array.isArray(cmds.data) ? cmds.data : []).some((c) => {
        if (c.name !== "RefreshSeries" || !["queued", "started"].includes(String(c.status)))
          return false;
        const body = (c.body ?? {}) as { seriesId?: number; seriesIds?: number[] };
        const ids = [...(body.seriesIds ?? []), ...(body.seriesId ? [body.seriesId] : [])];
        // A refresh that names no show is a refresh of every show.
        return !ids.length || ids.includes(id);
      });
      if (!busy) return show;
    }
    await sleep(2000);
  }
  return show;
}

export async function runSeason(
  lib: MediaLibrary,
  service: Service,
  p: StepParams,
  opts: { undo?: boolean; sleep?: (ms: number) => Promise<void> } = {},
): Promise<SeasonRunResult | StepOutcome> {
  const tvdbId = whole(p.tvdbId)!;
  const season = whole(p.seasonNumber)!;
  const title = String(p.title ?? "the show");
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const afterAdd = p.afterAdd === true;
  const show =
    afterAdd && !opts.undo
      ? await settled(lib, service, tvdbId, season, sleep)
      : await seriesByTvdb(lib, service, tvdbId, "read the series");
  if (!show)
    return {
      ok: false,
      stale: true,
      result: `${title} is not in ${service.name}. Nothing was changed.`,
    };
  const seasons = seasonsOf(show);
  const mine = seasons.find((s) => s.seasonNumber === season);
  if (!mine)
    return {
      ok: false,
      stale: true,
      result: `${service.name} does not list season ${season} of ${title}${afterAdd ? " yet (it may still be reading the new show)" : ""}. Nothing was changed.`,
    };

  let next: Season[];
  let seriesOn: boolean;
  if (opts.undo) {
    // Back to how it was read when the plan was made. A show the plan added stays in Sonarr as
    // it was added: not monitored, with this season unticked again.
    const was = new Set(
      String(p.wasSeasons ?? "")
        .split(",")
        .filter(Boolean)
        .map(Number),
    );
    seriesOn = afterAdd ? false : p.wasSeries === true;
    next = seasons.map((s) => ({
      ...s,
      monitored: afterAdd
        ? s.seasonNumber === season
          ? false
          : s.monitored
        : was.has(s.seasonNumber),
    }));
  } else {
    if (show.monitored && mine.monitored)
      return {
        result: `Season ${season} of ${title} is already monitored in ${service.name}. Nothing needed changing.`,
        verified: true,
        detail: { series: title, season, already: true },
      };
    // What the owner approved was read from Sonarr then: any of it different now, and it stops.
    const ticked = seasons
      .filter((s) => s.monitored)
      .map((s) => s.seasonNumber)
      .join(",");
    if (
      !afterAdd &&
      (show.title !== title ||
        show.monitored !== (p.wasSeries === true) ||
        ticked !== String(p.wasSeasons ?? ""))
    )
      return {
        ok: false,
        stale: true,
        result: `${title} changed in ${service.name} since this plan was approved. Nothing was changed; plan it again.`,
      };
    const wasOff = !show.monitored;
    seriesOn = true;
    next = seasons.map((s) => ({
      ...s,
      monitored: s.seasonNumber === season ? true : wasOff ? false : s.monitored,
    }));
  }
  const put = await lib.arr(
    service,
    "PUT",
    `/api/v3/series/${show.id}?moveFiles=false`,
    `${opts.undo ? "put back" : "monitor"} season ${season} of ${title} (approved plan)`,
    { body: { ...show, monitored: seriesOn, seasons: next } },
  );
  if (!put.ok)
    return {
      ok: false,
      result: `${service.name} refused the change (${put.status}). Nothing else was changed.`,
    };
  const after = await seriesByTvdb(lib, service, tvdbId, "read the series back");
  const got = seasonsOf(after);
  const verified =
    Boolean(after) &&
    after!.monitored === seriesOn &&
    next.every(
      (s) => got.find((x) => x.seasonNumber === s.seasonNumber)?.monitored === s.monitored,
    );
  const on = got.filter((s) => s.monitored).map((s) => s.seasonNumber);
  const result = opts.undo
    ? verified
      ? `${title} is back to how it was in ${service.name}${on.length ? ` (monitored: ${named(on)})` : " (no season monitored)"}.`
      : `${service.name} accepted the change, but ${title} does not read back as it was.`
    : verified
      ? `Monitoring season ${season} of ${title}, verified: ${service.name} reports the series monitored with ${named(on)} ticked. It downloads as its episodes come out.`
      : `${service.name} accepted the change, but season ${season} of ${title} does not read back as monitored.`;
  return {
    result,
    verified,
    detail: { series: title, season, monitoredSeasons: on, seriesMonitored: after?.monitored },
  };
}

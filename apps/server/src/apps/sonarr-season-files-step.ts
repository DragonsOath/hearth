import { seasonList, type StepChange, type StepParams } from "@dragon-control/core";
import type { StepOutcome } from "../jobs/operations";
import { gb, type MediaLibrary, type SonarrSeries } from "./media-library";

/**
 * Deleting the episode files of whole seasons of one show in Sonarr (season following, part 3):
 * the season variant of the app-sonarr-delete-file step, named by the series and the season
 * numbers (params.seriesId, params.seasons: "2,3", or "all" for every file the show has).
 *
 * It only deletes files. The show stays in Sonarr, and whether Sonarr looks for them again is the
 * monitoring's business: a plan that wants them gone for good stops monitoring first, with the
 * steps that already do that (the series edit's monitored seasons, app-sonarr-set-monitored).
 *
 * Same contract as every step: the plan reads and states what goes, file by file counted; the run
 * reads again and stops if a file has arrived in those seasons since (something was downloaded:
 * nothing is deleted); one call (DELETE /api/v3/episodefile/bulk); read back.
 */

type Service = { id: string; name: string; localUrl: string; hostId: string };
interface EpisodeFile {
  id: number;
  seasonNumber?: number;
  size?: number;
}

export class SeasonFilesPlanError extends Error {}

const whole = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v)
    ? v
    : typeof v === "string" && /^\d+$/.test(v)
      ? Number(v)
      : undefined;

/** "2,3" as season numbers; "all" as nothing (every season). Undefined: not a season list. */
function seasonsOf(v: unknown): number[] | "all" | undefined {
  if (v === "all") return "all";
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return [v];
  if (typeof v !== "string" || !/^\d{1,4}(,\d{1,4})*$/.test(v)) return undefined;
  return [...new Set(v.split(",").map(Number))].sort((a, b) => a - b);
}

/** Whether these step params name seasons of a series (rather than one episode file). */
export const isSeasonFilesStep = (p: StepParams | undefined) =>
  p?.episodeFileId === undefined &&
  whole(p?.seriesId) !== undefined &&
  seasonsOf(p?.seasons) !== undefined;

async function filesOf(
  lib: MediaLibrary,
  service: Service,
  seriesId: number,
  what: string,
): Promise<EpisodeFile[] | undefined> {
  const r = await lib.arr<EpisodeFile[]>(
    service,
    "GET",
    `/api/v3/episodefile?seriesId=${seriesId}`,
    what,
  );
  return r.ok && Array.isArray(r.data) ? r.data : undefined;
}

const inSeasons = (files: EpisodeFile[], seasons: number[] | "all") =>
  seasons === "all" ? files : files.filter((f) => seasons.includes(Number(f.seasonNumber)));
const sizeOf = (files: EpisodeFile[]) => files.reduce((n, f) => n + (Number(f.size) || 0), 0);
const what = (seasons: number[] | "all") =>
  seasons === "all" ? "every season" : seasonList(seasons).toLowerCase();
const filesWord = (n: number) => `${n} episode file${n === 1 ? "" : "s"}`;

export async function planSeasonFiles(
  lib: MediaLibrary,
  service: Service,
  params: StepParams | undefined,
): Promise<[StepChange, StepParams]> {
  const seriesId = whole(params?.seriesId);
  const seasons = seasonsOf(params?.seasons);
  if (!seriesId || !seasons)
    throw new SeasonFilesPlanError(
      'Say which series and seasons (params.seriesId, and params.seasons as "2,3" or "all").',
    );
  const show: SonarrSeries | undefined = await lib.oneSeries(service, seriesId);
  if (!show) throw new SeasonFilesPlanError(`${service.name} has no series #${seriesId}.`);
  const all = await filesOf(lib, service, seriesId, "read a series' episode files (plan)");
  if (!all) throw new SeasonFilesPlanError(`${service.name} did not list ${show.title}'s files.`);
  const mine = inSeasons(all, seasons);
  if (!mine.length)
    throw new SeasonFilesPlanError(
      `${show.title} has no files in ${what(seasons)} in ${service.name}.`,
    );
  const size = sizeOf(mine);
  const bin = await lib.recycleBin(service);
  // Sonarr looks again for an episode it monitors, in a series it monitors.
  const ticked = (Array.isArray(show.seasons) ? show.seasons : []) as {
    seasonNumber: number;
    monitored: boolean;
  }[];
  const again =
    show.monitored &&
    ticked.some(
      (s) => s.monitored && (seasons === "all" || seasons.includes(Number(s.seasonNumber))),
    );
  const scope = seasons === "all" ? "all its files" : what(seasons);
  return [
    {
      summary: `Delete ${filesWord(mine.length)} (${gb(size)} GB) of ${show.title}: ${scope}, in ${service.name}`,
      settings: [
        {
          name: `${show.title}: ${scope}`,
          before: `${filesWord(mine.length)}, ${gb(size)} GB`,
          after: "Deleted",
        },
        { name: "Where they go", before: "On disk", after: bin },
        {
          name: "Afterwards",
          before: "On disk",
          after: again
            ? `No files, and ${service.name} still monitors some of these episodes, so it will search for them again`
            : `No files, and ${service.name} does not search for them (not monitored). ${show.title} stays listed`,
        },
      ],
    },
    {
      seriesId,
      title: show.title,
      seasons: seasons === "all" ? "all" : seasons.join(","),
      fileIds: mine
        .map((f) => f.id)
        .sort((a, b) => a - b)
        .join(","),
      size,
    },
  ];
}

export interface SeasonFilesRunResult {
  result: string;
  verified: boolean;
  detail: Record<string, unknown>;
  freed: number;
}

export async function runSeasonFiles(
  lib: MediaLibrary,
  service: Service,
  p: StepParams,
): Promise<SeasonFilesRunResult | StepOutcome> {
  const seriesId = whole(p.seriesId)!;
  const seasons = seasonsOf(p.seasons)!;
  const title = String(p.title ?? "the show");
  const approved = new Set(
    String(p.fileIds ?? "")
      .split(",")
      .filter(Boolean)
      .map(Number),
  );
  const show = await lib.oneSeries(service, seriesId);
  if (!show)
    return {
      ok: false,
      stale: true,
      result: `${title} is no longer in ${service.name}. Nothing was deleted.`,
    };
  if (show.title !== title)
    return {
      ok: false,
      stale: true,
      result: `Series #${seriesId} is now ${show.title}, not ${title} as approved. Nothing was deleted; plan it again.`,
    };
  const all = await filesOf(lib, service, seriesId, "read a series' episode files");
  if (!all)
    return {
      ok: false,
      result: `${service.name} did not list ${title}'s files. Nothing was deleted.`,
    };
  const now = inSeasons(all, seasons);
  // A file that was not there when the owner approved: something was downloaded since.
  const arrived = now.filter((f) => !approved.has(f.id));
  if (arrived.length)
    return {
      ok: false,
      stale: true,
      result: `${filesWord(arrived.length)} of ${title} arrived in ${what(seasons)} since this plan was approved. Nothing was deleted; plan it again.`,
    };
  if (!now.length)
    return {
      result: `${title} already has no files in ${what(seasons)} in ${service.name}. Nothing needed deleting.`,
      verified: true,
      detail: { series: title, seasons: String(p.seasons), files: 0 },
      freed: 0,
    };
  const ids = now.map((f) => f.id);
  const size = sizeOf(now);
  const del = await lib.arr(
    service,
    "DELETE",
    "/api/v3/episodefile/bulk",
    `delete ${filesWord(ids.length)} of ${title} (approved plan)`,
    { body: { episodeFileIds: ids } },
  );
  if (!del.ok)
    return {
      ok: false,
      result: `${service.name} refused to delete them (${del.status}). Nothing was deleted.`,
    };
  const after = await filesOf(lib, service, seriesId, "read the files back");
  const left = after ? after.filter((f) => ids.includes(f.id)) : undefined;
  const verified = left !== undefined && left.length === 0;
  return {
    result: verified
      ? `Deleted ${filesWord(ids.length)} (${gb(size)} GB) of ${title}, ${what(seasons)}, verified: ${service.name} no longer has them. ${title} is still listed in ${service.name}.`
      : left
        ? `${service.name} accepted the delete, but still has ${filesWord(left.length)} of them.`
        : `${service.name} accepted the delete, but the files could not be read back.`,
    verified,
    detail: { series: title, seasons: String(p.seasons), files: ids.length, sizeGB: gb(size) },
    freed: verified ? size : 0,
  };
}

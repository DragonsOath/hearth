/**
 * Paid indexers against free ones (12-09, the owner: "I pay for Usenet ... what percentage of
 * those downloads would I not have been able to find on the free ones?", then: "'worth it' is
 * subjective. The user has the information", and: "Of everything I wanted, how often could
 * Usenet satisfy my requirements, how often did free sources have to rescue the request, and how
 * long did each source have an advantage?").
 *
 * Facts, no verdict. Every download Radarr and Sonarr imported is looked for on the other side:
 * one from a paid indexer (a Usenet indexer, a paid tracker) on the free indexers, one from a
 * free indexer on the paid ones. With paid indexers first in line, a free download means the
 * paid side didn't have it then, or its copy failed. Hearth keeps looking for what the other side
 * lacks, so the day it lands is caught and each side's head start is measured.
 */

export type Side = "paid" | "free";

/** What the other side had for one download. */
export type OtherVerdict =
  /** Not looked for yet. */
  | "unchecked"
  /** The other side had it by the download, or within a day of it. */
  | "other-first"
  /** The other side got it after the download: `lagDays` later (this side's head start). */
  | "other-later"
  /** The other side doesn't have it at the same quality (yet). Looked for again on a schedule. */
  | "only-here";

export interface OtherCopy {
  indexer: string;
  title: string;
  /** When the indexer says it was uploaded. */
  publishedAt?: string;
  seeders?: number;
}

export interface PaidDownload {
  /** `<service id>:<download id>`. */
  key: string;
  app: "radarr" | "sonarr";
  /** Which side it came from. */
  side: Side;
  /** "Tracker S01E05", "Tracker season 1", "Dune Part Two (2024)". */
  title: string;
  /** The release as grabbed. */
  release: string;
  /** The indexer it came from. */
  indexer: string;
  grabbedAt: string;
  /** 2160, 1080, 720, 480; missing when the release doesn't say. */
  resolution?: number;
  verdict: OtherVerdict;
  /** The other side's copy that settled it, for other-first and other-later. */
  other?: OtherCopy;
  /** Days from the download until the other side had it (other-later). */
  lagDays?: number;
  /** The other side has it, but only at a lower quality or with no one seeding (only-here). */
  lesser?: OtherCopy & { why: "quality" | "seeders" };
  /** A free download whose paid grab came first and never imported (failed, or was removed). */
  paidFailed?: boolean;
  checks: number;
  checkedAt?: string;
  nextCheckAt?: string;
  /** Why the last look failed (an indexer down); tried again later. */
  error?: string;
}

export interface PaidIndexersSettings {
  /** Off until the owner starts it: each look is a search on their indexers. */
  on: boolean;
  /** Only downloads from this day on (YYYY-MM-DD). Missing: the first paid download Hearth finds. */
  since?: string;
  /** The indexers the owner pays for, by Prowlarr id. Missing: every Usenet indexer. */
  paid?: number[];
  /** What each paid indexer costs a year, by Prowlarr id, in the owner's own currency. */
  yearlyCost?: Record<string, number>;
}

export interface SideCounts {
  /** Downloads from this side since the start day. */
  downloads: number;
  checked: number;
  otherFirst: number;
  otherLater: number;
  onlyHere: number;
  /** Free downloads whose paid copy failed first (free side only). */
  paidFailed: number;
  /** The middle of the other-later waits (this side's head start), in days. */
  medianLagDays?: number;
  /** The longest other-later wait, in days. */
  longestLagDays?: number;
}

export interface PaidIndexerSummary extends SideCounts {
  name: string;
  id?: number;
  yearlyCost?: number;
}

export interface PaidIndexersView {
  settings: PaidIndexersSettings;
  /** The day counted from (the setting, or the first paid download found). */
  since?: string;
  /** Days from `since` until now, for a yearly pace. */
  spanDays?: number;
  /** Prowlarr's enabled indexers, and whether each is marked paid. */
  indexers: { id: number; name: string; protocol: string; paid: boolean }[];
  paid: SideCounts;
  free: SideCounts;
  /** Each paid indexer's own downloads. */
  byIndexer: PaidIndexerSummary[];
  /** Newest first. */
  downloads: PaidDownload[];
  /** Why it can't run (no Prowlarr, no Radarr or Sonarr, nothing marked paid). */
  blocked?: string;
  /** Downloads not looked for yet. */
  queued: number;
  lastDiscoverAt?: string;
}

/** Counts for a set of downloads. */
export function sideCounts(list: PaidDownload[]): SideCounts {
  const n = (v: OtherVerdict) => list.filter((g) => g.verdict === v).length;
  const otherFirst = n("other-first");
  const otherLater = n("other-later");
  const onlyHere = n("only-here");
  const lags = list
    .filter((g) => g.verdict === "other-later" && g.lagDays !== undefined)
    .map((g) => g.lagDays!)
    .sort((a, b) => a - b);
  const mid = lags.length
    ? lags.length % 2
      ? lags[(lags.length - 1) / 2]!
      : (lags[lags.length / 2 - 1]! + lags[lags.length / 2]!) / 2
    : undefined;
  return {
    downloads: list.length,
    checked: otherFirst + otherLater + onlyHere,
    otherFirst,
    otherLater,
    onlyHere,
    paidFailed: list.filter((g) => g.paidFailed).length,
    ...(mid !== undefined ? { medianLagDays: Math.round(mid * 10) / 10 } : {}),
    ...(lags.length ? { longestLagDays: lags[lags.length - 1]! } : {}),
  };
}

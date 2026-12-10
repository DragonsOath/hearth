/**
 * What paid indexers get you (12-09, the owner: "I pay for Usenet ... what percentage of those
 * downloads would I not have been able to find on the free ones?", then: "'worth it' is
 * subjective. The user has the information."). Facts, no verdict: for every download that came
 * from an indexer the owner pays for (a Usenet indexer, a paid tracker), whether the other
 * indexers had it when it was downloaded, and if not, how long it took them, or that they still
 * don't. Hearth keeps looking, so the day a copy lands elsewhere is caught. The owner weighs it
 * against the price.
 */

/** What the other indexers had for one download from a paid indexer. */
export type FreeVerdict =
  /** Not looked for yet. */
  | "unchecked"
  /** Another indexer had it by the download, or within a day of it. */
  | "free-first"
  /** Another indexer got it after the download: `lagDays` later. */
  | "free-later"
  /** No other indexer has it at the same quality (yet). Looked for again on a schedule. */
  | "only-paid";

export interface FreeCopy {
  indexer: string;
  title: string;
  /** When the indexer says it was uploaded. */
  publishedAt?: string;
  seeders?: number;
}

export interface PaidGrab {
  /** `<service id>:<download id>`. */
  key: string;
  app: "radarr" | "sonarr";
  /** "Tracker S01E05", "Tracker season 1", "Dune Part Two (2024)". */
  title: string;
  /** The release as grabbed. */
  release: string;
  /** The paid indexer it came from. */
  indexer: string;
  grabbedAt: string;
  /** 2160, 1080, 720, 480; missing when the release doesn't say. */
  resolution?: number;
  verdict: FreeVerdict;
  /** The other indexer's copy that settled it, for free-first and free-later. */
  free?: FreeCopy;
  /** Days from the download until another indexer had it (free-later). */
  lagDays?: number;
  /** Another indexer has it, but only at a lower quality or with no one seeding (only-paid). */
  lesser?: FreeCopy & { why: "quality" | "seeders" };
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

export interface PaidCounts {
  /** Downloads from the paid indexer(s) since the start day. */
  downloads: number;
  checked: number;
  freeFirst: number;
  freeLater: number;
  onlyPaid: number;
  /** The middle of the free-later waits, in days. */
  medianLagDays?: number;
  /** The longest free-later wait, in days. */
  longestLagDays?: number;
}

export interface PaidIndexerSummary extends PaidCounts {
  name: string;
  id?: number;
  yearlyCost?: number;
}

export interface PaidIndexersView {
  settings: PaidIndexersSettings;
  /** The day counted from (the setting, or the first paid download found). */
  since?: string;
  /** Prowlarr's enabled indexers, and whether each is marked paid. */
  indexers: { id: number; name: string; protocol: string; paid: boolean }[];
  /** Every download the apps imported since the start day, from any indexer. */
  allDownloads: number;
  /** All paid indexers together. */
  totals: PaidCounts;
  byIndexer: PaidIndexerSummary[];
  /** Newest first. */
  grabs: PaidGrab[];
  /** Why it can't run (no Prowlarr, no Radarr or Sonarr, nothing marked paid). */
  blocked?: string;
  /** Downloads not looked for yet. */
  queued: number;
  lastDiscoverAt?: string;
}

/** Counts for a set of downloads. */
export function paidCounts(grabs: PaidGrab[]): PaidCounts {
  const n = (v: FreeVerdict) => grabs.filter((g) => g.verdict === v).length;
  const freeFirst = n("free-first");
  const freeLater = n("free-later");
  const onlyPaid = n("only-paid");
  const lags = grabs
    .filter((g) => g.verdict === "free-later" && g.lagDays !== undefined)
    .map((g) => g.lagDays!)
    .sort((a, b) => a - b);
  const mid = lags.length
    ? lags.length % 2
      ? lags[(lags.length - 1) / 2]!
      : (lags[lags.length / 2 - 1]! + lags[lags.length / 2]!) / 2
    : undefined;
  return {
    downloads: grabs.length,
    checked: freeFirst + freeLater + onlyPaid,
    freeFirst,
    freeLater,
    onlyPaid,
    ...(mid !== undefined ? { medianLagDays: Math.round(mid * 10) / 10 } : {}),
    ...(lags.length ? { longestLagDays: lags[lags.length - 1]! } : {}),
  };
}

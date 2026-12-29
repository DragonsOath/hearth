import { describe, expect, it } from "vitest";
import { joinUrl } from "./http";
import {
  PLEX_PAGE,
  readPlexPlays,
  readPlexShow,
  type Get,
  type PlexHistoryRow,
} from "./season-history";

/**
 * Season following's reads of Plex's history, against a real, disposable Plex (plex-hearth-test,
 * as plex-real.test.ts uses). Skipped unless HEARTH_PLEX_TEST_URL points at such an instance.
 * Reads only: it checks the things the stand-in can only assume, that Plex honours the oldest
 * first sort, the viewedAt>= filter and the paging the reader relies on.
 */

const url = process.env.HEARTH_PLEX_TEST_URL;
// The test Plex trusts its own network; a token is still sent, as Hearth always does.
const TOKEN = "hearth-test";

const get: Get = async <T>(path: string) => {
  const r = await fetch(joinUrl(url!, path), {
    method: "GET",
    headers: { Accept: "application/json", "X-Plex-Token": TOKEN },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Plex answered ${r.status} for ${path.split("?")[0]}.`);
  return (await r.json()) as T;
};

describe.skipIf(!url)("season following against a real test Plex", () => {
  it("lists history oldest first, a page at a time, and only since a given time", async () => {
    type Page = { MediaContainer?: { totalSize?: number; Metadata?: PlexHistoryRow[] } };
    const page = (extra: string) =>
      get<Page>(
        `/status/sessions/history/all?sort=viewedAt:asc${extra}&X-Plex-Container-Start=0&X-Plex-Container-Size=${PLEX_PAGE}`,
      );
    const rows = (await page("")).MediaContainer?.Metadata ?? [];
    const times = rows.map((r) => Number(r.viewedAt));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    if (rows.length > 1) {
      const middle = times[Math.floor(times.length / 2)]!;
      const since = (await page(`&viewedAt%3E=${middle}`)).MediaContainer?.Metadata ?? [];
      expect(since.length).toBeGreaterThan(0);
      expect(since.every((r) => Number(r.viewedAt) >= middle)).toBe(true);
      expect(since.length).toBeLessThanOrEqual(rows.length);
      const two = await get<Page>(
        "/status/sessions/history/all?sort=viewedAt:asc&X-Plex-Container-Start=1&X-Plex-Container-Size=1",
      );
      expect(two.MediaContainer?.Metadata).toHaveLength(1);
      expect(Number(two.MediaContainer?.Metadata?.[0]?.viewedAt)).toBe(times[1]);
    }
    // An episode names its show by grandparentKey.
    const episode = rows.find((r) => r.type === "episode" && r.ratingKey);
    if (episode) expect(episode.grandparentKey).toMatch(/^\/library\/metadata\/\d+$/);
  });

  it("reads plays, then nothing new from where it stopped, and a played show's episodes", async () => {
    const first = await readPlexPlays(get, {});
    const again = await readPlexPlays(get, first.cursor);
    expect(again.cursor).toEqual(first.cursor);
    // Only plays in the newest second can come back.
    expect(again.plays.every((p) => p.at! >= (first.cursor.plex ?? 0) * 1000)).toBe(true);
    const play = first.plays[0];
    if (play) {
      const show = await readPlexShow(get, play.serverShowId, Date.now());
      expect(show?.title).toBeTruthy();
      expect(show?.episodes.get(play.season)).toContain(play.episode);
    }
  });
});

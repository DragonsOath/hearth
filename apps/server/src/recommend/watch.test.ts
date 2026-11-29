import { describe, expect, it } from "vitest";
import { nextToWatch, type EpisodeWatch } from "./watch";

const ep = (season: number, episode: number, o: Partial<EpisodeWatch> = {}): EpisodeWatch => ({
  id: `${season}-${episode}`,
  season,
  episode,
  watched: false,
  partway: false,
  ...o,
});

describe("where a show is picked up (Watch it)", () => {
  it("starts at the first episode when nothing is watched, specials left out", () => {
    expect(nextToWatch([ep(1, 2), ep(0, 1), ep(1, 1, { title: "Pilot" })])).toEqual({
      id: "1-1",
      season: 1,
      episode: 1,
      title: "Pilot",
      how: "start",
    });
  });

  it("opens the episode after the last one watched, across seasons", () => {
    const n = nextToWatch([
      ep(1, 1, { watched: true, lastPlayed: 1 }),
      ep(1, 2, { watched: true, lastPlayed: 2 }),
      ep(2, 1),
      ep(2, 2),
    ]);
    expect(n).toMatchObject({ id: "2-1", how: "next" });
  });

  it("resumes an episode stopped part way, unless something was watched after it", () => {
    expect(
      nextToWatch([
        ep(1, 1, { watched: true, lastPlayed: 1 }),
        ep(1, 2, { partway: true, lastPlayed: 5 }),
        ep(1, 3),
      ]),
    ).toMatchObject({ id: "1-2", how: "resume" });
    expect(
      nextToWatch([
        ep(1, 1, { partway: true, lastPlayed: 1 }),
        ep(1, 2, { watched: true, lastPlayed: 9 }),
        ep(1, 3),
      ]),
    ).toMatchObject({ id: "1-3", how: "next" });
  });

  it("follows the most recently watched, not the furthest, and starts over when all are watched", () => {
    expect(
      nextToWatch([
        ep(1, 1, { watched: true, lastPlayed: 9 }),
        ep(1, 2),
        ep(1, 5, { watched: true, lastPlayed: 1 }),
      ]),
    ).toMatchObject({ id: "1-2" });
    expect(
      nextToWatch([
        ep(1, 1, { watched: true, lastPlayed: 1 }),
        ep(1, 2, { watched: true, lastPlayed: 2 }),
      ]),
    ).toMatchObject({ id: "1-1", how: "next" });
    expect(nextToWatch([])).toBeUndefined();
  });

  it("leaves a TBA title out", () => {
    expect(nextToWatch([ep(1, 1, { title: "TBA" })])).not.toHaveProperty("title");
  });
});

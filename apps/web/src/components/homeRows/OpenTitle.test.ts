import { describe, expect, it } from "vitest";
import type { SearchResult } from "../dashboards/seerr/data";
import { cleanHint, pickMatch } from "./OpenTitle";

const r = (
  title: string,
  year: number,
  mediaType: "movie" | "tv",
  tmdbId: number,
): SearchResult => ({
  title,
  year,
  mediaType,
  tmdbId,
  overview: "",
  status: "available",
});

describe("a poster finds its title in Seerr", () => {
  it("reads Plex's bracketed year as a hint", () => {
    expect(cleanHint({ title: "The Goldbergs (2013)" })).toEqual({
      title: "The Goldbergs",
      year: 2013,
    });
    expect(cleanHint({ title: "Dig" })).toEqual({ title: "Dig" });
    expect(cleanHint({ title: "Ghosts (US)" })).toEqual({ title: "Ghosts" });
    expect(cleanHint({ title: "The Office (US) (2005)" })).toEqual({
      title: "The Office",
      year: 2005,
    });
  });

  it("prefers the same name and year, then the same kind", () => {
    const list = [
      r("The Goldbergs", 1949, "tv", 1),
      r("The Goldbergs", 2013, "tv", 2),
      r("The Goldbergs", 2013, "movie", 3),
    ];
    expect(pickMatch(list, { title: "The Goldbergs (2013)", kind: "tv" })?.tmdbId).toBe(2);
    expect(pickMatch(list, { title: "The Goldbergs", year: 2013, kind: "movie" })?.tmdbId).toBe(3);
  });

  it("an episode's show matches on its name alone", () => {
    expect(
      pickMatch([r("Doctor Who", 2005, "tv", 57243)], { title: "Doctor Who", kind: "tv" })?.tmdbId,
    ).toBe(57243);
  });

  it("opens nothing rather than the wrong title", () => {
    expect(pickMatch([r("Dig Two", 2026, "tv", 9)], { title: "Dig", year: 2026 })).toBeUndefined();
    expect(
      pickMatch([r("Merlin", 1998, "movie", 4)], { title: "Merlin", year: 2008 }),
    ).toBeUndefined();
    expect(pickMatch([], { title: "Anything" })).toBeUndefined();
  });
});

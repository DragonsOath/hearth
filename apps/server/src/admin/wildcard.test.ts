import { describe, expect, it } from "vitest";
import { wildcardMatch } from "./host";

describe("find by name: * and ? wildcards (security checklist F15)", () => {
  it("matches like a shell glob, ignoring case", () => {
    expect(wildcardMatch("*.mkv", "Movie.MKV")).toBe(true);
    expect(wildcardMatch("s??e01*", "S01E01 Pilot.mp4")).toBe(true);
    expect(wildcardMatch("*report*2026*", "Q4 Report final 2026.pdf")).toBe(true);
    expect(wildcardMatch("*.mkv", "movie.mp4")).toBe(false);
    expect(wildcardMatch("a?c", "abbc")).toBe(false);
    expect(wildcardMatch("*", "")).toBe(true);
    expect(wildcardMatch("abc", "abc")).toBe(true);
    // Regex characters are plain letters here.
    expect(wildcardMatch("a.b(c)[d]", "a.b(c)[d]")).toBe(true);
    expect(wildcardMatch("a.b", "axb")).toBe(false);
  });

  it("a hostile pattern finishes at once (a regex took 21 seconds on 5 stars)", () => {
    const name = "a".repeat(200);
    const start = performance.now();
    expect(wildcardMatch("*a*a*a*a*a*a*a*a*b", name)).toBe(false);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

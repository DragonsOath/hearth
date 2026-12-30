import { describe, expect, it } from "vitest";
import {
  AUTO_ROW_TEMPLATES,
  checkAutoRow,
  checkScheme,
  eligible,
  fillTitles,
  inSeason,
  matchesFilter,
  pickTitles,
  replacementFor,
  surpriseScheme,
  interleaves,
  libraryOrder,
  lineupByLibrary,
  normalizeOrder,
  orderLibrary,
  orderMixed,
  orderWords,
  poolLibraries,
  type AutoRow,
  type AutoRowTitle,
  type AutoScheme,
} from "./auto-rows";

const NOW = new Date("2026-12-28T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

/** A library of 8,000 movies and 300 shows with spread-out metadata (spec: large-library test). */
function library(): AutoRowTitle[] {
  const genres = [
    ["Comedy"],
    ["Action", "Comedy"],
    ["Drama", "Romance"],
    ["Horror"],
    ["Science Fiction", "Thriller"],
    ["Animation", "Family", "Adventure"],
    ["Crime", "Thriller"],
    ["Fantasy", "Adventure"],
    ["Documentary"],
    ["Mystery"],
    ["Western"],
    ["War", "History"],
    ["Romance", "Comedy"],
    ["Music"],
  ];
  const ratings = ["PG", "PG-13", "R", "G", "TV-PG", "TV-MA"];
  const out: AutoRowTitle[] = [];
  for (let i = 0; i < 8000; i++)
    out.push({
      id: String(10000 + i),
      title: `Movie ${i}`,
      libraryId: "1",
      kind: "movie",
      year: 1950 + (i % 76),
      genres: genres[i % genres.length]!,
      rating: 4 + ((i * 7) % 60) / 10,
      minutes: 70 + ((i * 13) % 110),
      watched: i % 3 === 0,
      addedAt: ago(i % 400),
      ...(i % 3 === 0 ? { lastViewedAt: ago((i * 11) % 900) } : {}),
      contentRating: ratings[i % ratings.length],
    });
  for (let i = 0; i < 300; i++)
    out.push({
      id: String(90000 + i),
      title: `Show ${i}`,
      libraryId: "2",
      kind: "show",
      year: 1975 + (i % 50),
      genres: genres[(i * 3) % genres.length]!,
      rating: 5 + ((i * 3) % 50) / 10,
      watched: i % 4 === 0,
      contentRating: i % 2 ? "TV-PG" : "TV-14",
    });
  return out;
}

describe("Ember Automated Rows: the rules", () => {
  const t: AutoRowTitle = {
    id: "1",
    title: "A",
    libraryId: "1",
    kind: "movie",
    year: 1994,
    genres: ["Sci-Fi & Fantasy"],
    rating: 8.1,
    minutes: 88,
    watched: true,
    lastViewedAt: ago(500),
    contentRating: "PG",
  };

  it("matches genres forgivingly, and every other rule exactly", () => {
    expect(matchesFilter(t, { anyGenre: ["Sci-Fi"] }, NOW)).toBe(true);
    expect(matchesFilter(t, { anyGenre: ["Fantasy"] }, NOW)).toBe(true);
    expect(matchesFilter(t, { anyGenre: ["Horror"] }, NOW)).toBe(false);
    expect(matchesFilter(t, { yearFrom: 1990, yearTo: 1999 }, NOW)).toBe(true);
    expect(matchesFilter(t, { maxMinutes: 90 }, NOW)).toBe(true);
    expect(matchesFilter(t, { minMinutes: 120 }, NOW)).toBe(false);
    expect(matchesFilter(t, { unwatched: true }, NOW)).toBe(false);
    expect(matchesFilter(t, { family: true }, NOW)).toBe(true);
    expect(matchesFilter(t, { notWatchedForDays: 365 }, NOW)).toBe(true);
    expect(matchesFilter(t, { notWatchedForDays: 600 }, NOW)).toBe(false);
  });

  it("never matches a rule on missing metadata (no year is not a 90s movie)", () => {
    const bare: AutoRowTitle = { id: "2", title: "B", libraryId: "1", kind: "movie", genres: [] };
    expect(matchesFilter(bare, { yearFrom: 1990 }, NOW)).toBe(false);
    expect(matchesFilter(bare, { maxMinutes: 90 }, NOW)).toBe(false);
    expect(matchesFilter(bare, { minRating: 5 }, NOW)).toBe(false);
    expect(matchesFilter(bare, { family: true }, NOW)).toBe(false);
  });

  it("knows its seasons, across the new year too", () => {
    expect(
      inSeason({ season: { from: "10-01", to: "10-31" } }, new Date("2026-10-15T12:00:00Z")),
    ).toBe(true);
    expect(inSeason({ season: { from: "10-01", to: "10-31" } }, NOW)).toBe(false);
    expect(
      inSeason({ season: { from: "12-01", to: "02-28" } }, new Date("2027-01-10T12:00:00Z")),
    ).toBe(true);
  });

  it("has unique idea ids and names", () => {
    const ids = AUTO_ROW_TEMPLATES.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(AUTO_ROW_TEMPLATES.map((x) => x.name)).size).toBe(ids.length);
  });
});

describe("Ember Automated Rows: a starting lineup and Replace", () => {
  const pool = library();

  it("Surprise me makes a full lineup from ideas that really fit this library", () => {
    const s = surpriseScheme(pool, { now: NOW, seed: "2026-12-28" });
    expect(s.rows.length).toBe(7);
    for (const r of s.rows) expect(eligible(r, pool, NOW).length).toBeGreaterThanOrEqual(5);
    expect(new Set(s.rows.map((r) => r.name)).size).toBe(7);
    // The same day gives the same lineup.
    expect(surpriseScheme(pool, { now: NOW, seed: "2026-12-28" }).rows.map((r) => r.name)).toEqual(
      s.rows.map((r) => r.name),
    );
  });

  it("only offers ideas of the kinds the library has", () => {
    const movies = pool.filter((x) => x.kind === "movie");
    const s = surpriseScheme(movies, { now: NOW, seed: "x" });
    for (const r of s.rows) expect(r.kinds).toEqual(["movie"]);
  });

  it("Replace changes only that row, to a different idea each time, never one already shown", () => {
    let s = surpriseScheme(pool, { now: NOW, seed: "d" });
    const target = s.rows[2]!.id;
    const others = s.rows.filter((r) => r.id !== target).map((r) => r.name);
    const seen = [s.rows[2]!.name];
    for (let i = 0; i < 5; i++) {
      const next = replacementFor(s, target, pool, { now: NOW, seed: `d${i}` })!;
      expect(next.id).toBe(target);
      expect(seen).not.toContain(next.name);
      seen.push(next.name);
      s = { ...s, rows: s.rows.map((r) => (r.id === target ? next : r)) };
      expect(s.rows.filter((r) => r.id !== target).map((r) => r.name)).toEqual(others);
      expect(s.rows.findIndex((r) => r.id === target)).toBe(2);
    }
  });

  it("Replace says there is nothing left rather than offer a row with no titles", () => {
    const tiny = pool.slice(0, 3);
    const s = { ...surpriseScheme(pool, { now: NOW, seed: "z" }) };
    expect(replacementFor(s, s.rows[0]!.id, tiny, { now: NOW, seed: "z" })).toBeUndefined();
  });
});

describe("Ember Automated Rows: picking titles", () => {
  const pool = library();

  it("a day's titles are stable, and another day's are different", () => {
    const s = surpriseScheme(pool, { now: NOW, seed: "s" });
    const a = fillTitles(s, pool, { now: NOW, day: "2026-12-28" });
    const b = fillTitles(s, pool, { now: NOW, day: "2026-12-28" });
    const c = fillTitles(s, pool, { now: NOW, day: "2026-12-29" });
    expect(a.rows.map((r) => r.titles)).toEqual(b.rows.map((r) => r.titles));
    expect(a.rows.map((r) => r.titles)).not.toEqual(c.rows.map((r) => r.titles));
  });

  it("puts one title in one row of the lineup only", () => {
    const s = fillTitles(surpriseScheme(pool, { now: NOW, seed: "s" }), pool, {
      now: NOW,
      day: "x",
    });
    const all = s.rows.flatMap((r) => Object.values(r.titles ?? {}).flat());
    expect(new Set(all).size).toBe(all.length);
  });

  it("features titles not shown lately first, and uses recent ones only when it must", () => {
    const list = pool.slice(0, 30);
    const shown: Record<string, string> = {};
    for (const x of list.slice(0, 20)) shown[x.id] = ago(2);
    const picked = pickTitles(list, 10, { seed: "a", now: NOW, shown, cooldownDays: 30 });
    expect(picked.every((id) => !shown[id])).toBe(true);
    const more = pickTitles(list, 15, { seed: "a", now: NOW, shown, cooldownDays: 30 });
    expect(more.length).toBe(15);
    expect(more.slice(0, 10).every((id) => !shown[id])).toBe(true);
  });

  it("a row with few matches shares titles rather than come up empty", () => {
    const small = pool.filter((x) => x.kind === "show").slice(0, 40);
    for (let i = 0; i < 25; i++) {
      const s = fillTitles(surpriseScheme(small, { now: NOW, seed: `few${i}` }), small, {
        now: NOW,
        day: `d${i}`,
      });
      for (const r of s.rows)
        expect(Object.values(r.titles ?? {}).flat().length).toBeGreaterThanOrEqual(5);
    }
  });

  it("refreshing one row keeps the others and never borrows their titles", () => {
    const s = fillTitles(surpriseScheme(pool, { now: NOW, seed: "s" }), pool, {
      now: NOW,
      day: "1",
    });
    const one = s.rows[1]!.id;
    const r = fillTitles(s, pool, { now: NOW, day: "2", only: one });
    expect(r.rows.filter((x) => x.id !== one).map((x) => x.titles)).toEqual(
      s.rows.filter((x) => x.id !== one).map((x) => x.titles),
    );
    const mine = new Set(Object.values(r.rows[1]!.titles ?? {}).flat());
    for (const x of r.rows.filter((y) => y.id !== one))
      for (const id of Object.values(x.titles ?? {}).flat()) expect(mine.has(id)).toBe(false);
  });

  it("is quick on a big library", () => {
    const start = Date.now();
    const s = surpriseScheme(pool, { now: NOW, seed: "p" });
    fillTitles(s, pool, { now: NOW, day: "p" });
    for (let i = 0; i < 5; i++) replacementFor(s, s.rows[0]!.id, pool, { now: NOW, seed: `p${i}` });
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe("Ember Automated Rows: checking what the editor and Ember send", () => {
  it("cleans a row and keeps it inside the limits", () => {
    const r = checkAutoRow({
      name: "  Space Night  ",
      source: { template: "space-and-beyond" },
      kinds: ["movie", "tv"],
      size: 500,
      categoryEvery: "hourly",
      pinned: true,
    });
    expect(r.name).toBe("Space Night");
    expect(r.kinds).toEqual(["movie"]);
    expect(r.size).toBe(40);
    expect(r.categoryEvery).toBe("weekly");
    expect(r.pinned).toBe(true);
  });

  it("a curated row keeps only real titles of the library, and needs enough of them", () => {
    const known = new Set(["1", "2", "3", "4", "5", "6"]);
    const r = checkAutoRow(
      { name: "Small Towns", source: { curated: ["1", "2", "3", "4", "5", "999"] } },
      known,
    );
    expect(r.source).toEqual({ curated: ["1", "2", "3", "4", "5"] });
    expect(() =>
      checkAutoRow(
        { name: "Made Up", source: { curated: ["1", "2", "777", "888", "999"] } },
        known,
      ),
    ).toThrow(/at least 5 titles/);
  });

  it("refuses unknown ideas and missing sources in plain words", () => {
    expect(() => checkAutoRow({ name: "X", source: { template: "nope" } })).toThrow(/no row idea/);
    expect(() => checkAutoRow({ name: "X" })).toThrow(/where "X" gets its titles/);
    expect(() => checkAutoRow({ source: { template: "hidden-gems" } })).toThrow(/name/);
  });

  it("a lineup has at most 12 rows and a real time zone", () => {
    const row = { name: "A", source: { template: "hidden-gems" } };
    expect(() => checkScheme({ rows: Array(13).fill(row) })).toThrow(/at most 12/);
    expect(checkScheme({ rows: [row], timezone: "America/Los_Angeles" }).timezone).toBe(
      "America/Los_Angeles",
    );
    expect(checkScheme({ rows: [row], timezone: "rm -rf /" }).timezone).toBe("UTC");
  });
});

// 12-29: Plex keeps each library's rows together on Home, so a lineup is one ordered list per
// library. A row with titles in two libraries has a place in each.
describe("a lineup's order, library by library", () => {
  const row = (id: string, libs: string[]): AutoRow => ({
    id,
    name: id.slice(3).toUpperCase(),
    purpose: "",
    source: { template: "hidden-gems" },
    kinds: ["movie"],
    size: 20,
    pinned: false,
    categoryEvery: "weekly",
    contentEvery: "daily",
    titles: Object.fromEntries(libs.map((l) => [l, [`${l}1`]])),
  });
  // Movies is library 1, TV Shows library 2; "ar-both" is in both.
  const scheme = (order?: AutoScheme["order"]): AutoScheme => ({
    rows: [
      row("ar-mova", ["1"]),
      row("ar-tvaa", ["2"]),
      row("ar-movb", ["1"]),
      row("ar-both", ["1", "2"]),
      row("ar-tvbb", ["2"]),
    ],
    categoryCooldownDays: 28,
    titleCooldownDays: 30,
    timezone: "UTC",
    ...(order ? { order } : {}),
  });
  const ids = (s: Pick<AutoScheme, "rows" | "order">) =>
    lineupByLibrary(s).map((g) => [g.libraryId, g.rows.map((r) => r.id)]);

  it("a lineup saved as one mixed list reads as each library's rows in that list's order", () => {
    expect(ids(scheme())).toEqual([
      ["1", ["ar-mova", "ar-movb", "ar-both"]],
      ["2", ["ar-tvaa", "ar-both", "ar-tvbb"]],
    ]);
  });

  it("is stored library by library: rows grouped, every library's order written down", () => {
    const n = normalizeOrder(scheme());
    expect(n.rows.map((r) => r.id)).toEqual([
      "ar-mova",
      "ar-movb",
      "ar-both",
      "ar-tvaa",
      "ar-tvbb",
    ]);
    expect(n.order).toEqual({
      "1": ["ar-mova", "ar-movb", "ar-both"],
      "2": ["ar-tvaa", "ar-both", "ar-tvbb"],
    });
    expect(ids(n)).toEqual(ids(scheme()));
    expect(normalizeOrder(n)).toEqual(n);
  });

  it("a row in two libraries keeps its own place in each", () => {
    const s = scheme({
      "1": ["ar-both", "ar-mova", "ar-movb"],
      "2": ["ar-tvaa", "ar-tvbb", "ar-both"],
    });
    expect(ids(s)).toEqual([
      ["1", ["ar-both", "ar-mova", "ar-movb"]],
      ["2", ["ar-tvaa", "ar-tvbb", "ar-both"]],
    ]);
  });

  it("a row new to a library goes where the list puts it; rows gone from it are dropped", () => {
    const s = scheme({ "1": ["ar-movb", "ar-gone", "ar-mova"] });
    expect(libraryOrder(s, "1")).toEqual(["ar-movb", "ar-mova", "ar-both"]);
    const added = { ...s, rows: [row("ar-newm", ["1"]), ...s.rows] };
    expect(libraryOrder(added, "1")).toEqual(["ar-newm", "ar-movb", "ar-mova", "ar-both"]);
  });

  it("moves stay inside one library, and say which rows were not in it", () => {
    const { scheme: out, strays } = orderLibrary(scheme(), "1", ["ar-both", "ar-tvaa", "ar-mova"]);
    expect(strays).toEqual(["ar-tvaa"]);
    expect(libraryOrder(out, "1")).toEqual(["ar-both", "ar-mova", "ar-movb"]);
    // TV Shows did not change.
    expect(libraryOrder(out, "2")).toEqual(["ar-tvaa", "ar-both", "ar-tvbb"]);
  });

  it("a mixed order asked for ends grouped by library, each in that sequence", () => {
    const asked = ["ar-tvbb", "ar-movb", "ar-tvaa", "ar-mova"];
    expect(interleaves(scheme(), asked)).toBe(true);
    const { scheme: out, mixed } = orderMixed(scheme(), asked);
    expect(mixed).toBe(true);
    expect(ids(out)).toEqual([
      ["1", ["ar-movb", "ar-mova", "ar-both"]],
      ["2", ["ar-tvbb", "ar-tvaa", "ar-both"]],
    ]);
    expect(out.rows.map((r) => r.id)).toEqual([
      "ar-movb",
      "ar-mova",
      "ar-both",
      "ar-tvbb",
      "ar-tvaa",
    ]);
    expect(
      orderWords(out, {
        "1": { name: "Movies", kind: "movie" },
        "2": { name: "TV Shows", kind: "show" },
      }),
    ).toBe("Movies: “MOVB”, “MOVA”, “BOTH”. TV Shows: “TVBB”, “TVAA”, “BOTH”.");
  });

  it("an order already library by library does not count as mixing them", () => {
    expect(interleaves(scheme(), ["ar-mova", "ar-movb", "ar-both", "ar-tvaa", "ar-tvbb"])).toBe(
      false,
    );
    expect(orderMixed(scheme(), ["ar-movb", "ar-mova"]).mixed).toBe(false);
  });

  it("the lineup check keeps a per-library order and drops what is not a row id", () => {
    const checked = checkScheme({
      rows: scheme().rows,
      order: { "1": ["ar-movb", "nonsense", "ar-movb"], x: ["ar-mova"] },
    });
    expect(checked.order).toEqual({ "1": ["ar-movb"] });
  });

  it("libraries keep one fixed order, whatever row comes first", () => {
    const s = scheme();
    const tvFirst = { ...s, rows: [s.rows[1]!, ...s.rows.filter((_, i) => i !== 1)] };
    expect(lineupByLibrary(tvFirst).map((g) => g.libraryId)).toEqual(["1", "2"]);
    const moved = orderLibrary(normalizeOrder(s), "2", ["ar-both", "ar-tvaa"]).scheme;
    expect(lineupByLibrary(moved).map((g) => g.libraryId)).toEqual(["1", "2"]);
  });

  it("names libraries as Plex does, else by what they hold", () => {
    const t = (libraryId: string, kind: "movie" | "show", library?: string): AutoRowTitle => ({
      id: libraryId,
      title: "x",
      libraryId,
      kind,
      genres: [],
      ...(library ? { library } : {}),
    });
    expect(poolLibraries([t("1", "movie", "Films"), t("2", "show")])).toEqual({
      "1": { name: "Films", kind: "movie" },
      "2": { name: "TV Shows", kind: "show" },
    });
  });
});

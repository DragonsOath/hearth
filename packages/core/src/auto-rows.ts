/**
 * Ember Automated Rows (owner spec 12-28, "Hearth_Ember_Automated_Rows_FEATURE.md"): an opt-in
 * lineup of discovery rows on the media server's home screen that stays fresh on its own. A row's
 * category (its theme and rules) rotates on one schedule; the titles featured in it rotate on
 * another. Hearth does the routine work deterministically from the library's own metadata: a
 * pool of row ideas (AUTO_ROW_TEMPLATES) is checked against the real library, and titles are
 * picked with a seeded, exposure-aware shuffle, so no AI call is needed for a refresh. Ember
 * helps set the lineup up, edits it in words, and curates themes metadata cannot express (an
 * explicit, validated list of the library's own titles).
 *
 * Owner 12-28: setup, edits, Replace, Refresh titles, the idea pool and every schedule are free;
 * only Ember inventing brand-new themes on a schedule by herself is Premium.
 */

/** One title of the library, as Hearth reads it for rows. */
export interface AutoRowTitle {
  id: string;
  title: string;
  libraryId: string;
  /** The library's name in Plex ("Movies", "TV Shows"), for words. */
  library?: string;
  kind: "movie" | "show";
  year?: number;
  genres: string[];
  /** Audience rating, 0 to 10. */
  rating?: number;
  minutes?: number;
  /** Watched by the account Hearth reads with (the owner's). */
  watched?: boolean;
  /** When it was added to the library (ISO). */
  addedAt?: string;
  /** When the owner last watched it (ISO). */
  lastViewedAt?: string;
  /** The library's content rating ("PG-13", "TV-Y7"). */
  contentRating?: string;
  thumb?: string;
}

/**
 * What a row's titles must have, using only metadata every library carries. Genres match by
 * name, forgivingly: "Sci-Fi", "Science Fiction" and "Sci-Fi & Fantasy" are one idea.
 */
export interface AutoRowFilter {
  /** At least one of these genres. */
  anyGenre?: string[];
  /** Every one of these genres. */
  allGenres?: string[];
  /** None of these genres. */
  noGenre?: string[];
  yearFrom?: number;
  yearTo?: number;
  minRating?: number;
  /**
   * Leaves out titles rated below this. Unlike minRating, a title with no rating stays: a library
   * without ratings still fills the row.
   */
  notBelowRating?: number;
  maxMinutes?: number;
  minMinutes?: number;
  /** true: only unwatched; false: only watched. */
  unwatched?: boolean;
  /** Ratings that suit the whole family (G, PG, TV-Y, TV-G, TV-PG and the like). */
  family?: boolean;
  /** Watched before, but not for at least this many days. */
  notWatchedForDays?: number;
  /** Added in the last this many days. */
  addedWithinDays?: number;
}

export type AutoRowKind = "movie" | "show";

/** A row idea from the pool: a name, what it is for, and the rules that find its titles. */
export interface AutoRowTemplate {
  id: string;
  name: string;
  purpose: string;
  kinds: AutoRowKind[];
  filter: AutoRowFilter;
  /** Seasonal ideas show only in their window (month-day, inclusive, may wrap the year). */
  season?: { from: string; to: string };
}

export type CategoryEvery = "never" | "daily" | "weekly" | "biweekly" | "monthly";
export type ContentEvery = "never" | "daily" | "weekly" | "monthly";
export const CATEGORY_EVERY_VALUES: CategoryEvery[] = [
  "never",
  "daily",
  "weekly",
  "biweekly",
  "monthly",
];
export const CONTENT_EVERY_VALUES: ContentEvery[] = ["never", "daily", "weekly", "monthly"];

export const CATEGORY_EVERY: Record<CategoryEvery, string> = {
  never: "Keep this category",
  daily: "New category every day",
  weekly: "New category every week",
  biweekly: "New category every two weeks",
  monthly: "New category every month",
};
export const CONTENT_EVERY: Record<ContentEvery, string> = {
  never: "Keep these titles",
  daily: "Fresh titles every day",
  weekly: "Fresh titles every week",
  monthly: "Fresh titles every month",
};

/** How often, in a word, for the Automatic rows switches (12-30). */
export const EVERY_WORDS: Record<Exclude<CategoryEvery | ContentEvery, "never">, string> = {
  daily: "Daily",
  weekly: "Weekly",
  biweekly: "Every two weeks",
  monthly: "Monthly",
};

/** One row of the lineup. Its source is a template from the pool or Ember's own list. */
export interface AutoRow {
  id: string;
  name: string;
  purpose: string;
  /** A pool idea, or Ember's hand-picked list of this library's titles (by id). */
  source: { template: string } | { curated: string[]; filter?: AutoRowFilter };
  /** Movies, shows, or both (both: one row per library, under the same name). */
  kinds: AutoRowKind[];
  /** How many titles it shows. */
  size: number;
  /**
   * Pinned: the row never changes. Its category and its titles both stay: no scheduled change, no
   * Surprise me, no refresh (owner 12-31: "I want certain rows pinned and never changed"). Before
   * 12-31 a pin kept only the category and the titles still refreshed; pins saved then take this
   * meaning. "Keep this category" (categoryEvery never) is the way to keep a category with fresh
   * titles.
   */
  pinned: boolean;
  categoryEvery: CategoryEvery;
  contentEvery: ContentEvery;
  /** The titles chosen now, by library (set by Hearth, shown in the preview). */
  titles?: Record<string, string[]>;
  /**
   * Libraries this row stays out of, by Plex's library number (12-31). A row with movies and shows
   * is one row in every library of that kind; taking it out of one leaves the others as they are.
   */
  skipLibraries?: string[];
  /**
   * Titles this row never shows (by id): the owner's or Ember's veto of a title the row's rules
   * found but that does not belong ("Independence Day is no hidden gem"). Kept when its titles
   * refresh; a new category starts without them.
   */
  never?: string[];
  /** Ideas this row already showed and the owner replaced, this session: not offered again. */
  replaced?: string[];
  /** When its category last changed, and its titles (ISO; set by Hearth). */
  categoryAt?: string;
  contentAt?: string;
}

/** The whole lineup and its defaults. */
export interface AutoScheme {
  rows: AutoRow[];
  /** A replaced category stays out of rotation this long. */
  categoryCooldownDays: number;
  /** A title featured in a row stays out of rows this long, when the pool allows. */
  titleCooldownDays: number;
  /** The owner's time zone, for "daily" and "weekly" (IANA name). */
  timezone: string;
  /**
   * Each library's rows in their order on Home, by library id (12-29). Plex keeps each
   * library's rows together, so a lineup is one ordered list per library, never one mixed list.
   * Lineups saved before this have none: their order comes from `rows` (see libraryOrder).
   *
   * A list may also name the library's other rows on Home (12-31), by Plex's own id for each
   * ("movie.recentlyadded.1", "custom.collection.1.9001"): Recently Added, Recently Released and
   * the owner's own rows. Those are locked rows: Hearth never changes them, and the list only says
   * where the lineup's rows sit among them (see libraryLineup). A locked row not named keeps
   * Plex's place for it, above the lineup's rows.
   */
  order?: Record<string, string[]>;
  /**
   * Libraries the row ideas stay out of, by Plex's library number (12-31): a stand-up specials
   * library is a poor place for "Hidden Gems". Only rows from the idea pool follow it; a row of
   * hand-picked titles goes wherever its titles are. Undefined: never decided, so a lineup with no
   * rows yet starts with the libraries defaultSkipLibraries names.
   */
  skipLibraries?: string[];
}

/**
 * `rows`: 24 since 12-31 (it was 12; the owner wanted a 13th). Each row is one collection per
 * library it is in, and Plex's Home stays usable well past that, so the cap only stops a runaway
 * list.
 */
export const AUTO_ROW_LIMITS = {
  rows: 24,
  size: 40,
  minSize: 5,
  name: 60,
  curated: 100,
  never: 200,
} as const;

/** Said whenever a lineup is full, with the number, so nobody has to guess the cap. */
export const lineupFullSays = (have: number) =>
  `The lineup is full: it has ${have} rows and a lineup holds at most ${AUTO_ROW_LIMITS.rows}. Remove or replace a row first.`;
export const AUTO_ROW_DEFAULTS = {
  size: 20,
  categoryCooldownDays: 28,
  titleCooldownDays: 30,
} as const;

/** Genre spellings libraries use for one idea, lower-cased. */
const GENRE_ALIASES: Record<string, string[]> = {
  "stand-up": ["stand-up", "stand up", "standup", "stand-up comedy", "stand up comedy"],
  "sci-fi": ["sci-fi", "science fiction", "sci-fi & fantasy", "science-fiction", "scifi"],
  fantasy: ["fantasy", "sci-fi & fantasy"],
  action: ["action", "action & adventure"],
  adventure: ["adventure", "action & adventure"],
  family: ["family", "kids", "children"],
  animation: ["animation", "anime", "animated"],
  war: ["war", "war & politics"],
  music: ["music", "musical"],
  documentary: ["documentary", "documentaries"],
};
const genreSet = (name: string) => GENRE_ALIASES[name.toLowerCase()] ?? [name.toLowerCase()];
const hasGenre = (t: AutoRowTitle, name: string) => {
  const want = genreSet(name);
  return t.genres.some((g) => want.includes(g.toLowerCase()));
};

const FAMILY_RATINGS = new Set([
  "g",
  "pg",
  "tv-y",
  "tv-y7",
  "tv-y7-fv",
  "tv-g",
  "tv-pg",
  "u",
  "uc",
  "0",
  "6",
  "7",
]);
const DAY = 86_400_000;

/** Whether one title fits a filter, at `now`. */
export function matchesFilter(t: AutoRowTitle, f: AutoRowFilter, now: Date): boolean {
  if (f.anyGenre?.length && !f.anyGenre.some((g) => hasGenre(t, g))) return false;
  if (f.allGenres?.length && !f.allGenres.every((g) => hasGenre(t, g))) return false;
  if (f.noGenre?.some((g) => hasGenre(t, g))) return false;
  if (f.yearFrom !== undefined && !(t.year !== undefined && t.year >= f.yearFrom)) return false;
  if (f.yearTo !== undefined && !(t.year !== undefined && t.year <= f.yearTo)) return false;
  if (f.minRating !== undefined && !(t.rating !== undefined && t.rating >= f.minRating))
    return false;
  if (f.notBelowRating !== undefined && t.rating !== undefined && t.rating < f.notBelowRating)
    return false;
  if (f.maxMinutes !== undefined && !(t.minutes !== undefined && t.minutes <= f.maxMinutes))
    return false;
  if (f.minMinutes !== undefined && !(t.minutes !== undefined && t.minutes >= f.minMinutes))
    return false;
  if (f.unwatched === true && t.watched) return false;
  if (f.unwatched === false && !t.watched) return false;
  if (f.family && !FAMILY_RATINGS.has((t.contentRating ?? "").toLowerCase().replace(/^\w+\//, "")))
    return false;
  if (f.notWatchedForDays !== undefined) {
    const last = t.lastViewedAt ? Date.parse(t.lastViewedAt) : NaN;
    if (!t.watched || Number.isNaN(last) || now.getTime() - last < f.notWatchedForDays * DAY)
      return false;
  }
  if (f.addedWithinDays !== undefined) {
    const added = t.addedAt ? Date.parse(t.addedAt) : NaN;
    if (Number.isNaN(added) || now.getTime() - added > f.addedWithinDays * DAY) return false;
  }
  return true;
}

const T = (
  id: string,
  name: string,
  purpose: string,
  kinds: AutoRowKind[],
  filter: AutoRowFilter,
  season?: { from: string; to: string },
): AutoRowTemplate => ({ id, name, purpose, kinds, filter, ...(season ? { season } : {}) });
const M: AutoRowKind[] = ["movie"];
const S: AutoRowKind[] = ["show"];
const B: AutoRowKind[] = ["movie", "show"];

/**
 * The pool of row ideas. Each is honest about what it can find: only genres, years, ratings,
 * running time, watched state and dates. Themes that need a human eye ("Small Towns, Big
 * Secrets") are Ember's curated rows, never a template pretending.
 */
export const AUTO_ROW_TEMPLATES: readonly AutoRowTemplate[] = [
  // Discovery that suits any library.
  T("hidden-gems", "Hidden Gems", "Highly rated titles you haven't watched yet.", B, {
    minRating: 7.5,
    unwatched: true,
  }),
  T("crowd-pleasers", "Crowd Pleasers", "Well-loved picks that rarely miss.", M, { minRating: 8 }),
  T("rediscover", "Rediscover Your Favorites", "Great titles you watched a while ago.", B, {
    minRating: 7,
    notWatchedForDays: 365,
  }),
  T("under-90", "Movies Under 90 Minutes", "Short and sweet, for a weeknight.", M, {
    maxMinutes: 90,
    minMinutes: 60,
  }),
  T("epic-length", "Settle In: Epic Movies", "Long movies for a lazy afternoon.", M, {
    minMinutes: 150,
  }),
  T(
    "unwatched-recent",
    "New to the Library, Not Yet Watched",
    "Added this month and still waiting for you.",
    B,
    { unwatched: true, addedWithinDays: 30 },
  ),
  T("your-next-binge", "Your Next Binge", "Well-rated shows you haven't started.", S, {
    unwatched: true,
    minRating: 7.5,
  }),
  // Moods.
  // Not a comedy tag alone (12-31: it picked a badly rated cartoon and stand-up specials): no
  // documentaries or stand-up, and nothing the audience rated poorly.
  T("need-a-laugh", "Need a Good Laugh?", "Comedies to lift the mood.", B, {
    anyGenre: ["Comedy"],
    noGenre: ["Horror", "Documentary", "Stand-Up"],
    notBelowRating: 6,
  }),
  T("feel-good", "Feel-Good Favorites", "Warm, light and well-liked.", M, {
    anyGenre: ["Comedy", "Family", "Romance"],
    noGenre: ["Horror", "Thriller", "War", "Crime"],
    minRating: 6.5,
  }),
  T("edge-of-seat", "Edge of Your Seat", "Thrillers that keep the tension high.", B, {
    anyGenre: ["Thriller"],
    noGenre: ["Comedy"],
  }),
  T("whodunit", "Whodunits and Mysteries", "Clues, suspects and a twist.", B, {
    anyGenre: ["Mystery"],
  }),
  T("true-crime-drama", "Cops, Crooks and Capers", "Crime stories from both sides of the law.", B, {
    anyGenre: ["Crime"],
  }),
  T("tearjerkers", "Bring Tissues", "Dramas that hit you in the heart.", M, {
    allGenres: ["Drama", "Romance"],
  }),
  T("date-night", "Date Night", "Romance, with or without the comedy.", M, {
    anyGenre: ["Romance"],
    noGenre: ["Horror"],
  }),
  T("adrenaline", "Pure Adrenaline", "Action, chases and explosions.", M, {
    anyGenre: ["Action"],
    noGenre: ["Animation", "Family"],
  }),
  T("quest", "Grand Adventures", "Journeys to far-off places.", B, {
    anyGenre: ["Adventure"],
    noGenre: ["Horror"],
  }),
  T("escape-another-world", "Escape to Another World", "Fantasy worlds and magic.", B, {
    anyGenre: ["Fantasy"],
    noGenre: ["Horror"],
  }),
  T("space-and-beyond", "Space and Beyond", "Science fiction, near and far.", B, {
    anyGenre: ["Sci-Fi"],
  }),
  T("scary-good", "Scary Good", "Horror for the brave.", M, { anyGenre: ["Horror"] }),
  T("based-on-history", "History Comes Alive", "Stories from the past.", B, {
    anyGenre: ["History"],
  }),
  T("war-stories", "War Stories", "Courage under fire.", M, { anyGenre: ["War"] }),
  T("wild-west", "Out West", "Westerns, old and new.", M, { anyGenre: ["Western"] }),
  T("real-stories", "Real Stories", "Documentaries worth your time.", B, {
    anyGenre: ["Documentary"],
  }),
  T("music-movies", "Turn It Up", "Music, musicals and the people who make it.", M, {
    anyGenre: ["Music"],
  }),
  T("sports", "Game Day", "Sports stories.", M, { anyGenre: ["Sport", "Sports"] }),
  // Family.
  T("family-night", "Family Movie Night", "Picks for the whole family.", M, {
    family: true,
    anyGenre: ["Family", "Animation", "Adventure", "Comedy"],
  }),
  T("animated-favorites", "Animated Favorites", "Animation for every age.", B, {
    anyGenre: ["Animation"],
  }),
  T(
    "saturday-morning",
    "Saturday Morning Cartoons",
    "Animated shows for breakfast in pajamas.",
    S,
    { anyGenre: ["Animation"], family: true },
  ),
  T("kids-shows", "For the Kids", "Shows made for younger viewers.", S, { family: true }),
  // Decades and nostalgia.
  T("back-to-the-70s", "Back to the 70s", "Classics from the 1970s.", M, {
    yearFrom: 1970,
    yearTo: 1979,
  }),
  T("totally-80s", "Totally 80s", "Big hair, synths and blockbusters.", M, {
    yearFrom: 1980,
    yearTo: 1989,
  }),
  T("forgotten-90s-comedies", "Forgotten 90s Comedies", "Laughs from the 1990s.", M, {
    anyGenre: ["Comedy"],
    yearFrom: 1990,
    yearTo: 1999,
  }),
  T("video-store", "Back to the Video Store", "The 80s and 90s shelf, rewound.", M, {
    yearFrom: 1980,
    yearTo: 1999,
    minRating: 6.5,
  }),
  T("y2k", "Turn of the Millennium", "Movies from 2000 to 2009.", M, {
    yearFrom: 2000,
    yearTo: 2009,
  }),
  T("2010s-hits", "The 2010s", "Well-rated movies from the last decade.", M, {
    yearFrom: 2010,
    yearTo: 2019,
    minRating: 7,
  }),
  T("tgif", "Remember TGIF?", "Comedy shows from the 80s and 90s.", S, {
    anyGenre: ["Comedy"],
    yearFrom: 1984,
    yearTo: 2000,
  }),
  T("classic-tv", "Classic TV", "Shows that started before 1990.", S, { yearTo: 1989 }),
  T("golden-age", "Golden Age Classics", "Movies from before 1970.", M, { yearTo: 1969 }),
  T("brand-new", "Fresh From the Theaters", "Movies from the last two years.", M, {
    yearFrom: new Date().getUTCFullYear() - 1,
  }),
  // Combinations.
  T("action-comedy", "Action Comedies", "Punches and punchlines.", M, {
    allGenres: ["Action", "Comedy"],
  }),
  T("sci-fi-thrillers", "Sci-Fi Thrillers", "Science fiction with suspense.", B, {
    allGenres: ["Sci-Fi", "Thriller"],
  }),
  T("animated-adventures", "Animated Adventures", "Big animated journeys.", M, {
    allGenres: ["Animation", "Adventure"],
  }),
  T("crime-thrillers", "Crime Thrillers", "Heists, hunts and double-crosses.", B, {
    allGenres: ["Crime", "Thriller"],
  }),
  T("romcoms", "Romantic Comedies", "Love, with laughs.", M, { allGenres: ["Romance", "Comedy"] }),
  T("sword-sorcery", "Sword, Sorcery and Ancient Kingdoms", "Fantasy adventures of old.", B, {
    allGenres: ["Fantasy", "Adventure"],
    noGenre: ["Animation"],
  }),
  T("dark-comedies", "Darkly Funny", "Comedy with a crime twist.", M, {
    allGenres: ["Comedy", "Crime"],
  }),
  T("comedy-shows", "Sitcom Night", "Comedy shows to unwind.", S, {
    anyGenre: ["Comedy"],
    noGenre: ["Animation"],
  }),
  T("drama-series", "Prestige Drama", "Well-rated drama series.", S, {
    anyGenre: ["Drama"],
    minRating: 7.5,
  }),
  T("mystery-shows", "Detective Shows", "Cases to crack, one episode at a time.", S, {
    anyGenre: ["Mystery", "Crime"],
  }),
  // Seasonal.
  T(
    "halloween-horror",
    "Halloween Horror",
    "The scary season.",
    M,
    { anyGenre: ["Horror"] },
    { from: "10-01", to: "10-31" },
  ),
  T(
    "summer-blockbusters",
    "Summer Blockbusters",
    "Big, loud and fun.",
    M,
    { anyGenre: ["Action", "Adventure", "Sci-Fi"], minRating: 6.5 },
    { from: "06-01", to: "08-31" },
  ),
  T(
    "cozy-winter",
    "Cozy Winter Nights",
    "Warm picks for cold nights.",
    M,
    // Feature films only (12-31: it filled with hour-long stand-up specials, which carry the
    // Comedy tag): at least 75 minutes, nothing tense, nothing the audience rated poorly.
    {
      anyGenre: ["Family", "Romance", "Comedy"],
      noGenre: ["Horror", "Thriller", "War", "Crime", "Documentary", "Stand-Up"],
      minMinutes: 75,
      notBelowRating: 6,
    },
    { from: "12-01", to: "02-28" },
  ),
] as const;

export const templateById = (id: string) => AUTO_ROW_TEMPLATES.find((t) => t.id === id);

/** Whether a seasonal idea is in season on `now` (month-day, the window may wrap the year). */
export function inSeason(t: Pick<AutoRowTemplate, "season">, now: Date): boolean {
  if (!t.season) return true;
  const md = `${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
  const { from, to } = t.season;
  return from <= to ? md >= from && md <= to : md >= from || md <= to;
}

/** A row's filter: its template's, or the one Ember gave its curated list. */
export const rowFilter = (row: AutoRow): AutoRowFilter | undefined =>
  "template" in row.source ? templateById(row.source.template)?.filter : row.source.filter;

/**
 * Titles a row may show, from the whole library (curated rows: only their own list). Never a
 * title the row vetoed (`never`), never one in a library the row stays out of, and for a row from
 * the idea pool never one in a library the lineup leaves out (`skip`, the lineup's skipLibraries).
 */
export function eligible(
  row: AutoRow,
  pool: AutoRowTitle[],
  now: Date,
  skip?: readonly string[],
): AutoRowTitle[] {
  const kinds = new Set(row.kinds);
  const out = new Set(row.skipLibraries ?? []);
  const never = new Set(row.never ?? []);
  const may = (t: AutoRowTitle) => kinds.has(t.kind) && !out.has(t.libraryId) && !never.has(t.id);
  if ("curated" in row.source) {
    const want = new Set(row.source.curated);
    return pool.filter((t) => want.has(t.id) && may(t));
  }
  const f = rowFilter(row);
  if (!f) return [];
  for (const lib of skip ?? []) out.add(lib);
  return pool.filter((t) => may(t) && matchesFilter(t, f, now));
}

/** A library whose name says it holds stand-up specials ("Stand Up Specials", "Standup"). */
export const standUpLibrary = (name: string) =>
  /\bstand[\s-]?up\b/i.test(name) || /\bcomedy specials?\b/i.test(name);

/**
 * The libraries a new lineup's row ideas start out of: stand-up specials, by the library's own
 * name. Every special there carries the Comedy tag and little else, so genre ideas fill with them
 * (12-31: Cozy Winter Nights was 20 stand-up specials). Shown in the lineup, and put back with one
 * press; a row of hand-picked titles is never affected.
 */
export function defaultSkipLibraries(
  libraries: Record<string, { name: string; kind: AutoRowKind }>,
): string[] {
  return Object.entries(libraries)
    .filter(([, l]) => standUpLibrary(l.name))
    .map(([id]) => id)
    .sort((a, b) => Number(a) - Number(b));
}

/** A small, stable hash: the same seed gives the same order, so a refresh is reproducible. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * The titles a row features, per library: the ones shown least recently come first (never
 * shown, then oldest), and among equals a seeded order, so a day's lineup is stable (the same
 * seed gives the same titles) and different days give different ones. Titles shown in the last
 * `cooldownDays` are used only when the pool would otherwise run short. `taken` keeps a title in
 * one row of the lineup at a time.
 */
export function pickTitles(
  titles: AutoRowTitle[],
  size: number,
  opts: {
    seed: string;
    now: Date;
    shown?: Record<string, string>;
    cooldownDays?: number;
    taken?: Set<string>;
  },
): string[] {
  const shown = opts.shown ?? {};
  const cutoff = opts.now.getTime() - (opts.cooldownDays ?? 0) * DAY;
  const free = titles.filter((t) => !opts.taken?.has(t.id));
  const rank = (t: AutoRowTitle) => {
    const at = shown[t.id] ? Date.parse(shown[t.id]!) : 0;
    return { t, at: Number.isNaN(at) ? 0 : at, h: hash(`${opts.seed}|${t.id}`) };
  };
  const ranked = free.map(rank);
  const fresh = ranked.filter((r) => r.at <= cutoff).sort((a, b) => a.at - b.at || a.h - b.h);
  const recent = ranked.filter((r) => r.at > cutoff).sort((a, b) => a.at - b.at || a.h - b.h);
  const chosen = [...fresh, ...recent].slice(0, size).map((r) => r.t.id);
  for (const id of chosen) opts.taken?.add(id);
  return chosen;
}

/** Fills each row's `titles` for today, by library, keeping one title in one row only. */
export function fillTitles(
  scheme: AutoScheme,
  pool: AutoRowTitle[],
  opts: { now: Date; day: string; shown?: Record<string, string>; only?: string },
): AutoScheme {
  const taken = new Set<string>();
  // Rows that are not refilled keep their titles, and those stay taken.
  for (const r of scheme.rows)
    if (opts.only && r.id !== opts.only)
      for (const ids of Object.values(r.titles ?? {})) for (const id of ids) taken.add(id);
  const rows = scheme.rows.map((row) => {
    if (opts.only && row.id !== opts.only) return row;
    const byLib = new Map<string, AutoRowTitle[]>();
    for (const t of eligible(row, pool, opts.now, scheme.skipLibraries))
      byLib.set(t.libraryId, [...(byLib.get(t.libraryId) ?? []), t]);
    const titles: Record<string, string[]> = {};
    for (const [lib, list] of byLib) {
      const picked =
        "curated" in row.source
          ? list
              .sort(
                (a, b) =>
                  (row.source as { curated: string[] }).curated.indexOf(a.id) -
                  (row.source as { curated: string[] }).curated.indexOf(b.id),
              )
              .slice(0, row.size)
              .map((t) => t.id)
          : pickTitles(list, row.size, {
              seed: `${opts.day}|${row.id}|${lib}`,
              now: opts.now,
              shown: opts.shown,
              cooldownDays: scheme.titleCooldownDays,
              taken,
            });
      // Keeping titles to one row must not leave this one nearly empty: then it may share.
      const enough = Math.min(row.size, AUTO_ROW_LIMITS.minSize, list.length);
      const final =
        picked.length >= enough
          ? picked
          : pickTitles(list, row.size, {
              seed: `${opts.day}|${row.id}|${lib}`,
              now: opts.now,
              shown: opts.shown,
              cooldownDays: scheme.titleCooldownDays,
            });
      if (final.length) titles[lib] = final;
    }
    return { ...row, titles };
  });
  return { ...scheme, rows };
}

/** How many titles a row could show (all libraries it may be in). */
export const eligibleCount = (
  row: AutoRow,
  pool: AutoRowTitle[],
  now: Date,
  skip?: readonly string[],
) => eligible(row, pool, now, skip).length;

/** Too few titles to make a row worth showing. */
export const tooSmall = (count: number) => count < AUTO_ROW_LIMITS.minSize;

let counter = 0;
export const newRowId = () =>
  `ar-${Date.now().toString(36)}${(counter++ % 1296).toString(36).padStart(2, "0")}`;

const rowFromTemplate = (t: AutoRowTemplate, kinds?: AutoRowKind[]): AutoRow => ({
  id: newRowId(),
  name: t.name,
  purpose: t.purpose,
  source: { template: t.id },
  kinds: kinds ?? [...t.kinds],
  size: AUTO_ROW_DEFAULTS.size,
  pinned: false,
  categoryEvery: "weekly",
  contentEvery: "daily",
});

/** The pool without the libraries row ideas stay out of. */
const withoutLibraries = (pool: AutoRowTitle[], skip?: readonly string[]) =>
  skip?.length ? pool.filter((t) => !skip.includes(t.libraryId)) : pool;

/** The library kinds present. */
const kindsIn = (pool: AutoRowTitle[]) => new Set(pool.map((t) => t.kind));

/** Ideas that fit this library now: in season, of a kind the library has, enough titles. */
function viable(pool: AutoRowTitle[], now: Date, exclude: Set<string>) {
  const have = kindsIn(pool);
  return AUTO_ROW_TEMPLATES.filter((t) => !exclude.has(t.id) && inSeason(t, now))
    .map((t) => {
      const kinds = t.kinds.filter((k) => have.has(k));
      if (!kinds.length) return undefined;
      const row = rowFromTemplate(t, kinds);
      const count = eligibleCount(row, pool, now);
      return tooSmall(count) ? undefined : { t, kinds, count };
    })
    .filter((v): v is NonNullable<typeof v> => Boolean(v));
}

/**
 * "Surprise me": a starting lineup of `count` rows from the pool that fit this library, mixing
 * evergreen discovery, moods and a decade, a seasonal idea when one is in season. Seeded, so the
 * same day gives the same lineup.
 */
export function surpriseScheme(
  pool: AutoRowTitle[],
  opts: {
    now: Date;
    seed: string;
    count?: number;
    timezone?: string;
    /** Libraries the row ideas stay out of (the lineup's skipLibraries). */
    skipLibraries?: readonly string[];
  },
): AutoScheme {
  const count = Math.min(AUTO_ROW_LIMITS.rows, Math.max(1, opts.count ?? 7));
  const options = viable(withoutLibraries(pool, opts.skipLibraries), opts.now, new Set());
  const order = (ids: string[]) =>
    options
      .filter((o) => ids.includes(o.t.id))
      .sort((a, b) => hash(`${opts.seed}|${a.t.id}`) - hash(`${opts.seed}|${b.t.id}`));
  const lead = ["hidden-gems", "need-a-laugh", "rediscover", "your-next-binge"];
  const seasonal = options.filter((o) => o.t.season);
  const decades = [
    "totally-80s",
    "forgotten-90s-comedies",
    "video-store",
    "y2k",
    "tgif",
    "back-to-the-70s",
  ];
  const picked: typeof options = [];
  const add = (o?: (typeof options)[number]) => {
    if (o && !picked.some((p) => p.t.id === o.t.id) && picked.length < count) picked.push(o);
  };
  for (const o of order(lead).slice(0, 3)) add(o);
  add(seasonal[0]);
  add(order(decades)[0]);
  const rest = options
    .filter((o) => !o.t.season)
    .sort((a, b) => hash(`${opts.seed}|${a.t.id}`) - hash(`${opts.seed}|${b.t.id}`));
  for (const o of rest) add(o);
  return {
    rows: picked.map((o) => {
      const row = rowFromTemplate(o.t, o.kinds);
      // The first discovery row is a steady category; the rest rotate.
      if (o.t.id === "hidden-gems") return { ...row, categoryEvery: "never" as const };
      return row;
    }),
    categoryCooldownDays: AUTO_ROW_DEFAULTS.categoryCooldownDays,
    titleCooldownDays: AUTO_ROW_DEFAULTS.titleCooldownDays,
    timezone: opts.timezone ?? "UTC",
    ...(opts.skipLibraries ? { skipLibraries: [...opts.skipLibraries] } : {}),
  };
}

/**
 * Replace: a meaningfully different idea for one row, of the kinds the row shows when possible:
 * not already in the lineup, not one this row showed before (`replaced`), not cooling down.
 * Undefined when the pool has nothing left that fits.
 */
export function replacementFor(
  scheme: AutoScheme,
  rowId: string,
  pool: AutoRowTitle[],
  opts: { now: Date; seed: string; cooling?: string[] },
): AutoRow | undefined {
  const row = scheme.rows.find((r) => r.id === rowId);
  if (!row) return undefined;
  const inUse = new Set(
    scheme.rows.flatMap((r) => ("template" in r.source ? [r.source.template] : [])),
  );
  const exclude = new Set([...inUse, ...(row.replaced ?? []), ...(opts.cooling ?? [])]);
  // Only what the row could really show: not the libraries the lineup or the row leaves out.
  const options = viable(
    withoutLibraries(pool, [...(scheme.skipLibraries ?? []), ...(row.skipLibraries ?? [])]),
    opts.now,
    exclude,
  );
  if (!options.length) return undefined;
  // Exactly the same kinds first (12-30): rows are listed per library now, so a movies-and-TV
  // row replaced by a movies-only one would jump to another library's list.
  const same = (k: AutoRowKind[]) =>
    k.length === row.kinds.length && k.every((x) => row.kinds.includes(x));
  const exact = options.filter((o) => same(o.kinds));
  const sameKind = options.filter((o) => o.kinds.some((k) => row.kinds.includes(k)));
  const from = exact.length ? exact : sameKind.length ? sameKind : options;
  from.sort((a, b) => hash(`${opts.seed}|${a.t.id}`) - hash(`${opts.seed}|${b.t.id}`));
  const o = from[0]!;
  const was = "template" in row.source ? row.source.template : undefined;
  return {
    ...rowFromTemplate(o.t, o.kinds),
    id: row.id,
    size: row.size,
    categoryEvery: row.categoryEvery,
    contentEvery: row.contentEvery,
    replaced: [...(row.replaced ?? []), ...(was ? [was] : [])].slice(-40),
    // A row taken out of a library stays out of it under its next category too.
    ...(row.skipLibraries?.length ? { skipLibraries: row.skipLibraries } : {}),
  };
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const oneOf = <T extends string>(v: unknown, all: readonly T[], fallback: T): T =>
  all.includes(v as T) ? (v as T) : fallback;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A row's chosen titles by library, ids only. */
function cleanTitles(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [lib, ids] of Object.entries(v as Record<string, unknown>))
    if (/^\d+$/.test(lib) && Array.isArray(ids))
      out[lib] = ids
        .map((x) => clean(x, 20))
        .filter((x) => /^\d+$/.test(x))
        .slice(0, AUTO_ROW_LIMITS.size);
  return out;
}

/** A lineup row's id, as Hearth makes them (newRowId). */
export const isAutoRowId = (id: string) => /^ar-[a-z0-9]{4,20}$/.test(id);
/** A row's id as Plex gives them ("movie.recentlyadded.1", "tv.ondeck", "custom.collection.1.9001"). */
const isPlexRowId = (id: string) => id.length <= 120 && /^[A-Za-z][\w:-]*(\.[\w:-]+)+$/.test(id);
/**
 * Whether an id in a library's order is a locked row (Plex's id for it, which always has a dot)
 * and not one of the lineup's own rows (never a dot).
 */
export const isLockedRowId = (id: string) => id.includes(".");

/** Each library's rows in order, as ids only: the lineup's rows and Plex's ids for locked rows. */
function cleanOrder(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [lib, ids] of Object.entries(v as Record<string, unknown>))
    if (/^\d+$/.test(lib) && Array.isArray(ids))
      out[lib] = [
        ...new Set(ids.map(String).filter((x) => isAutoRowId(x) || isPlexRowId(x))),
      ].slice(0, 80);
  return out;
}

/** Library numbers as Plex gives them, once each. */
const cleanLibraries = (v: unknown): string[] =>
  Array.isArray(v)
    ? [...new Set(v.map(String).filter((x) => /^\d{1,10}$/.test(x)))].slice(0, 60)
    : [];
/** Title ids, once each. */
const cleanIds = (v: unknown, max: number): string[] =>
  Array.isArray(v)
    ? [...new Set(v.map((x) => clean(String(x), 20)).filter((x) => /^\d+$/.test(x)))].slice(0, max)
    : [];

const ROW_FIELDS = [
  "id",
  "name",
  "purpose",
  "source",
  "template",
  "kinds",
  "size",
  "pinned",
  "categoryEvery",
  "contentEvery",
  "titles",
  "skipLibraries",
  "never",
  "replaced",
  "categoryAt",
  "contentAt",
  // What Hearth adds to a row in the short lineup (briefLineup): sent back, they are ignored.
  "libraries",
  "fits",
] as const;

/**
 * Why a row sent to the lineup (a new row, or changes to one) can't be used, in plain words, or
 * undefined when it can. checkAutoRow cleans quietly (a saved lineup must always load); this is
 * for what the owner or Ember sends, so a wrong field is named instead of silently set to its
 * default (12-31: a refusal came back as a bare "Error").
 */
export function rowProblem(input: unknown): string | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return 'Send the row as an object, for example {"template": "hidden-gems"} or {"name": "...", "source": {"curated": [title ids]}}.';
  const o = input as Record<string, unknown>;
  const unknown = Object.keys(o).filter((k) => !(ROW_FIELDS as readonly string[]).includes(k));
  if (unknown.length)
    return `A row has no field called ${unknown.map((k) => `"${k}"`).join(", ")}. Its fields: name, purpose, source, kinds, size, pinned, categoryEvery, contentEvery.`;
  if (o.name !== undefined && (typeof o.name !== "string" || !o.name.trim()))
    return "name is the row's name, in words.";
  if (typeof o.name === "string" && o.name.trim().length > AUTO_ROW_LIMITS.name)
    return `name is at most ${AUTO_ROW_LIMITS.name} characters (this one has ${o.name.trim().length}).`;
  if (o.purpose !== undefined && typeof o.purpose !== "string")
    return "purpose is a short sentence, in words.";
  if (o.template !== undefined && (typeof o.template !== "string" || !templateById(o.template)))
    return `There is no row idea called "${String(o.template)}". GET /api/home-rows/auto/ideas lists every idea with its id.`;
  if (o.source !== undefined) {
    const src = o.source as Record<string, unknown> | null;
    if (!src || typeof src !== "object" || Array.isArray(src))
      return 'source is {"template": an idea\'s id} or {"curated": [title ids]}.';
    if (src.template !== undefined) {
      if (typeof src.template !== "string" || !templateById(src.template))
        return `There is no row idea called "${String(src.template)}". GET /api/home-rows/auto/ideas lists every idea with its id.`;
    } else if (!Array.isArray(src.curated))
      return 'source is {"template": an idea\'s id} or {"curated": [title ids]}.';
    else if (src.curated.length > AUTO_ROW_LIMITS.curated)
      return `A hand-picked row holds at most ${AUTO_ROW_LIMITS.curated} titles (this list has ${src.curated.length}).`;
  }
  if (o.kinds !== undefined) {
    if (
      !Array.isArray(o.kinds) ||
      !o.kinds.length ||
      o.kinds.some((k) => k !== "movie" && k !== "show")
    )
      return 'kinds is ["movie"], ["show"] or ["movie", "show"].';
  }
  if (o.size !== undefined) {
    const n = num(o.size);
    if (
      n === undefined ||
      !Number.isInteger(n) ||
      n < AUTO_ROW_LIMITS.minSize ||
      n > AUTO_ROW_LIMITS.size
    )
      return `size is how many titles the row shows: a whole number from ${AUTO_ROW_LIMITS.minSize} to ${AUTO_ROW_LIMITS.size}.`;
  }
  if (o.pinned !== undefined && typeof o.pinned !== "boolean") return "pinned is true or false.";
  if (
    o.categoryEvery !== undefined &&
    !CATEGORY_EVERY_VALUES.includes(o.categoryEvery as CategoryEvery)
  )
    return `categoryEvery is one of ${CATEGORY_EVERY_VALUES.join(", ")}.`;
  if (
    o.contentEvery !== undefined &&
    !CONTENT_EVERY_VALUES.includes(o.contentEvery as ContentEvery)
  )
    return `contentEvery is one of ${CONTENT_EVERY_VALUES.join(", ")}.`;
  for (const k of ["skipLibraries", "never"] as const)
    if (o[k] !== undefined && !Array.isArray(o[k]))
      return `${k} is a list of ${k === "never" ? "title ids" : "Plex library numbers"}.`;
  return undefined;
}

/** Checks and cleans a filter: only known keys, sane numbers, genre names as words. */
export function checkFilter(input: unknown): AutoRowFilter {
  const o = (input ?? {}) as Record<string, unknown>;
  const genres = (v: unknown) =>
    Array.isArray(v)
      ? v
          .map((g) => clean(g, 40))
          .filter((g) => /^[\p{L}\p{N} &'-]+$/u.test(g))
          .slice(0, 12)
      : undefined;
  const f: AutoRowFilter = {};
  const any = genres(o.anyGenre);
  const all = genres(o.allGenres);
  const none = genres(o.noGenre);
  if (any?.length) f.anyGenre = any;
  if (all?.length) f.allGenres = all;
  if (none?.length) f.noGenre = none;
  const year = (v: unknown) => {
    const n = num(v);
    return n !== undefined && Number.isInteger(n) && n >= 1870 && n <= 2100 ? n : undefined;
  };
  const yf = year(o.yearFrom);
  const yt = year(o.yearTo);
  if (yf !== undefined) f.yearFrom = yf;
  if (yt !== undefined) f.yearTo = yt;
  const rating = num(o.minRating);
  if (rating !== undefined && rating >= 0 && rating <= 10) f.minRating = rating;
  const floor = num(o.notBelowRating);
  if (floor !== undefined && floor >= 0 && floor <= 10) f.notBelowRating = floor;
  const mins = (v: unknown) => {
    const n = num(v);
    return n !== undefined && n > 0 && n <= 1000 ? Math.round(n) : undefined;
  };
  const mx = mins(o.maxMinutes);
  const mn = mins(o.minMinutes);
  if (mx !== undefined) f.maxMinutes = mx;
  if (mn !== undefined) f.minMinutes = mn;
  if (typeof o.unwatched === "boolean") f.unwatched = o.unwatched;
  if (o.family === true) f.family = true;
  const days = (v: unknown) => {
    const n = num(v);
    return n !== undefined && n > 0 && n <= 36500 ? Math.round(n) : undefined;
  };
  const nw = days(o.notWatchedForDays);
  const aw = days(o.addedWithinDays);
  if (nw !== undefined) f.notWatchedForDays = nw;
  if (aw !== undefined) f.addedWithinDays = aw;
  return f;
}

/**
 * Checks and cleans one row from the editor or Ember; throws a plain-English reason. A curated
 * row's ids must be titles of this library (`known`), so Ember can never invent a title.
 */
export function checkAutoRow(input: unknown, known?: Set<string>): AutoRow {
  const o = (input ?? {}) as Record<string, unknown>;
  const name = clean(o.name, AUTO_ROW_LIMITS.name);
  if (!name) throw new Error("Give the row a name.");
  const src = (o.source ?? {}) as Record<string, unknown>;
  let source: AutoRow["source"];
  if (typeof src.template === "string") {
    if (!templateById(src.template))
      throw new Error(`There is no row idea called "${src.template}".`);
    source = { template: src.template };
  } else if (Array.isArray(src.curated)) {
    const ids = [...new Set(src.curated.map((v) => clean(v, 20)).filter((v) => /^\d+$/.test(v)))];
    const real = known ? ids.filter((id) => known.has(id)) : ids;
    if (real.length < AUTO_ROW_LIMITS.minSize)
      throw new Error(
        `"${name}" needs at least ${AUTO_ROW_LIMITS.minSize} titles from the library (it has ${real.length}).`,
      );
    source = {
      curated: real.slice(0, AUTO_ROW_LIMITS.curated),
      ...(src.filter ? { filter: checkFilter(src.filter) } : {}),
    };
  } else throw new Error(`Say where "${name}" gets its titles: a row idea or a list of titles.`);
  const kinds = (Array.isArray(o.kinds) ? o.kinds : ["movie"]).filter(
    (k): k is AutoRowKind => k === "movie" || k === "show",
  );
  const size = Math.round(num(o.size) ?? AUTO_ROW_DEFAULTS.size);
  return {
    id: isAutoRowId(String(o.id)) ? String(o.id) : newRowId(),
    name,
    purpose: clean(o.purpose, 200),
    source,
    kinds: kinds.length ? [...new Set(kinds)] : ["movie"],
    size: Math.min(AUTO_ROW_LIMITS.size, Math.max(AUTO_ROW_LIMITS.minSize, size)),
    pinned: o.pinned === true,
    categoryEvery: oneOf(o.categoryEvery, CATEGORY_EVERY_VALUES, "weekly"),
    contentEvery: oneOf(o.contentEvery, CONTENT_EVERY_VALUES, "daily"),
    ...(typeof o.categoryAt === "string" && !Number.isNaN(Date.parse(o.categoryAt))
      ? { categoryAt: o.categoryAt }
      : {}),
    ...(typeof o.contentAt === "string" && !Number.isNaN(Date.parse(o.contentAt))
      ? { contentAt: o.contentAt }
      : {}),
    ...(o.titles && typeof o.titles === "object" ? { titles: cleanTitles(o.titles) } : {}),
    ...(cleanLibraries(o.skipLibraries).length
      ? { skipLibraries: cleanLibraries(o.skipLibraries) }
      : {}),
    ...(cleanIds(o.never, AUTO_ROW_LIMITS.never).length
      ? { never: cleanIds(o.never, AUTO_ROW_LIMITS.never) }
      : {}),
    ...(Array.isArray(o.replaced)
      ? {
          replaced: o.replaced
            .map((v) => clean(v, 60))
            .filter(Boolean)
            .slice(-40),
        }
      : {}),
  };
}

/** Checks a whole lineup; throws a plain-English reason. */
export function checkScheme(input: unknown, known?: Set<string>): AutoScheme {
  const o = (input ?? {}) as Record<string, unknown>;
  const rows = Array.isArray(o.rows) ? o.rows : [];
  if (rows.length > AUTO_ROW_LIMITS.rows)
    throw new Error(
      `A lineup holds at most ${AUTO_ROW_LIMITS.rows} rows, and this one has ${rows.length}. Send ${AUTO_ROW_LIMITS.rows} or fewer.`,
    );
  const checked = rows.map((r) => checkAutoRow(r, known));
  const ids = new Set<string>();
  for (const r of checked) {
    if (ids.has(r.id)) r.id = newRowId();
    ids.add(r.id);
  }
  const days = (v: unknown, d: number) => {
    const n = num(v);
    return n !== undefined && n >= 0 && n <= 365 ? Math.round(n) : d;
  };
  const tz = clean(o.timezone, 60);
  return {
    rows: checked,
    categoryCooldownDays: days(o.categoryCooldownDays, AUTO_ROW_DEFAULTS.categoryCooldownDays),
    titleCooldownDays: days(o.titleCooldownDays, AUTO_ROW_DEFAULTS.titleCooldownDays),
    timezone: /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(tz) ? tz : "UTC",
    ...(o.order && typeof o.order === "object" ? { order: cleanOrder(o.order) } : {}),
    // Kept even when empty: it records that the libraries were decided (see defaultSkipLibraries).
    ...(Array.isArray(o.skipLibraries) ? { skipLibraries: cleanLibraries(o.skipLibraries) } : {}),
  };
}

/** The states the feature can be in (spec section 3). */
export type AutoRowsState = "off" | "setup" | "active" | "paused" | "error";

/** What the Home Rows panel and the Forge show. */
export interface AutoRowsView {
  serviceId: string;
  state: AutoRowsState;
  reason?: string;
  /** The lineup being edited (setup, or changes after approval). */
  draft?: AutoScheme;
  /** The lineup approved and live. */
  approved?: AutoScheme;
  approvedAt?: string;
  /** The conversation the Forge setup belongs to. */
  conversationId?: string;
  nextCategoryAt?: string;
  nextContentAt?: string;
  /** The two switches of the Automatic rows tab, read from the live lineup (else the draft). */
  schedule?: LineupSchedule;
  /** When the next fresh titles and the next new rows go on Plex (active lineups only). */
  nextTitlesAt?: string;
  nextRowsAt?: string;
  lastRunAt?: string;
  lastRunResult?: string;
  /** Per row: how many titles fit, for the preview. */
  counts?: Record<string, number>;
  /** The first titles of each row, for posters in the preview (id -> name, year, Plex poster path). */
  samples?: Record<string, { title: string; year?: number; thumb?: string }>;
  /** The draft differs from what is live. */
  changed?: boolean;
  updatedAt?: string;
  /** The libraries the rows are in, by id: Plex's name for each and what it holds. */
  libraries?: Record<string, { name: string; kind: AutoRowKind }>;
  /**
   * Each of those libraries' other rows on Home now, in Plex's order (12-31): the locked rows the
   * lineup shows and never changes. Left out when Plex's rows could not be read.
   */
  home?: Record<string, LockedRow[]>;
  /** Continue Watching is on Home: Plex's fixed first row, across every library. */
  continueWatching?: boolean;
  /**
   * On an edit's answer only: what Hearth did instead of what was asked, or what the change did
   * that is easy to miss, in plain words (a mixed order of movie and TV rows ordered within each
   * library instead; the libraries a new row landed in).
   */
  note?: string;
  /** On the answer to adding a row only: the new row and the libraries it landed in. */
  added?: { id: string; name: string; libraries: { id: string; name: string; titles: number }[] };
}

/**
 * The lineup in short, for Ember (12-31). The whole view carries every title id and poster of
 * every row, twice once a lineup is live, which is far more than an AI's tool answer holds: the
 * answer to "add a row" was cut off before its note. This keeps what Ember works from: each row
 * as she would send it back (no title ids), how many titles it has in each library, the libraries,
 * the locked rows, and what the last change did.
 */
export interface AutoRowsBrief {
  serviceId: string;
  state: AutoRowsState;
  reason?: string;
  /** The draft differs from what is live on Plex. */
  changesNotLive: boolean;
  /** What the change just made did that is easy to miss, in plain words. */
  note?: string;
  added?: AutoRowsView["added"];
  rows: (Omit<AutoRow, "titles" | "replaced" | "categoryAt" | "contentAt"> & {
    /** How many titles it shows in each library it is in, by the library's name and number. */
    libraries: Record<string, number>;
    /** How many of the library's titles fit it. */
    fits?: number;
  })[];
  /** Each library's rows in order (the lineup's row ids and Plex's ids for locked rows). */
  order?: Record<string, string[]>;
  /** Every library, by number. */
  libraries?: Record<string, { name: string; kind: AutoRowKind }>;
  /** Libraries the row ideas stay out of, by number. */
  skipLibraries?: string[];
  home?: Record<string, LockedRow[]>;
  continueWatching?: boolean;
  schedule?: LineupSchedule;
  lastRunResult?: string;
  /** The most rows a lineup holds, and how many more fit. */
  most: number;
  room: number;
  more: string;
}

export function briefLineup(v: AutoRowsView): AutoRowsBrief {
  const scheme = v.draft ?? v.approved;
  const rows = (scheme?.rows ?? []).map((row) => {
    const { titles, replaced: _replaced, categoryAt: _c, contentAt: _t, ...r } = row;
    return {
      ...r,
      libraries: Object.fromEntries(
        Object.entries(titles ?? {})
          .filter(([, ids]) => ids.length)
          .map(([lib, ids]) => [`${libraryWord(v.libraries, lib)} (${lib})`, ids.length]),
      ),
      ...(v.counts?.[row.id] !== undefined ? { fits: v.counts[row.id]! } : {}),
    };
  });
  return {
    serviceId: v.serviceId,
    state: v.state,
    ...(v.reason ? { reason: v.reason } : {}),
    changesNotLive: Boolean(v.changed),
    ...(v.note ? { note: v.note } : {}),
    ...(v.added ? { added: v.added } : {}),
    rows,
    ...(scheme?.order ? { order: scheme.order } : {}),
    ...(v.libraries ? { libraries: v.libraries } : {}),
    ...(scheme?.skipLibraries?.length ? { skipLibraries: scheme.skipLibraries } : {}),
    ...(v.home ? { home: v.home } : {}),
    ...(v.continueWatching ? { continueWatching: true } : {}),
    ...(v.schedule ? { schedule: v.schedule } : {}),
    ...(v.lastRunResult ? { lastRunResult: v.lastRunResult } : {}),
    most: AUTO_ROW_LIMITS.rows,
    room: Math.max(0, AUTO_ROW_LIMITS.rows - rows.length),
    more: "One row's titles by name: GET /api/home-rows/auto/rows/<rowId>. The whole lineup with every title id: add full=1 to this address.",
  };
}

/** One title of a row, by name (GET /api/home-rows/auto/rows/<rowId>). */
export interface AutoRowDetailTitle {
  id: string;
  title: string;
  year?: number;
  rating?: number;
  genres?: string[];
  minutes?: number;
}

/** One row with every title it shows, library by library: what Ember reads to curate it. */
export interface AutoRowDetail {
  row: AutoRow;
  libraries: { id: string; name: string; titles: AutoRowDetailTitle[] }[];
  /** How many of the library's titles fit the row's rules (or are on its hand-picked list). */
  fits: number;
  /** Titles this row never shows (its vetoes). */
  never?: AutoRowDetailTitle[];
  /** Libraries this row was taken out of. */
  leftOut?: { id: string; name: string }[];
  /** How to change its titles, in one sentence. */
  how: string;
}

/**
 * A row on Home that the lineup did not make (12-31): Plex's own (Recently Added, Recently
 * Released) or one of the owner's. Shown in the lineup as a locked row. Hearth never changes it;
 * it can only be moved within its library, to set where the lineup's rows sit around it.
 */
export interface LockedRow {
  /** Plex's id for the row ("movie.recentlyadded.1"). */
  id: string;
  title: string;
  /** Plex's own row, not a collection the owner (or Hearth's Home rows) put on Home. */
  plex: boolean;
}

/** Plex's own rows by the middle of their id ("movie.recentlyadded", or ".2" on older ones). */
export const plexRowKey = (id: string): string | undefined => {
  const p = id.split(".");
  return p[0] !== "custom" && p.length >= 2 ? p[1]! : undefined;
};

const PERIOD_DAYS: Record<Exclude<CategoryEvery | ContentEvery, "never">, number> = {
  daily: 1,
  weekly: 7,
  biweekly: 14,
  monthly: 30,
};

/** Whether a row's category, or its titles, are due for a change at `now`. A pinned row: never. */
export function due(row: AutoRow, what: "category" | "content", now: Date): boolean {
  const every = what === "category" ? row.categoryEvery : row.contentEvery;
  if (every === "never" || row.pinned) return false;
  const last = Date.parse((what === "category" ? row.categoryAt : row.contentAt) ?? "");
  if (Number.isNaN(last)) return true;
  // Half a day of slack: the morning refresh after an evening approval (or one that ran a little
  // late yesterday) still counts as a new day, and never slips to the day after.
  return now.getTime() - last >= PERIOD_DAYS[every] * DAY - DAY / 2;
}

/** The next time it is `hour`:00 in a time zone, after `now`. */
export function nextLocalHour(now: Date, timeZone: string, hour: number): Date {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  let ahead = (hour - h + 24) % 24;
  if (ahead === 0 && m > 0) ahead = 24;
  const at = new Date(now.getTime() + ahead * 3_600_000 - m * 60_000);
  at.setUTCSeconds(0, 0);
  return at;
}

/* ---------------------------------------------------------------------- */
/* The lineup's two schedules (Automatic rows tab, 12-30)                  */
/* ---------------------------------------------------------------------- */

/**
 * The owner's two switches (12-30: "an option to auto refresh titles ... Then a toggle to auto
 * update the rows completely"): how often every row gets fresh titles, and how often the rows that
 * rotate get a new category. They are kept on the rows themselves (each row's contentEvery and
 * categoryEvery), so the Forge's row cards and the tab always agree. A pinned row never changes
 * whatever the switches say: it takes the schedule like the others, and follows it once unpinned.
 */
export interface LineupSchedule {
  content: ContentEvery;
  category: CategoryEvery;
}

/**
 * The lineup's schedules as the switches show them: the first row's that is not "never", among
 * the rows that are not pinned (all of them when every row is pinned, so a switch turned on never
 * reads as off).
 */
export function lineupSchedule(s: Pick<AutoScheme, "rows">): LineupSchedule {
  const free = s.rows.filter((r) => !r.pinned);
  const rows = free.length ? free : s.rows;
  return {
    content: rows.find((r) => r.contentEvery !== "never")?.contentEvery ?? "never",
    category: rows.find((r) => r.categoryEvery !== "never")?.categoryEvery ?? "never",
  };
}

/** The lineup with a switch changed: every row takes it (a pinned row waits until it is unpinned). */
export function withSchedule<T extends Pick<AutoScheme, "rows">>(
  s: T,
  change: Partial<LineupSchedule>,
): T {
  const content =
    change.content === undefined ? undefined : oneOf(change.content, CONTENT_EVERY_VALUES, "daily");
  const category =
    change.category === undefined
      ? undefined
      : oneOf(change.category, CATEGORY_EVERY_VALUES, "weekly");
  return {
    ...s,
    rows: s.rows.map((r) => ({
      ...r,
      ...(content ? { contentEvery: content } : {}),
      ...(category ? { categoryEvery: category } : {}),
    })),
  };
}

/**
 * When the next refresh of this kind happens: the first morning refresh (`hour` in the lineup's
 * time zone) at or after the soonest row is due. Undefined when no row has that schedule (pinned
 * rows never count: nothing is due for them).
 */
export function nextDueAt(
  s: Pick<AutoScheme, "rows" | "timezone">,
  what: "category" | "content",
  now: Date,
  hour: number,
): string | undefined {
  let soonest: number | undefined;
  for (const r of s.rows) {
    const every = what === "category" ? r.categoryEvery : r.contentEvery;
    if (every === "never" || r.pinned) continue;
    const last = Date.parse((what === "category" ? r.categoryAt : r.contentAt) ?? "");
    const at = Number.isNaN(last) ? now.getTime() : last + PERIOD_DAYS[every] * DAY - DAY / 2;
    soonest = soonest === undefined ? at : Math.min(soonest, at);
  }
  if (soonest === undefined) return undefined;
  const from = new Date(Math.max(soonest, now.getTime()) - 1);
  return nextLocalHour(from, s.timezone, hour).toISOString();
}

/* ---------------------------------------------------------------------- */
/* Order: one list per library (12-29)                                     */
/* ---------------------------------------------------------------------- */

/*
 * Plex keeps each library's rows together on Home: a library's rows can be ordered among
 * themselves, but a Movies row never sits between two TV rows. So a lineup's order is one list
 * per library. A row with titles in two libraries is a row in each, with a place in each.
 */

/** The libraries a row shows in: those it has titles in. */
export function rowLibraries(row: AutoRow): string[] {
  return Object.entries(row.titles ?? {})
    .filter(([, ids]) => ids.length > 0)
    .map(([lib]) => lib);
}

/**
 * The libraries of a lineup, by Plex's library number: a fixed order, so moving a row never
 * makes a whole library jump (Plex itself decides which library's rows come first on Home).
 */
export function lineupLibraries(s: Pick<AutoScheme, "rows">): string[] {
  const out = new Set<string>();
  for (const r of s.rows) for (const lib of rowLibraries(r)) out.add(lib);
  return [...out].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
}

/**
 * A library's list with its locked rows as they are on Home now (`home`: Plex's ids for the
 * library's other rows on Home, in Plex's order). A locked row that left Home is dropped; one the
 * list does not name goes after the nearest row above it on Plex's Home that the list has, else
 * first. So a list that names none has Plex's rows first, then the lineup's. `isRow`: which ids
 * are the lineup's own rows (the publish step names them by Plex's ids too).
 */
export function withHomeRows(
  list: string[],
  home: string[],
  isRow: (id: string) => boolean = (id) => !isLockedRowId(id),
): string[] {
  const out = list.filter((id) => isRow(id) || home.includes(id));
  home.forEach((id, i) => {
    if (out.includes(id)) return;
    let p = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.indexOf(home[j]!);
      if (k >= 0) {
        p = k + 1;
        break;
      }
    }
    out.splice(p, 0, id);
  });
  return out;
}

/**
 * One library's Home list (12-31): the lineup's rows and the locked rows, in order, as ids. The
 * saved order comes first; a lineup row it does not name (new, or a lineup saved before
 * per-library order) goes where `rows` puts it, before the first named row that comes after it
 * there. With `home` (the library's locked rows on Home now), the list is brought up to date with
 * Plex (withHomeRows); without it, the locked rows are the ones the saved order names.
 */
export function libraryLineup(
  s: Pick<AutoScheme, "rows" | "order">,
  libraryId: string,
  home?: string[],
): string[] {
  const members = s.rows.filter((r) => rowLibraries(r).includes(libraryId)).map((r) => r.id);
  const at = new Map(s.rows.map((r, i) => [r.id, i]));
  const out = [...new Set(s.order?.[libraryId] ?? [])].filter(
    (id) => isLockedRowId(id) || members.includes(id),
  );
  for (const id of members) {
    if (out.includes(id)) continue;
    const p = out.findIndex((x) => !isLockedRowId(x) && (at.get(x) ?? 0) > (at.get(id) ?? 0));
    out.splice(p < 0 ? out.length : p, 0, id);
  }
  return home ? withHomeRows(out, home) : out;
}

/** One library's lineup rows in their order on Home (libraryLineup without the locked rows). */
export function libraryOrder(s: Pick<AutoScheme, "rows" | "order">, libraryId: string): string[] {
  return libraryLineup(s, libraryId).filter((id) => !isLockedRowId(id));
}

/** The lineup as Plex shows it: each library's rows together, in that library's order. */
export function lineupByLibrary(
  s: Pick<AutoScheme, "rows" | "order">,
): { libraryId: string; rows: AutoRow[] }[] {
  const byId = new Map(s.rows.map((r) => [r.id, r]));
  return lineupLibraries(s).map((libraryId) => ({
    libraryId,
    rows: libraryOrder(s, libraryId).map((id) => byId.get(id)!),
  }));
}

/**
 * The lineup kept in Plex's shape: `order` names every library's rows (its locked rows kept in
 * their places), and `rows` lists them library by library in that order (a row in two libraries
 * where its first library lists it). Rows with no titles yet keep their place at the end.
 */
export function normalizeOrder<T extends Pick<AutoScheme, "rows" | "order">>(s: T): T {
  const groups = lineupByLibrary(s);
  const order: Record<string, string[]> = {};
  const rows: AutoRow[] = [];
  const seen = new Set<string>();
  for (const g of groups) {
    order[g.libraryId] = libraryLineup(s, g.libraryId);
    for (const r of g.rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      rows.push(r);
    }
  }
  for (const r of s.rows) if (!seen.has(r.id)) rows.push(r);
  return { ...s, rows, order };
}

/**
 * One library in this order (ids). Ids of rows not in that library are left out (`strays`); the
 * library's rows not named keep their order after the named ones. `home`: the library's locked
 * rows on Home now, so the order may name them (12-31). An order that names only lineup rows (as
 * Ember sends) moves those among themselves: every locked row stays in the place it has.
 */
export function orderLibrary<T extends Pick<AutoScheme, "rows" | "order">>(
  s: T,
  libraryId: string,
  ids: string[],
  home?: string[],
): { scheme: T; strays: string[] } {
  const cur = libraryLineup(s, libraryId, home);
  const named = [...new Set(ids)].filter((id) => cur.includes(id));
  const strays = [...new Set(ids)].filter((id) => !cur.includes(id));
  let next: string[];
  if (named.some(isLockedRowId)) next = [...named, ...cur.filter((id) => !named.includes(id))];
  else {
    const rows = [...named, ...cur.filter((id) => !isLockedRowId(id) && !named.includes(id))];
    let i = 0;
    next = cur.map((id) => (isLockedRowId(id) ? id : rows[i++]!));
  }
  const base = normalizeOrder(s);
  return {
    scheme: normalizeOrder({ ...base, order: { ...base.order, [libraryId]: next } }),
    strays,
  };
}

/**
 * A single mixed order (the old shape, or Ember asking for one): Plex can't show it, so each
 * library takes its own rows in that sequence. `mixed`: the order named rows of more than one
 * library, so it was split by library.
 */
export function orderMixed<T extends Pick<AutoScheme, "rows" | "order">>(
  s: T,
  ids: string[],
): { scheme: T; mixed: boolean } {
  let out = normalizeOrder(s);
  const touched = new Set<string>();
  for (const lib of lineupLibraries(s)) {
    const cur = libraryOrder(out, lib);
    if (!ids.some((id) => cur.includes(id))) continue;
    touched.add(lib);
    out = orderLibrary(out, lib, ids).scheme;
  }
  return { scheme: out, mixed: touched.size > 1 };
}

/**
 * Whether a list of rows puts one library's rows between another library's (rows in only one
 * library are what count: a row in both belongs with either).
 */
export function interleaves(s: Pick<AutoScheme, "rows">, ids: string[]): boolean {
  const byId = new Map(s.rows.map((r) => [r.id, r]));
  const done = new Set<string>();
  let current: string | undefined;
  for (const id of ids) {
    const libs = byId.get(id) ? rowLibraries(byId.get(id)!) : [];
    if (libs.length !== 1) continue;
    const lib = libs[0]!;
    if (lib === current) continue;
    if (done.has(lib)) return true;
    if (current) done.add(current);
    current = lib;
  }
  return false;
}

/** A library's name for words: Plex's own, else what it holds. */
export function libraryWord(
  libraries: Record<string, { name: string; kind: AutoRowKind }> | undefined,
  libraryId: string,
): string {
  const l = libraries?.[libraryId];
  if (l?.name) return l.name;
  if (l?.kind) return l.kind === "show" ? "TV Shows" : "Movies";
  return `Library ${libraryId}`;
}

/** The libraries of a pool, by id, with their names (Plex's, else by what they hold). */
export function poolLibraries(
  pool: AutoRowTitle[],
): Record<string, { name: string; kind: AutoRowKind }> {
  const out: Record<string, { name: string; kind: AutoRowKind }> = {};
  for (const t of pool)
    if (!out[t.libraryId])
      out[t.libraryId] = {
        name: t.library ?? (t.kind === "show" ? "TV Shows" : "Movies"),
        kind: t.kind,
      };
  return out;
}

/** "Movies: A, B. TV Shows: C, D." The lineup in words, library by library. */
export function orderWords(
  s: Pick<AutoScheme, "rows" | "order">,
  libraries?: Record<string, { name: string; kind: AutoRowKind }>,
): string {
  return lineupByLibrary(s)
    .map(
      (g) =>
        `${libraryWord(libraries, g.libraryId)}: ${g.rows.map((r) => `“${r.name}”`).join(", ")}.`,
    )
    .join(" ");
}

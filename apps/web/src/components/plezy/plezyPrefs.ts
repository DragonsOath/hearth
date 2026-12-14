import { useCallback, useState } from "react";

/**
 * The Plezy panel's own settings (12-13, the owner: "I need access to the settings that Plezy
 * has... especially the stuff in General and Appearance"). Plezy keeps its settings on each
 * device and has no way for another app to change them, so the panel has the same ones for
 * itself, kept on this device like Plezy's: the section it opens on, what Continue watching does,
 * the theme, card size and spacing, grid or list, episode pictures, badges, spoilers and motion.
 */

export const THEMES = {
  dark: { name: "Dark", bg: "#0e0f12", surface: "#15171c", text: "#ededed", accent: "#ededed" },
  oled: { name: "OLED", bg: "#000000", surface: "#0a0a0a", text: "#ededed", accent: "#ededed" },
  light: { name: "Light", bg: "#f7f7f8", surface: "#ffffff", text: "#111111", accent: "#111111" },
  ember: { name: "Ember", bg: "#14110f", surface: "#1d1916", text: "#f2ebe6", accent: "#ff7e57" },
  glacier: {
    name: "Glacier",
    bg: "#0e1319",
    surface: "#151c25",
    text: "#e6edf5",
    accent: "#7cc4ff",
  },
  forest: { name: "Forest", bg: "#0e1411", surface: "#151d18", text: "#e5efe8", accent: "#6bd6a0" },
  plum: { name: "Plum", bg: "#151118", surface: "#1e1823", text: "#f0e9f4", accent: "#e29bf0" },
  paper: { name: "Paper", bg: "#f3f0e9", surface: "#fbf9f4", text: "#1f1c17", accent: "#1f6b6b" },
} as const;
export type ThemeId = keyof typeof THEMES | "system";

export interface PlezyPrefs {
  /** General. */
  start: "home" | "libraries" | "collections";
  continueAction: "details" | "play";
  movieOpens: "window" | "page";
  /** Appearance. */
  theme: ThemeId;
  density: "compact" | "normal" | "comfortable";
  spacing: "tight" | "normal" | "spacious";
  view: "grid" | "list";
  episodePoster: "thumbnail" | "series" | "season";
  hero: boolean;
  unwatchedCount: boolean;
  watchedMarks: boolean;
  episodeNumbers: boolean;
  hideSpoilers: boolean;
  seasonPosters: boolean;
  serverNames: boolean;
  effects: "full" | "reduced";
}

export const DEFAULT_PLEZY: PlezyPrefs = {
  start: "home",
  continueAction: "details",
  movieOpens: "window",
  theme: "dark",
  density: "normal",
  spacing: "normal",
  view: "grid",
  episodePoster: "thumbnail",
  hero: true,
  unwatchedCount: true,
  watchedMarks: true,
  episodeNumbers: true,
  hideSpoilers: false,
  seasonPosters: false,
  serverNames: false,
  effects: "full",
};

const KEY = "hearth.plezy.prefs";

const oneOf = <T extends string>(v: unknown, all: readonly T[], d: T): T =>
  all.includes(v as T) ? (v as T) : d;
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);

/** Whatever was saved, made safe: anything unknown falls back to Plezy's default. */
export function readPlezyPrefs(raw: string | null): PlezyPrefs {
  let v: Partial<Record<keyof PlezyPrefs, unknown>> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object") v = parsed as typeof v;
  } catch {
    // A damaged entry: start over.
  }
  const d = DEFAULT_PLEZY;
  return {
    start: oneOf(v.start, ["home", "libraries", "collections"], d.start),
    continueAction: oneOf(v.continueAction, ["details", "play"], d.continueAction),
    movieOpens: oneOf(v.movieOpens, ["window", "page"], d.movieOpens),
    theme: oneOf(v.theme, [...(Object.keys(THEMES) as ThemeId[]), "system"], d.theme),
    density: oneOf(v.density, ["compact", "normal", "comfortable"], d.density),
    spacing: oneOf(v.spacing, ["tight", "normal", "spacious"], d.spacing),
    view: oneOf(v.view, ["grid", "list"], d.view),
    episodePoster: oneOf(v.episodePoster, ["thumbnail", "series", "season"], d.episodePoster),
    hero: bool(v.hero, d.hero),
    unwatchedCount: bool(v.unwatchedCount, d.unwatchedCount),
    watchedMarks: bool(v.watchedMarks, d.watchedMarks),
    episodeNumbers: bool(v.episodeNumbers, d.episodeNumbers),
    hideSpoilers: bool(v.hideSpoilers, d.hideSpoilers),
    seasonPosters: bool(v.seasonPosters, d.seasonPosters),
    serverNames: bool(v.serverNames, d.serverNames),
    effects: oneOf(v.effects, ["full", "reduced"], d.effects),
  };
}

export function usePlezyPrefs() {
  const [prefs, setPrefs] = useState<PlezyPrefs>(() => {
    try {
      return readPlezyPrefs(window.localStorage.getItem(KEY));
    } catch {
      return DEFAULT_PLEZY;
    }
  });
  const update = useCallback((change: Partial<PlezyPrefs> | "reset") => {
    setPrefs((p) => {
      const next = change === "reset" ? DEFAULT_PLEZY : { ...p, ...change };
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // Private browsing: it lasts until the page reloads.
      }
      return next;
    });
  }, []);
  return [prefs, update] as const;
}

/** The theme's colours as CSS variables for the panel; "system" follows the device. */
export function themeVars(id: ThemeId, prefersLight: boolean): Record<string, string> {
  const t = THEMES[id === "system" ? (prefersLight ? "light" : "dark") : id];
  const light = luminance(t.bg) > 0.5;
  return {
    "--pz-bg": t.bg,
    "--pz-surface": t.surface,
    "--pz-raised": mix(t.surface, t.text, 0.08),
    "--pz-text": t.text,
    "--pz-muted": `${t.text}a3`,
    "--pz-line": `${t.text}26`,
    "--pz-accent": t.accent,
    // Whichever of the page or white reads better on the accent (as Plezy picks it).
    "--pz-on-accent": contrast(t.accent, t.bg) >= contrast(t.accent, "#ffffff") ? t.bg : "#ffffff",
    "color-scheme": light ? "light" : "dark",
  };
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
function mix(a: string, b: string, t: number): string {
  const [p, q] = [rgb(a), rgb(b)];
  return `#${p
    .map((c, i) => Math.round(c + (q[i]! - c) * t))
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;
}

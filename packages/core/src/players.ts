/**
 * Players (owner 11-28): the apps people watch in besides Plex's, Jellyfin's and Emby's own, such
 * as Plezy, Infuse, Kodi, Streamyfin and Fladder. Each one added gets its own button wherever
 * Hearth offers Watch on Plex. Any other app can be added with its own link.
 */

export const PLAYER_KINDS = ["plezy", "infuse", "kodi", "streamyfin", "fladder", "custom"] as const;
export type PlayerKind = (typeof PLAYER_KINDS)[number];

export const PLAYER_PLATFORMS = ["ios", "android", "mac", "windows", "linux"] as const;
export type PlayerPlatform = (typeof PLAYER_PLATFORMS)[number];
export const PLATFORM_NAME: Record<PlayerPlatform, string> = {
  ios: "iPhone and iPad",
  android: "Android",
  mac: "Mac",
  windows: "Windows",
  linux: "Linux",
};

/** Which library a player reads: a link needs that server's ids. */
export type PlayerServer = "plex" | "jellyfin" | "any";

export interface Player {
  id: string;
  kind: PlayerKind;
  name: string;
  /** The devices its button shows on; none: every device. */
  platforms: PlayerPlatform[];
  /** A custom player: its links, with {placeholders} (PLAYER_PLACEHOLDERS). */
  movieUrl?: string;
  showUrl?: string;
  server?: PlayerServer;
  /** Kodi: its web address and user name. The password stays in the vault. */
  address?: string;
  user?: string;
  hasPassword?: boolean;
}

export interface PlayerPreset {
  kind: Exclude<PlayerKind, "custom">;
  name: string;
  about: string;
  site: string;
  server: PlayerServer;
  platforms: PlayerPlatform[];
  /** What its button does: open the app here, or play on a Kodi elsewhere. */
  how: "opens" | "plays-on";
}

export const PLAYER_PRESETS: PlayerPreset[] = [
  {
    kind: "plezy",
    name: "Plezy",
    about: "Plays from Plex or Jellyfin. Shows pick up at your next episode.",
    site: "https://github.com/edde746/plezy",
    server: "any",
    platforms: [],
    how: "opens",
  },
  {
    kind: "infuse",
    name: "Infuse",
    about: "Apple devices. Plays the title from your Infuse library.",
    site: "https://firecore.com/infuse",
    server: "any",
    platforms: ["ios", "mac"],
    how: "opens",
  },
  {
    kind: "kodi",
    name: "Kodi",
    about:
      "Plays on a Kodi box from its own library. Turn on Settings > Services > Control > Allow remote control via HTTP in Kodi.",
    site: "https://kodi.tv/",
    server: "any",
    platforms: [],
    how: "plays-on",
  },
  {
    kind: "streamyfin",
    name: "Streamyfin",
    about: "A Jellyfin app for phones and tablets.",
    site: "https://github.com/streamyfin/streamyfin",
    server: "jellyfin",
    platforms: ["ios", "android"],
    how: "opens",
  },
  {
    kind: "fladder",
    name: "Fladder",
    about: "A Jellyfin app. Opens the title's page.",
    site: "https://github.com/DonutWare/Fladder",
    server: "jellyfin",
    platforms: [],
    how: "opens",
  },
];

export const PLAYER_PLACEHOLDERS = [
  { key: "tmdb", about: "The title's TMDB number" },
  { key: "title", about: "The title" },
  { key: "year", about: "Its year" },
  { key: "type", about: "movie or show" },
  { key: "id", about: "The server's id for it (for a show, the episode it opens)" },
  { key: "showId", about: "A show's own id on the server" },
  { key: "season", about: "The episode's season" },
  { key: "episode", about: "The episode's number" },
  { key: "server", about: "The Plex server's id" },
] as const;
export type PlayerPlaceholder = (typeof PLAYER_PLACEHOLDERS)[number]["key"];

/** A link a browser may open: any app's own scheme or http(s), never script or data. */
export function safePlayerLink(url: string): boolean {
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim());
  return Boolean(m && !/^(javascript|data|vbscript|file|blob|about)$/i.test(m[1]!));
}

/** Fills a custom link's {placeholders}; undefined when one it uses isn't known. */
export function fillPlayerLink(
  template: string,
  values: Partial<Record<PlayerPlaceholder, string | number>>,
): string | undefined {
  let missing = false;
  const url = template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = values[k as PlayerPlaceholder];
    if (v === undefined || v === "") {
      missing = true;
      return "";
    }
    return encodeURIComponent(String(v));
  });
  return missing || !safePlayerLink(url) ? undefined : url;
}

/** The device a page is open on, from its browser's description. */
export function platformOf(userAgent: string, touch = false): PlayerPlatform | undefined {
  const ua = userAgent.toLowerCase();
  if (/android/.test(ua)) return "android";
  if (/iphone|ipad|ipod/.test(ua)) return "ios";
  // iPadOS asks for the desktop site and says Macintosh; only it has a touch screen.
  if (/macintosh|mac os x/.test(ua)) return touch ? "ios" : "mac";
  if (/windows/.test(ua)) return "windows";
  if (/linux|cros/.test(ua)) return "linux";
  return undefined;
}

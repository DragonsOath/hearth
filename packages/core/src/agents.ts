/**
 * How an AI agent is told apart wherever several of them share a room (a Council's seats, the War
 * Room's agents): a name the owner gave it, one of Ember's pictures, and a badge for the program it
 * runs on. Shared by the server (which stores them and tells each agent who is who) and the web app
 * (which shows them on every message).
 */

/** What an agent runs on: the words on its badge. */
export type AgentProgram = "claude-code" | "claude" | "codex" | "chatgpt" | "ollama";

export const AGENT_PROGRAM_NAMES: Record<AgentProgram, string> = {
  "claude-code": "Claude Code",
  claude: "Claude",
  codex: "Codex",
  chatgpt: "ChatGPT",
  ollama: "Ollama",
};

export const isAgentProgram = (v: unknown): v is AgentProgram =>
  typeof v === "string" && Object.hasOwn(AGENT_PROGRAM_NAMES, v);

/**
 * Ember's pictures an agent can wear (apps/web/public/brand/ember-<id>.<ext>). The order is the
 * order they are handed out in, so the first few defaults look as different as the art allows.
 */
export const EMBER_PICTURES = [
  { id: "forge", file: "ember-forge.webp", alt: "Ember at the forge with a hammer" },
  { id: "todo", file: "ember-todo.webp", alt: "Ember in glasses with a checklist" },
  { id: "studio", file: "ember-studio.webp", alt: "Ember in the studio" },
  { id: "curator", file: "ember-curator.webp", alt: "Ember the curator" },
  { id: "messenger", file: "ember-messenger.png", alt: "Ember the messenger" },
  { id: "storage", file: "ember-storage.webp", alt: "Ember with the storage shelves" },
  { id: "browser", file: "ember-browser.webp", alt: "Ember at the browser" },
  { id: "crucible", file: "ember-crucible.webp", alt: "Ember at the crucible" },
  { id: "importer", file: "ember-importer.webp", alt: "Ember carrying boxes in" },
  { id: "movie-nights", file: "ember-movie-nights.webp", alt: "Ember at movie night" },
  { id: "outside-box", file: "ember-outside-box.webp", alt: "Ember outside the box" },
  { id: "shared-vault", file: "ember-shared-vault.webp", alt: "Ember at the shared vault" },
  { id: "download-health", file: "ember-download-health.webp", alt: "Ember the download doctor" },
  { id: "home-rows", file: "ember-home-rows.webp", alt: "Ember arranging the rows" },
] as const;

export type EmberPictureId = (typeof EMBER_PICTURES)[number]["id"];

export const EMBER_PICTURE_IDS: readonly EmberPictureId[] = EMBER_PICTURES.map((p) => p.id);

export const isEmberPicture = (v: unknown): v is EmberPictureId =>
  typeof v === "string" && (EMBER_PICTURE_IDS as readonly string[]).includes(v);

export const emberPicture = (id: EmberPictureId) => EMBER_PICTURES.find((p) => p.id === id)!;

/** Where the web app finds a picture. */
export const emberPictureSrc = (id: EmberPictureId): string => `/brand/${emberPicture(id).file}`;

/** Friendly names offered for a new agent, in the order they are handed out. */
export const AGENT_NAME_IDEAS = [
  "Ash",
  "Cinder",
  "Spark",
  "Kindle",
  "Blaze",
  "Wick",
  "Coal",
  "Flare",
  "Glow",
  "Torch",
] as const;

export const AGENT_NAME_MAX = 24;

/** Words that already mean someone else in a room, so no agent can be called them. */
const TAKEN_WORDS = new Set(["you", "me", "owner", "the owner", "hearth", "everyone", "all"]);

/**
 * A name as it is kept: letters, digits, spaces, hyphens and apostrophes, at most
 * AGENT_NAME_MAX long. Anything else in it (brackets, commas, colons, "@") would break the way
 * agents and the owner call each other by name, so it is dropped. Empty when nothing is left.
 */
export function cleanAgentName(v: unknown): string {
  if (typeof v !== "string") return "";
  return v
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} '-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, AGENT_NAME_MAX)
    .trim();
}

/** Two names are the same name whatever their capitals. */
export const sameAgentName = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why a name cannot be used, in plain words, or null when it can. `others` are the names taken. */
export function agentNameProblem(name: string, others: readonly string[] = []): string | null {
  const clean = cleanAgentName(name);
  if (!clean) return "Every agent needs a name.";
  if (!/\p{L}/u.test(clean)) return "A name needs at least one letter.";
  if (TAKEN_WORDS.has(clean.toLowerCase())) return `"${clean}" already means someone in the room.`;
  if (others.some((o) => sameAgentName(o, clean)))
    return `Two agents cannot both be called ${clean}.`;
  return null;
}

/** The first name idea nobody has yet (with a number once the ideas run out). */
export function suggestAgentName(taken: readonly string[]): string {
  const free = AGENT_NAME_IDEAS.find((n) => !taken.some((t) => sameAgentName(t, n)));
  if (free) return free;
  for (let n = 2; ; n++) {
    const name = `${AGENT_NAME_IDEAS[0]} ${n}`;
    if (!taken.some((t) => sameAgentName(t, name))) return name;
  }
}

/** The first picture nobody wears yet (the first of all, once every one is worn). */
export function suggestEmberPicture(taken: readonly EmberPictureId[]): EmberPictureId {
  return EMBER_PICTURE_IDS.find((id) => !taken.includes(id)) ?? EMBER_PICTURE_IDS[0]!;
}

/** The pictures worn by more than one agent (empty when every pick is its own). */
export function repeatedPictures(picks: readonly EmberPictureId[]): EmberPictureId[] {
  return [...new Set(picks.filter((p, i) => picks.indexOf(p) !== i))];
}

/**
 * A full set of pictures from whatever was chosen: a valid, not yet used pick is kept, and every
 * other agent gets the first picture still free. Old records with no picture, or with two the
 * same, come out with one each.
 */
export function fillEmberPictures<K extends string>(
  order: readonly K[],
  chosen: Partial<Record<K, unknown>>,
): Record<K, EmberPictureId> {
  // Kept in a Map while it is filled: an id is whatever the caller has ("constructor" included),
  // and a Map holds any of them as a plain key, where an object would not.
  const out = new Map<K, EmberPictureId>();
  const used: EmberPictureId[] = [];
  for (const k of order) {
    const pick = Object.hasOwn(chosen, k) ? chosen[k] : undefined;
    if (isEmberPicture(pick) && !used.includes(pick)) {
      out.set(k, pick);
      used.push(pick);
    }
  }
  for (const k of order) {
    if (out.has(k)) continue;
    const pick = suggestEmberPicture(used);
    out.set(k, pick);
    used.push(pick);
  }
  return Object.fromEntries(out) as Record<K, EmberPictureId>;
}

/** "Ash", "Ash and Cinder", "Ash, Cinder and Spark". */
export function listNames(names: readonly string[]): string {
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : (names[0] ?? "");
}

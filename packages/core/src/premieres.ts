/**
 * Premieres (12-07, the owner): personal videos presented like a film on a streaming service, a
 * poster built from a real frame, a description, the people in it as its cast, credits and extras.
 * Not an editor: the video file is never changed. One tool for every kind of video maker, with
 * presentation profiles instead of a version per industry (weddings are one profile of many).
 */

/** How a video is presented: what its people and its maker are called, and the poster's mood. */
export const PREMIERE_PROFILE_IDS = [
  "family",
  "wedding",
  "sports",
  "event",
  "business",
  "creator",
  "gameplay",
  "adventure",
] as const;
export type PremiereProfile = (typeof PREMIERE_PROFILE_IDS)[number];

export interface PremiereProfileInfo {
  id: PremiereProfile;
  name: string;
  /** What the people in it are called on its page ("Cast", "Team"). */
  cast: string;
  /** Example roles offered for a person, in that profile's words. */
  roles: string[];
  /** The maker's credit ("Directed by", "Head coach"). */
  maker: string;
}

export const PREMIERE_PROFILES: PremiereProfileInfo[] = [
  {
    id: "family",
    name: "Family",
    cast: "Cast",
    roles: ["Starring", "Featuring", "Special guest"],
    maker: "Filmed by",
  },
  {
    id: "wedding",
    name: "Wedding",
    cast: "Wedding party",
    roles: [
      "Bride",
      "Groom",
      "Maid of honor",
      "Best man",
      "Bridesmaid",
      "Groomsman",
      "Flower girl",
      "Ring bearer",
    ],
    maker: "Filmed by",
  },
  {
    id: "sports",
    name: "Sports",
    cast: "Team",
    roles: ["Player", "Captain", "Assistant coach", "Team parent"],
    maker: "Head coach",
  },
  {
    id: "event",
    name: "Event",
    cast: "Featuring",
    roles: ["Host", "Speaker", "Performer", "Guest of honor"],
    maker: "Filmed by",
  },
  {
    id: "business",
    name: "Business",
    cast: "Featuring",
    roles: ["Presenter", "Client", "Team member", "Interviewee"],
    maker: "Produced by",
  },
  {
    id: "creator",
    name: "Creator",
    cast: "Hosts and guests",
    roles: ["Host", "Co-host", "Guest"],
    maker: "Created by",
  },
  // 12-13, the owner: "people who record their gaming sessions would like that".
  {
    id: "gameplay",
    name: "Gameplay",
    cast: "Players",
    roles: ["Player", "Squad", "Co-op partner", "Rival", "Commentator"],
    maker: "Played by",
  },
  // 12-13, the owner: "anyone who records their motorcycle rides, their hikes in national parks
  // or whatever they are doing".
  {
    id: "adventure",
    name: "Adventure",
    cast: "Crew",
    roles: ["Rider", "Hiker", "Driver", "Guide", "Travel buddy"],
    maker: "Filmed by",
  },
];

export const premiereProfile = (id: PremiereProfile | undefined): PremiereProfileInfo =>
  PREMIERE_PROFILES.find((p) => p.id === id) ?? PREMIERE_PROFILES[0]!;

/**
 * Poster designs, each built from the same still (12-08, the owner: "a real poster, not just the
 * picture": title art, tagline, a credits block and a designed background, several to choose from).
 */
export const POSTER_STYLE_IDS = ["ember", "legend", "split", "indie", "zine"] as const;
export type PosterStyle = (typeof POSTER_STYLE_IDS)[number];
export const POSTER_STYLES: { id: PosterStyle; name: string; hint: string }[] = [
  { id: "ember", name: "Ember's design", hint: "Designed for this video after watching it" },
  { id: "legend", name: "Headliner", hint: "Big title, the star lit from behind" },
  { id: "split", name: "Split", hint: "Bold color, a second still below" },
  { id: "indie", name: "Festival", hint: "One quiet frame, an elegant title" },
  { id: "zine", name: "Print", hint: "Halftone on paper, a hand-drawn title" },
];

/** A folder of personal videos the owner added, as Storage & Files names it. */
export interface PremiereFolder {
  id: string;
  rootId: string;
  /** Inside the root, "/"-separated ("" = the root itself). */
  path: string;
  name: string;
}

/** Someone named once (a face cropped from a frame) and offered in every video after. */
export interface PremierePerson {
  id: string;
  name: string;
  /** Whether a photo was cropped for them. */
  photo: boolean;
  /** When their photo last changed (so a new one shows at once). */
  photoAt?: string;
  /**
   * Their face print (128 numbers, made on this device from their face), so Hearth recognizes
   * them in the next video. Never leaves Hearth.
   */
  face?: number[];
}

export interface PremiereCredit {
  personId: string;
  role: string;
}

/** What the owner set for one video. */
export interface PremiereDetails {
  title: string;
  /** YYYY-MM-DD. */
  date?: string;
  tagline?: string;
  description?: string;
  profile: PremiereProfile;
  /** The frame the poster is built from (its index in the frames). */
  posterFrame?: number;
  /** The poster design picked for it. */
  posterStyle?: PosterStyle;
  /** Who is in it, in order of billing. */
  cast: PremiereCredit[];
  /** The maker's credit (a person, or a name typed in). */
  maker?: string;
  /** Updated by Hearth when anything is saved. */
  updatedAt?: string;
}

/**
 * What Ember suggests after watching a video (12-10): she looks at stills from start to end and,
 * when Hearth's voice is set up, hears what's said, then suggests from that and the owner's details.
 */
export interface PremiereSuggestions {
  /** What she saw and heard, in a few plain sentences (kept, so later drafts use it too). */
  saw: string;
  /** Whether anything was heard (Hearth's voice turned what's said into words). */
  heard: boolean;
  /** Why she only looked, in plain words (voice not set up, no sound), when she didn't hear. */
  listenNote?: string;
  titles: string[];
  taglines: string[];
  stories: string[];
  /** Her poster design for it. */
  poster?: EmberPoster;
}

/**
 * Ember's art direction for one video's poster (12-10), chosen after watching it: the still, where
 * its subject is, the layout, colors, title type and finish. Studio draws it; every value is from
 * a fixed set (colors are checked hex), so a poster can't be broken by what she answers.
 */
export const EMBER_POSTER_LAYOUTS = ["full", "hero", "framed", "type"] as const;
export const EMBER_POSTER_FONTS = [
  "Anton",
  "Bebas Neue",
  "Playfair Display",
  "Permanent Marker",
  "Archivo Black",
  "Oswald",
] as const;
export const EMBER_POSTER_GRADES = [
  "natural",
  "warm",
  "cool",
  "mono",
  "vivid",
  "faded",
  "duotone",
] as const;
export const EMBER_POSTER_TEXTURES = ["clean", "grain", "halftone"] as const;
export interface EmberPoster {
  /** The still she picked, by its time in the video. */
  atSec: number;
  /** Her idea in one line, shown under the design. */
  idea: string;
  layout: (typeof EMBER_POSTER_LAYOUTS)[number];
  font: (typeof EMBER_POSTER_FONTS)[number];
  grade: (typeof EMBER_POSTER_GRADES)[number];
  texture: (typeof EMBER_POSTER_TEXTURES)[number];
  titleAt: "top" | "middle" | "bottom";
  /** #rrggbb. */
  colors: { bg: string; accent: string; text: string };
  /** Where the subject is in the still, 0 to 1 from the left and the top. */
  focus: { x: number; y: number };
}

/** What Ember noted when she watched a video, kept per video. */
export interface PremiereWatched {
  /** Her poster design for it, when she made one. */
  poster?: EmberPoster;
  saw: string;
  /** What was heard, by time (machine-transcribed); absent when nothing was. */
  heard?: string;
  at: string;
}

/** A video found in one of the folders. */
export interface PremiereVideo {
  id: string;
  folderId: string;
  /** Inside its folder, "/"-separated. */
  file: string;
  name: string;
  sizeBytes: number;
  details?: PremiereDetails;
  /** When it was last sent to a media server, and which. */
  published?: { at: string; server: string };
}

/**
 * A trailer (12-08, the owner: "I don't know how to make a proper trailer with home videos"):
 * Hearth picks the video's liveliest moments, cuts them short with fades, ends on the poster, and
 * can lay Ember's voice over it, reading a few lines she wrote only from the details. Made once
 * and kept; the video itself is never changed.
 */
export const TRAILER_LENGTHS = [10, 30, 60] as const;
export type TrailerLength = (typeof TRAILER_LENGTHS)[number];

/**
 * Who reads a trailer's voiceover: the built-in voice's narrators, each a little slower than
 * talking speed, the way a trailer is read (12-09: Ember's chat voice sounded like an assistant,
 * not a narrator, so there is a choice).
 */
export const TRAILER_NARRATORS = [
  { id: "deep", name: "Deep", hint: "A big, low trailer voice", voice: "am_fenrir", speed: 0.88 },
  { id: "warm", name: "Warm", hint: "Friendly and easy", voice: "am_michael", speed: 0.88 },
  { id: "low", name: "Low", hint: "Quiet and close", voice: "am_onyx", speed: 0.88 },
  { id: "classic", name: "Classic", hint: "A British film voice", voice: "bm_george", speed: 0.9 },
  {
    id: "storyteller",
    name: "Storyteller",
    hint: "British, gentle",
    voice: "bm_fable",
    speed: 0.9,
  },
  { id: "ember", name: "Ember", hint: "Ember herself", voice: "af_heart", speed: 0.92 },
] as const;
export type TrailerNarrator = (typeof TRAILER_NARRATORS)[number]["id"];
export const DEFAULT_NARRATOR: TrailerNarrator = "deep";
/** An ElevenLabs voice as a narrator: "el:" and its voice ID. */
export const ELEVEN_NARRATOR = /^el:([A-Za-z0-9]{8,40})$/;
export const elevenVoiceOf = (narrator: string | undefined) =>
  narrator ? ELEVEN_NARRATOR.exec(narrator)?.[1] : undefined;

/** ElevenLabs as a trailer narrator (optional; the owner's own account and key). */
export interface ElevenLabsStatus {
  connected: boolean;
  /** Their plan, as ElevenLabs names it ("free", "starter"...). */
  plan?: string;
  charactersLeft?: number;
  characterLimit?: number;
  resetsAt?: string;
  /** Connected, but checking it failed (the key was revoked, no internet). */
  error?: string;
}
export interface ElevenLabsVoice {
  id: string;
  name: string;
  hint?: string;
  previewUrl?: string;
  /** One the owner made or added, rather than one of ElevenLabs' own. */
  mine: boolean;
}

export const narratorOf = (id: string | undefined) =>
  TRAILER_NARRATORS.find((n) => n.id === id) ??
  TRAILER_NARRATORS.find((n) => n.id === DEFAULT_NARRATOR)!;

export interface PremiereTrailer {
  state: "none" | "making" | "ready" | "failed";
  /** While making: what it's doing, in words. */
  step?: string;
  /** 0 to 100 while making. */
  progress?: number;
  error?: string;
  lengthSec?: number;
  /** Whether a voiceover is on it. */
  voice?: boolean;
  /** Who read it: a TRAILER_NARRATORS id, or "el:" and an ElevenLabs voice ID. */
  narrator?: string;
  /** The narrator's name as shown (an ElevenLabs voice's name). */
  narratorName?: string;
  /** The lines she reads, as used. */
  lines?: string[];
  madeAt?: string;
  sizeBytes?: number;
}

export interface PremieresView {
  folders: PremiereFolder[];
  videos: PremiereVideo[];
  people: PremierePerson[];
  /** Whether ffmpeg is installed: frames, faces and posters need it. */
  ffmpeg: boolean;
}

export interface PremiereFrames {
  durationSec: number;
  frames: { n: number; atSec: number }[];
}

export const PREMIERE_VIDEO_EXTENSIONS = [
  ".mp4",
  ".mkv",
  ".mov",
  ".m4v",
  ".avi",
  ".webm",
  ".mts",
  ".m2ts",
  ".wmv",
];

/** A file name as a title: "2024-06-01 Sam & Alex wedding.mp4" reads "Sam & Alex wedding". */
export function titleFromFile(name: string): string {
  // NFKC folds look-alike characters a file system needs (a full-width "：" for ":") back to
  // the ordinary ones, so "Andy Anderson： a Short Skate Film" reads "Andy Anderson: a Short ...".
  const base = name.replace(/\.[^.]+$/, "").normalize("NFKC");
  const t = base
    .replace(/^\d{4}[-_.]\d{2}[-_.]\d{2}[\s_-]*/, "")
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return t || base;
}

/** The date in a file name ("2024-06-01 ..." or "... 20240601"), as YYYY-MM-DD. */
export function dateFromFile(name: string): string | undefined {
  const m = /(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})/.exec(name);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1950 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

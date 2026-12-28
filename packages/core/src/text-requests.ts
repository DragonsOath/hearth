/**
 * Text requests (docs/design/TEXT_REQUESTS.md): friends and family text "can you get this movie"
 * like they always did, the Hearth app on an Android phone passes the text to Hearth, Ember works
 * out the real title, and the owner gets one approval with Approve and Decline. Approving sends
 * the request through the owner's request app (Seerr, Overseerr, Jellyseerr). Nothing is ever
 * requested without the owner's own approval.
 */

/** Whose phone the Request line runs on. */
export type RequestLineMode =
  /** A phone (often a spare) whose number is only for requests: every text is read. */
  | "line"
  /** The owner's own phone: only texts that look like requests leave it. */
  | "own";

/** The texts Hearth sends, as the owner worded them. {title}, {name} and {server} are filled in. */
export interface TextRequestWording {
  /** After the owner approved and the request app took it. */
  approved: string;
  /** After the owner declined (only when `declineReply` is on). */
  declined: string;
  /**
   * The title is already in the library. Like the arrival text, Hearth adds the trailer and the
   * watch link after it, and sends it with a picture when the phone can.
   */
  available: string;
  /** The title was already requested and is on its way. */
  requested: string;
  /**
   * Later, when a requested title arrives (only when `tellWhenReady` is on). Hearth adds the
   * trailer and the watch link after it, each only when a working link can be made.
   */
  ready: string;
  /** On the arrival picture, the small line above the title. */
  bannerTop: string;
  /** On the arrival picture, the pill under the title. */
  bannerLabel: string;
  /** On the "already in your library" picture, the small line above the title. */
  haveTop: string;
  /** On the "already in your library" picture, the pill under the title. */
  haveLabel: string;
}

export const TEXT_REQUEST_WORDING: TextRequestWording = {
  approved: "Approved: {title}. I'll text you when it lands.",
  declined: "Sorry, {title} isn't going to be added right now.",
  available: "Good news: {title} is already on {server}.",
  requested: "{title} is already on its way. It'll show up in {server} when it's ready.",
  ready: "New on {server}: {title}, your request.",
  bannerTop: "New on {server}",
  bannerLabel: "Your request",
  haveTop: "Already on {server}",
  haveLabel: "Ready to watch",
};

/**
 * What an approval says when the owner turned "Text them when it arrives" off and kept Hearth's
 * own approval wording: Hearth never promises a text it will not send.
 */
export const TEXT_REQUEST_APPROVED_QUIET =
  "Approved: {title}. It'll show up in {server} when it's ready.";

export const TEXT_REQUEST_WORDING_NAMES: Record<keyof TextRequestWording, string> = {
  approved: "When you approve",
  declined: "When you decline",
  available: "Already in your library",
  requested: "Already requested",
  ready: "When it arrives",
  bannerTop: "On the picture, above the title",
  bannerLabel: "On the picture, under the title",
  haveTop: "Already have it: above the title",
  haveLabel: "Already have it: under the title",
};

/**
 * The two texts that go with a picture when the phone can send one (the arrival text, and the
 * answer that a title is already in the library), and the two lines on each picture.
 */
export const TEXT_REQUEST_PICTURES = {
  ready: { top: "bannerTop", label: "bannerLabel" },
  available: { top: "haveTop", label: "haveLabel" },
} as const satisfies Record<
  string,
  { top: keyof TextRequestWording; label: keyof TextRequestWording }
>;
export type TextRequestPicture = keyof typeof TEXT_REQUEST_PICTURES;

/** The wordings that go on a picture, not in a text. */
export const TEXT_REQUEST_PICTURE_WORDING: readonly (keyof TextRequestWording)[] = [
  "bannerTop",
  "bannerLabel",
  "haveTop",
  "haveLabel",
];

export interface RequestLineSettings {
  /** Off until the owner turns it on. Off: texts from the phone are dropped unread. */
  enabled: boolean;
  mode: RequestLineMode;
  /** Ember may text the requester one short question when the title is unclear. */
  askQuestions: boolean;
  /**
   * Ember checks the title with them before anything happens: "Do you mean Harry Potter, the
   * 2026 show? Reply yes or no." (owner 12-27). Off: a title Ember is sure of goes straight on.
   */
  confirmTitle: boolean;
  /** "Already in your library" and "already requested" answers go out without asking the owner. */
  answerHave: boolean;
  /** A declined request gets the polite text. */
  declineReply: boolean;
  /** A text when the requested title arrives in the library. */
  tellWhenReady: boolean;
  /**
   * That text, and the answer that a title is already in the library, go as picture messages
   * with the title's banner, when the phone can send one.
   */
  readyPicture: boolean;
  /**
   * The owner's own name for their media server, for {server} in the texts and on the picture.
   * Empty (the default): the name they gave the server itself, read from it (`serverDetected`).
   */
  serverName: string;
  /** The owner's own mobile number, for approving by text (empty: none). */
  ownerPhone: string;
  /** The owner may approve by texting YES to the Request line from `ownerPhone`. */
  approveByText: boolean;
  wording: TextRequestWording;
}

export const REQUEST_LINE_DEFAULTS: RequestLineSettings = {
  enabled: false,
  mode: "own",
  askQuestions: true,
  confirmTitle: true,
  answerHave: true,
  declineReply: true,
  tellWhenReady: true,
  readyPicture: true,
  serverName: "",
  ownerPhone: "",
  approveByText: false,
  wording: TEXT_REQUEST_WORDING,
};

/** Someone whose texts are read. */
export interface TextPerson {
  id: string;
  name: string;
  /** Their number, digits with a leading + when it has a country code. */
  phone: string;
  status: "allowed" | "blocked";
  /** The Shared Vault person this is, when the owner picked one. */
  vaultPersonId?: string;
  /**
   * What they watch on: "plex", "jellyfin", "emby", or "player:<id>" for a player added in
   * Settings > Players. Missing: every link Hearth can make.
   */
  watchOn?: string;
  createdAt: string;
  lastTextAt?: string;
}

/**
 * Where a text request is.
 *
 * - unknown: from a number the owner has not allowed; waits for Allow or Block, nothing else.
 * - asking: Ember texted the requester one question and waits for the answer.
 * - pending: a plan waits for the owner's approval.
 * - have: already in the library or already requested; nothing to approve.
 * - approved: the owner approved; the request app is being asked.
 * - requested: the request app has it.
 * - ready: it arrived in the library (and the requester was told, when that is on).
 * - failed: it did not work (nothing found, the request app refused or was down); waits on the
 *   owner with the reason, to try again or clear.
 * - waiting: Ember has a question for them, which waits until their open question is answered
 *   (one text can ask for several titles; one question at a time).
 * - declined, expired, dismissed: ended without a request.
 */
export type TextRequestState =
  | "unknown"
  | "asking"
  | "waiting"
  | "pending"
  | "have"
  | "approved"
  | "requested"
  | "ready"
  | "declined"
  | "failed"
  | "expired"
  | "dismissed";

/** States that wait on the owner (a `have` only until the requester was told). */
export const TEXT_REQUEST_WAITING: readonly TextRequestState[] = [
  "unknown",
  "pending",
  "have",
  "failed",
];

export interface TextRequestTitle {
  mediaType: "movie" | "tv";
  tmdbId: number;
  title: string;
  year?: number;
  /** TMDB's poster file name, loaded through Hearth's poster route. */
  poster?: string;
}

export interface TextRequest {
  id: string;
  at: string;
  /** Who asked, as the owner named them; a stranger's number otherwise. */
  from: string;
  phone: string;
  personId?: string;
  /** What they texted, word for word. Shown to the owner only, never given to an AI as a task. */
  text: string;
  state: TextRequestState;
  /** What Ember understood, once a real title was found. */
  title?: TextRequestTitle;
  /** For a show: the seasons asked for ("all" when none were named). */
  seasons?: number[] | "all";
  /** The request app it goes through. */
  serviceId?: string;
  serviceName?: string;
  /** The plan the owner approves, with what approving must send back. */
  jobId?: string;
  approval?: { fingerprint: string; expiresAt: string };
  /** Already in the library, or already requested: said instead of asking. */
  have?: "available" | "requested";
  /** Whether the requester has been told (for `have`). */
  told?: boolean;
  /** The question Ember texted the requester. */
  question?: string;
  /** It arrived as a chat message (the messaging app's notification), not a plain text. */
  via?: "sms" | "chat";
  /** The group chat it was asked in. Ember answers in that group. */
  group?: string;
  /** Why it ended the way it did, in plain words. */
  note?: string;
  /** A test text from Settings: no text was or will be sent for it. */
  test: boolean;
  /** How the owner decided. */
  decidedVia?: "hearth" | "discord" | "text";
  updatedAt: string;
}

/** One text in or out, as the log shows it. */
export interface TextLogEntry {
  id: number;
  at: string;
  direction: "in" | "out";
  phone: string;
  name?: string;
  /** Empty for a text that was not a request: Hearth does not keep those. */
  body: string;
  /**
   * in: read (a request or an answer), ignored (not a request), limited (too many texts).
   * out: queued (waiting for the phone), sent, failed, test (a test, never sent).
   */
  status: "read" | "ignored" | "limited" | "queued" | "sent" | "failed" | "test";
  error?: string;
  requestId?: string;
  /** It carries a picture (the arrival banner), shown from /api/text-requests/messages/<id>/picture. */
  picture?: boolean;
}

/** The phone the Request line runs on. */
export interface RequestLinePhone {
  id: string;
  name: string;
  connectedAt: string;
  lastSeenAt?: string;
  /** It asked Hearth for texts to send within the last two minutes. */
  online: boolean;
  /**
   * How the phone is reading messages, as it last said: "chat" (the messaging app's
   * notifications: chat messages, picture messages and group chats too) and "sms" (plain texts
   * only). Missing: an older Hearth app, which reads plain texts only.
   */
  paths?: ("chat" | "sms")[];
  /** What the phone saw lately and why each message was or was not passed on. Missing: an older app. */
  saw?: PhoneSaw;
}

/**
 * Why the phone did or did not pass a message on. `passed`: it did. `sender`: nobody it could put
 * a number to (a contact's name not on the list, and contacts not allowed). `not_request`: not a
 * request (the own-phone rules). `old`: from before the line was on, or a while ago. `repeat`:
 * already passed on. `no_words`: nothing in the notification could be read. `not_message`: a
 * notice from the messaging app that is not a message. `other_app`: a message in another app.
 * `blocked`: from a blocked number. `off`: Hearth had not told the phone who may text yet.
 */
export const PHONE_SAW_REASONS = [
  "passed",
  "sender",
  "not_request",
  "old",
  "repeat",
  "no_words",
  "not_message",
  "other_app",
  "blocked",
  "off",
] as const;
export type PhoneSawReason = (typeof PHONE_SAW_REASONS)[number];

/** One message notification the phone saw. Never what was said. */
export interface PhoneSawMessage {
  at: string;
  reason: PhoneSawReason;
  /** Who it was from, as the phone's messaging app names them. */
  sender?: string;
  /** The app it came from (another app's message only). */
  app?: string;
  /** Seen this many times in a row. */
  count?: number;
}

export interface PhoneSaw {
  /** Android has Hearth's notification reader running (allowed is not always running). */
  listening: boolean;
  /** The phone may read contacts, to put a number to a name. */
  contacts: boolean;
  /** Newest first. */
  messages: PhoneSawMessage[];
}

/**
 * The phone's report as it sends it with the outbox question (`saw=`, compact JSON:
 * `{ l, c, m: [{ t, r, s?, a?, n? }] }`, oldest first). Anything unreadable is left out;
 * nonsense is undefined.
 */
export function readPhoneSaw(raw: string): PhoneSaw | undefined {
  if (raw.length > 4000) return undefined;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return undefined;
  const r = o as { l?: unknown; c?: unknown; m?: unknown };
  const clean = (v: unknown, max: number) =>
    typeof v === "string"
      ? v
          .replace(/\p{Cc}/gu, " ")
          .replace(/\p{Cf}/gu, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, max) || undefined
      : undefined;
  const messages: PhoneSawMessage[] = [];
  for (const e of Array.isArray(r.m) ? r.m.slice(-10) : []) {
    if (!e || typeof e !== "object") continue;
    const x = e as { t?: unknown; r?: unknown; s?: unknown; a?: unknown; n?: unknown };
    if (typeof x.t !== "number" || !Number.isFinite(x.t) || x.t <= 0) continue;
    if (!PHONE_SAW_REASONS.includes(x.r as PhoneSawReason)) continue;
    const at = new Date(x.t);
    if (Number.isNaN(at.getTime())) continue;
    const sender = clean(x.s, 40);
    const app = clean(x.a, 60);
    const count = typeof x.n === "number" && x.n > 1 ? Math.min(Math.floor(x.n), 999) : undefined;
    messages.push({
      at: at.toISOString(),
      reason: x.r as PhoneSawReason,
      ...(sender ? { sender } : {}),
      ...(app ? { app } : {}),
      ...(count ? { count } : {}),
    });
  }
  return { listening: r.l === true, contacts: r.c === true, messages: messages.reverse() };
}

/** What can fix a dropped message, for a button next to it. */
export type PhoneSawFix =
  { kind: "contacts" } | { kind: "add"; name: string } | { kind: "listener" };

/** A short code: 3 to 6 digits and nothing else, the kind of number businesses text from. */
export function isShortCode(sender: string): boolean {
  return /^\d{3,6}$/.test(sender.replace(/[\s-]/g, ""));
}

/** One line of "Last messages the phone saw", in plain words, with the fix when there is one. */
export function phoneSawWords(
  m: PhoneSawMessage,
  saw: Pick<PhoneSaw, "contacts">,
): { text: string; ok: boolean; fix?: PhoneSawFix } {
  const who = m.sender ? `From ${m.sender}` : "A message";
  // A short code ("36005") is a business or a service (sign-in codes, a carrier), never a person
  // to add (owner 12-27: Hearth offered to add one to Who can ask).
  if (m.sender && isShortCode(m.sender) && m.reason !== "passed")
    return {
      ok: true,
      text: `${who}: kept on the phone. That is an automated sender (a business or a service), not a person.`,
    };
  switch (m.reason) {
    case "passed":
      return { ok: true, text: `${who}: passed on to Hearth.` };
    case "sender":
      if (!saw.contacts)
        return {
          ok: false,
          text: `${who}: kept on the phone. The messaging app showed a name, not a number, and the phone may not read contacts to look the number up. Allow contacts${
            m.sender ? `, or add "${m.sender}" to Who can ask with that exact name` : ""
          }.`,
          fix: { kind: "contacts" },
        };
      return {
        ok: false,
        text: `${who}: kept on the phone. Nobody on Who can ask has that name, and no contact with that name has a number on the list.${
          m.sender ? ` Add "${m.sender}" to Who can ask with their number.` : ""
        }`,
        ...(m.sender ? { fix: { kind: "add" as const, name: m.sender } } : {}),
      };
    case "not_request":
      return {
        ok: false,
        text: `${who}: kept on the phone. It did not look like a request (on your own phone, a request mentions getting, adding, a movie or a show).`,
      };
    case "old":
      return {
        ok: false,
        text: `${who}: kept on the phone. The message was older than 15 minutes, or from before the Request line was turned on.`,
      };
    case "repeat":
      return { ok: true, text: `${who}: already passed on, so not again.` };
    case "no_words":
      return {
        ok: false,
        text: `${who}: kept on the phone. Hearth could not read who sent it and what it says (a picture with no words, or a notification with its content hidden).`,
      };
    case "not_message":
      return {
        ok: true,
        text: "A notice from the messaging app that is not a message (sending, or not sent).",
      };
    case "other_app":
      return {
        ok: false,
        text: `A message in ${m.app ?? "another app"}. Only the phone's messaging app is read.`,
      };
    case "blocked":
      return { ok: true, text: `${who}: kept on the phone. That number is blocked.` };
    case "off":
      return {
        ok: false,
        text: `${who}: kept on the phone. The phone had not heard from Hearth yet who may text. It will on its next check.`,
      };
  }
}

export interface RequestLineView {
  settings: RequestLineSettings;
  phone?: RequestLinePhone;
  /** The request app requests go through; none: connect Seerr first. */
  requestApp?: { id: string; name: string };
  /** What {server} becomes: the owner's own name for it, else the detected one. */
  serverName: string;
  /** What {server} is when the owner typed no name of their own, and where that came from. */
  serverDetected: ServerNameDetected;
  people: TextPerson[];
  /** What a person can be set to watch on: the media servers here, then the added players. */
  watchChoices: { id: string; name: string }[];
  /** Shared Vault people who are not on the list yet, to add with one tap. */
  suggestions: { vaultPersonId: string; name: string }[];
  /** Requests, newest first (the last 50). */
  requests: TextRequest[];
  /** Texts in and out, newest first (the last 60). */
  log: TextLogEntry[];
  /** Whether Ember has an AI to read unclear texts with. Without one, only plain asks are caught. */
  ai: boolean;
  /** The Discord account that may approve from a bot message. */
  discord: {
    /** A bot destination is set up where "Needs your attention" goes. */
    available: boolean;
    approver?: { id: string; name: string };
    /** Someone pressed "This is me" and waits for the owner to confirm in Hearth. */
    claim?: { id: string; name: string; at: string };
  };
}

/** Digits only, with a leading + kept. "+1 (555) 010-2233" and "15550102233" compare equal. */
export function normalizePhone(raw: string): string {
  const t = raw.trim();
  const digits = t.replace(/\D/g, "");
  if (!digits) return "";
  return t.startsWith("+") ? `+${digits}` : digits;
}

/**
 * Whether two numbers are the same phone. Carriers hand over a number with or without its country
 * code, so the last ten digits decide when both are at least that long.
 */
export function samePhone(a: string, b: string): boolean {
  const x = normalizePhone(a).replace(/^\+/, "");
  const y = normalizePhone(b).replace(/^\+/, "");
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 10 && y.length >= 10 && x.slice(-10) === y.slice(-10);
}

/** A number a person can text from: 7 to 15 digits. Short codes and names ("VERIZON") are not. */
export function isPersonNumber(raw: string): boolean {
  if (/[a-z]/i.test(raw)) return false;
  const n = normalizePhone(raw).replace(/^\+/, "");
  return n.length >= 7 && n.length <= 15;
}

/** A number as people read it: +1 555 010 2233 stays close to how it was typed. */
export function showPhone(phone: string): string {
  const n = normalizePhone(phone);
  const m = /^\+?1?(\d{3})(\d{3})(\d{4})$/.exec(n);
  if (m) return `${n.startsWith("+") || n.length === 11 ? "+1 " : ""}(${m[1]}) ${m[2]}-${m[3]}`;
  return n;
}

const SMALL_WORDS = new Set(
  "a an and as at but by for from in nor of on or the to vs with".split(" "),
);

/**
 * A title as people read it. The request app's own title is kept exactly, except one that is
 * written all in capitals ("THE LONG WAY HOME", as some unreleased titles are listed): that is
 * set in title case, so a card and a text never shout. A short name ("M3GAN", "RRR", "WALL·E")
 * and anything with a lower-case letter are left as they are.
 */
export function tidyTitle(title: string): string {
  const t = title.replace(/\s+/g, " ").trim();
  const words = t.split(" ");
  const letters = t.replace(/[^\p{L}]/gu, "");
  if (words.length < 3 || letters.length < 8 || t !== t.toUpperCase() || t === t.toLowerCase())
    return t;
  return words
    .map((w, i) => {
      // Roman numerals stay as they are: "STAR WARS EPISODE IV".
      if (/^(?=[IVX]+[:.,]?$)(X{0,2})(IX|IV|V?I{0,3})[:.,]?$/.test(w)) return w;
      const lower = w.toLowerCase();
      // Small words stay small, except first and after a colon.
      if (i > 0 && SMALL_WORDS.has(lower) && !/[:.!?]$/.test(words[i - 1]!)) return lower;
      // Each part of a hyphenated word starts with a capital: "Mis-Adventures".
      return lower.replace(
        /(^|[-(["“])(\p{L})/gu,
        (_m, before: string, c: string) => `${before}${c.toUpperCase()}`,
      );
    })
    .join(" ");
}

/** A title with what was asked of it: "Tracker (2024), season 3". */
export function textRequestTitle(title: TextRequestTitle, seasons?: number[] | "all"): string {
  const base = `${title.title}${title.year ? ` (${title.year})` : ""}`;
  if (title.mediaType !== "tv" || !seasons || seasons === "all" || !seasons.length) return base;
  return `${base}, season${seasons.length === 1 ? "" : "s"} ${seasons.join(", ")}`;
}

/**
 * The coloured dot before each link in a text, in the app's own colour, the same colour as its
 * badge on the picture: red for YouTube, orange for Plex, purple for Jellyfin, green for Emby.
 */
export const TRAILER_MARK = "🔴";
export function watchMark(app: string): string {
  const a = app.toLowerCase();
  return a === "plex" ? "🟠" : a === "jellyfin" ? "🟣" : a === "emby" ? "🟢" : "▶️";
}
/** The line between two links, so they read as two different links. */
export const LINK_DIVIDER = "━━━━━━━━━━━━";

/**
 * The whole arrival text: the owner's sentence, then the trailer and where to watch it, each only
 * when there is a link. A text cannot be coloured, so (owner 12-27: "separate the trailer link
 * and the Plex link", "a line that clearly says this is two different links") each link is its
 * own block with a coloured dot and its label above the address, and a line runs between them:
 * "New on Sample Plex: Dune (2021), your request." / "" / "🔴 Trailer on YouTube" /
 * "https://..." / "" / "━━━━" / "" / "🟠 Watch on Plex" / "https://..."
 */
export function arrivalText(
  sentence: string,
  links: { trailer?: string; watch?: { app: string; url: string }[]; open?: string },
): string {
  const blocks = [
    ...(links.trailer ? [`${TRAILER_MARK} Trailer on YouTube\n${links.trailer}`] : []),
    ...(links.watch ?? []).map((w) => `${watchMark(w.app)} Watch on ${w.app}\n${w.url}`),
    // A player a text cannot open by a link (Plezy, Infuse): where to find it instead.
    ...(links.open ? [`${watchMark(links.open)} Open ${links.open} to watch it`] : []),
  ];
  return [sentence.trim(), ...(blocks.length ? [blocks.join(`\n\n${LINK_DIVIDER}\n\n`)] : [])].join(
    "\n\n",
  );
}

/**
 * The name {server} gets when the owner typed none: the media server's own name as they named
 * it at setup (Plex's friendly name, Jellyfin's or Emby's server name), else this Hearth's own
 * name, else the app's name ("Plex").
 */
export interface ServerNameDetected {
  name: string;
  /** A media server's own name, this Hearth's name, the apps' names, or nothing connected. */
  from: "plex" | "jellyfin" | "emby" | "hearth" | "apps" | "none";
}

/** Under the server name field: what is used while the field is empty, in plain words. */
export function serverNameHint(d: ServerNameDetected): string {
  if (d.from === "plex" || d.from === "jellyfin" || d.from === "emby") {
    const app = { plex: "Plex", jellyfin: "Jellyfin", emby: "Emby" }[d.from];
    return `Using your ${app} server's name: ${d.name}. Type another name to use that instead.`;
  }
  if (d.from === "hearth")
    return `Your media server's own name could not be read, so this Hearth's name is used: ${d.name}. Type another name to use that instead.`;
  if (d.from === "apps")
    return `Your media server's own name could not be read, so texts say ${d.name}. Type a name to use that instead.`;
  return `No Plex, Jellyfin or Emby is connected yet, so texts say ${d.name}. Type a name to use that instead.`;
}

/**
 * How the phone is reading messages, in plain words, for the page. `paths` is what the phone
 * said: "chat" is its messaging app's notifications, which carry every kind of message (chat
 * messages, picture messages, group chats, plain texts); "sms" is plain texts only.
 */
export function readingWords(paths: readonly string[] | undefined): {
  /** Every kind of message is caught. */
  all: boolean;
  text: string;
} {
  if (!paths)
    return {
      all: false,
      text: "Reading plain texts only. Update the Hearth app on the phone to catch chat messages (RCS), picture messages and group chats too.",
    };
  const chat = paths.includes("chat");
  const sms = paths.includes("sms");
  if (chat)
    return {
      all: true,
      text: sms
        ? "Reading every message: chat messages (RCS), picture messages, group chats and plain texts."
        : "Reading every message through the messaging app's notifications: chat messages (RCS), picture messages, group chats and plain texts.",
    };
  if (sms)
    return {
      all: false,
      text: "Reading plain texts only. Most messages today are chat messages (RCS), which this phone is not passing on yet: turn on chat messages on the phone.",
    };
  return {
    all: false,
    text: "Not reading any messages: the phone has no permission to. Press Use this phone on it again.",
  };
}

/** A wording with its blanks filled in. Unknown blanks are left as written. */
export function fillWording(
  template: string,
  values: { title: string; name: string; server: string },
): string {
  return template
    .replace(/\{(title|name|server)\}/g, (_, k: "title" | "name" | "server") => values[k])
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/**
 * Words that make a text worth a look in "my own phone" mode. The phone keeps every text without
 * one of these to itself, so private conversations never leave it. Sent to the phone by Hearth,
 * so there is one list.
 */
export const REQUEST_HINT_WORDS = [
  "get",
  "add",
  "download",
  "request",
  "grab",
  "find",
  "put",
  "movie",
  "movies",
  "film",
  "show",
  "series",
  "season",
  "seasons",
  "episode",
  "episodes",
  "anime",
  "documentary",
  "plex",
  "jellyfin",
  "emby",
  "watch",
] as const;

/**
 * Connecting the phone, in exact steps. It happens on the phone itself (Android asks its owner
 * for the two text permissions), so nobody and nothing can do it from somewhere else.
 */
export const REQUEST_LINE_PHONE_STEPS: readonly string[] = [
  "Install the Hearth app on the Android phone that will take the texts (Settings, PCs and devices has the QR code that signs it in).",
  "In the app on that phone, open Settings, then Request line.",
  "Press Use this phone. The phone says what will happen and asks first.",
  "Allow the two permissions Android asks for: reading incoming texts, and sending texts.",
  "Then say yes to chat messages: most texts today are chat messages (RCS), which, like picture messages and group chats, Android shows to other apps only as the messaging app's notifications. Press Open the setting, find Hearth under Notification access and turn it on, then allow contacts when asked (so a contact's name can be matched to their number; contacts never leave the phone). Hearth reads only the messaging app's notifications.",
  "Say whose phone it is, right above the button: your own everyday phone (the default, and the safer choice: only texts that look like a request from people on your list leave it) or a spare just for requests (every text to it is read).",
  "The phone has to reach Hearth on the home network or Tailscale. If Android says the setting is restricted, open the phone's Settings, Apps, Hearth, the menu (three dots) at the top, Allow restricted settings, then press Use this phone again. On a Samsung phone, if that menu is missing, Auto Blocker is hiding it: Settings, Security and privacy, Auto Blocker, turn it off, allow the restricted setting, then turn it back on if you like.",
];

/** The Request line's switches and names, as Settings words them (for a plan's before and after). */
export const REQUEST_LINE_SETTING_NAMES = {
  enabled: "Request line",
  mode: "Which phone",
  askQuestions: "Ask one question when it's unclear",
  confirmTitle: "Check the title with them first",
  answerHave: "Answer what you already have",
  declineReply: "Text them when you decline",
  tellWhenReady: "Text them when it arrives",
  readyPicture: "Send a picture with it",
  serverName: "What you call your media server",
  ownerPhone: "Your own mobile number",
  approveByText: "Let me approve by text",
} as const satisfies Partial<Record<keyof RequestLineSettings, string>>;

/**
 * The Request line as Ember may see it, to set it up and explain it (GET /api/request-line):
 * what is ready, what is missing, who can ask and how it is set. Never a text's words, a
 * request, or the phone's key.
 */
export interface RequestLineSetup {
  on: boolean;
  mode: RequestLineMode;
  /** One plain sentence each: what is ready. */
  ready: string[];
  /** One plain sentence each: what still has to happen before texts become requests. */
  missing: string[];
  phone: {
    connected: boolean;
    name?: string;
    online?: boolean;
    /** Which messages the phone is passing on, in plain words (chat messages need a setting). */
    reading?: string;
    steps: readonly string[];
  };
  /** Who can ask, with their numbers as the owner typed them. */
  people: { name: string; phone: string }[];
  /** Numbers the owner blocked (a count only). */
  blocked: number;
  /** Shared Vault people who are not on the list yet (their numbers come from the owner). */
  couldAdd: string[];
  /** Requests waiting on the owner (a count only: they answer them, nobody else). */
  waiting: number;
  settings: Omit<RequestLineSettings, "enabled" | "mode" | "wording">;
  wording: TextRequestWording;
  server: { name: string; detected: ServerNameDetected };
  approveFromAMessage: {
    /** A bot destination exists where "Needs your attention" goes. */
    discordBot: boolean;
    /** The owner linked their Discord account (they do that themselves, in Discord). */
    discordLinked: boolean;
    byText: boolean;
  };
  /** Hearth's quiet hours hold the owner's notices until morning (a Hearth setting). */
  quietHours: boolean;
  /** How Ember changes it, and what stays the owner's alone. */
  rules: string[];
}

import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import {
  JOB_DONE,
  REQUEST_HINT_WORDS,
  REQUEST_LINE_DEFAULTS,
  TEXT_REQUEST_APPROVED_QUIET,
  TEXT_REQUEST_PICTURES,
  TEXT_REQUEST_WORDING,
  arrivalText,
  fillWording,
  isPersonNumber,
  normalizePhone,
  readPhoneSaw,
  samePhone,
  showPhone,
  textRequestTitle,
  tidyTitle,
  type Job,
  type PhoneSaw,
  type RequestLineSettings,
  type RequestLineView,
  type ServerNameDetected,
  type TextRequestPicture,
  type TextLogEntry,
  type TextPerson,
  type TextRequest,
  type TextRequestState,
  type TextRequestTitle,
  type TextRequestWording,
} from "@dragon-control/core";
import type { Player } from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import type { NewJob } from "../jobs/engine";
import type { Message } from "../notify/providers";
import { ConflictError, InvalidRequestError, NotFoundError } from "../store/errors";
import { getSetting, setSetting } from "../store/settings";
import {
  AI_PICK_SYSTEM,
  AI_SYSTEM,
  aiPickPrompt,
  aiPrompt,
  bareTitle,
  isReaction,
  isSmallTalk,
  parseAnswer,
  parseAsk,
  parseAsks,
  parseCancel,
  parseDecision,
  parseMoreSeasons,
  parseSeasonReply,
  parseStatus,
  looserQueries,
  plainTitle,
  readAiAnswers,
  readAiPick,
  type Ask,
} from "./parse";

/**
 * Text requests (docs/design/TEXT_REQUESTS.md). A text arrives from the Request line's phone;
 * Hearth decides whether it is a request, finds the real title through the request app's own
 * search, and puts one approval in front of the owner. Only the owner's approval makes a request:
 * the plan is one of Hearth's ordinary plans (an app-seerr-request step), waiting like any other.
 *
 * Three things are deliberately kept apart from the text itself, which a stranger may have
 * written: it is never put in a plan's title or reason (an AI reading plans must not meet it), an
 * AI only ever reads it with no tools and answers in a fixed shape, and strangers' texts are
 * never given to an AI at all.
 */

type RequestRow = typeof t.textRequests.$inferSelect;
type PersonRow = typeof t.textPeople.$inferSelect;

/** A search hit from the request app (apps.seerrPanel "search"). */
export interface TitleHit {
  tmdbId: number;
  mediaType?: string;
  title: string;
  year?: number;
  poster?: string;
  status: string;
}

/** One title as the request app has it now (apps.seerrPanel "title"). */
export interface TitleDetails {
  title: string;
  year?: number;
  poster?: string;
  /** not requested, requested, processing, partly available, available, blocklisted, deleted. */
  status: string;
  /**
   * A show's seasons. `airDate` is the day its first episode airs (TMDB's, "2027-03-04"); missing
   * for a season announced with no date yet.
   */
  seasons?: { number: number; status: string; airDate?: string }[];
  /** First billed first: who is in it ("the one with Owen Wilson"). */
  cast?: { name: string }[];
  /** A show's TMDB status: Returning Series, In Production, Planned, Pilot, Ended, Canceled. */
  showStatus?: string;
  /** TMDB's backdrop file name, for the arrival banner. */
  backdrop?: string;
  /** The title's own YouTube trailer, when TMDB has one (never a search). */
  trailer?: string;
  genres?: string[];
  /** Minutes. */
  runtime?: number;
  certification?: string;
  /** TMDB's summary of the title, as Seerr gives it. */
  overview?: string;
}

/** One media server Hearth watches, and what its owner named it. */
export interface MediaServerName {
  serviceId: string;
  app: "plex" | "jellyfin" | "emby";
  /** As the server itself says; missing when it could not be read. */
  name?: string;
}

/** A server that has a title. */
export interface TitlePlace {
  /** "Plex", "Jellyfin" or "Emby". */
  app: string;
  serviceId?: string;
  /** Opens the title for the people the library is shared with; missing when no link works. */
  url?: string;
}

const APP_NAMES = { plex: "Plex", jellyfin: "Jellyfin", emby: "Emby" } as const;

/**
 * What {server} is when the owner typed no name: the name they gave the media server itself
 * (the one the title landed on, when that is known), else this Hearth's name, else the apps'
 * names, else "the library".
 */
export function detectServerName(
  servers: MediaServerName[],
  homeName?: string,
  landed: string[] = [],
): ServerNameDetected {
  const named = servers.filter((s) => s.name?.trim());
  const pick =
    landed.map((id) => named.find((s) => s.serviceId === id)).find((s) => s !== undefined) ??
    named[0];
  if (pick) return { name: pick.name!.trim().slice(0, 40), from: pick.app };
  if (homeName?.trim()) return { name: homeName.trim().slice(0, 40), from: "hearth" };
  const apps = [...new Set(servers.map((s) => APP_NAMES[s.app]))];
  return apps.length
    ? { name: apps.join(" or "), from: "apps" }
    : { name: "the library", from: "none" };
}

/** What the arrival banner is drawn from (media/banner.ts draws it, as for Discord). */
/** Hearth's public site, whose pages open a player's app from a link in a text. */
const OPEN_IN_APP = "https://hearth.dragonsoath.com/open";

export interface ArrivalBanner {
  /** "New on Sample Plex". */
  eyebrow: string;
  title: string;
  year?: number;
  /** "Movie · Drama · 1h 52m". */
  meta: string;
  /** In the pill: "Your request". */
  when: string;
  poster?: Buffer;
  backdrop?: Buffer;
  /** A badge for each link in the text, in the app's colour: the trailer, then where to watch. */
  badges?: LinkBadge[];
}

/** A link's badge on the picture: YouTube red, Plex orange, Jellyfin purple, Emby green. */
export interface LinkBadge {
  kind: "youtube" | "plex" | "jellyfin" | "emby" | "other";
  label: string;
}

/**
 * Hearth's "Open in Plezy" page for a title (owner 12-29: a link in a text should land on the
 * title's details, never start playing). Plezy has no link to its own details page yet, so the
 * page itself shows the details from what Hearth already knows: poster, year, length, rating,
 * genres, seasons, a short summary and the trailer, with Play and Open buttons under them.
 * `type`, `tmdb` and `title` stay as they were, so links already sent keep working.
 */
export function plezyPage(
  title: TextRequestTitle,
  details: Pick<
    TitleDetails,
    "poster" | "runtime" | "certification" | "genres" | "trailer" | "overview"
  >,
  seasons?: number[],
): string {
  const q = new URLSearchParams({
    type: title.mediaType === "tv" ? "show" : "movie",
    tmdb: String(title.tmdbId),
    title: `${title.title}${title.year ? ` (${title.year})` : ""}`,
  });
  const poster = title.poster ?? details.poster;
  if (poster && /^\/[\w-]+\.(jpg|jpeg|png|webp)$/i.test(poster)) q.set("p", poster);
  if (details.runtime && details.runtime > 0 && details.runtime < 1000)
    q.set("r", String(Math.round(details.runtime)));
  const rating = details.certification?.trim();
  if (rating && /^[\w+-]{1,10}$/.test(rating)) q.set("c", rating);
  const genres = (details.genres ?? []).filter((g) => /^[\w &'-]{1,24}$/.test(g)).slice(0, 3);
  if (genres.length) q.set("g", genres.join(", "));
  if (seasons?.length) q.set("n", [...new Set(seasons)].sort((a, b) => a - b).join(","));
  const trailer = details.trailer?.match(
    /^https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})$/,
  )?.[1];
  if (trailer) q.set("v", trailer);
  // A short summary: whole sentences or words, never cut mid-word, so the link stays short.
  const words = (details.overview ?? "").replace(/\s+/g, " ").trim();
  if (words) {
    let s = words;
    if (s.length > 220) {
      const cut = s.slice(0, 220);
      const end = cut.lastIndexOf(". ");
      s = end > 120 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
    }
    q.set("s", s);
  }
  return `${OPEN_IN_APP}/plezy/?${q.toString()}`;
}

/** The badge for a watch link's app. */
export function watchBadge(app: string): LinkBadge {
  const a = app.toLowerCase();
  const kind = a === "plex" || a === "jellyfin" || a === "emby" ? a : "other";
  return { kind, label: `Watch on ${app}` };
}

/** A message for the owner, with the Discord version when a bot can carry buttons. */
export interface OwnerNotice {
  message: Message;
  /** For bot destinations: the embed, and the Approve and Decline buttons. */
  rich?: { payload: Record<string, unknown>; components?: unknown[] };
}

export interface TextRequestsDeps {
  handle: DbHandle;
  /** Hearth's plans: the approval is one of them. */
  jobs: {
    create: (input: NewJob) => Promise<Job>;
    decide: (id: string, decision: "approve" | "decline", fingerprint?: string) => Promise<Job>;
    get: (id: string) => Promise<Job>;
    /** A waiting plan taken back by the person who asked: not a decision. */
    withdraw: (id: string, why: string) => Promise<void>;
  };
  /**
   * Ember's AI with no tools, asked lightly (agents.suggest). Throws when no AI is connected or
   * today's limit is reached; the plain rules are used then.
   */
  ask?: (system: string, prompt: string) => Promise<string>;
  /** Whether an AI is connected at all (the settings page says so). */
  aiReady?: () => Promise<boolean>;
  /** The request app requests go through: the first connected Seerr, Overseerr or Jellyseerr. */
  requestApp: () => Promise<{ id: string; name: string } | undefined>;
  search: (serviceId: string, query: string) => Promise<TitleHit[]>;
  details: (serviceId: string, type: "movie" | "tv", tmdbId: number) => Promise<TitleDetails>;
  /**
   * The media servers Hearth watches (Plex first), each with the name its owner gave it at setup
   * when that can be read: Plex's friendly name, Jellyfin's or Emby's server name.
   */
  servers: () => Promise<MediaServerName[]>;
  /** This Hearth's own name, when the owner gave it one. */
  homeName?: () => Promise<string | undefined>;
  /**
   * The servers that have a title: which one, and a link the people it is shared with can open
   * it by, only when one works from outside the home.
   */
  watch?: (type: "movie" | "tv", title: string, year?: number) => Promise<TitlePlace[]>;
  /** One of the title's pictures (a TMDB file name), through Hearth. */
  art?: (file: string, shape: "poster" | "backdrop") => Promise<Buffer | undefined>;
  /** Draws the arrival banner as a JPEG at this quality; undefined when it cannot be drawn here. */
  banner?: (input: ArrivalBanner, quality: number) => Promise<Buffer | undefined>;
  /** Shared Vault's people, offered when adding someone (names only). */
  vaultPeople?: () => Promise<{ id: string; name: string }[]>;
  /** The phone the Request line runs on (its relay key). */
  phone: () => Promise<
    { id: string; name: string; createdAt: string; lastUsedAt?: string } | undefined
  >;
  /** Tells the owner on their "Needs your attention" channels. */
  notify?: (notice: OwnerNotice) => Promise<void>;
  /** Quiet hours are on now: notices wait until they end. */
  quiet?: () => Promise<boolean>;
  /** Whether a bot destination can carry Approve and Decline buttons. */
  botReady?: () => Promise<boolean>;
  /** Posts the "This is me" button for linking the owner's Discord account. */
  postClaim?: (components: unknown[]) => Promise<void>;
  appUrl?: () => Promise<string | undefined>;
  ownerName?: () => Promise<string | undefined>;
  now?: () => Date;
}

/* ---------- limits (docs/design/TEXT_REQUESTS.md, Safety) ---------- */

/** Texts read from one number: this many in ten minutes, and in a day. The rest are dropped. */
export const IN_PER_TEN_MINUTES = 6;
export const IN_PER_DAY = 30;
/** Texts sent to one number: this many in an hour, and in a day. */
export const OUT_PER_HOUR = 6;
export const OUT_PER_DAY = 20;
/** Texts read from every number together in an hour: a flood from many numbers stops here. */
export const IN_PER_HOUR_ALL = 200;
/** Unknown numbers waiting for Allow or Block at once; more are dropped, never queued up. */
export const UNKNOWN_AT_ONCE = 5;
/** The log of texts is kept this long. */
const LOG_DAYS = 90;
/** A question nobody answered is given up on after this long. */
const QUESTION_HOURS = 24;
/** A question this new still waits for its answer when a new ask comes in. */
const FRESH_QUESTION_MS = 30 * 60_000;
/** A text the phone never fetched is not sent late. */
const QUEUE_HOURS = 6;
/**
 * How long Hearth keeps looking for a requested title to arrive: a year, so a movie asked for
 * months before its home release still gets its text (owner 12-28: "what if it's like a month
 * from now, will a text go out"). After the first weeks it looks every few hours, not every few
 * minutes, so old requests never weigh on the request app.
 */
const READY_DAYS = 365;
const READY_OFTEN_DAYS = 45;
const READY_SLOW_MS = 6 * 3_600_000;
const MAX_BODY = 500;
/** A picture message is small: carriers refuse large ones. */
const PICTURE_BYTES = 280_000;

export type IncomingOutcome =
  | "off"
  | "not-a-person"
  | "duplicate"
  | "limited"
  | "blocked"
  | "ignored"
  | "unknown"
  | "decided"
  | "asked"
  | "pending"
  | "have"
  | "failed"
  | "status"
  | "cancelled";

export interface IncomingResult {
  outcome: IncomingOutcome;
  requestId?: string;
  /** The requester was already answered (a season not out yet, say). */
  told?: boolean;
}

/** Discord's own formatting characters, so a text shows as it was written. */
const plain = (s: string) => s.replace(/([\\*_~`|>@#[\]()])/g, "\\$1").slice(0, 300);

/** How long an unanswered question keeps the phone passing on that person's next text. */
const ANSWER_WINDOW_MS = 24 * 3_600_000;

export class TextRequests {
  /** Called after any change, so open pages catch up. */
  onChange: (() => void) | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  /** When requests older than a few weeks were last looked at (they are looked at less often). */
  private lastSlowLook = 0;
  private waiters = new Set<() => void>();
  /** Texts handed to the phone and not confirmed yet: id to how often and when. */
  private handed = new Map<number, { times: number; at: number }>();

  constructor(private readonly deps: TextRequestsDeps) {}

  private get db() {
    return this.deps.handle.db;
  }
  private now() {
    return (this.deps.now ?? (() => new Date()))();
  }
  private at() {
    return this.now().toISOString();
  }
  private ago(ms: number) {
    return new Date(this.now().getTime() - ms).toISOString();
  }

  /** One change at a time: two texts a second apart never read each other's half-made request. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private changed() {
    this.onChange?.();
  }

  /* ---------- settings ---------- */

  async settings(): Promise<RequestLineSettings> {
    const saved = (await getSetting(this.db, "text_requests")) ?? {};
    return {
      ...REQUEST_LINE_DEFAULTS,
      ...saved,
      wording: { ...TEXT_REQUEST_WORDING, ...(saved.wording ?? {}) },
    };
  }

  async saveSettings(patch: Partial<RequestLineSettings>): Promise<RequestLineSettings> {
    const current = await this.settings();
    const wording = { ...current.wording };
    for (const key of Object.keys(TEXT_REQUEST_WORDING) as (keyof TextRequestWording)[]) {
      const v = patch.wording?.[key];
      if (v === undefined) continue;
      const clean = v.replace(/\s+/g, " ").trim().slice(0, 240);
      // An emptied wording goes back to Hearth's own, never to a blank text.
      wording[key] = clean || TEXT_REQUEST_WORDING[key];
    }
    let ownerPhone = current.ownerPhone;
    if (patch.ownerPhone !== undefined) {
      ownerPhone = normalizePhone(patch.ownerPhone);
      if (ownerPhone && !isPersonNumber(ownerPhone))
        throw new InvalidRequestError("That doesn't look like a mobile number.");
    }
    const next: RequestLineSettings = {
      ...current,
      ...patch,
      ownerPhone,
      wording,
      serverName:
        patch.serverName !== undefined
          ? patch.serverName.replace(/\s+/g, " ").trim().slice(0, 40)
          : current.serverName,
      mode: patch.mode === "own" || patch.mode === "line" ? patch.mode : current.mode,
    };
    // Approving by text needs a number to trust, and a line that is not the owner's own phone.
    if (!next.ownerPhone || next.mode === "own") next.approveByText = false;
    await setSetting(this.db, "text_requests", next);
    this.wake();
    this.changed();
    return next;
  }

  /** {server} when the owner typed no name. `landed`: the servers a title just arrived on. */
  private async detected(landed: string[] = []): Promise<ServerNameDetected> {
    const [servers, home] = await Promise.all([
      this.deps.servers().catch(() => [] as MediaServerName[]),
      this.deps.homeName?.().catch(() => undefined),
    ]);
    return detectServerName(servers, home, landed);
  }

  /** What {server} becomes: the owner's own name for their media server, else the detected one. */
  private async server(landed: string[] = []): Promise<string> {
    const named = (await this.settings()).serverName;
    return named || (await this.detected(landed)).name;
  }

  /* ---------- people ---------- */

  private async people(): Promise<PersonRow[]> {
    return this.db.select().from(t.textPeople);
  }

  /** The players added in Settings > Players. */
  private async players(): Promise<Player[]> {
    return ((await getSetting(this.db, "players")) as Player[] | undefined) ?? [];
  }

  /** What a person can watch on: the media servers here, then the added players. */
  private async watchChoices(): Promise<{ id: string; name: string }[]> {
    const names = { plex: "Plex", jellyfin: "Jellyfin", emby: "Emby" } as const;
    const apps = [...new Set((await this.deps.servers().catch(() => [])).map((s) => s.app))];
    return [
      ...apps.map((a) => ({ id: a, name: names[a] })),
      ...(await this.players()).map((p) => ({ id: `player:${p.id}`, name: p.name })),
    ];
  }

  /** What someone watches on (owner 12-27: "JJ is viewing from Jellyfin"). Empty: every link. */
  async setWatchOn(id: string, watchOn: string): Promise<RequestLineView> {
    if (watchOn && !(await this.watchChoices()).some((c) => c.id === watchOn))
      throw new InvalidRequestError("That isn't one of your media servers or players.");
    const done = await this.db
      .update(t.textPeople)
      .set({ watchOn: watchOn || null })
      .where(eq(t.textPeople.id, id))
      .returning({ id: t.textPeople.id });
    if (!done.length) throw new NotFoundError("That person isn't on the list.");
    this.changed();
    return this.view();
  }

  private async personFor(phone: string): Promise<PersonRow | undefined> {
    return (await this.people()).find((p) => samePhone(p.phone, phone));
  }

  private toPerson(p: PersonRow): TextPerson {
    return {
      id: p.id,
      name: p.name,
      phone: p.phone,
      status: p.status,
      ...(p.vaultPersonId ? { vaultPersonId: p.vaultPersonId } : {}),
      ...(p.watchOn ? { watchOn: p.watchOn } : {}),
      createdAt: p.createdAt,
      ...(p.lastTextAt ? { lastTextAt: p.lastTextAt } : {}),
    };
  }

  addPerson(input: { name: string; phone: string; vaultPersonId?: string }): Promise<TextPerson> {
    return this.serial(async () => {
      const name = input.name.replace(/\s+/g, " ").trim().slice(0, 60);
      if (!name) throw new InvalidRequestError("Give them a name.");
      const phone = normalizePhone(input.phone);
      if (!isPersonNumber(phone))
        throw new InvalidRequestError(
          "That doesn't look like a mobile number. Use the full number, like 555 010 2233.",
        );
      const existing = await this.personFor(phone);
      if (existing?.status === "allowed")
        throw new ConflictError(`${existing.name} already has that number.`);
      const id = existing?.id ?? randomUUID();
      if (existing)
        await this.db
          .update(t.textPeople)
          .set({ name, status: "allowed", vaultPersonId: input.vaultPersonId ?? null })
          .where(eq(t.textPeople.id, existing.id));
      else
        await this.db.insert(t.textPeople).values({
          id,
          name,
          phone,
          status: "allowed",
          vaultPersonId: input.vaultPersonId ?? null,
          createdAt: this.at(),
        });
      this.wake();
      this.changed();
      return this.toPerson(
        (await this.db.select().from(t.textPeople).where(eq(t.textPeople.id, id)).get())!,
      );
    });
  }

  /** Takes someone off the list. Their past requests stay in the log under their number. */
  removePerson(id: string): Promise<void> {
    return this.serial(async () => {
      const row = await this.db.select().from(t.textPeople).where(eq(t.textPeople.id, id)).get();
      if (!row) throw new NotFoundError("Nobody by that id.");
      await this.db.delete(t.textPeople).where(eq(t.textPeople.id, id));
      this.wake();
      this.changed();
    });
  }

  /* ---------- reading the list ---------- */

  private async job(id: string | null): Promise<Job | undefined> {
    if (!id) return undefined;
    return this.deps.jobs.get(id).catch(() => undefined);
  }

  private async toView(
    row: RequestRow,
    people: PersonRow[],
    appName?: string,
  ): Promise<TextRequest> {
    const person = people.find((p) => p.id === row.personId);
    const job = row.state === "pending" ? await this.job(row.jobId) : undefined;
    const settings = await this.settings();
    const from =
      person?.name ??
      (settings.ownerPhone && samePhone(settings.ownerPhone, row.phone)
        ? "You"
        : showPhone(row.phone));
    return {
      id: row.id,
      at: row.at,
      from,
      phone: row.phone,
      ...(row.personId ? { personId: row.personId } : {}),
      text: row.text,
      state: row.state as TextRequestState,
      ...(row.title ? { title: row.title } : {}),
      ...(chosen(row.seasons) ? { seasons: chosen(row.seasons)! } : {}),
      ...(row.serviceId ? { serviceId: row.serviceId } : {}),
      ...(appName ? { serviceName: appName } : {}),
      ...(row.jobId ? { jobId: row.jobId } : {}),
      ...(job?.approval ? { approval: job.approval } : {}),
      ...(row.have ? { have: row.have } : {}),
      ...(row.state === "have" ? { told: row.told } : {}),
      ...(row.question ? { question: row.question } : {}),
      ...(row.via ? { via: row.via } : {}),
      ...(row.groupName ? { group: row.groupName } : {}),
      ...(row.note ? { note: row.note } : {}),
      test: row.test,
      ...(row.decidedVia ? { decidedVia: row.decidedVia } : {}),
      updatedAt: row.updatedAt,
    };
  }

  /** What waits on the owner: a plan to approve, a number to allow, a title they already have. */
  async waiting(): Promise<TextRequest[]> {
    const rows = await this.db
      .select()
      .from(t.textRequests)
      .where(inArray(t.textRequests.state, ["unknown", "pending", "have", "failed"]))
      .orderBy(desc(t.textRequests.at));
    const open = rows.filter((r) => r.state !== "have" || !r.told);
    if (!open.length) return [];
    const people = await this.people();
    const app = await this.deps.requestApp().catch(() => undefined);
    return Promise.all(open.map((r) => this.toView(r, people, app?.name)));
  }

  async view(): Promise<RequestLineView> {
    const settings = await this.settings();
    const people = await this.people();
    const app = await this.deps.requestApp().catch(() => undefined);
    const phone = await this.deps.phone();
    const rows = await this.db
      .select()
      .from(t.textRequests)
      .orderBy(desc(t.textRequests.at))
      .limit(50);
    const log = await this.db
      .select()
      .from(t.textMessages)
      .orderBy(desc(t.textMessages.id))
      .limit(60);
    const pictures = new Set(
      log.length
        ? (
            await this.db
              .select({ id: t.textMessagePictures.messageId })
              .from(t.textMessagePictures)
              .where(
                inArray(
                  t.textMessagePictures.messageId,
                  log.map((m) => m.id),
                ),
              )
          ).map((p) => p.id)
        : [],
    );
    const vault = (await this.deps.vaultPeople?.().catch(() => [])) ?? [];
    const discord = (await getSetting(this.db, "text_requests_discord")) ?? {};
    const claimFresh =
      discord.claim && Date.parse(discord.claim.at) > this.now().getTime() - 15 * 60_000;
    return {
      settings,
      ...(phone
        ? {
            phone: {
              id: phone.id,
              name: phone.name,
              connectedAt: phone.createdAt,
              ...(phone.lastUsedAt ? { lastSeenAt: phone.lastUsedAt } : {}),
              online: Boolean(
                phone.lastUsedAt &&
                Date.parse(phone.lastUsedAt) > this.now().getTime() - 2 * 60_000,
              ),
              ...(this.phonePaths ? { paths: this.phonePaths } : {}),
              ...(this.phoneSaw ? { saw: this.phoneSaw } : {}),
            },
          }
        : {}),
      ...(app ? { requestApp: app } : {}),
      serverName: await this.server(),
      serverDetected: await this.detected(),
      people: people
        .filter((p) => p.status === "allowed")
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((p) => this.toPerson(p)),
      watchChoices: await this.watchChoices(),
      suggestions: vault
        .filter((v) => !people.some((p) => p.vaultPersonId === v.id))
        .map((v) => ({ vaultPersonId: v.id, name: v.name })),
      requests: await Promise.all(rows.map((r) => this.toView(r, people, app?.name))),
      log: log.map((m): TextLogEntry => {
        const who = people.find((p) => samePhone(p.phone, m.phone));
        return {
          id: m.id,
          at: m.at,
          direction: m.direction,
          phone: m.phone,
          ...(who ? { name: who.name } : {}),
          body: m.body,
          status: m.status,
          ...(m.error ? { error: m.error } : {}),
          ...(m.requestId ? { requestId: m.requestId } : {}),
          ...(pictures.has(m.id) ? { picture: true } : {}),
        };
      }),
      ai: (await this.deps.aiReady?.().catch(() => false)) ?? false,
      discord: {
        available: (await this.deps.botReady?.().catch(() => false)) ?? false,
        ...(discord.approver ? { approver: discord.approver } : {}),
        ...(discord.claim && claimFresh ? { claim: discord.claim } : {}),
      },
    };
  }

  /* ---------- the phone ---------- */

  /**
   * What the phone needs to decide, on the phone, which texts leave it: nothing while the line is
   * off; on a dedicated line everything from a person's number; on the owner's own phone only
   * texts with a request word, so private conversations stay on the phone.
   */
  async phoneConfig() {
    const s = await this.settings();
    const people = await this.people();
    // Who Ember asked a question lately: their next text is the answer ("2", "the 2021 one"),
    // which has no request word in it, so on the owner's own phone it would never leave.
    const asked = await this.db
      .select({ phone: t.textRequests.phone })
      .from(t.textRequests)
      .where(
        and(
          eq(t.textRequests.state, "asking"),
          eq(t.textRequests.test, false),
          gte(t.textRequests.updatedAt, this.ago(ANSWER_WINDOW_MS)),
        ),
      );
    return {
      enabled: s.enabled,
      mode: s.mode,
      allowed: [
        ...people.filter((p) => p.status === "allowed").map((p) => p.phone),
        ...(s.ownerPhone && s.mode === "line" ? [s.ownerPhone] : []),
      ],
      blocked: people.filter((p) => p.status === "blocked").map((p) => p.phone),
      hints: [...REQUEST_HINT_WORDS],
      answering: [...new Set(asked.map((r) => r.phone))],
      // By name too: the messaging app's notification shows a contact's name, not a number,
      // and the phone puts the number to it. The names never leave the owner's own phone.
      people: people
        .filter((p) => p.status === "allowed")
        .map((p) => ({ name: p.name, phone: p.phone })),
    };
  }

  /**
   * Requests waiting for the owner, for the notifications on their own phone (owner 12-27: "a
   * notification to accept or decline"). Never on a phone just for requests, which is not theirs.
   */
  async phoneApprovals(): Promise<{ id: string; words: string }[] | undefined> {
    if ((await this.settings()).mode !== "own") return undefined;
    const view = await this.view();
    return view.requests
      .filter((r) => r.state === "pending" && !r.test && r.title)
      .slice(0, 10)
      .map((r) => ({
        id: r.id,
        words: `${r.from} asked for ${r.title!.title}${r.title!.year ? ` (${r.title!.year})` : ""}`,
      }));
  }

  private wake() {
    for (const w of [...this.waiters]) w();
  }

  /**
   * Texts waiting to be sent, for the phone. Waits up to `waitMs` for one to appear, so an
   * approval's text leaves within a moment without the phone asking every second.
   */
  async outbox(waitMs = 0): Promise<{
    config: Awaited<ReturnType<TextRequests["phoneConfig"]>>;
    /** `picture`: fetch it from /api/text-relay/outbox/<id>/picture and send a picture message. */
    /** `thread`: the conversation the request came from; the reply goes back into it. */
    messages: { id: number; to: string; body: string; picture?: boolean; thread?: string }[];
    /** On the owner's own phone: requests waiting for them, for Approve and Decline there. */
    approvals?: { id: string; words: string }[];
  }> {
    const due = async () => {
      await this.expireQueue();
      const rows = await this.db
        .select()
        .from(t.textMessages)
        .where(and(eq(t.textMessages.direction, "out"), eq(t.textMessages.status, "queued")))
        .orderBy(t.textMessages.id)
        .limit(10);
      const now = this.now().getTime();
      const out: {
        id: number;
        to: string;
        body: string;
        picture?: boolean;
        thread?: string;
      }[] = [];
      // Each reply goes back to the conversation its request came from (a chat, a group).
      const asked = rows.map((r) => r.requestId).filter((id): id is string => Boolean(id));
      const threads = new Map(
        asked.length
          ? (
              await this.db
                .select({ id: t.textRequests.id, thread: t.textRequests.thread })
                .from(t.textRequests)
                .where(inArray(t.textRequests.id, asked))
            ).map((r) => [r.id, r.thread] as const)
          : [],
      );
      const withPicture = new Set(
        rows.length
          ? (
              await this.db
                .select({ id: t.textMessagePictures.messageId })
                .from(t.textMessagePictures)
                .where(
                  inArray(
                    t.textMessagePictures.messageId,
                    rows.map((r) => r.id),
                  ),
                )
            ).map((p) => p.id)
          : [],
      );
      for (const r of rows) {
        const h = this.handed.get(r.id);
        // Handed over a moment ago: wait for the phone to say what happened before repeating it.
        if (h && now - h.at < 90_000) continue;
        if (h && h.times >= 3) {
          await this.db
            .update(t.textMessages)
            .set({ status: "failed", error: "The phone took it three times and never confirmed." })
            .where(eq(t.textMessages.id, r.id));
          this.handed.delete(r.id);
          continue;
        }
        this.handed.set(r.id, { times: (h?.times ?? 0) + 1, at: now });
        out.push({
          id: r.id,
          to: r.phone,
          body: r.body,
          ...(withPicture.has(r.id) ? { picture: true } : {}),
          ...(r.requestId && threads.get(r.requestId) ? { thread: threads.get(r.requestId)! } : {}),
        });
      }
      return out;
    };
    let messages = await due();
    if (!messages.length && waitMs > 0) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        this.waiters.add(done);
      });
      messages = await due();
    }
    const approvals = await this.phoneApprovals();
    return { config: await this.phoneConfig(), messages, ...(approvals ? { approvals } : {}) };
  }

  /** The phone says what happened to a text it was handed. */
  async sent(
    id: number,
    ok: boolean,
    error?: string,
    pictureSent?: boolean,
    /** How it went: the messaging app's own Reply ("chat"), a picture message, or a text. */
    via?: "chat" | "mms" | "sms",
  ): Promise<void> {
    const row = await this.db
      .select()
      .from(t.textMessages)
      .where(and(eq(t.textMessages.id, id), eq(t.textMessages.direction, "out")))
      .get();
    if (!row || row.status !== "queued") return;
    this.handed.delete(id);
    await this.db
      .update(t.textMessages)
      .set(
        ok
          ? {
              status: "sent",
              sentAt: this.at(),
              ...(via ? { via } : {}),
              // Sent, with something worth knowing: the picture did not go, so the words went alone.
              error:
                pictureSent === false
                  ? "The phone could not send the picture, so the text went on its own."
                  : null,
            }
          : {
              status: "failed",
              error: (error ?? "The phone could not send it.").replace(/\s+/g, " ").slice(0, 200),
            },
      )
      .where(eq(t.textMessages.id, id));
    this.changed();
  }

  private async expireQueue() {
    await this.db
      .update(t.textMessages)
      .set({ status: "failed", error: "The phone was not reachable in time, so it was not sent." })
      .where(
        and(
          eq(t.textMessages.direction, "out"),
          eq(t.textMessages.status, "queued"),
          lt(t.textMessages.at, this.ago(QUEUE_HOURS * 3_600_000)),
        ),
      );
  }

  /**
   * Queues one text for the phone and logs it. A test's texts are logged and never queued. A
   * number that already got its share this hour gets no more: two machines answering each other
   * stop here.
   */
  private async send(
    phone: string,
    body: string,
    opts: {
      requestId?: string;
      test: boolean;
      /** The arrival text carries links: it may run longer than an ordinary reply. */
      long?: boolean;
      /** A small JPEG to send with it as a picture message, when the phone can. */
      picture?: Buffer;
    },
  ) {
    // One line, except the arrival text, which keeps its links on lines of their own with one
    // blank line between them (never more, never at either end).
    const text = (
      opts.long
        ? body
            .split("\n")
            .map((l) => l.replace(/\s+/g, " ").trim())
            .join("\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
        : body.replace(/\s+/g, " ").trim()
    ).slice(0, opts.long ? 700 : 320);
    if (!text) return;
    let status: "queued" | "test" | "failed" = opts.test ? "test" : "queued";
    let error: string | undefined;
    if (!opts.test) {
      const recent = await this.db
        .select({ at: t.textMessages.at })
        .from(t.textMessages)
        .where(
          and(
            eq(t.textMessages.direction, "out"),
            eq(t.textMessages.phone, phone),
            gte(t.textMessages.at, this.ago(86_400_000)),
            inArray(t.textMessages.status, ["queued", "sent"]),
          ),
        );
      const hour = this.ago(3_600_000);
      if (
        recent.filter((r) => r.at >= hour).length >= OUT_PER_HOUR ||
        recent.length >= OUT_PER_DAY
      ) {
        status = "failed";
        error = "Too many texts to this number for now, so this one was not sent.";
      }
    }
    const [made] = await this.db
      .insert(t.textMessages)
      .values({
        at: this.at(),
        direction: "out",
        phone,
        body: text,
        status,
        error: error ?? null,
        requestId: opts.requestId ?? null,
      })
      .returning({ id: t.textMessages.id });
    if (made && opts.picture && status !== "failed")
      await this.db.insert(t.textMessagePictures).values({
        messageId: made.id,
        type: "image/jpeg",
        data: opts.picture.toString("base64"),
      });
    if (status === "queued") this.wake();
  }

  /**
   * A text's picture. For the phone (`queued` only: it fetches it just before sending) and for
   * the owner's own log.
   */
  async picture(
    id: number,
    forPhone = false,
  ): Promise<{ type: string; bytes: Buffer } | undefined> {
    if (forPhone) {
      const row = await this.db
        .select({ status: t.textMessages.status })
        .from(t.textMessages)
        .where(eq(t.textMessages.id, id))
        .get();
      if (row?.status !== "queued") return undefined;
    }
    const p = await this.db
      .select()
      .from(t.textMessagePictures)
      .where(eq(t.textMessagePictures.messageId, id))
      .get();
    return p ? { type: p.type, bytes: Buffer.from(p.data, "base64") } : undefined;
  }

  private async noteIncoming(
    phone: string,
    status: "read" | "ignored" | "limited",
    opts: { body?: string; requestId?: string; ref?: string } = {},
  ) {
    await this.db.insert(t.textMessages).values({
      at: this.at(),
      direction: "in",
      phone,
      // Only a request's words are kept. Anything else is counted, not stored.
      body: status === "read" ? (opts.body ?? "") : "",
      status,
      requestId: opts.requestId ?? null,
      relayRef: opts.ref ?? null,
    });
  }

  /* ---------- a text arrives ---------- */

  /** A text from the phone. */
  /**
   * A message from the phone. `via`: how the phone saw it (a plain text, or the messaging app's
   * notification). `thread`: the conversation it came from, as the phone names it, handed back
   * with every reply. `group`: the group chat it was said in.
   */
  incoming(msg: {
    from: string;
    body: string;
    ref?: string;
    via?: "sms" | "chat";
    thread?: string;
    group?: string;
  }): Promise<IncomingResult> {
    return this.serial(async () => {
      const result = await this.read({ ...msg, test: false });
      // How it was seen is kept with its line in the log (which the phone's own id finds).
      if (msg.ref && msg.via && result.outcome !== "duplicate")
        await this.db
          .update(t.textMessages)
          .set({ via: msg.via })
          .where(eq(t.textMessages.relayRef, msg.ref.slice(0, 80)));
      return result;
    });
  }

  /** How the phone reads messages, as it said when it last asked for texts to send. */
  private phonePaths?: ("chat" | "sms")[];

  notePaths(paths: string[]) {
    const clean = (["chat", "sms"] as const).filter((p) => paths.includes(p));
    if (clean.join() === this.phonePaths?.join()) return;
    this.phonePaths = clean;
    this.changed();
  }

  /**
   * What the phone saw lately and why each message was or was not passed on, as it said when it
   * last asked for texts to send. Kept in memory only: names, never what anyone said.
   */
  private phoneSaw?: PhoneSaw;

  noteSaw(raw: string) {
    const saw = readPhoneSaw(raw);
    if (!saw) return;
    if (JSON.stringify(saw) === JSON.stringify(this.phoneSaw)) return;
    this.phoneSaw = saw;
    this.changed();
  }

  /**
   * A test text from Settings: read exactly like a real one, but no text is ever sent for it (its
   * replies are only shown in the log). Approving it still makes the real request.
   */
  simulate(msg: { from: string; body: string }): Promise<IncomingResult> {
    return this.serial(() => this.read({ ...msg, test: true }));
  }

  private async read(msg: {
    from: string;
    body: string;
    ref?: string;
    via?: "sms" | "chat";
    thread?: string;
    group?: string;
    test: boolean;
  }): Promise<IncomingResult> {
    // Where it came from on the phone: kept with the request, so the replies go back there.
    const where = {
      ...(msg.via ? { via: msg.via } : {}),
      ...(msg.thread ? { thread: msg.thread.slice(0, 300) } : {}),
      ...(msg.group ? { groupName: msg.group.replace(/\s+/g, " ").trim().slice(0, 80) } : {}),
    };
    const settings = await this.settings();
    if (!settings.enabled && !msg.test) return { outcome: "off" };
    if (!isPersonNumber(msg.from)) return { outcome: "not-a-person" };
    const phone = normalizePhone(msg.from);
    const body = msg.body.split("\0").join("").trim().slice(0, MAX_BODY);
    if (!body) return { outcome: "ignored" };
    const ref = msg.ref?.slice(0, 80);
    if (ref) {
      const seen = await this.db
        .select({ id: t.textMessages.id })
        .from(t.textMessages)
        .where(eq(t.textMessages.relayRef, ref))
        .get();
      if (seen) return { outcome: "duplicate" };
    }
    // The phone sees a message two ways (its messaging app's notification, and as a plain text)
    // and passes it on once. If both got through anyway, the one seen the other way within two
    // minutes is the same message. (The same words sent twice the same way are two messages.)
    if (!msg.test && msg.via) {
      const twin = (
        await this.db
          .select({
            phone: t.textMessages.phone,
            body: t.textMessages.body,
            via: t.textMessages.via,
          })
          .from(t.textMessages)
          .where(and(eq(t.textMessages.direction, "in"), gte(t.textMessages.at, this.ago(120_000))))
      ).some(
        (m) => (m.via ?? "sms") !== msg.via && samePhone(m.phone, phone) && sameWords(m.body, body),
      );
      if (twin) return { outcome: "duplicate" };
    }
    if (!msg.test && (await this.overLimit(phone))) return { outcome: "limited" };

    const isOwner = Boolean(settings.ownerPhone) && samePhone(phone, settings.ownerPhone);
    // The owner answering "Reply YES to approve": only on a line that is not their own phone.
    if (isOwner && settings.approveByText && settings.mode === "line") {
      const decision = parseDecision(body);
      if (decision) {
        await this.noteIncoming(phone, "read", { body, ...(ref ? { ref } : {}) });
        await this.ownerReply(decision, phone, msg.test);
        this.changed();
        return { outcome: "decided" };
      }
    }

    const person = await this.personFor(phone);
    if (person?.status === "blocked") {
      await this.noteIncoming(phone, "ignored", ref ? { ref } : {});
      return { outcome: "blocked" };
    }
    if (!person && !isOwner) return this.stranger(phone, body, settings, msg.test, ref, where);

    if (person)
      await this.db
        .update(t.textPeople)
        .set({ lastTextAt: this.at() })
        .where(eq(t.textPeople.id, person.id));

    // A reaction to an earlier text ("Loved “Got it: Dune”", as an iPhone sends it): never a
    // request and never the answer to a question.
    if (isReaction(body)) {
      await this.noteIncoming(phone, "ignored", ref ? { ref } : {});
      this.changed();
      return { outcome: "ignored" };
    }

    // The answer to Ember's question, when one is open for this number.
    // (A carrier may hand the same number over with or without its country code.)
    const open = (
      await this.db
        .select()
        .from(t.textRequests)
        .where(eq(t.textRequests.state, "asking"))
        .orderBy(desc(t.textRequests.at))
    ).find((r) => samePhone(r.phone, phone) && r.test === msg.test);
    // A whole new ask while a question is open ("Can you get the Harry Potter series?") is a new
    // request, never the answer (owner 12-28: JJ's Harry Potter text was sent on as last night's
    // Cliff Booth). A question asked a moment ago stays open for its answer, and the new one's
    // questions wait their turn; one nobody answered for a while is let go.
    // "Any update?" and "never mind Dune" are about what they already asked, whether or not a
    // question is open: never read as its answer.
    const checking = parseStatus(body);
    if (checking !== undefined) {
      await this.noteIncoming(phone, "read", { body, ...(ref ? { ref } : {}) });
      await this.status(phone, msg.test, checking, open);
      this.changed();
      return { outcome: "status" };
    }
    const takeBack = parseCancel(body);
    if (takeBack !== undefined) {
      const done = await this.takeBack(phone, msg.test, takeBack, open, body, ref);
      if (done) {
        await this.nextQuestion(phone, msg.test);
        this.changed();
        return done;
      }
    }
    const newAsk =
      open && parseAsk(body) && typeof parseAnswer(body, open.candidates ?? []) !== "number";
    if (open && newAsk && open.updatedAt < this.ago(FRESH_QUESTION_MS)) {
      await this.set(open.id, {
        state: "dismissed",
        note: "They asked for something else instead.",
      });
    } else if (open && !newAsk) {
      // They answered somewhere else (another chat): the replies follow them there.
      if (Object.keys(where).length) await this.set(open.id, where);
      await this.noteIncoming(phone, "read", { body, requestId: open.id, ...(ref ? { ref } : {}) });
      const r = await this.answer(open, body, settings);
      await this.nextQuestion(phone, msg.test);
      this.changed();
      return r;
    }

    // "thanks!", "lol", a thumbs up: nothing to do, and no AI is asked about it.
    if (isSmallTalk(body)) {
      await this.noteIncoming(phone, "ignored", ref ? { ref } : {});
      this.changed();
      return { outcome: "ignored" };
    }
    // "Season 2 too": more of the show they just asked for.
    const more = parseMoreSeasons(body);
    if (more !== undefined) {
      const done = await this.moreSeasons(phone, msg.test, more, body, person?.id, where, ref);
      if (done) {
        this.changed();
        return done;
      }
    }

    const asks = await this.understand(body, settings);
    if (!asks.length) {
      await this.noteIncoming(phone, "ignored", ref ? { ref } : {});
      this.changed();
      return { outcome: "ignored" };
    }
    // Every title in the text is its own request (owner 12-28: "can you get x and y maybe even
    // z"), each with its own answer, one after another.
    let first: IncomingResult | undefined;
    // Several titles: the same moment for all of them (they read as one text in Hearth), and one
    // answer for the whole text once each is looked up, instead of a text per title.
    const several = asks.length > 1;
    const at = this.at();
    const ids: string[] = [];
    for (const ask of asks) {
      const id = randomUUID();
      ids.push(id);
      await this.db.insert(t.textRequests).values({
        id,
        at,
        personId: person?.id ?? null,
        phone,
        text: body,
        state: "asking",
        seasons: ask.seasons ?? null,
        test: msg.test,
        ...where,
        updatedAt: this.at(),
      });
      if (!first)
        await this.noteIncoming(phone, "read", { body, requestId: id, ...(ref ? { ref } : {}) });
      const r = await this.resolve(id, ask, settings, several ? ask.query : undefined, several);
      first ??= r;
    }
    if (several) await this.sayAll(ids, asks, settings);
    await this.nextQuestion(phone, msg.test);
    this.changed();
    return first!;
  }

  /**
   * One question at a time for each number: a question for a second title waits until the first
   * is answered (or given up on), so "yes" always answers the question they just read.
   */
  private async askThem(
    id: string,
    values: Partial<RequestRow> & { question: string },
    /** One title of several: its question waits until the answer for the whole text is sent. */
    hold = false,
  ): Promise<IncomingResult> {
    const row = await this.row(id);
    const busy = (
      await this.db
        .select()
        .from(t.textRequests)
        .where(and(eq(t.textRequests.state, "asking"), eq(t.textRequests.test, row.test)))
    ).some((r) => r.id !== id && r.question && samePhone(r.phone, row.phone));
    if (busy || hold) {
      await this.set(id, { ...values, state: "waiting" });
      return { outcome: "asked", requestId: id };
    }
    await this.set(id, { ...values, state: "asking" });
    await this.send(row.phone, values.question, { requestId: id, test: row.test });
    return { outcome: "asked", requestId: id };
  }

  /** The next waiting question for this number, once none is open. */
  private async nextQuestion(phone: string, test: boolean) {
    const rows = (
      await this.db
        .select()
        .from(t.textRequests)
        .where(
          and(inArray(t.textRequests.state, ["asking", "waiting"]), eq(t.textRequests.test, test)),
        )
        .orderBy(t.textRequests.at)
    ).filter((r) => samePhone(r.phone, phone));
    if (rows.some((r) => r.state === "asking" && r.question)) return;
    const next = rows.find((r) => r.state === "waiting" && r.question);
    if (!next) return;
    await this.set(next.id, { state: "asking" });
    await this.send(next.phone, next.question!, { requestId: next.id, test: next.test });
  }

  /** "Dune", "Dune and Arcane", "Dune, Arcane and The Bear". */
  private static listed(names: string[]): string {
    return names.length < 2
      ? (names[0] ?? "")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  }

  /** The title as a text names it: "Dune: Part Two (2024)", "The Bear, season 2". */
  private static named(row: RequestRow, fallback?: string): string {
    // Still being checked with them: the one title Ember asked about.
    const title = row.title ?? (row.candidates?.length === 1 ? row.candidates[0] : undefined);
    if (!title) return fallback ? `"${fallback.slice(0, 60)}"` : "that one";
    const what = textRequestTitle(title, chosen(row.seasons));
    return title.year && !what.includes(String(title.year)) ? `${what} (${title.year})` : what;
  }

  /** Their recent requests, newest first: what "any update?" and "never mind" are about. */
  private async recentFor(phone: string, test: boolean, days: number): Promise<RequestRow[]> {
    return (
      await this.db
        .select()
        .from(t.textRequests)
        .where(
          and(eq(t.textRequests.test, test), gte(t.textRequests.at, this.ago(days * 86_400_000))),
        )
        .orderBy(desc(t.textRequests.at))
    ).filter((r) => samePhone(r.phone, phone));
  }

  /** Whether a request is the one their words name ("dune" for Dune: Part Two). */
  private static isNamed(row: RequestRow, words: string): boolean {
    const want = plainTitle(words);
    if (!want) return false;
    const have = [row.title?.title, ...(row.candidates ?? []).map((c) => c.title)]
      .filter((x): x is string => Boolean(x))
      .map(plainTitle);
    // Their own words only while no title is known: one text can name several titles.
    return have.length
      ? have.some((h) => h.includes(want) || want.includes(h))
      : plainTitle(row.text).includes(want);
  }

  /**
   * One answer for a text that asked for several titles (owner 12-28: "what if one request I
   * already own and the other I don't"): what is already there, what went for an OK, what could
   * not be found, and that questions follow. Then the card for each title already there, then the
   * first question.
   */
  private async sayAll(ids: string[], asks: Ask[], settings: RequestLineSettings) {
    const rows = await Promise.all(ids.map((id) => this.row(id)));
    const first = rows[0];
    if (!first) return;
    const server = await this.server();
    const name = (r: RequestRow) => TextRequests.named(r, asks[ids.indexOf(r.id)]?.query);
    const there = settings.answerHave
      ? rows.filter((r) => r.state === "have" && r.have === "available")
      : [];
    const onWay = rows.filter(
      (r) =>
        (settings.answerHave && r.state === "have" && r.have === "requested") ||
        (r.state === "dismissed" && r.title && !r.note?.startsWith("Nothing to request")),
    );
    const sent = rows.filter((r) => r.state === "pending");
    const lost = rows.filter((r) => r.state === "failed" && !r.title);
    const stuck = rows.filter((r) => r.state === "failed" && r.title);
    const asking = rows.filter((r) => r.state === "waiting" || r.state === "asking");
    const be = (n: number) => (n > 1 ? "are" : "is");
    const lines: string[] = [];
    const L = TextRequests.listed;
    if (there.length) lines.push(`${L(there.map(name))} ${be(there.length)} already on ${server}.`);
    if (onWay.length) lines.push(`${L(onWay.map(name))} ${be(onWay.length)} already on the way.`);
    if (sent.length)
      lines.push(
        `I sent ${L(sent.map(name))} for an OK${settings.tellWhenReady ? `, and I'll text you when ${sent.length > 1 ? "each one lands" : "it lands"}` : ""}.`,
      );
    if (lost.length) lines.push(`I couldn't find ${L(lost.map(name))}.`);
    if (stuck.length)
      lines.push(
        `${L(stuck.map(name))} hit a snag, so I passed ${stuck.length > 1 ? "them" : "it"} on.`,
      );
    if (asking.length)
      lines.push(
        asking.length > 1 ? "A couple of quick questions next." : "One quick question next.",
      );
    if (lines.length)
      await this.send(first.phone, lines.join(" "), {
        requestId: first.id,
        test: first.test,
        long: true,
      });
    await this.announceAll(sent);
    // The picture card for each title already there, as a single ask would get.
    for (const r of there) await this.tellHave(r.id);
    for (const r of onWay) if (r.state === "have") await this.set(r.id, { told: true });
  }

  /**
   * "Any update?", "is Dune here yet?": where each of their requests is, in one text. An open
   * question stays open and is asked again at the end.
   */
  private async status(phone: string, test: boolean, words: string, open?: RequestRow) {
    const rows = (await this.recentFor(phone, test, 365)).filter(
      (r) => r.state !== "ignored" && !(r.state === "dismissed" && !r.title),
    );
    const named = words ? rows.filter((r) => TextRequests.isNamed(r, words)) : rows;
    const server = await this.server();
    const where = (r: RequestRow): string => {
      switch (r.state) {
        case "asking":
        case "waiting":
          return "waiting on your answer";
        case "pending":
          return "waiting for an OK";
        case "approved":
        case "requested":
          return "approved and on its way";
        case "ready":
          return `here, on ${server}`;
        case "have":
          return r.have === "available" ? `already on ${server}` : "already on its way";
        case "declined":
          return "not this time";
        case "expired":
          return "wasn't approved in time";
        case "failed":
          return "hit a snag, and it's been passed on";
        case "dismissed":
          return r.note?.includes("never mind")
            ? "taken off the list"
            : r.note?.startsWith("Nothing to request")
              ? "nothing to request"
              : "already on its way";
        default:
          return "being looked at";
      }
    };
    let text: string;
    if (!rows.length) text = "You don't have any requests right now. Just text me what you'd like.";
    else if (!named.length)
      text = `I don't have a request for "${words.slice(0, 60)}" from you yet. Text "can you get ${words.slice(0, 60)}" and I'll send it for an OK.`;
    else {
      // Their latest word on each title: a request asked twice shows once.
      const seen = new Set<string>();
      const shown = named
        .filter((r) => {
          const key = r.title ? `${r.title.mediaType}:${r.title.tmdbId}` : r.id;
          return !seen.has(key) && seen.add(key);
        })
        .slice(0, 6);
      text =
        shown.length === 1
          ? `${TextRequests.named(shown[0]!)}: ${where(shown[0]!)}.`
          : [
              "Here's where your requests are:",
              ...shown.map((r) => `${TextRequests.named(r)}: ${where(r)}`),
            ].join("\n");
    }
    if (open?.question) text += `\n\nStill waiting on this one: ${open.question}`;
    await this.send(phone, text, { test, long: true, ...(open ? { requestId: open.id } : {}) });
  }

  /**
   * "Never mind Dune", "cancel that": takes a request back while it still waits (an open
   * question, or the owner's OK). One the owner already approved cannot be taken back by text:
   * the owner is told instead. Nothing matched: not a take-back after all (undefined).
   */
  private async takeBack(
    phone: string,
    test: boolean,
    words: string,
    open: RequestRow | undefined,
    body: string,
    ref?: string,
  ): Promise<IncomingResult | undefined> {
    const recent = await this.recentFor(phone, test, 7);
    const live = ["asking", "waiting", "pending", "approved", "requested"];
    let targets: RequestRow[];
    if (words)
      targets = recent.filter((r) => live.includes(r.state) && TextRequests.isNamed(r, words));
    else if (open) targets = [open];
    else {
      // "Never mind" alone: the newest thing still waiting, from the last day.
      const newest = recent.find(
        (r) => ["asking", "waiting", "pending"].includes(r.state) && r.at >= this.ago(86_400_000),
      );
      targets = newest
        ? recent.filter(
            (r) => r.at === newest.at && ["asking", "waiting", "pending"].includes(r.state),
          )
        : [];
    }
    if (!targets.length) return undefined;
    await this.noteIncoming(phone, "read", {
      body,
      requestId: targets[0]!.id,
      ...(ref ? { ref } : {}),
    });
    const off: RequestRow[] = [];
    const late: RequestRow[] = [];
    for (const r of targets) {
      if (r.state === "approved" || r.state === "requested") {
        late.push(r);
        continue;
      }
      await this.set(r.id, { state: "dismissed", note: "They said never mind." });
      // Its plan is withdrawn so it leaves the owner's list too. Withdrawn, never declined: a
      // text is not the owner's decision (the request is already set aside, so no "sorry" text).
      if (r.state === "pending" && r.jobId)
        await this.deps.jobs
          .withdraw(r.jobId, `${await this.nameOf(r)} said never mind by text.`)
          .catch(() => undefined);
      off.push(r);
    }
    const L = TextRequests.listed;
    const parts: string[] = [];
    if (off.length)
      parts.push(
        off.some((r) => r.title)
          ? `No problem, I took ${L(off.map((r) => TextRequests.named(r)))} off the list.`
          : "No problem.",
      );
    if (late.length) {
      parts.push(
        `${L(late.map((r) => TextRequests.named(r)))} ${late.length > 1 ? "were" : "was"} already approved, so I let them know you don't need ${late.length > 1 ? "them" : "it"} any more.`,
      );
      const who = await this.nameOf(late[0]!);
      await this.deps
        .notify?.({
          message: {
            title: `${who} doesn't need ${L(late.map((r) => TextRequests.named(r)))} any more`,
            lines: [
              `They texted: "${plain(body)}"`,
              "It was already approved, so nothing was undone. Remove it in your request app if you like.",
            ],
            severity: "info",
          },
        })
        .catch(() => undefined);
    }
    await this.send(phone, parts.join(" "), { requestId: targets[0]!.id, test });
    return { outcome: "cancelled", requestId: targets[0]!.id };
  }

  /**
   * "Season 2 too": more of the show they asked for in the last day. Nothing to attach it to:
   * not this after all (undefined), and the text is read the usual way.
   */
  private async moreSeasons(
    phone: string,
    test: boolean,
    seasons: Ask["seasons"],
    body: string,
    personId: string | undefined,
    where: { via?: "sms" | "chat"; thread?: string; groupName?: string },
    ref?: string,
  ): Promise<IncomingResult | undefined> {
    const show = (await this.recentFor(phone, test, 1)).find(
      (r) =>
        r.title?.mediaType === "tv" &&
        ["pending", "approved", "requested", "ready", "have"].includes(r.state),
    );
    const app = show ? await this.deps.requestApp().catch(() => undefined) : undefined;
    if (!show?.title || !app) return undefined;
    const id = randomUUID();
    await this.db.insert(t.textRequests).values({
      id,
      at: this.at(),
      personId: personId ?? null,
      phone,
      text: body,
      state: "asking",
      seasons: seasons ?? null,
      test,
      ...where,
      updatedAt: this.at(),
    });
    await this.noteIncoming(phone, "read", { body, requestId: id, ...(ref ? { ref } : {}) });
    const settings = await this.settings();
    const r = await this.found(id, show.title, seasons, settings, app);
    const row = await this.row(id);
    if (row.state === "pending" && !r.told)
      await this.send(
        phone,
        `Got it: ${TextRequests.named(row)}. I've sent it for an OK${settings.tellWhenReady ? ", and I'll text you when it lands" : ""}.`,
        { requestId: id, test },
      );
    return r;
  }

  /** Too many texts from one number: the rest are dropped, with one line in the log. */
  private async overLimit(phone: string): Promise<boolean> {
    // Every number together first: past this, texts are dropped without even a line each.
    const hour = await this.db
      .select({ id: t.textMessages.id })
      .from(t.textMessages)
      .where(and(eq(t.textMessages.direction, "in"), gte(t.textMessages.at, this.ago(3_600_000))));
    if (hour.length >= IN_PER_HOUR_ALL) return true;
    const day = await this.db
      .select({ at: t.textMessages.at, status: t.textMessages.status })
      .from(t.textMessages)
      .where(
        and(
          eq(t.textMessages.direction, "in"),
          eq(t.textMessages.phone, phone),
          gte(t.textMessages.at, this.ago(86_400_000)),
        ),
      );
    const ten = this.ago(600_000);
    const counted = day.filter((m) => m.status !== "limited");
    if (
      counted.filter((m) => m.at >= ten).length < IN_PER_TEN_MINUTES &&
      counted.length < IN_PER_DAY
    )
      return false;
    // One line per ten minutes says it happened; a flood does not fill the log.
    if (!day.some((m) => m.status === "limited" && m.at >= ten))
      await this.noteIncoming(phone, "limited");
    return true;
  }

  /**
   * Whether a text from someone on the list asks for a title. Plain asks are read by rule; the
   * rest go to Ember's AI when one is connected, and only then.
   */
  /** Every title the text asks for, in order: none when it is not a request. */
  private async understand(body: string, settings: RequestLineSettings): Promise<Ask[]> {
    const ruled = parseAsk(body);
    // Ember reads every request when an AI is connected (owner 12-27: "Ember needs to figure out
    // what movie they are requesting"): the rules only spot it, Ember names the real titles.
    if (ruled?.confidence === "strong" && !this.deps.ask) return this.byRule(body, ruled);
    const hinted = REQUEST_HINT_WORDS.some((w) => new RegExp(`\\b${w}\\b`, "i").test(body));
    // Worth the AI's moment: a likely ask, anything on a line that is only for requests, or a
    // text with a request word in it. Private chatter on the owner's own phone never gets here
    // (the phone keeps it), and is not sent on if it does.
    if (this.deps.ask && (ruled || settings.mode === "line" || hinted)) {
      try {
        const read = readAiAnswers(await this.deps.ask(AI_SYSTEM, aiPrompt(body)));
        // A plain ask the rules are sure of stays a request even if the AI misread it.
        if (read === "no") return ruled?.confidence === "strong" ? this.byRule(body, ruled) : [];
        if (read) {
          if (read.length > 1) return read;
          const one = read[0]!;
          return [{ ...one, ...(one.type ? {} : ruled?.type ? { type: ruled.type } : {}) }];
        }
        // An answer in some other shape says nothing either way: the rules decide.
      } catch {
        // No AI today (not connected, or the daily limit): the rules decide alone.
      }
    }
    if (ruled) return this.byRule(body, ruled);
    // On a line that is only for requests, a short text may simply be the title. It counts only
    // when exactly one real title is called that, so "running late" never becomes a request.
    if (settings.mode !== "line") return [];
    const bare = bareTitle(body);
    const app = bare ? await this.deps.requestApp().catch(() => undefined) : undefined;
    if (!bare || !app) return [];
    const hits = await this.deps.search(app.id, bare.query).catch(() => []);
    return choose(hits, bare).winner ? [bare] : [];
  }

  /**
   * The titles by rule: "x, y and z" are three, unless the whole of it is one real title
   * ("Law and Order"), which the request app is asked about first.
   */
  private async byRule(body: string, whole: Ask): Promise<Ask[]> {
    const parts = parseAsks(body);
    if (parts.length < 2) return [whole];
    const app = await this.deps.requestApp().catch(() => undefined);
    if (app) {
      const hits = await this.deps.search(app.id, whole.query).catch(() => []);
      if (choose(hits, whole).exact) return [whole];
    }
    return parts;
  }

  /**
   * A text from a number nobody allowed. Read by rule only (never an AI), no reply, and shown to
   * the owner once: "Unknown number asked for X. Allow?". Everything else from it is dropped.
   */
  private async stranger(
    phone: string,
    body: string,
    settings: RequestLineSettings,
    test: boolean,
    ref?: string,
    /** Where it came from on the phone (a chat, a group), so a later reply goes back there. */
    where: { via?: "sms" | "chat"; thread?: string; groupName?: string } = {},
  ): Promise<IncomingResult> {
    const ask = parseAsk(body);
    const ok = ask && (ask.confidence === "strong" || settings.mode === "line");
    const waiting = await this.db
      .select()
      .from(t.textRequests)
      .where(eq(t.textRequests.state, "unknown"));
    if (
      !ok ||
      waiting.some((w) => samePhone(w.phone, phone)) ||
      waiting.length >= UNKNOWN_AT_ONCE
    ) {
      await this.noteIncoming(phone, "ignored", ref ? { ref } : {});
      return { outcome: "ignored" };
    }
    const id = randomUUID();
    // One look in the request app, so the owner reads a real title and not a stranger's words.
    const app = await this.deps.requestApp().catch(() => undefined);
    const hits = app ? await this.deps.search(app.id, ask.query).catch(() => []) : [];
    const pick = choose(hits, ask);
    const title = pick.winner ?? pick.options[0];
    await this.db.insert(t.textRequests).values({
      id,
      at: this.at(),
      phone,
      text: body,
      state: "unknown",
      title: title ?? null,
      seasons: ask.seasons ?? null,
      serviceId: app?.id ?? null,
      test,
      ...where,
      updatedAt: this.at(),
    });
    await this.noteIncoming(phone, "read", { body, requestId: id, ...(ref ? { ref } : {}) });
    await this.announce(id);
    this.changed();
    return { outcome: "unknown", requestId: id };
  }

  private async row(id: string): Promise<RequestRow> {
    const row = await this.db.select().from(t.textRequests).where(eq(t.textRequests.id, id)).get();
    if (!row) throw new NotFoundError("That request is not here any more.");
    return row;
  }

  private async set(id: string, values: Partial<RequestRow>) {
    await this.db
      .update(t.textRequests)
      .set({ ...values, updatedAt: this.at() })
      .where(eq(t.textRequests.id, id));
    // A request that did not work is never dropped quietly: it waits on the owner with the
    // reason, and they hear about it like any other.
    if (values.state === "failed") await this.announce(id);
  }

  private async nameOf(row: RequestRow): Promise<string> {
    if (row.personId) {
      const p = await this.db
        .select()
        .from(t.textPeople)
        .where(eq(t.textPeople.id, row.personId))
        .get();
      if (p) return p.name;
    }
    const s = await this.settings();
    if (s.ownerPhone && samePhone(s.ownerPhone, row.phone)) return "You";
    return showPhone(row.phone);
  }

  /**
   * Titles the owner approved that have not arrived yet, with who asked, newest first: for
   * "Titles grabbed" (notify/grabs.ts), which says "Downloading: ... for Mary" when one starts.
   * Never a test's.
   */
  async awaited(): Promise<{ title: TextRequestTitle; who: string }[]> {
    const rows = await this.db
      .select()
      .from(t.textRequests)
      .where(
        and(
          inArray(t.textRequests.state, ["approved", "requested"]),
          eq(t.textRequests.test, false),
          gte(t.textRequests.at, this.ago(READY_DAYS * 86_400_000)),
        ),
      )
      .orderBy(desc(t.textRequests.at));
    const out: { title: TextRequestTitle; who: string }[] = [];
    for (const row of rows)
      if (row.title) out.push({ title: row.title, who: await this.nameOf(row) });
    return out;
  }

  /** Finds the real title for an ask: one clear match goes on, several get one question. */
  private async resolve(
    id: string,
    ask: Ask,
    settings: RequestLineSettings,
    /** One title of several in the text: its own words, so the others never steer the search. */
    words?: string,
    /**
     * One title of several in a text: a clear title goes straight on (the answer for the whole
     * text names each one, so a wrong one is easy to say), questions wait, nothing is texted yet.
     */
    several = false,
  ): Promise<IncomingResult> {
    const row = await this.row(id);
    const app = await this.deps.requestApp().catch(() => undefined);
    if (!app) {
      await this.set(id, {
        state: "failed",
        note: "No request app is connected. Connect Seerr, Overseerr or Jellyseerr first.",
      });
      return { outcome: "failed", requestId: id };
    }
    // Every reading worth a search (owner 12-27: "if it's searching the exact words it's going to
    // fail almost all the time, Seerr is finicky"): Ember's reading (or the rules'), the rules'
    // own and their shorter second reading, then shorter forms. Up to five searches, all kept.
    const said = words ?? row.text;
    const ruled = words ? undefined : (parseAsk(row.text) ?? bareTitle(row.text));
    const readings: { ask: Ask; loose: boolean }[] = [];
    const add = (r: Ask | undefined, loose = false) => {
      if (!r?.query || readings.some((x) => plainTitle(x.ask.query) === plainTitle(r.query)))
        return;
      readings.push({ ask: r, loose });
    };
    const second = (r: Ask | undefined): Ask | undefined =>
      r?.alt
        ? {
            query: r.alt.query,
            type: r.alt.type,
            ...(r.year ? { year: r.year } : {}),
            confidence: r.confidence,
          }
        : undefined;
    add(ask);
    add(second(ask));
    add(ruled);
    add(second(ruled));
    const kind = ask.type ?? ask.alt?.type ?? ruled?.type ?? ruled?.alt?.type;
    for (const q of looserQueries(ask.alt?.query ?? ask.query))
      add(
        {
          query: q,
          ...(kind ? { type: kind } : {}),
          ...(ask.year ? { year: ask.year } : {}),
          confidence: "weak",
        },
        true,
      );
    const searched: { ask: Ask; loose: boolean; hits: TitleHit[] }[] = [];
    for (const r of readings.slice(0, 5)) {
      try {
        searched.push({ ...r, hits: await this.deps.search(app.id, r.ask.query) });
      } catch {
        // That search failed; the others still count.
      }
    }
    if (!searched.length) {
      await this.set(id, {
        state: "failed",
        serviceId: app.id,
        note: `${app.name} did not answer, so the title could not be looked up.`,
      });
      return { outcome: "failed", requestId: id };
    }
    // The best reading wins: one title called exactly that, then titles called exactly that, then
    // a shorter search's single find, then the closest. The first reading wins a tie.
    const rank = (c: ReturnType<typeof choose>, isLoose: boolean) =>
      c.winner && c.exact
        ? 4
        : c.exact
          ? 3
          : c.winner
            ? isLoose
              ? 2
              : 3
            : c.options.length
              ? 1
              : 0;
    let pick: ReturnType<typeof choose> = { options: [] };
    let loose = false;
    let best = 0;
    for (const r of searched) {
      const c = choose(r.hits, r.ask);
      const score = rank(c, r.loose);
      if (score > best) {
        pick = c;
        loose = r.loose;
        best = score;
      }
    }
    // Not one clear title: Ember picks from the real titles found (owner 12-27: "it finds the
    // title, it talks about it, says do you mean this title"). Never a title Seerr did not find.
    if (!pick.winner && this.deps.ask) {
      const seen = new Set<string>();
      const titles = searched
        .flatMap((r) => choose(r.hits, r.ask).options)
        .filter(
          (x) => !seen.has(`${x.mediaType}:${x.tmdbId}`) && seen.add(`${x.mediaType}:${x.tmdbId}`),
        )
        .slice(0, 10);
      if (titles.length) {
        try {
          const n = readAiPick(
            await this.deps.ask(AI_PICK_SYSTEM, aiPickPrompt(said, titles)),
            titles.length,
          );
          if (typeof n === "number") {
            pick = { winner: titles[n]!, options: [titles[n]!] };
            loose = false;
          }
        } catch {
          // No AI today: the closest titles are offered instead.
        }
      }
    }
    const mayAsk = settings.askQuestions && !row.question;
    if (pick.winner) {
      // Checked with them first: "Do you mean Harry Potter, the 2026 show? Reply yes or no."
      // A show is checked once its seasons are known: a question about which seasons names the
      // show too, so it is the only question ("Do you mean Tracker season 2? Reply yes or no.").
      if (pick.winner.mediaType === "tv")
        return this.found(id, pick.winner, ask.seasons, settings, app, loose, several, {
          confirm: settings.confirmTitle && mayAsk && !several,
        });
      if (settings.confirmTitle && mayAsk && !several) {
        const options = [pick.winner];
        const question = questionFor(options, ask.seasons);
        return this.askThem(id, { serviceId: app.id, question, candidates: options });
      }
      return this.found(id, pick.winner, ask.seasons, settings, app, loose, several);
    }
    if (!pick.options.length) {
      if (mayAsk) {
        const question = `I couldn't find "${ask.query.slice(0, 60)}". What's it called? Close is fine.`;
        return this.askThem(id, { serviceId: app.id, question, candidates: [] }, several);
      }
      await this.set(id, {
        state: "failed",
        serviceId: app.id,
        note: `Nothing called "${ask.query.slice(0, 60)}" was found in ${app.name}.`,
      });
      if (!several)
        await this.send(row.phone, "Sorry, I couldn't find that one.", {
          requestId: id,
          test: row.test,
        });
      return { outcome: "failed", requestId: id };
    }
    if (mayAsk) {
      const options = pick.options.slice(0, 3);
      const question = questionFor(options, ask.seasons);
      return this.askThem(id, { serviceId: app.id, question, candidates: options }, several);
    }
    // No question allowed (or one was already asked): the closest match, and the owner is told
    // it is a guess. They decide either way.
    return this.found(id, pick.options[0]!, ask.seasons, settings, app, true, several);
  }

  /** What the requester answered to Ember's one question. */
  private async answer(
    row: RequestRow,
    body: string,
    settings: RequestLineSettings,
  ): Promise<IncomingResult> {
    const candidates = row.candidates ?? [];
    // Ember offered seasons: "yes", "all", "2", "2 and 3", "no".
    if (row.offer && candidates.length) {
      const reply = parseSeasonReply(body);
      if (reply === "no") {
        await this.set(row.id, { state: "dismissed", note: "They said never mind.", offer: null });
        await this.send(row.phone, "No problem.", { requestId: row.id, test: row.test });
        return { outcome: "ignored", requestId: row.id };
      }
      const app = reply ? await this.deps.requestApp().catch(() => undefined) : undefined;
      if (reply && app)
        return this.found(
          row.id,
          candidates[0]!,
          reply === "yes" ? row.offer.yes : reply,
          settings,
          app,
        );
    }
    // Asked for the name and told "never mind": that is the end of it.
    if (
      !candidates.length &&
      /^\s*(?:no|nope|nah|never ?mind|nvm|stop|cancel|forget it)\b/i.test(body)
    ) {
      await this.set(row.id, { state: "dismissed", note: "They said never mind." });
      await this.send(row.phone, "No problem.", { requestId: row.id, test: row.test });
      return { outcome: "ignored", requestId: row.id };
    }
    const picked = parseAnswer(body, candidates);
    if (picked === "none") {
      // None of those: what is it called? Hearth keeps listening for the answer (owner 12-27:
      // after "No", the next texts were the real title, and were never read).
      const question = "No problem. What's it called? Close is fine.";
      await this.set(row.id, { state: "asking", question, candidates: [] });
      await this.send(row.phone, question, { requestId: row.id, test: row.test });
      return { outcome: "asked", requestId: row.id };
    }
    const app = await this.deps.requestApp().catch(() => undefined);
    if (typeof picked === "number" && app)
      return this.found(row.id, candidates[picked]!, row.seasons ?? undefined, settings, app);
    // Anything else is read as the title itself. No second question follows.
    const typed = parseAsk(body) ??
      bareTitle(body) ?? { query: body.toLowerCase().slice(0, 60), confidence: "weak" as const };
    const again = {
      ...typed,
      ...(typed.seasons === undefined && row.seasons ? { seasons: row.seasons } : {}),
    };
    // An answer that names nothing real ("the harbor one"): the first title Ember offered goes to
    // the owner as a guess, which they can decline.
    if (candidates.length && app) {
      const hits = await this.deps.search(app.id, again.query).catch(() => []);
      if (!choose(hits, again).winner)
        return this.found(row.id, candidates[0]!, again.seasons, settings, app, true);
    }
    return this.resolve(row.id, again, settings);
  }

  /**
   * A real title is known. Already in the library or already requested: say so, nothing to
   * approve. Otherwise one plan, waiting for the owner like every plan in Hearth.
   */
  private async found(
    id: string,
    title: TextRequestTitle,
    wanted: Ask["seasons"],
    settings: RequestLineSettings,
    app: { id: string; name: string },
    guess = false,
    /** One title of several: the answer for the whole text says it (and sends the card). */
    several = false,
    /** Check the title with them first when no question about its seasons does. */
    opts: { confirm?: boolean } = {},
  ): Promise<IncomingResult> {
    const row = await this.row(id);
    let details: TitleDetails;
    try {
      details = await this.deps.details(app.id, title.mediaType, title.tmdbId);
    } catch {
      await this.set(id, {
        state: "failed",
        title,
        serviceId: app.id,
        note: `${app.name} did not answer, so ${title.title} could not be checked.`,
      });
      return { outcome: "failed", requestId: id };
    }
    // The title is the request app's own, read from the title itself: never the words that were
    // texted, and never the way a search happened to list it.
    const full: TextRequestTitle = {
      ...title,
      title: tidyTitle(details.title || title.title),
      ...(title.year === undefined && details.year ? { year: details.year } : {}),
      ...(title.poster === undefined && details.poster ? { poster: details.poster } : {}),
    };
    let seasons: number[] | "all" | undefined;
    let note: string | undefined = guess
      ? "The text was unclear, so this is Ember's best guess."
      : undefined;
    let already: number[] = [];
    let listed: SeasonOut[] = [];
    const mayAsk = settings.askQuestions && !row.question;
    if (full.mediaType === "tv") {
      listed = seasonsOut(details, this.at().slice(0, 10));
      const plan = await this.seasonPlan({
        id,
        row,
        title,
        full,
        details,
        listed,
        wanted,
        app,
        mayAsk,
        several,
      });
      if ("done" in plan) return plan.done;
      seasons = plan.seasons;
      already = plan.already ?? [];
      if (plan.note) note = [note, plan.note].filter(Boolean).join(" ");
    }
    // Checked with them first: "Did you mean Tracker, the 2024 show, season 2? Reply yes or no."
    if (opts.confirm && mayAsk && !several) {
      const question = questionFor([title], wanted);
      return this.askThem(id, { serviceId: app.id, question, candidates: [title] });
    }
    const notOut = notOutWords(listed, seasons, full.title);
    if (notOut) note = [note, notOut.owner].filter(Boolean).join(" ");
    const base = {
      title: full,
      seasons: seasons ?? null,
      serviceId: app.id,
      note: note ?? null,
      offer: null,
    };
    if (details.status === "blocklisted") {
      await this.set(id, {
        ...base,
        state: "failed",
        note: `${full.title} is blocklisted in ${app.name}, so it was not requested.`,
      });
      return { outcome: "failed", requestId: id };
    }

    const have = haveAlready(details, full.mediaType, seasons);
    if (have) {
      await this.set(id, { ...base, state: "have", have, told: false });
      if (several) {
        if (!settings.answerHave) await this.announce(id);
      } else if (settings.answerHave) await this.tellHave(id);
      else await this.announce(id);
      return { outcome: "have", requestId: id };
    }

    // Someone already asked for the same thing and it still waits: one approval is enough.
    const same = (
      await this.db
        .select()
        .from(t.textRequests)
        .where(inArray(t.textRequests.state, ["pending", "approved"]))
    ).find(
      (r) =>
        r.id !== id &&
        r.title?.tmdbId === full.tmdbId &&
        r.title.mediaType === full.mediaType &&
        r.test === row.test &&
        // Other seasons of the same show are their own request ("season 2 too").
        (!Array.isArray(r.seasons) ||
          !Array.isArray(seasons) ||
          r.seasons.some((n) => seasons.includes(n))),
    );
    if (same) {
      await this.set(id, {
        ...base,
        state: "dismissed",
        note: `${await this.nameOf(same)} already asked for this, and it is waiting for you.`,
      });
      return { outcome: "have", requestId: id };
    }

    const name = await this.nameOf(row);
    const what = textRequestTitle(full, seasons);
    let job: Job;
    try {
      job = await this.deps.jobs.create({
        // Never the text itself: only the name the owner gave and the title the request app has.
        title: `${name} ${name === "You" ? "want" : "wants"} ${what}`.slice(0, 200),
        reason: `A text request through the Request line${row.test ? " (a test text)" : ""}.`,
        impact: `${app.name} is asked for ${what}.${notOut ? ` ${notOut.owner}` : ""} Approving sends the request; declining sends nothing.`,
        steps: [
          {
            kind: "app-seerr-request",
            serviceId: app.id,
            params: {
              mediaType: full.mediaType,
              tmdbId: full.tmdbId,
              ...(Array.isArray(seasons) ? { seasons: seasons.join(",") } : {}),
            },
          },
        ],
        // The owner's own plan: it always waits for their approval, whatever autonomy is set to.
        requestedBy: "you",
      });
    } catch (error) {
      await this.set(id, {
        ...base,
        state: "failed",
        note: (error instanceof Error ? error.message : "The request could not be planned.").slice(
          0,
          300,
        ),
      });
      return { outcome: "failed", requestId: id };
    }
    if (job.status !== "awaiting-approval") {
      // Refused (the request app is paused, say), or, which the owner's own plans never do,
      // started without waiting: either way this request does not follow it.
      await this.set(id, {
        ...base,
        state: "failed",
        jobId: job.id,
        note:
          job.status === "refused"
            ? (job.summary ?? "The plan was not allowed.")
            : "The plan did not wait for approval, so it was not followed.",
      });
      return { outcome: "failed", requestId: id };
    }
    await this.set(id, { ...base, state: "pending", jobId: job.id });
    // One of several: the owner hears about the whole text at once (sayAll).
    if (!several) await this.announce(id);
    // They checked the title with Ember, so they hear it went on (owner 12-27: "it responds with
    // either we have it or the request has been sent").
    // A season not out yet: they hear when it comes out (owner 12-29).
    if (row.question)
      await this.send(
        row.phone,
        `Got it: ${title.title}${title.year ? ` (${title.year})` : ""}.${already.length && Array.isArray(seasons) ? ` You've already got ${seasonWords(already)}, so I asked for ${seasonWords(seasons)}.` : ""}${notOut ? ` ${notOut.asked}` : ""} I've sent it for an OK, and I'll text you when it's on its way.`,
        { requestId: id, test: row.test },
      );
    else if (notOut && !several) {
      await this.send(
        row.phone,
        `${notOut.asked} I've sent it for an OK${settings.tellWhenReady ? ", and I'll text you when it lands" : ""}.`,
        { requestId: id, test: row.test },
      );
      return { outcome: "pending", requestId: id, told: true };
    }
    return { outcome: "pending", requestId: id };
  }

  /**
   * Which seasons of a show to ask for (owner 12-29). A season they named is that season; one
   * the show does not have gets why (cancelled, ended, no date yet) and an offer of what the
   * library lacks. "The next season", "the new season", or the show's name when part of it is
   * there: every season that is out and missing is offered, and a season still to come is
   * mentioned (and asked for only when they name it or say all). Either an answer (`done`: a
   * question went out, or there is nothing to request) or the seasons for the plan.
   */
  private async seasonPlan(p: {
    id: string;
    row: RequestRow;
    /** As it was offered or found (the answer to a question names it again). */
    title: TextRequestTitle;
    full: TextRequestTitle;
    details: TitleDetails;
    listed: SeasonOut[];
    wanted: Ask["seasons"];
    app: { id: string; name: string };
    mayAsk: boolean;
    several: boolean;
  }): Promise<
    { done: IncomingResult } | { seasons: number[] | "all"; already?: number[]; note?: string }
  > {
    const { id, row, full, details, listed, wanted, app, mayAsk, several } = p;
    const name = full.title;
    const numbers = listed.map((s) => s.number);
    const inLib = listed.filter((s) => IN_LIBRARY.has(s.status)).map((s) => s.number);
    const onWay = listed.filter((s) => ON_ITS_WAY.has(s.status)).map((s) => s.number);
    const free = listed.filter((s) => !IN_LIBRARY.has(s.status) && !ON_ITS_WAY.has(s.status));
    const missingOut = free.filter((s) => s.out).map((s) => s.number);
    const upcoming = free.filter((s) => !s.out);
    const actor = details.cast
      ?.find((c) => c.name?.trim())
      ?.name.trim()
      .slice(0, 40);
    const server = await this.server();
    const coming = (after = 0) => {
      const next = upcoming.find((s) => s.number > after);
      return next ? `${comingLine(next)} ` : "";
    };
    const be = (n: number[]) => (n.length === 1 ? "is" : "are");
    /** "Plex has season 1." or "Season 1 is already on its way." */
    const haveLine = inLib.length
      ? `${server} has ${seasonWords(inLib)}.`
      : onWay.length
        ? `${seasonWords(onWay, true)} already on its way.`
        : "";
    /** "Want season 2? Reply yes or no." or the offer of several. */
    const want = (lead: string) =>
      missingOut.length === 1
        ? `${lead}Want season ${missingOut[0]}? ${coming(missingOut[0])}Reply yes or no.`
        : `${lead}Want ${seasonWords(missingOut)}? ${coming(Math.max(...missingOut))}Reply yes for ${missingOut.length === 2 ? "both" : "all of them"}, or the season number you want.`;
    const offer = async (question: string, yes: number[] | "all") => ({
      done: await this.askThem(
        id,
        { serviceId: app.id, title: full, question, candidates: [p.title], offer: { yes } },
        several,
      ),
    });
    /** Nothing to request: they hear why, and the owner reads it in the list (no notice). */
    const nothing = async (said: string, why: string) => {
      await this.set(id, {
        title: full,
        seasons: Array.isArray(wanted) ? wanted : null,
        serviceId: app.id,
        state: "dismissed",
        offer: null,
        note: `Nothing to request: ${why}`,
      });
      await this.send(row.phone, said, { requestId: id, test: row.test });
      return { done: { outcome: "have" as const, requestId: id, told: true } };
    };
    /** After an offer they answered, they hear which seasons they already had. */
    const kept = (seasons: number[]) =>
      row.offer && inLib.length
        ? {
            already: inLib,
            note: `${seasonWords(inLib, true)} already there, so this asks for ${seasonWords(seasons)}.`,
          }
        : {};

    if (Array.isArray(wanted)) {
      const real = wanted.filter((n) => numbers.includes(n));
      if (real.length) return { seasons: real, ...kept(real) };
      if (!numbers.length)
        return {
          seasons: "all",
          note: `They asked for season ${wanted.join(", ")}, which ${name} does not list, so this asks for all of it.`,
        };
      // A season the show does not have (owner 12-29): why, and what the library lacks instead.
      const end = noSeasonWords(details.showStatus, name, numbers.length, Math.min(...wanted));
      if (missingOut.length && mayAsk)
        return offer(`${end.said} ${want(haveLine ? `${haveLine} ` : "")}`, missingOut);
      return nothing(end.said, end.why);
    }
    if (wanted === "all") {
      // Part of the show is already there (owner 12-28): only the seasons it lacks are asked
      // for, and they hear which ones they already have.
      const missing = free.map((s) => s.number);
      if (missing.length && missing.length < numbers.length && inLib.length)
        return {
          seasons: missing,
          already: inLib,
          note: `${seasonWords(inLib, true)} already there, so this asks for ${seasonWords(missing)}.`,
        };
      return { seasons: "all" };
    }

    // Inferred: "the next season", "the new season", or just the show.
    if (!numbers.length) return { seasons: "all" };
    if (!inLib.length && !onWay.length) {
      // None of it is there: the whole show when they named only the show.
      if (wanted === undefined) return { seasons: "all" };
      // "The next season" of a show they have none of: the first, or all of it?
      if (wanted === "next" && numbers.length > 1) {
        if (mayAsk)
          return offer(
            `${server} doesn't have any of ${name} yet. Want season 1, or all ${numbers.length} seasons? Reply 1 or all.`,
            [1],
          );
        return { seasons: [1] };
      }
      // "The new season": the newest one out (or the newest listed, when none is out yet).
      const out = listed.filter((s) => s.out).map((s) => s.number);
      const newest = out.length ? Math.max(...out) : Math.max(...numbers);
      if (mayAsk)
        return offer(
          `Do you mean ${name} season ${newest}${actor ? `, with ${actor}` : ""}? ${coming(newest)}Reply yes or no.`,
          [newest],
        );
      return { seasons: [newest] };
    }
    if (!missingOut.length && !upcoming.length) {
      // Nothing more to get. Just the show: the usual "already there" answer.
      if (wanted === undefined) return { seasons: "all" };
      // A season on its way: they hear it is coming.
      if (onWay.length) return { seasons: [Math.min(...onWay)] };
      const end = noSeasonWords(details.showStatus, name, numbers.length, Math.max(...numbers) + 1);
      return nothing(`${end.said} ${server} already has ${seasonWords(inLib)}.`, end.why);
    }
    if (!missingOut.length) {
      // Everything out is there and a season is announced: "Did you mean season 2?"
      const next = upcoming[0]!;
      if (mayAsk) {
        const there = inLib.length ? inLib : onWay;
        const lead = `${capital(seasonWords(there))} of ${name} ${be(there)} already ${inLib.length ? `in ${server}` : "on its way"}.`;
        return offer(`${lead} Did you mean season ${next.number}? Reply yes or no.`, [next.number]);
      }
      return { seasons: [next.number], ...kept([next.number]) };
    }
    if (mayAsk) {
      if (missingOut.length === 1)
        return offer(
          `Do you mean ${name} season ${missingOut[0]}${actor ? `, with ${actor}` : ""}? ${coming(missingOut[0])}Reply yes or no.`,
          missingOut,
        );
      const out = listed.filter((s) => s.out).length;
      const has = inLib.length
        ? `${server} has ${seasonWords(inLib)}`
        : `${seasonWords(onWay)} ${be(onWay)} already on its way`;
      return offer(
        want(`${name}${actor ? ` (with ${actor})` : ""} has ${out} seasons out, and ${has}. `),
        missingOut,
      );
    }
    return {
      seasons: missingOut,
      ...(inLib.length
        ? {
            already: inLib,
            note: `${seasonWords(inLib, true)} already there, so this asks for ${seasonWords(missingOut)}.`,
          }
        : {}),
    };
  }

  /**
   * The approved text, with when a season not out yet comes out (owner 12-29: "Season 2 of The
   * Stick comes out March 4, 2027, so look for it then"). The owner's own wording is kept: the
   * date goes before "I'll text you when it lands" when that is there, else at the end.
   */
  private async approvedText(row: RequestRow): Promise<string> {
    const text = await this.wordingFor(row, "approved");
    if (row.title?.mediaType !== "tv" || !Array.isArray(row.seasons) || !row.serviceId) return text;
    const details = await this.deps
      .details(row.serviceId, "tv", row.title.tmdbId)
      .catch(() => undefined);
    const later = details
      ? notOutWords(seasonsOut(details, this.at().slice(0, 10)), row.seasons, row.title.title)
      : undefined;
    if (!later) return text;
    const promise = /\s*I'll text you when it lands\.?/i.exec(text);
    return promise
      ? `${text.slice(0, promise.index)} ${later.approved}${text.slice(promise.index)}`
      : `${text} ${later.approved}`;
  }

  private async wordingFor(
    row: RequestRow,
    key: keyof TextRequestWording,
    /** The servers the title landed on, for the arrival text and its picture. */
    landed: string[] = [],
  ): Promise<string> {
    const s = await this.settings();
    // Hearth's own approval wording promises a text when it lands: not said when that is off.
    const template =
      key === "approved" && !s.tellWhenReady && s.wording.approved === TEXT_REQUEST_WORDING.approved
        ? TEXT_REQUEST_APPROVED_QUIET
        : s.wording[key];
    return fillWording(template, {
      title: row.title ? textRequestTitle(row.title, chosen(row.seasons)) : "that",
      name: await this.nameOf(row),
      server: await this.server(landed),
    });
  }

  /**
   * A text about a title that is in the library, as it would go now: the arrival text (`ready`),
   * or the answer that it was there already (`available`). The owner's sentence, the title's own
   * trailer, and where to watch it, each link only when one can be made. With the banner when it
   * can be drawn (the same drawing as the Discord "new in your library" banner).
   */
  private async withLinks(
    row: RequestRow,
    details: TitleDetails,
    settings: RequestLineSettings,
    kind: TextRequestPicture,
  ): Promise<{ text: string; picture?: Buffer }> {
    const words = TEXT_REQUEST_PICTURES[kind];
    const title = row.title!;
    const watch = await (
      this.deps.watch?.(title.mediaType, title.title, title.year) ?? Promise.resolve([])
    ).catch(() => []);
    // The server it landed on names it: the one the watch link opens first.
    const landed = [...watch.filter((w) => w.url), ...watch.filter((w) => !w.url)]
      .map((w) => w.serviceId)
      .filter((id): id is string => Boolean(id));
    // Only real https links, one per app.
    const links = watch.flatMap((w) =>
      w.url?.startsWith("https://") ? [{ app: w.app, url: w.url }] : [],
    );
    const trailer =
      details.trailer && /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(details.trailer)
        ? details.trailer
        : undefined;
    // What this person watches on (owner 12-27: "JJ is viewing from Jellyfin"): only that
    // server's link, or the player's name when a text cannot open it by a link.
    const on = row.personId
      ? ((await this.people()).find((p) => p.id === row.personId)?.watchOn ?? "")
      : "";
    const player = on.startsWith("player:")
      ? (await this.players()).find((p) => `player:${p.id}` === on)
      : undefined;
    // Plezy opens by a link of its own, which a text cannot carry: Hearth's site page opens it
    // on the title, or its store page when it is not installed (owner 12-27).
    const opener =
      player?.kind === "plezy"
        ? [
            {
              app: player.name,
              url: plezyPage(title, details, Array.isArray(row.seasons) ? row.seasons : undefined),
            },
          ]
        : [];
    const theirs = player ? opener : on ? links.filter((l) => l.app.toLowerCase() === on) : links;
    const watchLinks = theirs
      .filter((w, i) => theirs.findIndex((x) => x.app === w.app) === i)
      .slice(0, 2);
    const text = arrivalText(await this.wordingFor(row, kind, landed), {
      ...(trailer ? { trailer } : {}),
      watch: watchLinks,
      ...(player && !opener.length ? { open: player.name } : {}),
    });
    // The picture shows the same links as coloured badges, so the two read as two at a glance.
    const badges: LinkBadge[] = [
      ...(trailer ? [{ kind: "youtube" as const, label: "Trailer" }] : []),
      ...watchLinks.map((w) => watchBadge(w.app)),
      ...(player && !opener.length
        ? [{ kind: "other" as const, label: `Watch in ${player.name}` }]
        : []),
    ];
    if (!settings.readyPicture || !this.deps.banner) return { text };
    const [poster, backdrop] = await Promise.all([
      title.poster ? this.deps.art?.(title.poster, "poster").catch(() => undefined) : undefined,
      details.backdrop
        ? this.deps.art?.(details.backdrop, "backdrop").catch(() => undefined)
        : undefined,
    ]);
    const seasons = Array.isArray(row.seasons) ? row.seasons : undefined;
    const runtime = details.runtime
      ? `${Math.floor(details.runtime / 60) ? `${Math.floor(details.runtime / 60)}h ` : ""}${details.runtime % 60}m`
      : undefined;
    const input: ArrivalBanner = {
      eyebrow: (await this.wordingFor(row, words.top, landed)).slice(0, 60),
      title: title.title,
      ...(title.year ? { year: title.year } : {}),
      meta: [
        title.mediaType === "tv"
          ? seasons?.length
            ? `Season${seasons.length === 1 ? "" : "s"} ${seasons.join(", ")}`
            : "TV show"
          : undefined,
        details.genres?.slice(0, 2).join(", ") || undefined,
        title.mediaType === "movie" ? runtime : undefined,
        details.certification,
      ]
        .filter(Boolean)
        .join(" · "),
      when: (await this.wordingFor(row, words.label, landed)).slice(0, 40),
      ...(poster ? { poster } : {}),
      ...(backdrop ? { backdrop } : {}),
      ...(badges.length ? { badges } : {}),
    };
    // Small enough for any carrier: drawn again at a lower quality until it is.
    for (const quality of [82, 68, 52, 38]) {
      const jpeg = await this.deps.banner(input, quality).catch(() => undefined);
      if (!jpeg) break;
      if (jpeg.length <= PICTURE_BYTES) return { text, picture: jpeg };
    }
    return { text };
  }

  private async tellHave(id: string) {
    const row = await this.row(id);
    if (row.state !== "have" || row.told) return;
    // Already in the library: the same kind of text as an arrival, with the trailer, where to
    // watch it and the picture. If the title cannot be read just now, the sentence goes alone.
    const details =
      row.have === "available" && row.title && row.serviceId
        ? await this.deps
            .details(row.serviceId, row.title.mediaType, row.title.tmdbId)
            .catch(() => undefined)
        : undefined;
    if (details) {
      const { text, picture } = await this.withLinks(
        row,
        details,
        await this.settings(),
        "available",
      );
      await this.send(row.phone, text, {
        requestId: id,
        test: row.test,
        long: true,
        ...(picture ? { picture } : {}),
      });
    } else
      await this.send(
        row.phone,
        await this.wordingFor(row, row.have === "available" ? "available" : "requested"),
        { requestId: id, test: row.test },
      );
    await this.set(id, { told: true });
  }

  /* ---------- telling the owner ---------- */

  /** Tells the owner about a request that waits on them. Held through quiet hours. */
  private async announce(id: string): Promise<void> {
    const row = await this.row(id);
    if (row.announcedAt) return;
    if (!["unknown", "pending", "have", "failed"].includes(row.state)) return;
    if (await this.deps.quiet?.().catch(() => false)) return;
    const settings = await this.settings();
    const name = await this.nameOf(row);
    const what = row.title ? textRequestTitle(row.title, chosen(row.seasons)) : "something";
    const appUrl = await this.deps.appUrl?.().catch(() => undefined);
    const link = appUrl ? `${appUrl.replace(/\/+$/, "")}/#needs-you` : undefined;
    const testNote = row.test ? ["This was a test text from Settings."] : [];
    let message: Message;
    let buttons = false;
    if (row.state === "failed") {
      message = {
        title: `${name} asked for ${what}, and it didn't work`,
        lines: [
          row.note ?? "The request could not be made.",
          "Try again or clear it in Hearth.",
          ...testNote,
        ],
        severity: "warning",
        ...(link ? { link } : {}),
      };
    } else if (row.state === "unknown") {
      message = {
        title: `Unknown number asked for ${what}`,
        lines: [
          `${showPhone(row.phone)} is not on your Request line list. Allow or block it in Hearth.`,
          ...testNote,
        ],
        severity: "info",
        ...(link ? { link } : {}),
      };
    } else if (row.state === "have") {
      message = {
        title: `${name} asked for ${what}`,
        lines: [
          row.have === "available"
            ? "It's already in your library. Tell them from Hearth."
            : "It's already requested. Tell them from Hearth.",
          ...testNote,
        ],
        severity: "info",
        ...(link ? { link } : {}),
      };
    } else {
      buttons = true;
      message = {
        title: `${name} ${name === "You" ? "want" : "wants"} ${what}`,
        lines: [
          ...(row.note ? [row.note] : []),
          "Approve or decline it in Hearth. Nothing is requested until you approve.",
          ...testNote,
        ],
        severity: "info",
        ...(link ? { link } : {}),
      };
    }
    const discord = (await getSetting(this.db, "text_requests_discord")) ?? {};
    const rich: OwnerNotice["rich"] = {
      payload: {
        embeds: [
          {
            title: message.title.slice(0, 250),
            description: [
              row.title
                ? `${row.title.mediaType === "tv" ? "TV show" : "Movie"}${row.title.year ? `, ${row.title.year}` : ""}`
                : "",
              `They texted: "${plain(row.text)}"`,
              ...message.lines,
            ]
              .filter(Boolean)
              .join("\n"),
            ...(row.title?.poster && /^\/[\w-]+\.(jpg|jpeg|png|webp)$/i.test(row.title.poster)
              ? { thumbnail: { url: `https://image.tmdb.org/t/p/w342${row.title.poster}` } }
              : {}),
          },
        ],
        allowed_mentions: { parse: [] },
      },
      // Buttons only once the owner linked their Discord account: until then, anyone in the
      // channel could press them, so there are none.
      ...(buttons && discord.approver
        ? {
            components: [
              {
                type: 1,
                components: [
                  { type: 2, style: 3, label: "Approve", custom_id: `tr:a:${row.id}` },
                  { type: 2, style: 4, label: "Decline", custom_id: `tr:d:${row.id}` },
                ],
              },
            ],
          }
        : {}),
    };
    await this.deps.notify?.({ message, rich }).catch(() => undefined);
    // By text too, when the owner turned that on: only for something they can answer YES to.
    if (
      row.state === "pending" &&
      !row.test &&
      settings.approveByText &&
      settings.mode === "line" &&
      settings.ownerPhone
    )
      await this.send(
        settings.ownerPhone,
        `${message.title}. Reply YES to approve or NO to decline.`,
        { requestId: row.id, test: false },
      );
    await this.set(id, { announcedAt: this.at() });
  }

  /**
   * One notice for several titles from one text: "Mary wants Dune, Arcane and The Bear", with
   * an Approve and a Decline for each on Discord. Held through quiet hours like any notice (each
   * is then sent on its own when they end).
   */
  private async announceAll(rows: RequestRow[]): Promise<void> {
    const fresh = rows.filter((r) => !r.announcedAt && r.state === "pending");
    if (fresh.length < 2) {
      for (const r of fresh) await this.announce(r.id);
      return;
    }
    if (await this.deps.quiet?.().catch(() => false)) return;
    const settings = await this.settings();
    const first = fresh[0]!;
    const name = await this.nameOf(first);
    const titles = fresh.map((r) => TextRequests.named(r));
    const appUrl = await this.deps.appUrl?.().catch(() => undefined);
    const link = appUrl ? `${appUrl.replace(/\/+$/, "")}/#needs-you` : undefined;
    const message: Message = {
      title: `${name} ${name === "You" ? "want" : "wants"} ${TextRequests.listed(titles)}`.slice(
        0,
        250,
      ),
      lines: [
        ...fresh.filter((r) => r.note).map((r) => `${TextRequests.named(r)}: ${r.note}`),
        "Approve or decline each in Hearth, or all at once. Nothing is requested until you approve.",
        ...(first.test ? ["This was a test text from Settings."] : []),
      ],
      severity: "info",
      ...(link ? { link } : {}),
    };
    const discord = (await getSetting(this.db, "text_requests_discord")) ?? {};
    const rich: OwnerNotice["rich"] = {
      payload: {
        embeds: [
          {
            title: message.title,
            description: [`They texted: "${plain(first.text)}"`, ...message.lines].join("\n"),
          },
        ],
        allowed_mentions: { parse: [] },
      },
      // Buttons only once the owner linked their Discord account (see announce).
      ...(discord.approver
        ? {
            components: fresh.slice(0, 5).map((r) => ({
              type: 1,
              components: [
                {
                  type: 2,
                  style: 3,
                  label: `Approve ${r.title?.title ?? "it"}`.slice(0, 80),
                  custom_id: `tr:a:${r.id}`,
                },
                { type: 2, style: 4, label: "Decline", custom_id: `tr:d:${r.id}` },
              ],
            })),
          }
        : {}),
    };
    await this.deps.notify?.({ message, rich }).catch(() => undefined);
    if (!first.test && settings.approveByText && settings.mode === "line" && settings.ownerPhone)
      await this.send(
        settings.ownerPhone,
        `${message.title}. Reply YES or NO, and I'll go through them one at a time.`,
        { requestId: first.id, test: false },
      );
    for (const r of fresh) await this.set(r.id, { announcedAt: this.at() });
  }

  /* ---------- the owner decides ---------- */

  /**
   * Approve or decline. From Hearth the page sends back the fingerprint of the plan it showed;
   * from a Discord button or a text the plan is the one that message named (it never changes
   * after it is made), so its current fingerprint is used.
   */
  decide(
    id: string,
    decision: "approve" | "decline",
    via: "hearth" | "discord" | "text",
    fingerprint?: string,
  ): Promise<TextRequest> {
    return this.serial(() => this.decideNow(id, decision, via, fingerprint));
  }

  private async decideNow(
    id: string,
    decision: "approve" | "decline",
    via: "hearth" | "discord" | "text",
    fingerprint?: string,
  ): Promise<TextRequest> {
    const row = await this.row(id);
    if (row.state !== "pending" || !row.jobId)
      throw new ConflictError(
        row.state === "approved" || row.state === "requested" || row.state === "ready"
          ? "This was already approved."
          : row.state === "declined"
            ? "This was already declined."
            : "This request is not waiting for approval any more.",
      );
    const job = await this.deps.jobs.get(row.jobId);
    if (job.status !== "awaiting-approval") {
      await this.follow(row);
      throw new ConflictError("This was already decided, so nothing more was done.");
    }
    if (via === "hearth" && decision === "approve" && !fingerprint)
      throw new InvalidRequestError("Approving needs the fingerprint of the plan you saw.");
    await this.set(id, { decidedVia: via });
    try {
      await this.deps.jobs.decide(
        row.jobId,
        decision,
        decision === "approve" ? (fingerprint ?? job.approval?.fingerprint) : undefined,
      );
    } catch (error) {
      await this.set(id, { decidedVia: null });
      throw error;
    }
    await this.follow(await this.row(id));
    this.changed();
    const people = await this.people();
    return this.toView(await this.row(id), people);
  }

  /**
   * A request follows its plan, wherever the plan was decided (here, on the Jobs page, by a
   * button or a text), and the requester is told once at each step that matters to them.
   */
  private async follow(row: RequestRow): Promise<void> {
    if (!row.jobId || !["pending", "approved"].includes(row.state)) return;
    const job = await this.job(row.jobId);
    if (!job) return;
    const settings = await this.settings();
    if (row.state === "pending") {
      if (job.status === "awaiting-approval") return;
      if (job.status === "cancelled") {
        await this.set(row.id, { state: "declined", decidedVia: row.decidedVia ?? "hearth" });
        if (settings.declineReply)
          await this.send(row.phone, await this.wordingFor(row, "declined"), {
            requestId: row.id,
            test: row.test,
          });
        return;
      }
      if (job.status === "expired") {
        await this.set(row.id, {
          state: "expired",
          note: "Nobody approved it within a day, so nothing was requested.",
        });
        return;
      }
      if (job.status === "refused") {
        await this.set(row.id, {
          state: "failed",
          note: job.summary ?? "The plan was not allowed.",
        });
        return;
      }
      await this.set(row.id, { state: "approved", decidedVia: row.decidedVia ?? "hearth" });
      row = await this.row(row.id);
    }
    if (row.state !== "approved" || !JOB_DONE.includes(job.status)) return;
    if (job.status === "succeeded") {
      await this.set(row.id, { state: "requested" });
      await this.send(row.phone, await this.approvedText(row), {
        requestId: row.id,
        test: row.test,
      });
      return;
    }
    await this.set(row.id, {
      state: "failed",
      note: (
        job.steps.find((s) => s.result)?.result ??
        job.summary ??
        "The request app did not take it."
      ).slice(0, 300),
    });
  }

  /** Plans changed somewhere in Hearth: every open request catches up with its plan. */
  jobsChanged(): Promise<void> {
    return this.serial(async () => {
      const open = await this.db
        .select()
        .from(t.textRequests)
        .where(inArray(t.textRequests.state, ["pending", "approved"]));
      if (!open.length) return;
      for (const row of open) await this.follow(row);
      this.changed();
    });
  }

  /** The owner texted YES or NO from their own number: the newest waiting request, and only it. */
  private async ownerReply(decision: "approve" | "decline", phone: string, test: boolean) {
    const waiting = await this.db
      .select()
      .from(t.textRequests)
      .where(and(eq(t.textRequests.state, "pending"), eq(t.textRequests.test, false)))
      .orderBy(desc(t.textRequests.at));
    const newest = waiting[0];
    if (!newest) {
      await this.send(phone, "Nothing is waiting for you right now.", { test });
      return;
    }
    const what = newest.title ? textRequestTitle(newest.title, chosen(newest.seasons)) : "it";
    const name = await this.nameOf(newest);
    try {
      await this.decideNow(newest.id, decision, "text");
    } catch (error) {
      await this.send(
        phone,
        `That didn't work: ${error instanceof Error ? error.message : "try in Hearth."}`.slice(
          0,
          200,
        ),
        { test },
      );
      return;
    }
    const next = waiting[1];
    const nextWords = next
      ? ` Next: ${await this.nameOf(next)} wants ${next.title ? textRequestTitle(next.title, chosen(next.seasons)) : "something"}. Reply YES or NO.`
      : "";
    await this.send(
      phone,
      `${decision === "approve" ? "Approved" : "Declined"}: ${what} for ${name}.${nextWords}`,
      { requestId: newest.id, test },
    );
  }

  /** Allow an unknown number: it joins the list under a name, and its request goes on. */
  allow(id: string, name: string): Promise<TextRequest> {
    return this.serial(async () => {
      const row = await this.row(id);
      if (row.state !== "unknown") throw new ConflictError("That number was already decided.");
      const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
      if (!clean) throw new InvalidRequestError("Give them a name.");
      const existing = await this.personFor(row.phone);
      const personId = existing?.id ?? randomUUID();
      if (existing)
        await this.db
          .update(t.textPeople)
          .set({ name: clean, status: "allowed" })
          .where(eq(t.textPeople.id, existing.id));
      else
        await this.db.insert(t.textPeople).values({
          id: personId,
          name: clean,
          phone: row.phone,
          status: "allowed",
          createdAt: this.at(),
          lastTextAt: row.at,
        });
      await this.set(id, { personId, state: "asking", announcedAt: null });
      const settings = await this.settings();
      const ask = parseAsk(row.text) ?? {
        query: row.title?.title ?? "",
        confidence: "weak" as const,
      };
      // The title the owner saw on the card is the one that goes on, when there was one.
      const app = await this.deps.requestApp().catch(() => undefined);
      if (row.title && app) await this.found(id, row.title, ask.seasons, settings, app);
      else await this.resolve(id, ask, settings);
      this.wake();
      this.changed();
      return this.toView(await this.row(id), await this.people(), app?.name);
    });
  }

  /** Block an unknown number: nothing from it is read or asked about again. */
  block(id: string): Promise<void> {
    return this.serial(async () => {
      const row = await this.row(id);
      if (row.state !== "unknown") throw new ConflictError("That number was already decided.");
      const existing = await this.personFor(row.phone);
      if (existing)
        await this.db
          .update(t.textPeople)
          .set({ status: "blocked" })
          .where(eq(t.textPeople.id, existing.id));
      else
        await this.db.insert(t.textPeople).values({
          id: randomUUID(),
          name: "Blocked number",
          phone: row.phone,
          status: "blocked",
          createdAt: this.at(),
        });
      await this.set(id, { state: "dismissed", note: "You blocked this number." });
      this.wake();
      this.changed();
    });
  }

  /**
   * "Already in your library": the owner sends the answer themselves, or just clears it. A
   * request that did not work is cleared the same way (there is nothing to tell).
   */
  tell(id: string, send: boolean): Promise<void> {
    return this.serial(async () => {
      const row = await this.row(id);
      if (row.state === "failed") {
        await this.set(id, { state: "dismissed" });
        this.changed();
        return;
      }
      if (row.state !== "have" || row.told) throw new ConflictError("That was already handled.");
      if (send) await this.tellHave(id);
      else await this.set(id, { told: true, note: "You cleared it without a text." });
      this.changed();
    });
  }

  /**
   * Try a request that did not work once more (the request app was down, say): from the title
   * Ember had found, or from the text again. It still ends in an approval, never a request.
   */
  retry(id: string): Promise<TextRequest> {
    return this.serial(async () => {
      const row = await this.row(id);
      if (row.state !== "failed")
        throw new ConflictError("That request is not waiting to be tried again.");
      const settings = await this.settings();
      const app = await this.deps.requestApp().catch(() => undefined);
      await this.set(id, { state: "asking", note: null, jobId: null, announcedAt: null });
      const seasons = row.seasons ?? undefined;
      if (row.title && app) await this.found(id, row.title, seasons, settings, app);
      else {
        const ask = parseAsk(row.text) ??
          bareTitle(row.text) ?? {
            query: row.text.toLowerCase().slice(0, 60),
            confidence: "weak" as const,
          };
        await this.resolve(
          id,
          { ...ask, ...(ask.seasons === undefined && seasons ? { seasons } : {}) },
          settings,
        );
      }
      this.changed();
      return this.toView(await this.row(id), await this.people(), app?.name);
    });
  }

  /* ---------- Discord buttons ---------- */

  /** A press on one of the Request line's buttons: only the linked account may decide. */
  async press(p: { customId: string; userId: string; name: string }): Promise<{ text: string }> {
    const [, kind, arg] = /^tr:(a|d|me):(.+)$/.exec(p.customId) ?? [];
    if (!kind || !arg) return { text: "Hearth doesn't know that button." };
    const discord = (await getSetting(this.db, "text_requests_discord")) ?? {};
    if (kind === "me") {
      if (!discord.nonce || discord.nonce !== arg)
        return { text: "That button is old. Start again from Hearth: Settings, Request line." };
      await setSetting(this.db, "text_requests_discord", {
        ...discord,
        claim: { id: p.userId, name: p.name.slice(0, 60), at: this.at() },
      });
      this.changed();
      return { text: "Got it. Now confirm it's you in Hearth: Settings, Request line." };
    }
    if (!discord.approver || discord.approver.id !== p.userId)
      return {
        text: "Only the owner can decide this. They can do it here once linked, or in Hearth.",
      };
    try {
      const r = await this.decide(arg, kind === "a" ? "approve" : "decline", "discord");
      const what = r.title ? textRequestTitle(r.title, r.seasons) : "it";
      return { text: `${kind === "a" ? "Approved" : "Declined"}: ${what} for ${r.from}.` };
    } catch (error) {
      return { text: error instanceof Error ? error.message : "That didn't work. Try in Hearth." };
    }
  }

  /** Step one of linking: a "This is me" button goes to the owner's bot destinations. */
  async startDiscordLink(): Promise<void> {
    if (!this.deps.postClaim || !(await this.deps.botReady?.()))
      throw new ConflictError(
        "Set up the Hearth bot or your own Discord bot under Notifications first, and send Needs your attention to it.",
      );
    const nonce = randomUUID().slice(0, 8);
    const discord = (await getSetting(this.db, "text_requests_discord")) ?? {};
    await setSetting(this.db, "text_requests_discord", { ...discord, nonce, claim: undefined });
    await this.deps.postClaim([
      {
        type: 1,
        components: [{ type: 2, style: 1, label: "This is me", custom_id: `tr:me:${nonce}` }],
      },
    ]);
    this.changed();
  }

  /** Step two, in Hearth, signed in: the owner says the account that pressed is theirs. */
  async confirmDiscordLink(userId: string): Promise<void> {
    const discord = (await getSetting(this.db, "text_requests_discord")) ?? {};
    if (!discord.claim || discord.claim.id !== userId)
      throw new ConflictError("That press is not waiting any more. Send the button again.");
    await setSetting(this.db, "text_requests_discord", {
      approver: { id: discord.claim.id, name: discord.claim.name },
    });
    this.changed();
  }

  async unlinkDiscord(): Promise<void> {
    await setSetting(this.db, "text_requests_discord", {});
    this.changed();
  }

  /* ---------- on a timer ---------- */

  /**
   * Every few minutes: questions nobody answered are given up on, held notices go out once
   * quiet hours end, and requested titles are checked for having arrived.
   */
  tick(): Promise<void> {
    return this.serial(async () => {
      let changed = false;
      const stale = await this.db
        .select()
        .from(t.textRequests)
        .where(
          and(
            inArray(t.textRequests.state, ["asking", "waiting"]),
            lt(t.textRequests.updatedAt, this.ago(QUESTION_HOURS * 3_600_000)),
          ),
        );
      for (const row of stale) {
        await this.set(row.id, {
          state: "expired",
          note: row.question
            ? "They never answered Ember's question."
            : "It could not be finished in time.",
        });
        changed = true;
      }
      // A question that waited behind another goes out once that one is answered or given up on.
      const waiting = await this.db
        .select()
        .from(t.textRequests)
        .where(eq(t.textRequests.state, "waiting"));
      for (const row of waiting) await this.nextQuestion(row.phone, row.test);
      const held = await this.db
        .select()
        .from(t.textRequests)
        .where(
          and(
            inArray(t.textRequests.state, ["unknown", "pending", "have", "failed"]),
            isNull(t.textRequests.announcedAt),
          ),
        );
      for (const row of held) {
        if (row.state === "have" && row.told) continue;
        await this.announce(row.id);
      }
      const open = await this.db
        .select()
        .from(t.textRequests)
        .where(inArray(t.textRequests.state, ["pending", "approved"]));
      for (const row of open) {
        await this.follow(row);
        changed = true;
      }
      changed = (await this.arrivals()) || changed;
      await this.expireQueue();
      const old = await this.db
        .select({ id: t.textMessages.id })
        .from(t.textMessages)
        .where(lt(t.textMessages.at, this.ago(LOG_DAYS * 86_400_000)));
      if (old.length) {
        const ids = old.map((m) => m.id);
        await this.db
          .delete(t.textMessagePictures)
          .where(inArray(t.textMessagePictures.messageId, ids));
        await this.db.delete(t.textMessages).where(inArray(t.textMessages.id, ids));
      }
      if (changed) this.changed();
    });
  }

  /** Requested titles that are in the library now: the requester hears, once. */
  private async arrivals(): Promise<boolean> {
    const settings = await this.settings();
    const rows = await this.db
      .select()
      .from(t.textRequests)
      .where(
        and(
          eq(t.textRequests.state, "requested"),
          gte(t.textRequests.at, this.ago(READY_DAYS * 86_400_000)),
        ),
      );
    let changed = false;
    const slowTurn = this.now().getTime() - this.lastSlowLook >= READY_SLOW_MS;
    if (slowTurn) this.lastSlowLook = this.now().getTime();
    const often = this.ago(READY_OFTEN_DAYS * 86_400_000);
    for (const row of rows) {
      if (!row.title || !row.serviceId) continue;
      if (row.at < often && !slowTurn) continue;
      const details = await this.deps
        .details(row.serviceId, row.title.mediaType, row.title.tmdbId)
        .catch(() => undefined);
      if (!details) continue;
      const seasons = chosen(row.seasons);
      if (haveAlready(details, row.title.mediaType, seasons) !== "available") continue;
      await this.set(row.id, { state: "ready" });
      if (settings.tellWhenReady) {
        const { text, picture } = await this.withLinks(row, details, settings, "ready");
        await this.send(row.phone, text, {
          requestId: row.id,
          test: row.test,
          long: true,
          ...(picture ? { picture } : {}),
        });
      }
      changed = true;
    }
    return changed;
  }

  /**
   * What the arrival picture looks like with the owner's server name, for Settings: the same
   * drawing, with a made-up title and no artwork.
   */
  async previewBanner(
    typed: { name?: string; top?: string; label?: string; kind?: TextRequestPicture } = {},
  ): Promise<Buffer | undefined> {
    const words = TEXT_REQUEST_PICTURES[typed.kind ?? "ready"];
    const clean = (v?: string) => v?.replace(/\s+/g, " ").trim().slice(0, 240) ?? "";
    const s = await this.settings();
    const values = {
      title: "Tracker (2024), season 3",
      name: "Mary",
      // The name being typed; an empty field shows the detected name, as it will be sent.
      server:
        typed.name === undefined
          ? await this.server()
          : clean(typed.name).slice(0, 40) || (await this.detected()).name,
    };
    return this.deps.banner?.(
      {
        eyebrow: fillWording(clean(typed.top) || s.wording[words.top], values).slice(0, 60),
        title: "Tracker",
        year: 2024,
        meta: "Season 3 · Drama",
        when: fillWording(clean(typed.label) || s.wording[words.label], values).slice(0, 40),
      },
      82,
    );
  }

  /** For tests and shutdown: whatever is being read has finished. */
  idle(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  /** Lets a waiting phone go at once (Hearth is stopping). */
  stop() {
    this.wake();
  }
}

/* ---------- pure helpers ---------- */

/** Words that say what kind of title it is, never which one. */
const KIND_WORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "and",
  "movie",
  "film",
  "show",
  "series",
  "tv",
  "season",
]);
const titleWords = (s: string) =>
  plainTitle(s)
    .split(" ")
    .filter((w) => w && !KIND_WORDS.has(w));

/**
 * Which search hit an ask means. One winner when exactly one title matches what was typed (after
 * the kind and year they named narrowed it); otherwise the closest few, for one question.
 */
export function choose(
  hits: TitleHit[],
  ask: Pick<Ask, "query" | "type" | "year">,
): { winner?: TextRequestTitle; options: TextRequestTitle[]; exact?: boolean } {
  const all = hits
    .filter((h) => (h.mediaType === "movie" || h.mediaType === "tv") && h.title && h.tmdbId > 0)
    .map((h): TextRequestTitle => ({
      mediaType: h.mediaType as "movie" | "tv",
      tmdbId: h.tmdbId,
      title: tidyTitle(h.title),
      ...(h.year ? { year: h.year } : {}),
      ...(h.poster ? { poster: h.poster } : {}),
    }));
  // A search also finds titles whose description mentions the words (owner 12-27: "the Harry
  // Potter movie" offered "John Williams: The Berlin Concert"). A title sharing none of the words
  // they typed is never what they meant.
  const words = titleWords(ask.query);
  const titles = words.length
    ? all.filter((x) => titleWords(x.title).some((w) => words.includes(w)))
    : all;
  if (!titles.length) return { options: [] };
  // What they named narrows the list, but never to nothing: a wrong year is not a wrong title.
  const narrow = (list: TextRequestTitle[], keep: (x: TextRequestTitle) => boolean) => {
    const kept = list.filter(keep);
    return kept.length ? kept : list;
  };
  const want = plainTitle(ask.query);
  let pool = ask.type ? narrow(titles, (x) => x.mediaType === ask.type) : titles;
  if (ask.year) pool = narrow(pool, (x) => x.year === ask.year);
  const exact = pool.filter((x) => plainTitle(x.title) === want);
  if (exact.length === 1) return { winner: exact[0]!, options: exact, exact: true };
  if (exact.length > 1) return { options: exact.slice(0, 3), exact: true };
  // Called exactly that, but the other kind ("the Harry Potter movie" when Harry Potter is the
  // show): offered with a question, since they said the other kind.
  const elsewhere = titles.filter((x) => plainTitle(x.title) === want);
  if (elsewhere.length) return { options: elsewhere.slice(0, 3), exact: true };
  if (pool.length === 1) {
    // The only result: taken when it holds every word they typed ("dune 2" finds "Dune: Part Two"
    // only by search, and is then a guess worth a question, not a certainty).
    const have = plainTitle(pool[0]!.title).split(" ");
    if (
      want
        .split(" ")
        .filter(Boolean)
        .every((w) => have.includes(w))
    )
      return { winner: pool[0]!, options: pool };
  }
  // The closest first: the most of their words in the title.
  const score = (x: TextRequestTitle) =>
    titleWords(x.title).filter((w) => words.includes(w)).length;
  return { options: [...pool].sort((a, b) => score(b) - score(a)).slice(0, 3) };
}

const kindWord = (x: TextRequestTitle) => (x.mediaType === "tv" ? "show" : "movie");

/** The one short question: "Tracker, the 2024 show, season 3?" or a pick of two or three. */
export function questionFor(options: TextRequestTitle[], seasons?: Ask["seasons"]): string {
  const season = Array.isArray(seasons)
    ? `, season${seasons.length === 1 ? "" : "s"} ${seasons.join(", ")}`
    : seasons === "latest"
      ? ", the newest season"
      : seasons === "next"
        ? ", the next season"
        : "";
  const label = (x: TextRequestTitle) =>
    `${x.title}${x.year ? ` (${x.year} ${kindWord(x)})` : ` (${kindWord(x)})`}`;
  if (options.length === 1) {
    const x = options[0]!;
    return `Did you mean ${x.title}, the ${x.year ? `${x.year} ` : ""}${kindWord(x)}${x.mediaType === "tv" ? season : ""}? Reply yes or no.`;
  }
  return `Which one? ${options.map((x, i) => `${i + 1}) ${label(x)}`).join(" ")}. Reply ${options
    .map((_, i) => i + 1)
    .join(options.length === 2 ? " or " : ", ")}.`;
}

/** The same message, however each way of seeing it wrote the spaces and capitals. */
const sameWords = (a: string, b: string) =>
  a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

const IN_LIBRARY = new Set(["available", "partly available"]);

/** "season 2", "seasons 1 to 3", "seasons 1, 3 and 5" (with "is"/"are" when `be`). */
export function seasonWords(numbers: number[], be = false): string {
  const n = [...new Set(numbers)].sort((a, b) => a - b);
  const run = n.length > 2 && n.every((x, i) => i === 0 || x === n[i - 1]! + 1);
  const list = run
    ? `${n[0]} to ${n[n.length - 1]}`
    : n.length < 2
      ? String(n[0] ?? "")
      : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
  return `${n.length === 1 ? "Season" : "Seasons"} ${list}${be ? (n.length === 1 ? " is" : " are") : ""}`.replace(
    /^S/,
    be ? "S" : "s",
  );
}
const ON_ITS_WAY = new Set(["requested", "processing"]);

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "March 4, 2027" for "2027-03-04"; undefined when it is not a day. */
export function friendlyDate(day: string | undefined): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day ?? "");
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}, ${m[1]}` : undefined;
}

/** A show's season, and whether it is out yet. */
export interface SeasonOut {
  number: number;
  status: string;
  airDate?: string;
  out: boolean;
}

/**
 * A show's seasons (never the specials), each saying whether it is out on `today` ("2026-12-24").
 * A season airs on its own date. One with no date is out when a later season has one (TMDB
 * left a gap), and announced but not out when it comes after every dated season. A show with no
 * dates at all is taken as out, as before Hearth read them.
 */
export function seasonsOut(details: TitleDetails, today: string): SeasonOut[] {
  const known = (details.seasons ?? [])
    .filter((s) => s.number > 0)
    .sort((a, b) => a.number - b.number);
  const dated = known.filter((s) => s.airDate).map((s) => s.number);
  const lastDated = dated.length ? Math.max(...dated) : undefined;
  return known.map((s) => ({
    number: s.number,
    status: s.status,
    ...(s.airDate ? { airDate: s.airDate.slice(0, 10) } : {}),
    out: s.airDate
      ? s.airDate.slice(0, 10) <= today
      : lastDated === undefined || s.number < lastDated,
  }));
}

/** "Season 4 is coming March 4, 2027." or "Season 4 is announced, with no date yet." */
function comingLine(s: SeasonOut): string {
  const when = friendlyDate(s.airDate);
  return when
    ? `Season ${s.number} is coming ${when}.`
    : `Season ${s.number} is announced, with no date yet.`;
}

/**
 * The seasons of a plan that are not out yet, said three ways: to the requester when it goes for
 * an OK, to the owner in the plan, and in the approved text.
 */
function notOutWords(
  listed: SeasonOut[],
  seasons: number[] | "all" | undefined,
  title: string,
): { asked: string; owner: string; approved: string } | undefined {
  const later = listed.filter(
    (s) =>
      !s.out &&
      !IN_LIBRARY.has(s.status) &&
      (seasons === "all" || (Array.isArray(seasons) && seasons.includes(s.number))),
  );
  if (!later.length) return undefined;
  const each = later.map((s) => ({ n: s.number, when: friendlyDate(s.airDate) }));
  return {
    asked: each
      .map(({ n, when }) =>
        when
          ? `Season ${n} isn't out yet. If it's approved, it comes out on ${when}.`
          : `Season ${n} has been announced, but it has no date yet.`,
      )
      .join(" "),
    owner: each
      .map(({ n, when }) =>
        when
          ? `Season ${n} isn't out yet: it comes out ${when}.`
          : `Season ${n} is announced, with no date yet.`,
      )
      .join(" "),
    approved: each
      .map(({ n, when }) =>
        when
          ? `Season ${n} of ${title} comes out ${when}, so look for it then.`
          : `Season ${n} of ${title} has no date yet, so it'll come once it's out.`,
      )
      .join(" "),
  };
}

/**
 * Why there is no such season, from the show's TMDB status: cancelled, ended, or no date yet
 * (still running, or nobody knows). `said` goes to the requester, `why` into the owner's note.
 */
function noSeasonWords(
  status: string | undefined,
  title: string,
  count: number,
  asked: number,
): { said: string; why: string } {
  const s = (status ?? "").toLowerCase();
  const only = `there ${count === 1 ? "is" : "are"} only ${count} season${count === 1 ? "" : "s"}`;
  if (s === "canceled" || s === "cancelled")
    return {
      said: `Sorry, ${title} was cancelled, so ${only}.`,
      why: `${title} was cancelled after ${count} season${count === 1 ? "" : "s"}, so there is no season ${asked}.`,
    };
  if (s === "ended")
    return {
      said: `${title} has ended, so ${only}.`,
      why: `${title} has ended after ${count} season${count === 1 ? "" : "s"}, so there is no season ${asked}.`,
    };
  return {
    said: `There's no date for a season ${asked} of ${title} yet.`,
    why: `${title} has no season ${asked} announced yet.`,
  };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A row's seasons once a title is known: never "latest" or "next". */
const chosen = (s: number[] | "all" | "latest" | "next" | null | undefined) =>
  Array.isArray(s) || s === "all" ? s : undefined;

/**
 * Whether the library already has what was asked for ("available"), or it is already requested
 * ("requested"); nothing when a request is still worth making. For a show it is about the seasons
 * asked for: one missing season is reason enough to ask.
 */
export function haveAlready(
  details: TitleDetails,
  type: "movie" | "tv",
  seasons?: number[] | "all",
): "available" | "requested" | undefined {
  const known = (details.seasons ?? []).filter((s) => s.number > 0);
  // The request app calls a show available only when every season it follows is there.
  if (type === "tv" && details.status === "available") return "available";
  if (type === "movie" || !known.length) {
    if (details.status === "available") return "available";
    // A movie partly there is there (the other part is its 4K copy).
    if (type === "movie" && details.status === "partly available") return "available";
    if (ON_ITS_WAY.has(details.status)) return "requested";
    return undefined;
  }
  const wanted =
    !seasons || seasons === "all" ? known : known.filter((s) => seasons.includes(s.number));
  if (!wanted.length) return undefined;
  if (wanted.every((s) => IN_LIBRARY.has(s.status))) return "available";
  if (wanted.every((s) => IN_LIBRARY.has(s.status) || ON_ITS_WAY.has(s.status))) return "requested";
  return undefined;
}

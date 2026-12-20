import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import type { WebSocket } from "ws";
import type { Auth, SignInContext } from "../auth/service";
import { randomToken, sameSecret, sha256 } from "../auth/crypto";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { recordAudit } from "../store/audit";
import { deleteSetting, getSetting } from "../store/settings";
import { ConflictError, NotFoundError } from "../store/errors";
import { isColor, pcIcon } from "@dragon-control/core";
import type { FromPc, InstallInfo, ToPc } from "./link";

/**
 * On your Hearth: the PCs that joined it, and the live link to each one that is online
 * (docs/design/ONE_ACCOUNT.md).
 */

export class PcOfflineError extends Error {
  override name = "Offline";
  statusCode = 503;
}

export interface PcRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Buffer;
}
export interface PcResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** The open link to one PC. */
export class PcLink {
  private next = 1;
  private readonly pending = new Map<
    number,
    { resolve: (r: PcResponse) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  /** Forwarded WebSockets (a browser on your Hearth, to a socket on the PC). */
  private readonly streams = new Map<number, WebSocket>();
  hello: Extract<FromPc, { t: "hello" }> | null = null;
  onUninstalling?: (ok: boolean, message: string) => void;
  /** The PC's answer to a hand-over. */
  onHandingOver?: (ok: boolean, message: string) => void;
  /** The PC said it is leaving this Hearth (its owner pressed Leave on it). */
  onLeaving?: () => void;
  /** The PC's own Premium licences, from its hello and whenever they change. */
  onLicences?: (tokens: string[]) => void;

  constructor(
    readonly pcId: string,
    private readonly ws: WebSocket,
    onHello: (h: Extract<FromPc, { t: "hello" }>) => void,
    onClose: () => void,
  ) {
    ws.on("message", (raw) => {
      let m: FromPc;
      try {
        m = JSON.parse(String(raw)) as FromPc;
      } catch {
        return;
      }
      if (m.t === "hello") {
        this.hello = m;
        onHello(m);
        if (Array.isArray(m.licences)) this.onLicences?.(m.licences);
      } else if (m.t === "licences") {
        if (Array.isArray(m.tokens)) this.onLicences?.(m.tokens);
      } else if (m.t === "res") {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        p.resolve({ status: m.status, headers: m.headers, body: Buffer.from(m.body, "base64") });
      } else if (m.t === "ws-data") {
        // Data can arrive after the browser's socket closed: then there is nothing to send it to.
        // (Comparing s?.readyState with s?.OPEN was true for a missing socket, and the send
        // threw out of the message handler, taking the whole server down.)
        const s = this.streams.get(m.sid);
        if (s && s.readyState === s.OPEN)
          s.send(m.bin ? Buffer.from(m.d, "base64") : m.d, { binary: Boolean(m.bin) });
      } else if (m.t === "ws-close") {
        this.streams.get(m.sid)?.close();
        this.streams.delete(m.sid);
      } else if (m.t === "uninstalling") {
        this.onUninstalling?.(m.ok, m.message);
      } else if (m.t === "leaving") {
        this.onLeaving?.();
      } else if (m.t === "handing-over") {
        this.onHandingOver?.(m.ok, m.message);
      }
    });
    ws.on("close", () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new PcOfflineError("That PC went offline."));
      }
      this.pending.clear();
      for (const s of this.streams.values()) s.close();
      this.streams.clear();
      onClose();
    });
  }

  get open() {
    return this.ws.readyState === this.ws.OPEN;
  }

  send(m: ToPc) {
    if (this.open) this.ws.send(JSON.stringify(m));
  }

  request(req: PcRequest, timeoutMs = 120_000): Promise<PcResponse> {
    if (!this.open) return Promise.reject(new PcOfflineError("That PC is offline."));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new PcOfflineError("That PC did not answer in time."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({
        t: "req",
        id,
        method: req.method,
        url: req.url,
        headers: req.headers,
        ...(req.body?.length ? { body: req.body.toString("base64") } : {}),
      });
    });
  }

  /** Connects a browser's WebSocket to one on the PC (the War Room's live connection, terminals). */
  stream(browser: WebSocket, url: string, headers: Record<string, string>) {
    const sid = this.next++;
    this.streams.set(sid, browser);
    this.send({ t: "ws-open", sid, url, headers });
    browser.on("message", (raw, isBinary) => {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      this.send(
        isBinary
          ? { t: "ws-data", sid, d: buf.toString("base64"), bin: true }
          : { t: "ws-data", sid, d: buf.toString("utf8") },
      );
    });
    browser.on("close", () => {
      if (this.streams.delete(sid)) this.send({ t: "ws-close", sid });
    });
  }

  close() {
    this.ws.close();
  }
}

export interface PcView {
  id: string;
  name: string;
  os: string;
  version: string;
  icon: string | null;
  /** The color its name is shown in. */
  color: string | null;
  online: boolean;
  joinedAt: string;
  lastSeenAt: string | null;
  /** Whether Hearth can uninstall itself there (installed by the one-command installer). */
  canUninstall: boolean;
  /** Someone else's PC, joined for a setup job: it is handed over when the job is done. */
  setupJob: boolean;
}

/** What this Hearth wrote while a setup job ran: offered for deleting after the hand-over. */
export interface JobTrace {
  id: string;
  title: string;
  createdAt: string;
  /** It mentions the PC (ticked for deleting); otherwise only written while the job ran. */
  about: boolean;
}

export interface JobTraces {
  since: string;
  until: string;
  /** Chats started while the job ran. */
  conversations: JobTrace[];
  /** Messages from the job's time in older chats (the Lair's ongoing chat), by chat. */
  messages: {
    conversationId: string;
    title: string;
    createdAt: string;
    ids: number[];
    about: boolean;
  }[];
  memories: JobTrace[];
  /** Saved sessions (memory transcripts). */
  sessions: JobTrace[];
}

/** Why a code can't join this PC: a setup-job code needs the PC's owner's own account first. */
export const JOB_NEEDS_OWN_ACCOUNT =
  "This code is for setting up someone else's PC, and that PC needs its owner's own Hearth account first. On that PC: go back, choose Set up a new Hearth, and let its owner make their own password. Then join from Settings, PCs and devices, Join another Hearth, with a new code.";

const ICON_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

export class Pcs {
  private readonly links = new Map<string, PcLink>();
  /** Told when a PC comes online or goes offline, or the list changes. */
  onChange?: () => void;
  /** Told each time a PC connects (it said hello), to bring it up to date. */
  onHello?: (pcId: string) => void;
  /** Told what Premium licences a PC holds (an empty list when it is removed). */
  onLicences?: (pcId: string, tokens: string[]) => Promise<void> | void;
  /** The licences to share with every PC (this Hearth's and its PCs'). */
  licences?: () => Promise<string[]>;

  constructor(
    private readonly handle: DbHandle,
    private readonly auth: Auth,
    private readonly iconDir: string,
  ) {}

  private get db() {
    return this.handle.db;
  }

  link(id: string): PcLink | undefined {
    const l = this.links.get(id);
    return l?.open ? l : undefined;
  }

  async list(): Promise<PcView[]> {
    const rows = await this.db.select().from(t.pcs);
    return rows
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
      .map((r) => {
        const install = r.install ? (JSON.parse(r.install) as InstallInfo) : null;
        return {
          id: r.id,
          name: r.name,
          os: r.os,
          version: r.version,
          icon: r.icon,
          color: r.color,
          online: Boolean(this.link(r.id)),
          joinedAt: r.joinedAt,
          lastSeenAt: r.lastSeenAt,
          canUninstall: Boolean(install && install.kind !== "manual"),
          setupJob: r.setupJob,
        };
      });
  }

  async get(id: string) {
    const row = await this.db.select().from(t.pcs).where(eq(t.pcs.id, id)).get();
    if (!row) throw new NotFoundError("No such PC.");
    return row;
  }

  /** A new PC joins with a join link's code. Returns its link token (shown only to it, once). */
  async join(
    code: string,
    info: {
      name: string;
      os: string;
      version: string;
      install: InstallInfo | null;
      /** The PC kept its own account (joined from its Settings, signed in). Older PCs say nothing. */
      ownAccount?: boolean;
    },
    ctx: SignInContext = {},
  ): Promise<{ pcId: string; token: string; setupJob: boolean }> {
    // A setup-job code only joins a PC that has its owner's own account: otherwise the PC gets a
    // password nobody knows and can't be handed over. Refused before the code is used up.
    const purpose = await this.auth.usePairCode(code, ["pc", "job"], ctx, (p) =>
      p === "job" && !info.ownAccount ? JOB_NEEDS_OWN_ACCOUNT : null,
    );
    const setupJob = purpose === "job";
    const pcId = randomBytes(5).toString("hex");
    const token = randomToken(32);
    const now = new Date().toISOString();
    await this.db.insert(t.pcs).values({
      id: pcId,
      name: info.name.slice(0, 60) || "New PC",
      tokenHash: sha256(token),
      os: info.os.slice(0, 80),
      version: info.version.slice(0, 40),
      install: info.install ? JSON.stringify(info.install) : null,
      joinedAt: now,
      lastSeenAt: now,
      setupJob,
    });
    await recordAudit(this.db, {
      actor: "you",
      action: setupJob
        ? `Added ${info.name} to this Hearth for a setup job (someone else's PC)`
        : `Added the PC ${info.name} to this Hearth`,
      target: `pc:${pcId}`,
    });
    this.onChange?.();
    return { pcId, token, setupJob };
  }

  /** The PC's link token checks out: the PC row, else null. */
  async verify(pcId: string, token: string) {
    const row = await this.db.select().from(t.pcs).where(eq(t.pcs.id, pcId)).get();
    return row && sameSecret(row.tokenHash, sha256(token)) ? row : null;
  }

  /** A PC's link opened. */
  attach(pcId: string, ws: WebSocket): PcLink {
    this.links.get(pcId)?.close();
    const link = new PcLink(
      pcId,
      ws,
      (h) => {
        void this.db
          .update(t.pcs)
          .set({
            os: h.os.slice(0, 80),
            version: h.version.slice(0, 40),
            install: h.install ? JSON.stringify(h.install) : null,
            lastSeenAt: new Date().toISOString(),
          })
          .where(eq(t.pcs.id, pcId))
          .then(() => this.onChange?.())
          // Hearth is shutting down (its database already closed): nothing to record.
          .catch(() => undefined);
        this.onHello?.(pcId);
        void this.shareLicences(pcId);
      },
      () => {
        if (this.links.get(pcId) === link) this.links.delete(pcId);
        void this.db
          .update(t.pcs)
          .set({ lastSeenAt: new Date().toISOString() })
          .where(eq(t.pcs.id, pcId))
          .then(() => this.onChange?.())
          // Hearth is shutting down (its database already closed): nothing to record.
          .catch(() => undefined);
      },
    );
    link.onLicences = (tokens) => void this.onLicences?.(pcId, tokens);
    link.onLeaving = () => void this.left(pcId).catch(() => undefined);
    this.links.set(pcId, link);
    this.onChange?.();
    return link;
  }

  async rename(id: string, name: string) {
    await this.get(id);
    await this.db
      .update(t.pcs)
      .set({ name: name.trim().slice(0, 60) })
      .where(eq(t.pcs.id, id));
    this.onChange?.();
  }

  /**
   * Its icon: one of the owner's set (its name then shows in that icon's color), or a picture
   * (stored in the data folder) with a color you choose. Returns what was stored.
   */
  async setIcon(
    id: string,
    icon: { preset: string; color?: string } | { type: string; data: Buffer; color?: string },
  ): Promise<{ icon: string; color: string }> {
    if (id !== "hub") await this.get(id);
    let value: string;
    let color: string;
    if ("preset" in icon) {
      const known = pcIcon(icon.preset);
      if (!known) throw new NotFoundError("No such icon.");
      value = `preset:${known.id}`;
      color = icon.color && isColor(icon.color) ? icon.color : known.color;
    } else {
      const ext = ICON_TYPES[icon.type];
      if (!ext) throw new NotFoundError("Pictures can be PNG, JPEG, WebP or SVG.");
      if (icon.data.length > 512 * 1024)
        throw new NotFoundError("That picture is too big (512 KB).");
      mkdirSync(this.iconDir, { recursive: true });
      for (const e of Object.values(ICON_TYPES)) rmSync(this.iconFile(id, e), { force: true });
      writeFileSync(this.iconFile(id, ext), icon.data);
      value = `image:${ext}:${Date.now()}`;
      color = icon.color && isColor(icon.color) ? icon.color : "#ff9124";
    }
    if (id !== "hub") {
      await this.db.update(t.pcs).set({ icon: value, color }).where(eq(t.pcs.id, id));
      this.onChange?.();
    }
    return { icon: value, color };
  }

  /** A new color for its name (a picture's, or to change an icon's own). */
  async setColor(id: string, color: string) {
    if (!isColor(color)) throw new NotFoundError("Colors look like #ff9124.");
    await this.get(id);
    await this.db.update(t.pcs).set({ color }).where(eq(t.pcs.id, id));
    this.onChange?.();
  }

  iconFile(id: string, ext: string) {
    return path.join(this.iconDir, `${id.replace(/[^a-z0-9-]/g, "")}.${ext}`);
  }

  /** The picture file for an "image:" icon, if there is one. */
  iconPicture(id: string): { file: string; type: string } | null {
    for (const [type, ext] of Object.entries(ICON_TYPES)) {
      const file = this.iconFile(id, ext);
      if (existsSync(file)) return { file, type };
    }
    return null;
  }

  /** Sends the licences this Hearth counts to one PC, or to every PC that is online. */
  async shareLicences(pcId?: string) {
    if (!this.licences) return;
    const tokens = await this.licences().catch(() => []);
    for (const [id, l] of this.links)
      if ((!pcId || id === pcId) && l.open) l.send({ t: "licences", tokens });
  }

  /**
   * Takes a PC out of your Hearth: its link is cut and it forgets your Hearth (an offline one when
   * it is next on: your Hearth no longer knows it). A setup-job PC keeps its owner's account, and
   * the answer lists what this Hearth kept from the job, as a hand-over's does.
   */
  async remove(id: string): Promise<JobTraces | null> {
    const row = await this.get(id);
    const link = this.link(id);
    link?.send({ t: "removed" });
    const until = new Date().toISOString();
    await this.drop(id);
    setTimeout(() => link?.close(), 500);
    await recordAudit(this.db, {
      actor: "you",
      action: `Removed the PC ${row.name} from this Hearth`,
      target: `pc:${id}`,
    });
    this.onChange?.();
    return row.setupJob ? this.jobTraces(row, row.joinedAt, until) : null;
  }

  /** A PC left by itself (Leave this Hearth, pressed on it): the same as removing it here. */
  async left(id: string) {
    const row = await this.db.select().from(t.pcs).where(eq(t.pcs.id, id)).get();
    if (!row) return;
    await this.drop(id);
    await recordAudit(this.db, {
      actor: "you",
      action: `The PC ${row.name} left this Hearth (from the PC itself)`,
      target: `pc:${id}`,
    });
    this.onChange?.();
  }

  /**
   * Hand over (Professional Installer, 12-10): a setup job is done and the PC goes back to its
   * owner. Only an online setup-job PC: it checks it has its owner's own account, clears what this
   * Hearth set up there, and leaves. Then this Hearth forgets it, and lists the chats and memories
   * it wrote while the job ran, for you to delete (nothing is deleted by itself).
   */
  async handOver(id: string): Promise<{ ok: boolean; message: string; traces?: JobTraces }> {
    const row = await this.get(id);
    if (!row.setupJob)
      throw new ConflictError(
        `${row.name} is one of your own PCs, not a setup job. Use Remove to take it out of this Hearth.`,
      );
    const link = this.link(id);
    if (!link)
      throw new PcOfflineError(
        `${row.name} is offline. Turn it on so it can be handed over cleanly, then try again. If it can't come back online, use Remove: it keeps its owner's account and forgets this Hearth when it's next on, and its owner can press Leave this Hearth on it at any time.`,
      );
    const answer = await new Promise<{ ok: boolean; message: string }>((resolve) => {
      const timer = setTimeout(
        () => resolve({ ok: false, message: `${row.name} did not answer. Nothing was changed.` }),
        20_000,
      );
      link.onHandingOver = (ok, message) => {
        clearTimeout(timer);
        resolve({ ok, message });
      };
      link.send({ t: "handover", by: "this Hearth" });
    });
    link.onHandingOver = undefined;
    if (!answer.ok) return answer;
    const until = new Date().toISOString();
    await this.drop(id);
    setTimeout(() => link.close(), 500);
    await recordAudit(this.db, {
      actor: "you",
      action: `Handed ${row.name} over to its owner (setup job done)`,
      target: `pc:${id}`,
    });
    this.onChange?.();
    return { ...answer, traces: await this.jobTraces(row, row.joinedAt, until) };
  }

  /**
   * What this Hearth holds from a setup job (12-19): chats started while it ran, the messages of
   * that time in older chats (the Lair's ongoing one), memories written or changed then or about
   * that PC, and saved sessions from then or from that PC. Each says whether it mentions the PC
   * (its name or id): those are ticked for deleting; the rest are listed, unticked, because they
   * were only written at the same time.
   */
  async jobTraces(
    pc: { id: string; name: string },
    since: string,
    until: string,
  ): Promise<JobTraces> {
    const name = pc.name.trim().toLowerCase();
    const about = (...texts: unknown[]) =>
      texts.some((x) => {
        const l = (typeof x === "string" ? x : JSON.stringify(x ?? "")).toLowerCase();
        return (name.length >= 3 && l.includes(name)) || l.includes(pc.id.toLowerCase());
      });
    const inJob = (at?: string | null) => Boolean(at && at >= since && at <= until);
    const onPc = (machine?: string | null) =>
      Boolean(machine && machine.trim().toLowerCase() === name);
    const msgs = (
      await this.db
        .select({
          id: t.conversationMessages.id,
          conversationId: t.conversationMessages.conversationId,
          text: t.conversationMessages.text,
          meta: t.conversationMessages.meta,
          at: t.conversationMessages.at,
        })
        .from(t.conversationMessages)
        .where(and(gte(t.conversationMessages.at, since), lte(t.conversationMessages.at, until)))
    ).sort((a, b) => a.id - b.id);
    const byChat = new Map<string, typeof msgs>();
    for (const m of msgs)
      byChat.set(m.conversationId, [...(byChat.get(m.conversationId) ?? []), m]);
    const chats = await this.db.select().from(t.conversations);
    const conversations = chats
      .filter((c) => inJob(c.createdAt))
      .map((c) => ({
        id: c.id,
        title: c.title,
        createdAt: c.createdAt,
        about: about(c.title, ...(byChat.get(c.id) ?? []).flatMap((m) => [m.text, m.meta])),
      }));
    const messages = chats
      .filter((c) => !inJob(c.createdAt) && byChat.has(c.id))
      .map((c) => {
        const ms = byChat.get(c.id)!;
        return {
          conversationId: c.id,
          title: c.title,
          createdAt: ms[0]!.at,
          ids: ms.map((m) => m.id),
          about: ms.some((m) => about(m.text, m.meta)),
        };
      });
    const memories = (await this.db.select().from(t.memoryEntries))
      .filter((m) => inJob(m.createdAt) || inJob(m.updatedAt) || onPc(m.machine))
      .map((m) => ({
        id: m.id,
        title: m.title,
        createdAt: m.createdAt,
        about: onPc(m.machine) || about(m.title, m.body),
      }));
    const sessions = (await this.db.select().from(t.memoryTranscripts))
      .filter((s) => inJob(s.startedAt) || onPc(s.machine))
      .map((s) => ({
        id: s.id,
        title: s.title,
        createdAt: s.startedAt,
        about: onPc(s.machine) || about(s.title),
      }));
    return { since, until, conversations, messages, memories, sessions };
  }

  /**
   * Deletes, for good, what the owner ticked after a setup job (12-19): whole chats, the job's
   * messages in older chats, memories with their history, saved sessions. A chat Ember is still
   * answering in is skipped and named.
   */
  async deleteJobTraces(pick: {
    conversations: string[];
    messages: number[];
    memories: string[];
    sessions: string[];
  }): Promise<{ deleted: number; skipped: string[] }> {
    const chats = new Map(
      (await this.db.select().from(t.conversations)).map((c) => [c.id, c] as const),
    );
    const skipped: string[] = [];
    const busy = (id: string) => chats.get(id)?.status === "working";
    let deleted = 0;
    const main = await getSetting(this.db, "main_conversation_id");
    for (const id of pick.conversations) {
      const c = chats.get(id);
      if (!c) continue;
      if (busy(id)) {
        skipped.push(c.title);
        continue;
      }
      await this.db
        .delete(t.conversationMessages)
        .where(eq(t.conversationMessages.conversationId, id));
      await this.db.delete(t.conversations).where(eq(t.conversations.id, id));
      if (main === id) await deleteSetting(this.db, "main_conversation_id");
      deleted += 1;
    }
    if (pick.messages.length) {
      const rows = await this.db
        .select({
          id: t.conversationMessages.id,
          conversationId: t.conversationMessages.conversationId,
        })
        .from(t.conversationMessages)
        .where(inArray(t.conversationMessages.id, pick.messages));
      const free = rows.filter((r) => !busy(r.conversationId));
      for (const r of rows)
        if (busy(r.conversationId) && !skipped.includes(chats.get(r.conversationId)!.title))
          skipped.push(chats.get(r.conversationId)!.title);
      if (free.length) {
        await this.db.delete(t.conversationMessages).where(
          inArray(
            t.conversationMessages.id,
            free.map((r) => r.id),
          ),
        );
        deleted += new Set(free.map((r) => r.conversationId)).size;
      }
    }
    if (pick.memories.length) {
      // Their history goes with them (memory_revisions cascades).
      const gone = await this.db
        .delete(t.memoryEntries)
        .where(inArray(t.memoryEntries.id, pick.memories))
        .returning({ id: t.memoryEntries.id });
      deleted += gone.length;
    }
    if (pick.sessions.length) {
      const gone = await this.db
        .delete(t.memoryTranscripts)
        .where(inArray(t.memoryTranscripts.id, pick.sessions))
        .returning({ id: t.memoryTranscripts.id });
      deleted += gone.length;
    }
    await recordAudit(this.db, {
      actor: "you",
      action: `Deleted ${deleted} item${deleted === 1 ? "" : "s"} kept from a setup job`,
      target: "security",
    });
    return { deleted, skipped };
  }

  /** Forgets a PC: its shared licences, its row (and so its link token) and its icon. */
  private async drop(id: string) {
    await this.onLicences?.(id, []);
    await this.db.delete(t.pcs).where(eq(t.pcs.id, id));
    for (const ext of Object.values(ICON_TYPES)) rmSync(this.iconFile(id, ext), { force: true });
  }

  /** Asks a PC to uninstall Hearth from itself; it answers whether it could. */
  async uninstall(id: string, deleteData: boolean): Promise<{ ok: boolean; message: string }> {
    const row = await this.get(id);
    const link = this.link(id);
    if (!link) throw new PcOfflineError(`${row.name} is offline. Turn it on, then try again.`);
    const answer = await new Promise<{ ok: boolean; message: string }>((resolve) => {
      const timer = setTimeout(
        () => resolve({ ok: false, message: `${row.name} did not answer.` }),
        20_000,
      );
      link.onUninstalling = (ok, message) => {
        clearTimeout(timer);
        resolve({ ok, message });
      };
      link.send({ t: "uninstall", deleteData });
    });
    if (answer.ok) {
      await this.db.delete(t.pcs).where(eq(t.pcs.id, id));
      await recordAudit(this.db, {
        actor: "you",
        action: `Uninstalled Hearth from ${row.name}${deleteData ? " and deleted its data" : ""}`,
        target: `pc:${id}`,
      });
      this.onChange?.();
    }
    return answer;
  }

  closeAll() {
    for (const l of this.links.values()) l.close();
  }
}

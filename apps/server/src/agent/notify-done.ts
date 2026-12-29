import { eq } from "drizzle-orm";
import { APP_NOTICES_HOW } from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";

/**
 * "Ember, notify me when this is done" (owner 12-28: "say hey ember notify me when this task is
 * done", and Ember asks "would you like to be notified?" Yes or No, "if you ignore it it defaults
 * to no").
 *
 * A conversation is told about only when the owner asked for it: Yes on the question the chat
 * shows while Ember works, or the same in their own words. Nothing is kept until then, so a
 * question nobody answers is a No. A yes covers the task under way and ends with it:
 *
 * - The answer is given: the owner hears, with the outcome in one line.
 * - The answer is a plan that waits for their OK: they hear that it waits (only when the answer
 *   took a while, so they may have walked off), and again when the plan has run.
 * - They pressed Stop: nothing is sent, they are right there.
 *
 * It reaches the owner on the "Ember finished a task" destinations (a phone with the Hearth app,
 * where notifications were turned on). When there is none, nothing is promised: the owner is told
 * in one line how to turn them on.
 */

/** A yes that nothing came of is forgotten after this long. */
export const NOTIFY_DONE_KEEP_MS = 48 * 60 * 60_000;
/** An answer that took at least this long may have lost the owner's eye. */
export const WALKED_OFF_MS = 60_000;

export interface DoneNotice {
  conversationId: string;
  title: string;
  outcome: string;
  problem?: boolean;
}

export interface NotifyWhenDoneDeps {
  handle: DbHandle;
  /** Whether "Ember finished a task" reaches anyone now (notify/notifier.ts emberDoneReady). */
  ready: () => Promise<boolean>;
  /** Sends it (notify/notifier.ts announceEmberDone). */
  announce: (notice: DoneNotice) => Promise<boolean>;
  /** What the owner calls their AI (Ember unless renamed). */
  aiName?: () => Promise<string>;
  now?: () => Date;
}

type Armed = Record<string, { at: string; by: "button" | "words" }>;

const KEY = "notify_when_done";

/**
 * An answer as one plain line: no citation marks, no formatting, its first sentence or two. A
 * heading is passed over for the words under it.
 */
export function oneLine(text: string, max = 180): string {
  const lines = text
    .replace(/\s*\[(?:E|C)\d+\]/g, "")
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    .map((l) => ({
      heading: /^\s*#{1,6}\s/.test(l),
      words: l
        .replace(/[*_`#>]+/g, "")
        .replace(/^\s*[-•]\s+/, "")
        .trim(),
    }))
    .filter((l) => l.words);
  const plain = (lines.find((l) => !l.heading) ?? lines[0])?.words;
  if (!plain) return "It is done.";
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return stop > 60 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}...`;
}

export class NotifyWhenDone {
  private readonly now: () => Date;

  constructor(private readonly deps: NotifyWhenDoneDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get db() {
    return this.deps.handle.db;
  }

  /** Kept as a Map: a conversation id is never a property name (no "__proto__" surprises). */
  private async load(): Promise<Map<string, Armed[string]>> {
    const row = await this.db.select().from(t.settings).where(eq(t.settings.key, KEY)).get();
    const oldest = this.now().getTime() - NOTIFY_DONE_KEEP_MS;
    return new Map(
      Object.entries((row?.value ?? {}) as Armed).filter(([, a]) => Date.parse(a.at) >= oldest),
    );
  }

  private async save(all: Map<string, Armed[string]>) {
    const value: Armed = Object.fromEntries(all);
    await this.db
      .insert(t.settings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: t.settings.key, set: { value } });
  }

  private async name() {
    return (await this.deps.aiName?.()) || "Ember";
  }

  /** For the chat: whether the owner already said yes here, and whether a notice can reach them. */
  async state(conversationId: string): Promise<{ on: boolean; ready: boolean }> {
    return {
      on: (await this.load()).has(conversationId),
      ready: await this.deps.ready(),
    };
  }

  /**
   * The owner said yes (the button, or their own words). Nothing is promised when no notice
   * could reach them: `how` is the one line that says how to turn notifications on.
   */
  async arm(
    conversationId: string,
    by: "button" | "words",
  ): Promise<{ on: boolean; how?: string }> {
    if (!(await this.deps.ready())) return { on: false, how: APP_NOTICES_HOW };
    const all = await this.load();
    all.set(conversationId, { at: this.now().toISOString(), by });
    await this.save(all);
    return { on: true };
  }

  /** No after all (or Stop): nothing is sent for this conversation. */
  async disarm(conversationId: string): Promise<void> {
    const all = await this.load();
    if (!all.has(conversationId)) return;
    all.delete(conversationId);
    await this.save(all);
  }

  /**
   * Ember's answer was given. `planOpen`: it left a plan that waits for the owner or is running,
   * so the task is not over. `tookMs`: how long the answer took. Returns whether a notice went.
   */
  async answered(input: {
    conversationId: string;
    text: string;
    problem?: boolean;
    planOpen?: boolean;
    tookMs?: number;
  }): Promise<boolean> {
    const all = await this.load();
    if (!all.has(input.conversationId)) return false;
    const name = await this.name();
    const outcome = oneLine(input.text);
    if (input.planOpen) {
      // The yes stays for the plan's end. They hear now only when they may have walked off.
      if ((input.tookMs ?? 0) < WALKED_OFF_MS) return false;
      return this.deps.announce({
        conversationId: input.conversationId,
        title: `${name} has a plan waiting for your OK`,
        outcome,
      });
    }
    all.delete(input.conversationId);
    await this.save(all);
    return this.deps.announce({
      conversationId: input.conversationId,
      title: input.problem ? `${name} could not finish the task` : `${name} finished a task`,
      outcome,
      ...(input.problem ? { problem: true } : {}),
    });
  }

  /**
   * A plan proposed in the conversation ended. `line`: how it ended, in one line. A plan the
   * owner stopped themselves says nothing (`quiet`): they are right there.
   */
  async planEnded(input: {
    conversationId: string;
    line: string;
    ok: boolean;
    quiet?: boolean;
  }): Promise<boolean> {
    const all = await this.load();
    if (!all.has(input.conversationId)) return false;
    all.delete(input.conversationId);
    await this.save(all);
    if (input.quiet) return false;
    const name = await this.name();
    return this.deps.announce({
      conversationId: input.conversationId,
      title: input.ok ? `${name} finished a task` : `${name}'s plan did not finish`,
      outcome: oneLine(input.line),
      ...(input.ok ? {} : { problem: true }),
    });
  }
}

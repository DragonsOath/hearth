import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import {
  COUNCIL_DEFAULT_ROUNDS,
  COUNCIL_DEFAULT_TEAM,
  COUNCIL_MAX_ROUNDS,
  COUNCIL_MAX_STEPS,
  COUNCIL_MIN_ROUNDS,
  COUNCIL_TEXT_MAX,
  THIS_HOST,
  addressedSeats,
  agentNameProblem,
  agrees,
  cleanAgentName,
  councilLineup,
  councilNames,
  councilProfiles,
  councilSeat,
  devilsAdvocate,
  isCouncilSeatId,
  isEmberPicture,
  isProjectColor,
  listNames,
  objects,
  parseOutsideActions,
  parsePlan,
  planDrafter,
  readTeam,
  seatAgent,
  teamProblem,
  teamSeats,
  type CouncilMessage,
  type CouncilReplyTo,
  type CouncilOutsideAction,
  type CouncilSeatHealth,
  type CouncilSeatId,
  type CouncilSeats,
  type CouncilSeatState,
  type CouncilStep,
  type CouncilStepOwner,
  type CouncilSummary,
  type CouncilView,
  type Job,
  type JobStepInput,
  adminRightsMarker,
} from "@dragon-control/core";
import { ProjectError, slugify, type Projects } from "../engine/projects";
import {
  missingSession,
  requirePastChat,
  SessionError,
  type SessionStores,
} from "../engine/session-picker";
import type { PlannedStep, StepOutcome, StepRun } from "../jobs/operations";
import {
  answerPrompt,
  briefingPrompt,
  objectionPrompt,
  outsidePrompt,
  reviewPrompt,
  roundPrompt,
  seatName,
  synthesisPrompt,
  visibleFor,
  withReplies,
  workPrompt,
  writePrompt,
  type TurnContext,
} from "./prompts";
import type { RoomDocuments } from "../documents/store";
import type { SeatMode, SeatRunners } from "./runners";
import { CouncilStore, type CouncilRow } from "./store";

/**
 * The Council (docs/design/COUNCIL.md): runs the rounds, the plan and the work.
 *
 *   draft -> rounds (1 independent, then debate) -> synthesis -> review -> doing -> done
 *
 * Nothing loops on its own: each discussion has a fixed number of rounds, the plan is drafted
 * once and objected to once, and then it stops for the owner. More debate only happens when the
 * owner sends the plan back, one round at a time. Stop ends every agent run at once.
 *
 * Approvals are never bypassed: an agent in a Council has no way to act outside this computer
 * (council/runners.ts). What it asks for becomes a Hearth plan step (council-outside-action),
 * and only the owner approving that plan runs it.
 */

export class CouncilError extends Error {}

/** The plans (Jobs) the Council needs: make one, and read how one stands. */
export interface CouncilJobs {
  create(input: {
    title: string;
    reason?: string;
    impact?: string;
    steps: JobStepInput[];
    requestedBy: "agent";
  }): Promise<Job>;
  get(id: string): Promise<Job>;
}

export interface CouncilDeps {
  db: DatabaseSync;
  projects: Projects;
  seats: SeatRunners;
  /** Which kinds of agent are installed and signed in. */
  health: () => Promise<CouncilSeatHealth[]>;
  /** An empty folder the chat seats run in (they have no tools, so nothing is read from it). */
  chatDir: string;
  /**
   * Each Council's Documents (documents/store.ts): the owner's files, which every seat can
   * read. The working seats get them as files in the Council's folder; the chat seats get
   * their text with each turn.
   */
  documents?: RoomDocuments;
  /** Where past chats are read from (tests point this at stand-in stores). */
  stores?: SessionStores;
  jobs?: CouncilJobs;
  /** Whether Settings, Security allows Full access (an approved outside action runs with it). */
  fullAccess?: () => Promise<boolean>;
  /** Told after every change, so open pages can catch up. */
  changed?: (id: string) => void;
  /** A seat wrote that its work needs admin rights: the owner is asked in that Council. */
  askAdminRights?: (councilId: string, reason: string) => void;
  timeouts?: { talkMs?: number; workMs?: number };
}

interface Live {
  ctl: AbortController;
  thinking: Map<CouncilSeatId, { what: string; since: string }>;
}

type Next = { go: true } | { go: false; reason?: string };
const GO: Next = { go: true };
const pause = (reason?: string): Next => ({ go: false, ...(reason ? { reason } : {}) });

const clean = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, max);

/** The name a seat goes by in its Council (the owner's choice, or its kind's own name). */
const nameOf = (c: Pick<CouncilRow, "seats">, id: CouncilSeatId) => seatName(c.seats, id);
const list = (c: Pick<CouncilRow, "seats">, ids: readonly CouncilSeatId[]) =>
  listNames(ids.map((id) => nameOf(c, id)));

export interface NewCouncil {
  title?: unknown;
  task?: unknown;
  background?: unknown;
  maxRounds?: unknown;
  /**
   * How many of each kind of agent: {"claude-code": 2, chatgpt: 1}. Two of a kind at most, two
   * to four seats in all. Left out, the team is one of each.
   */
  team?: unknown;
  /**
   * Per seat of that team: a new chat, or a copy of a past one ({mode:"resume",
   * session:"<id>"}). A second seat of a kind is "<kind>-2". Seats left out start new.
   * Each may also carry its name, its picture (one of Ember's, no two seats the same) and, for a
   * resumed seat, knowsMe: true (one seat at most).
   */
  seats?: unknown;
  /** The color of its project on Home. */
  color?: unknown;
}

export class Council {
  readonly store: CouncilStore;
  private readonly live = new Map<string, Live>();
  /** Councils asked to carry on while agents were still answering the owner: started after. */
  private readonly wanted = new Set<string>();
  /** Loops in flight, so tests and shutdown can wait for them. */
  private readonly loops = new Set<Promise<void>>();

  constructor(private readonly deps: CouncilDeps) {
    this.store = new CouncilStore(deps.db);
    this.store.recover();
  }

  /** Resolves once nothing is running (tests). */
  async idle(): Promise<void> {
    while (this.loops.size) await Promise.all([...this.loops]);
  }

  stopAll() {
    for (const l of this.live.values()) l.ctl.abort();
  }

  private changed(id: string) {
    try {
      this.deps.changed?.(id);
    } catch {
      /* a listener never stops the Council */
    }
  }

  private note(c: { id: string; round?: number }, body: string): CouncilMessage {
    const m = this.store.say(c.id, { author: "system", kind: "note", body });
    this.changed(c.id);
    return m;
  }

  private need(id: string): CouncilRow {
    const c = this.store.get(id);
    if (!c) throw new CouncilError("That Council does not exist any more.");
    return c;
  }

  /* ---------- Seats ---------- */

  health(): Promise<CouncilSeatHealth[]> {
    return this.deps.health();
  }

  /** A seat's choice from the owner: a new chat, or a copy of a past chat on this PC. */
  private seatState(seat: CouncilSeatId, v: unknown): CouncilSeatState {
    const o = (v && typeof v === "object" ? v : {}) as {
      mode?: unknown;
      session?: unknown;
      name?: unknown;
      image?: unknown;
      knowsMe?: unknown;
    };
    if (o.image !== undefined && o.image !== null && !isEmberPicture(o.image))
      throw new CouncilError("That picture is not one of Ember's.");
    const name = cleanAgentName(o.name);
    const look = {
      ...(name ? { name } : {}),
      ...(isEmberPicture(o.image) ? { image: o.image } : {}),
    };
    if (o.mode !== "resume") {
      if (o.knowsMe === true)
        throw new CouncilError(
          "Only a seat resumed from a past chat can be the one that knows you: that chat is where it knows you from.",
        );
      return { mode: "new", ...look };
    }
    const chat = requirePastChat(councilSeat(seat).cli, String(o.session ?? ""), this.deps.stores);
    return {
      mode: "resume",
      source: { id: chat.id, title: chat.title, folder: chat.folder },
      session: null,
      ...look,
      ...(o.knowsMe === true ? { knowsMe: true } : {}),
    };
  }

  /**
   * A Council's seats as they are kept: every one with a name and a picture of its own (a seat the
   * owner gave neither gets its kind's name and the first picture still free), and one seat at
   * most that knows the owner. Refuses, in plain words, what cannot be told apart.
   */
  private settleSeats(seats: CouncilSeats): CouncilSeats {
    const lineup = councilLineup(seats);
    const names: string[] = [];
    const pictures = new Set<string>();
    for (const id of lineup) {
      const state = seats[id]!;
      if (state.name) {
        const problem = agentNameProblem(state.name, names);
        if (problem) throw new CouncilError(problem);
      }
      if (state.image) {
        if (pictures.has(state.image))
          throw new CouncilError("Two seats cannot wear the same picture. Pick another for one.");
        pictures.add(state.image);
      }
      names.push(state.name ?? councilSeat(id).name);
    }
    // A name the owner chose must not be another seat's own kind name either ("Codex" for Claude).
    const taken = new Set<string>();
    for (const n of names) {
      if (taken.has(n.toLowerCase()))
        throw new CouncilError(`Two agents cannot both be called ${n}.`);
      taken.add(n.toLowerCase());
    }
    if (lineup.filter((id) => seats[id]!.knowsMe).length > 1)
      throw new CouncilError("Only one seat can be the one that knows you.");
    const profiles = councilProfiles(seats);
    return Object.fromEntries(
      lineup.map((id) => {
        const p = profiles.find((x) => x.id === id)!;
        return [id, { ...seats[id]!, name: p.name, image: p.image }];
      }),
    ) as CouncilSeats;
  }

  /** The seats taking part now: installed, signed in, and not stopped by a problem of their own. */
  private async present(c: CouncilRow): Promise<CouncilSeatId[]> {
    const health = await this.deps.health();
    return councilLineup(c.seats).filter(
      (id) =>
        health.find((h) => h.agent === seatAgent(id))?.ready !== false &&
        !c.seats[id]?.problem &&
        this.deps.seats(id) !== null,
    );
  }

  /** Says once who is sitting out and why, each time that changes. */
  private async announceAbsent(c: CouncilRow, present: CouncilSeatId[]) {
    const absent = councilLineup(c.seats).filter((id) => !present.includes(id));
    const key = absent.join(",");
    if (this.absentSaid.get(c.id) === key) return;
    this.absentSaid.set(c.id, key);
    if (!absent.length) return;
    const health = await this.deps.health();
    const why = new Map<string, CouncilSeatId[]>();
    for (const id of absent) {
      const reason =
        c.seats[id]?.problem ??
        health.find((h) => h.agent === seatAgent(id))?.reason ??
        `${councilSeat(id).cli === "claude" ? "Claude Code" : "Codex"} is not installed on this computer.`;
      why.set(reason, [...(why.get(reason) ?? []), id]);
    }
    for (const [reason, ids] of why)
      this.note(
        c,
        `${list(c, ids)} ${ids.length > 1 ? "are" : "is"} sitting out: ${reason} The Council goes on with ${present.length ? list(c, present) : "nobody"}.`,
      );
  }
  private readonly absentSaid = new Map<string, string>();

  /* ---------- Reading ---------- */

  summaries(): CouncilSummary[] {
    return this.store.list().map((c) => ({
      id: c.id,
      title: c.title,
      project: c.project,
      team: councilLineup(c.seats),
      phase: c.phase,
      round: c.round,
      maxRounds: c.maxRounds,
      running: this.live.has(c.id),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));
  }

  async view(id: string): Promise<CouncilView> {
    await this.syncActions(id).catch(() => undefined);
    const c = this.need(id);
    const live = this.live.get(id);
    let folder: string;
    try {
      folder = this.deps.projects.get(c.project).path;
    } catch {
      folder = "";
    }
    return {
      id: c.id,
      title: c.title,
      project: c.project,
      team: councilLineup(c.seats),
      phase: c.phase,
      round: c.round,
      maxRounds: c.maxRounds,
      running: Boolean(live),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      task: c.task,
      background: c.background,
      folder,
      seats: c.seats,
      steps: c.steps,
      ...(c.draftedBy ? { draftedBy: c.draftedBy } : {}),
      actions: c.actions,
      messages: this.store.messages(id),
      thinking: live ? [...live.thinking].map(([seat, t]) => ({ seat, ...t })) : [],
      ...(!live && c.stopped ? { stopped: c.stopped } : {}),
    };
  }

  /* ---------- The owner's moves ---------- */

  create(input: NewCouncil): CouncilRow {
    const title = clean(input.title, COUNCIL_TEXT_MAX.title);
    const task = clean(input.task, COUNCIL_TEXT_MAX.task);
    if (!title) throw new CouncilError("Give the Council a title.");
    if (!task) throw new CouncilError("Say what the task is.");
    const rounds = Number(input.maxRounds ?? COUNCIL_DEFAULT_ROUNDS);
    const maxRounds = Number.isInteger(rounds)
      ? Math.min(Math.max(rounds, COUNCIL_MIN_ROUNDS), COUNCIL_MAX_ROUNDS)
      : COUNCIL_DEFAULT_ROUNDS;
    // The team: how many of each kind. Each seat is its own agent with its own conversation.
    const team = input.team === undefined ? { ...COUNCIL_DEFAULT_TEAM } : readTeam(input.team);
    if (!team) throw new CouncilError("Say how many of each agent you want: 0, 1 or 2.");
    const unfit = teamProblem(team);
    if (unfit) throw new CouncilError(unfit);
    const lineup = teamSeats(team);
    const asked = (input.seats && typeof input.seats === "object" ? input.seats : {}) as Record<
      string,
      unknown
    >;
    // A past chat chosen for a seat that is not in the team would be dropped without a word.
    for (const [k, v] of Object.entries(asked))
      if ((v as { mode?: unknown } | null)?.mode === "resume" && !lineup.some((id) => id === k))
        throw new CouncilError(
          `${isCouncilSeatId(k) ? councilSeat(k).name : "That seat"} is not in this team, so it cannot resume a past chat.`,
        );
    let seats: CouncilSeats;
    try {
      seats = this.settleSeats(
        Object.fromEntries(lineup.map((id) => [id, this.seatState(id, asked[id])])) as CouncilSeats,
      );
    } catch (e) {
      if (e instanceof SessionError) throw new CouncilError(e.message);
      throw e;
    }
    // Its own War Room project: a folder with its own history. Only the title goes into the
    // folder; the task and the background stay in Hearth's database.
    const base = slugify(`council ${title}`) || "council";
    let slug = base;
    for (let n = 2; this.deps.projects.has(slug); n++) slug = `${base.slice(0, 36)}-${n}`;
    try {
      this.deps.projects.create(
        title,
        `A Council's shared work: ${title}.`,
        slug,
        isProjectColor(input.color) ? input.color : undefined,
      );
    } catch (e) {
      if (e instanceof ProjectError) throw new CouncilError(e.message);
      throw e;
    }
    const c = this.store.create({
      title,
      task,
      background: clean(input.background, COUNCIL_TEXT_MAX.background),
      project: slug,
      maxRounds,
      seats,
    });
    this.changed(c.id);
    return c;
  }

  /** Start the discussion, or pick it up where it stopped. */
  start(id: string): void {
    const c = this.need(id);
    if (c.phase === "review")
      throw new CouncilError(
        "The plan waits for your decision: approve it, edit it, or send it back.",
      );
    if (c.phase === "done") throw new CouncilError("This Council has finished.");
    if (c.phase === "draft") this.store.update(id, { phase: "rounds", round: 1 });
    this.drive(id);
  }

  stop(id: string): void {
    this.need(id);
    this.live.get(id)?.ctl.abort();
  }

  /**
   * The owner speaks. Agents see it on their next turn; when nothing is running, the ones addressed
   * answer now. That includes before the Council starts (12-24, the owner asked a seat about
   * himself before pressing Start and heard nothing): the seats answer, the phase stays "draft",
   * no round starts, and the message is in the transcript of round 1 when Start is pressed.
   */
  post(id: string, text: unknown, reply?: unknown): CouncilMessage {
    const c = this.need(id);
    const body = clean(text, COUNCIL_TEXT_MAX.message);
    if (!body) throw new CouncilError("Type a message first.");
    const replyTo = this.replyOf(id, reply);
    const m = this.store.say(id, {
      author: "owner",
      kind: "owner",
      body,
      round: 0,
      ...(replyTo ? { replyTo } : {}),
    });
    this.changed(id);
    if (!this.live.has(id)) {
      const lineup = councilLineup(c.seats);
      const named = addressedSeats(body, lineup, councilNames(c.seats));
      // A reply is for the agent who wrote what it answers, as if he had named it.
      const asked = replyTo
        ? this.store.messages(id).find((x) => x.id === replyTo.id)?.author
        : undefined;
      if (asked && isCouncilSeatId(asked) && lineup.includes(asked) && !named.includes(asked))
        named.push(asked);
      if (named.length || body.includes("?")) this.answer(id, named);
    }
    return m;
  }

  /**
   * What an owner's reply answers, checked: an agent's message in this Council, and when he picked
   * one question, words that are really in it. Nothing given is a plain message.
   */
  private replyOf(id: string, v: unknown): CouncilReplyTo | undefined {
    if (v === undefined || v === null) return undefined;
    const o = (typeof v === "object" ? v : {}) as Record<string, unknown>;
    const n = Number(o.id);
    const original = Number.isInteger(n)
      ? this.store.messages(id).find((m) => m.id === n)
      : undefined;
    if (!original || original.author === "owner" || original.author === "system")
      throw new CouncilError("That message is not one of the agents' messages in this Council.");
    if (o.quote === undefined || o.quote === null || o.quote === "") return { id: n };
    const quote = clean(o.quote, COUNCIL_TEXT_MAX.quote).replace(/\s+/g, " ");
    if (!quote || !original.body.replace(/\s+/g, " ").includes(quote))
      throw new CouncilError("That question is not in the message it quotes.");
    return { id: n, quote };
  }

  /** Change one seat before the Council starts, or after its past chat could not be opened. */
  setSeat(id: string, seat: unknown, v: unknown): void {
    const c = this.need(id);
    if (!isCouncilSeatId(seat) || !c.seats[seat])
      throw new CouncilError("That seat is not in this Council.");
    if (this.live.has(id)) throw new CouncilError("Stop the Council before changing a seat.");
    try {
      const now = c.seats[seat];
      const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
      // What the owner did not send stays as it was: its name and picture, the chat it came from
      // (so "Knows me" can be switched without picking the chat again), and whether it knows them.
      // Another chat is another memory: the mark does not follow the seat to it.
      const same = o.mode === undefined || (o.mode === "resume" && o.session === undefined);
      const asked = {
        name: now.name,
        image: now.image,
        ...(same ? { mode: now.mode, session: now.source?.id } : {}),
        ...(now.knowsMe && same ? { knowsMe: true } : {}),
        ...o,
      };
      // The seat that knows the owner is one seat: marking another moves the mark.
      const others = Object.fromEntries(
        Object.entries(c.seats).map(([k, st]) => {
          if (k === seat || asked.knowsMe !== true || !st.knowsMe) return [k, st];
          const { knowsMe: _moved, ...rest } = st;
          return [k, rest];
        }),
      ) as CouncilSeats;
      const next = this.seatState(seat, asked);
      // Its own copy of the same chat, already made, is kept: only a new choice starts over.
      const kept =
        same && now.mode === "resume" && next.mode === "resume"
          ? { session: now.session ?? null, ...(now.seen !== undefined ? { seen: now.seen } : {}) }
          : {};
      this.store.update(id, {
        seats: this.settleSeats({ ...others, [seat]: { ...next, ...kept } }),
      });
    } catch (e) {
      if (e instanceof SessionError) throw new CouncilError(e.message);
      throw e;
    }
    this.absentSaid.delete(id);
    this.changed(id);
  }

  private planFrom(
    v: unknown,
    lineup: readonly CouncilSeatId[],
    o: { skips?: boolean } = {},
  ): CouncilStep[] {
    if (!Array.isArray(v) || !v.length) throw new CouncilError("A plan needs at least one step.");
    if (v.length > COUNCIL_MAX_STEPS)
      throw new CouncilError(`A plan has at most ${COUNCIL_MAX_STEPS} steps.`);
    return v.map((s: { owner?: unknown; text?: unknown; outside?: unknown; skip?: unknown }, i) => {
      const owner = s?.owner;
      if (owner !== "you" && !(isCouncilSeatId(owner) && lineup.includes(owner)))
        throw new CouncilError(`Step ${i + 1} needs an owner from this Council.`);
      const text = clean(s?.text, 500);
      if (!text) throw new CouncilError(`Step ${i + 1} is empty.`);
      // Approving step by step (12-24): a step he skipped keeps its number, stays in the plan
      // for him to see, and is never run.
      const skipped = o.skips === true && s?.skip === true;
      return {
        n: i + 1,
        owner: owner as CouncilStepOwner,
        text,
        outside: s?.outside === true,
        status: skipped ? ("skipped" as const) : ("waiting" as const),
        ...(skipped ? { result: "You skipped this." } : {}),
      };
    });
  }

  /** The owner's edited plan, while it waits for their decision. */
  editPlan(id: string, steps: unknown): void {
    const c = this.need(id);
    if (c.phase !== "review")
      throw new CouncilError("The plan can be edited while it waits for you.");
    this.store.update(id, { steps: this.planFrom(steps, councilLineup(c.seats)) });
    this.note(c, "You edited the plan.");
  }

  /** The owner approves the plan (as shown, or as they edited it): the work starts. */
  approve(id: string, steps?: unknown): void {
    const c = this.need(id);
    if (c.phase !== "review") throw new CouncilError("There is no plan waiting for your approval.");
    const plan =
      steps !== undefined
        ? this.planFrom(steps, councilLineup(c.seats), { skips: true })
        : this.need(id).steps;
    if (!plan.length) throw new CouncilError("The plan has no steps to approve.");
    const kept = plan.filter((s) => s.status !== "skipped").length;
    if (!kept) throw new CouncilError("Keep at least one step to approve, or send the plan back.");
    if (steps !== undefined) this.store.update(id, { steps: plan });
    this.store.update(id, { phase: "doing", stopped: null });
    const left = plan.length - kept;
    this.note(
      c,
      left
        ? `You approved ${kept} of ${plan.length} steps and skipped ${left}. The work starts now, one step at a time.`
        : "You approved the plan. The work starts now, one step at a time.",
    );
    this.drive(id);
  }

  /** The owner sends the plan back: one more round of debate with their note, then a new draft. */
  sendBack(id: string, note: unknown): void {
    const c = this.need(id);
    if (c.phase !== "review") throw new CouncilError("There is no plan to send back.");
    const body = clean(note, COUNCIL_TEXT_MAX.message);
    this.store.say(id, {
      author: "owner",
      kind: "owner",
      body: body ? `I am sending the plan back: ${body}` : "I am sending the plan back. Try again.",
    });
    const round = c.round + 1;
    this.store.update(id, {
      phase: "rounds",
      round,
      // One more round, never more: the cap moves with it.
      maxRounds: Math.max(c.maxRounds, round),
      attempt: c.attempt + 1,
      steps: [],
      stopped: null,
    });
    this.drive(id);
  }

  /** The owner's own step: done, or skipped. */
  stepDone(id: string, n: number, how: "done" | "skipped"): void {
    const c = this.need(id);
    const step = c.steps.find((s) => s.n === n);
    if (!step || step.status !== "yours")
      throw new CouncilError("That step is not waiting for you.");
    this.store.patchStep(id, n, {
      status: how,
      result: how === "done" ? "You did this." : "You skipped this.",
    });
    this.note(c, `You marked step ${n} as ${how}.`);
    this.drive(id);
  }

  /** An outside action Hearth may not run: the owner did it by hand, or dropped it. */
  actionByHand(id: string, actionId: string, how: "done" | "declined"): void {
    const c = this.need(id);
    const a = c.actions.find((x) => x.id === actionId);
    if (!a || a.status !== "yours") throw new CouncilError("That action is not waiting for you.");
    this.store.patchAction(id, actionId, {
      status: how,
      result: how === "done" ? "You did this yourself." : "You dropped this.",
    });
    this.note(c, how === "done" ? `You did it yourself: ${a.what}` : `You dropped: ${a.what}`);
    this.drive(id);
  }

  /** Whether there is such a Council. */
  has(id: string): boolean {
    return Boolean(this.store.get(id));
  }

  /**
   * The Council's Documents changed: Hearth's copies in its project folder are brought up to
   * date, so a working seat finds them there on its next turn.
   */
  documentsChanged(id: string): void {
    const c = this.store.get(id);
    if (!c) return;
    this.mirrorDocuments(c);
    this.changed(id);
  }

  private mirrorDocuments(c: CouncilRow): void {
    if (!this.deps.documents || !this.deps.projects.has(c.project)) return;
    try {
      this.deps.documents.mirror(
        { kind: "council", id: c.id },
        this.deps.projects.get(c.project).path,
      );
    } catch {
      /* a copy that cannot be made never stops the Council: the seat says what it could not find */
    }
  }

  /** Removes the Council from Hearth, with Hearth's copies of its Documents. Its project folder and files stay. */
  remove(id: string): void {
    this.need(id);
    this.live.get(id)?.ctl.abort();
    try {
      this.deps.documents?.removeRoom({ kind: "council", id });
    } catch {
      /* the Council still goes; what is left is only Hearth's own copies */
    }
    this.store.remove(id);
    this.absentSaid.delete(id);
    this.changed(id);
  }

  /* ---------- One turn of one seat ---------- */

  private cwdFor(c: CouncilRow, seat: CouncilSeatId): string {
    if (councilSeat(seat).kind === "chat") {
      mkdirSync(this.deps.chatDir, { recursive: true });
      return this.deps.chatDir;
    }
    return this.deps.projects.get(c.project).path;
  }

  /**
   * Runs one seat once. `build` makes its prompt from the messages it may see; a seat resumed
   * from a past chat starts from a copy of it, then continues its own copy with only what is new.
   */
  private async turn(
    id: string,
    live: Live,
    seat: CouncilSeatId,
    mode: SeatMode,
    what: string,
    build: (t: Omit<TurnContext, "council" | "seat" | "present">, c: CouncilRow) => string,
    opts: { independentRound?: number } = {},
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const runner = this.deps.seats(seat);
    const called = () => seatName(this.store.get(id)?.seats ?? {}, seat);
    if (!runner) return { ok: false, error: `${called()}'s program is not installed here.` };
    live.thinking.set(seat, { what, since: new Date().toISOString() });
    this.changed(id);
    try {
      const run = async (fresh: boolean) => {
        const c = this.need(id);
        const state: CouncilSeatState = c.seats[seat] ?? { mode: "new" };
        const resumed = state.mode === "resume" && Boolean(state.source);
        const own = resumed && !fresh ? (state.session ?? null) : null;
        // The Council's Documents: files in the folder for a seat that can open them, their
        // text in the turn for one that cannot. A seat that continues its own chat already
        // holds what it was given, so it gets them again only when they changed.
        const room = { kind: "council" as const, id };
        const doer = councilSeat(seat).kind === "doer";
        const docs = this.deps.documents;
        if (docs && doer) this.mirrorDocuments(c);
        const docsNow = docs?.version(room) ?? "";
        const documents =
          docs && !(own && state.docs === docsNow)
            ? {
                note: docs.instructions(room, { canOpenFiles: doer }),
                text: doer ? "" : docs.chatText(room),
              }
            : undefined;
        const all = this.store.messages(id);
        const messages = withReplies(
          visibleFor(seat, all, {
            ...opts,
            ...(own && state.seen !== undefined ? { since: state.seen } : {}),
          }),
          all,
          c.seats,
        );
        const prompt = build(
          {
            messages,
            ...(resumed ? { resumed: own ? ("later" as const) : ("first" as const) } : {}),
            ...(documents ? { documents } : {}),
          },
          c,
        );
        const res = await runner.run({
          seat,
          name: nameOf(c, seat),
          mode,
          prompt,
          cwd: this.cwdFor(c, seat),
          ...(resumed && !own ? { fork: state.source!.id } : {}),
          resume: own,
          persist: resumed,
          signal: live.ctl.signal,
          timeoutMs:
            mode === "talk"
              ? (this.deps.timeouts?.talkMs ?? 10 * 60_000)
              : (this.deps.timeouts?.workMs ?? 30 * 60_000),
        });
        return { res, resumed, own, seen: all.at(-1)?.id ?? 0, state, docsNow };
      };
      let r = await run(false);
      // Its own copy could not be continued (removed, or too old): start again from the original.
      if (
        r.own &&
        r.res.errorKind &&
        r.res.errorKind !== "cancelled" &&
        missingSession(`${r.res.error} ${r.res.stderr}`)
      ) {
        this.store.patchSeat(id, seat, { session: null, seen: undefined, docs: undefined });
        r = await run(true);
      }
      const { res } = r;
      const text = res.result.trim();
      if (res.errorKind || !text) {
        if (res.errorKind === "cancelled") return { ok: false, error: "stopped" };
        const detail = `${res.error} ${res.stderr}`;
        if (r.resumed && missingSession(detail)) {
          const problem = `The past chat "${r.state.source!.title}" is not on this PC any more, so ${called()} could not join from it. Pick another chat for this seat, or switch it to a new one.`;
          this.store.patchSeat(id, seat, { problem });
          return { ok: false, error: problem };
        }
        const why =
          res.errorKind === "auth"
            ? "it is signed out"
            : res.errorKind === "limit"
              ? "it reached its usage limit"
              : res.errorKind === "timeout"
                ? "it took too long"
                : (res.error || "it gave no answer").split("\n")[0]!.slice(0, 200);
        return { ok: false, error: `${called()} could not answer: ${why}.` };
      }
      // A seat that needs administrator rights says so in one line; Hearth asks the owner, who
      // answers with Yes or No in this room. The line itself grants nothing.
      const rights = adminRightsMarker(text);
      if (rights) this.deps.askAdminRights?.(id, rights);
      if (r.resumed)
        this.store.patchSeat(id, seat, {
          ...(res.sessionId ? { session: res.sessionId } : {}),
          seen: r.seen,
          docs: r.docsNow,
        });
      return { ok: true, text };
    } finally {
      live.thinking.delete(seat);
      this.changed(id);
    }
  }

  /* ---------- The loop ---------- */

  private drive(id: string) {
    // Agents are answering the owner right now: the Council carries on as soon as they finish.
    if (this.live.has(id)) return void this.wanted.add(id);
    this.wanted.delete(id);
    const live: Live = { ctl: new AbortController(), thinking: new Map() };
    this.live.set(id, live);
    this.store.update(id, { running: true, stopped: null });
    this.changed(id);
    const loop = (async () => {
      let reason: string | undefined;
      try {
        for (;;) {
          if (live.ctl.signal.aborted) break;
          const c = this.store.get(id);
          if (!c) return;
          const next = await this.advance(c, live);
          if (!next.go) {
            reason = next.reason;
            break;
          }
        }
      } catch (e) {
        reason = `Something went wrong: ${(e as Error).message}`;
      } finally {
        this.live.delete(id);
        this.wanted.delete(id);
        if (this.store.get(id)) {
          this.store.update(id, {
            running: false,
            stopped: live.ctl.signal.aborted
              ? "You stopped the Council. Press Continue to pick it up where it was."
              : (reason ?? null),
          });
          this.changed(id);
        }
      }
    })();
    this.loops.add(loop);
    void loop.finally(() => this.loops.delete(loop));
  }

  private advance(c: CouncilRow, live: Live): Promise<Next> {
    switch (c.phase) {
      case "rounds":
        return this.runRound(c, live);
      case "synthesis":
        return this.runSynthesis(c, live);
      case "doing":
        return this.runStep(c, live);
      default:
        return Promise.resolve(pause());
    }
  }

  private async runRound(c: CouncilRow, live: Live): Promise<Next> {
    const present = await this.present(c);
    await this.announceAbsent(c, present);
    if (!present.length)
      return pause("No agent can take part right now. Fix a seat, then press Continue.");
    const round = Math.max(c.round, 1);
    if (round === 1) {
      const told = await this.brief(c, live, present);
      if (!told) return pause();
    }
    const devil = devilsAdvocate(round, present);
    // Everyone answers what stood at the start of the round, at the same time. In round 1 the
    // others' plans are also filtered out (visibleFor), so each plan is its author's own.
    const results = await Promise.all(
      present.map(async (seat) => {
        const r = await this.turn(
          c.id,
          live,
          seat,
          "talk",
          round === 1
            ? "writing its own plan"
            : seat === devil
              ? "arguing the other side"
              : "debating",
          (t, now) => roundPrompt({ ...t, council: now, seat, present }, round, seat === devil),
          round === 1 ? { independentRound: 1 } : {},
        );
        return { seat, r };
      }),
    );
    if (live.ctl.signal.aborted) return pause();
    // Said together once all are in, in seat order: nobody's reply was written after reading
    // another's from the same round.
    let said = 0;
    let agreed = 0;
    for (const { seat, r } of results) {
      if (!r.ok) {
        this.note(c, r.error);
        continue;
      }
      said++;
      if (agrees(r.text)) agreed++;
      this.store.say(c.id, {
        author: seat,
        kind: round === 1 ? "proposal" : "critique",
        round,
        body: r.text,
        devil: seat === devil,
      });
    }
    this.changed(c.id);
    if (!said) return pause("No agent answered this round. Press Continue to try it again.");
    if (round >= 2 && agreed === said) {
      this.note(c, `Everyone agrees after round ${round}. Next: one plan, written down.`);
      this.store.update(c.id, { phase: "synthesis" });
      return GO;
    }
    if (round >= c.maxRounds) {
      this.note(
        c,
        `That was round ${round} of ${c.maxRounds}, the last one. Next: one plan, written down.`,
      );
      this.store.update(c.id, { phase: "synthesis" });
      return GO;
    }
    this.store.update(c.id, { round: round + 1 });
    return GO;
  }

  /**
   * Before round 1, the seat that knows the owner tells the others what matters about them for
   * this task, once, so the first plans are already written for this owner. A Council without such
   * a seat, or one whose seat is sitting out, goes straight to the plans. False when it was stopped.
   */
  private async brief(c: CouncilRow, live: Live, present: CouncilSeatId[]): Promise<boolean> {
    const knower = councilProfiles(c.seats).find((p) => p.knowsMe);
    if (!knower || !present.includes(knower.id)) return true;
    if (this.store.messages(c.id).some((m) => m.kind === "briefing")) return true;
    const r = await this.turn(
      c.id,
      live,
      knower.id,
      "talk",
      "telling the others about you",
      (t, now) => briefingPrompt({ ...t, council: now, seat: knower.id, present }),
    );
    if (live.ctl.signal.aborted) return false;
    if (r.ok) this.store.say(c.id, { author: knower.id, kind: "briefing", body: r.text });
    else this.note(c, r.error);
    this.changed(c.id);
    return true;
  }

  private async runSynthesis(c: CouncilRow, live: Live): Promise<Next> {
    const present = await this.present(c);
    await this.announceAbsent(c, present);
    if (!present.length)
      return pause("No agent can draft the plan right now. Fix a seat, then press Continue.");
    // The drafter rotates; a draft with no readable steps passes the pen to the next seat.
    let steps: CouncilStep[] = [];
    let drafter: CouncilSeatId | undefined;
    for (let pass = 0; pass < present.length && !steps.length; pass++) {
      drafter = planDrafter(c.attempt + pass, present)!;
      const who = drafter;
      const r = await this.turn(c.id, live, who, "talk", "drafting the plan", (t, now) =>
        synthesisPrompt({ ...t, council: now, seat: who, present }),
      );
      if (live.ctl.signal.aborted) return pause();
      if (!r.ok) {
        this.note(c, r.error);
        continue;
      }
      this.store.say(c.id, { author: who, kind: "synthesis", body: r.text, round: c.round });
      steps = parsePlan(r.text, councilLineup(c.seats), councilNames(c.seats));
      if (!steps.length)
        this.note(c, `${nameOf(c, who)}'s draft had no numbered steps Hearth could read.`);
    }
    if (!steps.length || !drafter)
      return pause("No agent produced a plan with numbered steps. Press Continue to try again.");
    this.store.update(c.id, { steps, draftedBy: drafter });
    this.changed(c.id);
    // The others may object once, all at the same time.
    const others = present.filter((s) => s !== drafter);
    const replies = await Promise.all(
      others.map(async (seat) => ({
        seat,
        r: await this.turn(c.id, live, seat, "talk", "reading the plan", (t, now) =>
          objectionPrompt({ ...t, council: now, seat, present }),
        ),
      })),
    );
    if (live.ctl.signal.aborted) return pause();
    for (const { seat, r } of replies) {
      if (!r.ok) this.note(c, r.error);
      else
        this.store.say(c.id, {
          author: seat,
          kind: "objection",
          body: objects(r.text) ? r.text : "No objection.",
          round: c.round,
        });
    }
    this.store.update(c.id, { phase: "review" });
    this.note(c, "The plan is ready. Approve it, edit it, or send it back.");
    return pause();
  }

  private async runStep(c: CouncilRow, live: Live): Promise<Next> {
    await this.syncActions(c.id);
    c = this.need(c.id);
    const step = c.steps.find((s) => !["done", "skipped", "failed"].includes(s.status));
    if (!step) {
      const failed = c.steps.filter((s) => s.status === "failed").length;
      this.store.update(c.id, { phase: "done" });
      this.note(
        c,
        failed
          ? `The plan is finished, with ${failed} step${failed > 1 ? "s" : ""} that did not work.`
          : "Every step is finished.",
      );
      return pause();
    }
    if (step.status === "yours") return pause(`Step ${step.n} is yours. Mark it done when it is.`);
    if (step.status === "needs-approval") {
      const open = c.actions.filter((a) => a.step === step.n);
      if (open.some((a) => a.status === "pending" || a.status === "running"))
        return pause(`Step ${step.n} waits for your approval.`);
      if (open.some((a) => a.status === "yours"))
        return pause(`Step ${step.n} has something only you can do.`);
      const bad = open.find((a) => a.status === "failed");
      const no = open.every((a) => a.status === "declined");
      this.store.patchStep(c.id, step.n, {
        status: bad ? "failed" : no ? "skipped" : "done",
        result: bad ? (bad.result ?? "It did not work.") : no ? "You declined it." : "Done.",
      });
      return GO;
    }
    if (step.owner === "you") {
      this.store.patchStep(c.id, step.n, { status: "yours" });
      this.note(c, `Step ${step.n} is yours: ${step.text}`);
      return pause(`Step ${step.n} is yours. Mark it done when it is.`);
    }
    const seat = step.owner;
    const present = await this.present(c);
    await this.announceAbsent(c, present);
    if (!present.includes(seat))
      return pause(
        `Step ${step.n} belongs to ${nameOf(c, seat)}, which is sitting out. Fix that seat, then press Continue.`,
      );
    this.store.patchStep(c.id, step.n, { status: "working" });
    this.changed(c.id);
    const doer = councilSeat(seat).kind === "doer";
    const r = await this.turn(
      c.id,
      live,
      seat,
      doer ? "work" : "talk",
      `working on step ${step.n}`,
      (t, now) => (doer ? workPrompt : writePrompt)({ ...t, council: now, seat, present }, step),
    );
    if (live.ctl.signal.aborted) {
      this.store.patchStep(c.id, step.n, { status: "waiting" });
      return pause();
    }
    if (!r.ok) {
      this.store.patchStep(c.id, step.n, { status: "waiting" });
      this.note(c, r.error);
      return pause(`Step ${step.n} did not finish. Press Continue to try it again.`);
    }
    this.store.say(c.id, { author: seat, kind: "work", body: r.text, step: step.n });
    this.changed(c.id);
    // What it asked to do outside this computer: never done here, always a plan step first.
    const asked = parseOutsideActions(r.text);
    if (step.outside && !asked.length)
      asked.push({ what: step.text, content: r.text.slice(0, 4000) });
    // The chat seats read the result (whichever of them did not write it). A team with no chat
    // seat still gets a second pair of eyes: its other doers read it, without changing anything.
    const others = present.filter((s) => s !== seat);
    const chats = others.filter((s) => councilSeat(s).kind === "chat");
    const reviewers = chats.length ? chats : others;
    const reviews = await Promise.all(
      reviewers.map(async (rev) => ({
        rev,
        r: await this.turn(c.id, live, rev, "talk", `reviewing step ${step.n}`, (t, now) =>
          reviewPrompt({ ...t, council: now, seat: rev, present }, step),
        ),
      })),
    );
    for (const { rev, r: rr } of reviews)
      if (rr.ok) this.store.say(c.id, { author: rev, kind: "review", body: rr.text, step: step.n });
    if (live.ctl.signal.aborted) {
      // The work itself is done and kept; only its reviews were cut short.
      this.store.patchStep(c.id, step.n, { status: "done", result: "Done (reviews stopped)." });
      return pause();
    }
    if (asked.length) {
      for (const a of asked) await this.proposeOutside(c, step, seat, a);
      this.store.patchStep(c.id, step.n, { status: "needs-approval" });
      this.changed(c.id);
      return GO;
    }
    this.store.patchStep(c.id, step.n, { status: "done", result: "Done." });
    this.changed(c.id);
    return GO;
  }

  /** Answers to the owner's message from the seats it names (or all of them), outside the plan. */
  private answer(id: string, named: CouncilSeatId[]) {
    if (this.live.has(id)) return;
    const live: Live = { ctl: new AbortController(), thinking: new Map() };
    this.live.set(id, live);
    this.changed(id);
    const loop = (async () => {
      try {
        const c = this.need(id);
        const present = await this.present(c);
        const seats = named.length ? named.filter((s) => present.includes(s)) : present;
        const missing = named.filter((s) => !present.includes(s));
        if (missing.length) this.note(c, `${list(c, missing)} cannot answer: sitting out.`);
        const replies = await Promise.all(
          seats.map(async (seat) => ({
            seat,
            r: await this.turn(id, live, seat, "talk", "answering you", (t, now) =>
              answerPrompt({ ...t, council: now, seat, present }),
            ),
          })),
        );
        for (const { seat, r } of replies) {
          if (!r.ok) {
            if (r.error !== "stopped") this.note(c, r.error);
          } else if (!/^nothing to add\.?$/i.test(r.text))
            this.store.say(id, { author: seat, kind: "answer", body: r.text });
        }
      } catch {
        /* the owner's message is kept either way */
      } finally {
        this.live.delete(id);
        this.changed(id);
        // Approved, continued or sent back while they were answering: now it starts.
        if (this.wanted.delete(id) && !live.ctl.signal.aborted && this.store.get(id))
          this.drive(id);
      }
    })();
    this.loops.add(loop);
    void loop.finally(() => this.loops.delete(loop));
  }

  /* ---------- Outside actions: always a Hearth plan step the owner approves ---------- */

  private async proposeOutside(
    c: CouncilRow,
    step: CouncilStep,
    by: CouncilSeatId,
    asked: { what: string; content: string },
  ) {
    // A chat seat has no way to act: its request is carried out by the team's first doer.
    const doer =
      councilSeat(by).kind === "doer"
        ? by
        : councilLineup(c.seats).find((id) => councilSeat(id).kind === "doer");
    const action: CouncilOutsideAction = {
      id: randomUUID(),
      step: step.n,
      by: doer ?? by,
      what: asked.what,
      content: asked.content,
      status: "pending",
    };
    this.store.addAction(c.id, action);
    if (!doer) {
      // A team of chat seats only: nobody in it can act, so what was prepared is the owner's to do.
      this.store.patchAction(c.id, action.id, {
        status: "yours",
        result: "Nobody in this Council can act outside it, so this one is yours to do.",
      });
      this.note(c, `Only you can do this one: ${action.what}`);
      return;
    }
    if (!this.deps.jobs) {
      this.store.patchAction(c.id, action.id, {
        status: "yours",
        result: "Plans are not available here, so this one is yours to do.",
      });
      this.note(c, `Only you can do this one: ${action.what}`);
      return;
    }
    const job = await this.deps.jobs.create({
      title: `Council "${c.title}": ${action.what}`.slice(0, 200),
      reason: `Step ${step.n} of the Council's plan, asked for by ${nameOf(c, by)}.`,
      impact: "Something leaves this computer in your name. It cannot be taken back.",
      requestedBy: "agent",
      steps: [
        {
          kind: "council-outside-action",
          serviceId: THIS_HOST,
          params: {
            council: c.id,
            action: action.id,
            by: action.by,
            what: action.what,
            content: action.content,
          },
        },
      ],
    });
    if (job.status === "refused") {
      this.store.patchAction(c.id, action.id, {
        jobId: job.id,
        status: "yours",
        result: job.summary ?? "Hearth may not run this.",
      });
      this.note(
        c,
        `Hearth will not do this one for you (${job.steps[0]?.policyReason ?? "not allowed"}): ${action.what}. What was prepared is in the Council; do it yourself, then mark it done.`,
      );
      return;
    }
    this.store.patchAction(c.id, action.id, { jobId: job.id });
    this.note(
      c,
      `${nameOf(c, by)} wants to do something outside this computer: ${action.what}. It waits for your approval as a plan.`,
    );
  }

  /** How each waiting action's plan stands now (declined, expired or stopped plans end it). */
  private async syncActions(id: string) {
    const c = this.store.get(id);
    if (!c || !this.deps.jobs) return;
    for (const a of c.actions) {
      if (a.status !== "pending" || !a.jobId) continue;
      let job: Job;
      try {
        job = await this.deps.jobs.get(a.jobId);
      } catch {
        continue;
      }
      if (["cancelled", "expired", "refused", "interrupted"].includes(job.status))
        this.store.patchAction(id, a.id, {
          status: "declined",
          result:
            job.status === "expired"
              ? "The plan was not approved in time."
              : job.status === "cancelled"
                ? "You declined it."
                : "The plan did not run.",
        });
    }
  }

  /** The plan step for an outside action: only one this Council recorded, word for word. */
  async planOutside(step: JobStepInput): Promise<PlannedStep> {
    const p = step.params ?? {};
    const base = {
      label: `An action outside this computer: ${String(p.what ?? "").slice(0, 200)}`,
      serviceName: "Outside this computer",
      changes: true,
    };
    const refuse = (policyReason: string): PlannedStep => ({
      ...base,
      policy: "refuse",
      policyReason,
    });
    const c = this.store.get(String(p.council ?? ""));
    const a = c?.actions.find((x) => x.id === p.action);
    if (!c || !a) return refuse("No Council asked for this.");
    if (a.status !== "pending" || a.jobId) return refuse("That action already has its plan.");
    if (a.what !== p.what || a.content !== p.content || a.by !== p.by)
      return refuse("This is not what the Council's agent asked for.");
    if (this.deps.fullAccess && !(await this.deps.fullAccess()))
      return refuse(
        "An approved outside action runs the agent with Full access for that one action, and Full access is switched off in Settings, Security.",
      );
    return {
      ...base,
      label: `Council "${c.title}": ${a.what}`,
      policy: "approve-first",
      policyReason: "Anything a Council does outside this computer waits for your approval.",
      params: step.params,
      // On the plan's own page: exactly what would leave this computer, word for word.
      change: {
        summary: a.what,
        settings: [
          { name: "What happens", before: "Nothing has been sent.", after: a.what },
          { name: "Exact content", before: "", after: a.content },
          { name: "Carried out by", before: "", after: nameOf(c, a.by) },
        ],
      },
    };
  }

  /** Carries out an approved outside action: the one agent, the approved words, once. */
  async runOutside(step: StepRun): Promise<StepOutcome> {
    // Only ever as part of a plan the owner approved.
    if (!step.job?.approvedAt) return { ok: false, result: "This was not approved by you." };
    const p = step.params ?? {};
    const id = String(p.council ?? "");
    const c = this.store.get(id);
    const a = c?.actions.find((x) => x.id === p.action);
    if (!c || !a)
      return { ok: false, stale: true, result: "The Council that asked for this is gone." };
    if (a.status !== "pending" || a.jobId !== step.job.id)
      return { ok: false, stale: true, result: "This action was already settled." };
    if (a.what !== p.what || a.content !== p.content || a.by !== p.by)
      return { ok: false, stale: true, result: "The action changed after it was approved." };
    if (this.deps.fullAccess && !(await this.deps.fullAccess()))
      return { ok: false, result: "Full access is switched off in Settings, Security." };
    const runner = this.deps.seats(a.by);
    if (!runner)
      return { ok: false, result: `${nameOf(c, a.by)} is not installed on this computer.` };
    this.store.patchAction(id, a.id, { status: "running" });
    this.changed(id);
    const ctl = new AbortController();
    const res = await runner.run({
      seat: a.by,
      name: nameOf(c, a.by),
      mode: "outside",
      prompt: outsidePrompt(c, a),
      cwd: this.deps.projects.get(c.project).path,
      resume: null,
      persist: false,
      signal: ctl.signal,
      timeoutMs: this.deps.timeouts?.workMs ?? 15 * 60_000,
    });
    const ok = !res.errorKind && Boolean(res.result.trim());
    const result = (ok ? res.result : res.error || "The agent gave no report.")
      .trim()
      .slice(0, 2000);
    this.store.patchAction(id, a.id, { status: ok ? "done" : "failed", result });
    this.store.say(id, {
      author: a.by,
      kind: "work",
      step: a.step,
      body: ok
        ? `Approved by you, and done: ${a.what}\n\n${result}`
        : `It did not work: ${a.what}\n\n${result}`,
    });
    this.changed(id);
    // The plan carries on once the step is settled.
    setImmediate(() => {
      if (this.store.get(id)?.phase === "doing") this.drive(id);
    });
    return { ok, result };
  }
}

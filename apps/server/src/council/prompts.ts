import {
  COUNCIL_MAX_STEPS,
  councilProfiles,
  councilSeat,
  listNames,
  seatAgent,
  type CouncilMessage,
  type CouncilOutsideAction,
  type CouncilSeatId,
  type CouncilSeatProfile,
  type CouncilSeats,
  type CouncilStep,
} from "@dragon-control/core";
import type { CouncilRow } from "./store";

/**
 * What each agent is told on its turn. Every turn carries the whole task, the owner's background
 * and the transcript so far (a seat resumed from a past chat keeps its own history, so after its
 * first turn it is sent only what is new).
 *
 * Every seat goes by the name the owner gave it ("Ash"), and is told the others' names and what
 * each runs on, so they call each other by name.
 *
 * The lines starting "YOUR TURN:" are fixed: the stand-in programs in tests answer by them.
 */

/** The name a seat goes by in this Council. */
export function seatName(seats: CouncilSeats, id: CouncilSeatId): string {
  return councilProfiles(seats).find((p) => p.id === id)?.name ?? councilSeat(id).name;
}

/** "Ash (Claude Code)": a name with what it runs on, unless the name already says it. */
const withProgram = (p: CouncilSeatProfile) =>
  p.name === councilSeat(p.id).name ? p.name : `${p.name} (${p.runsOn})`;

const COUNT = ["no", "one", "two", "three", "four", "five", "six"];

/** A Council's seats as the agents are told about them: the ones that work first, then the ones that talk. */
function roles(council: CouncilRow) {
  const lineup = councilProfiles(council.seats);
  return {
    lineup,
    doers: lineup.filter((p) => p.kind === "doer"),
    chats: lineup.filter((p) => p.kind === "chat"),
    /** The seat that knows the owner, when the Council has one. */
    knower: lineup.find((p) => p.knowsMe),
  };
}

const AUTHOR: Record<string, string> = { owner: "The owner", system: "Hearth" };

function label(m: CouncilMessage, seats: CouncilSeats): string {
  const who = AUTHOR[m.author] ?? seatName(seats, m.author as CouncilSeatId);
  const what =
    m.kind === "proposal"
      ? `round ${m.round}, own plan`
      : m.kind === "critique"
        ? `round ${m.round}${m.devil ? ", devil's advocate" : ""}`
        : m.kind === "synthesis"
          ? "the drafted plan"
          : m.kind === "objection"
            ? "on the drafted plan"
            : m.kind === "work"
              ? `work on step ${m.step ?? "?"}`
              : m.kind === "review"
                ? `review of step ${m.step ?? "?"}`
                : m.kind === "answer"
                  ? "answer"
                  : m.kind === "briefing"
                    ? "what it knows about the owner"
                    : "";
  return what ? `${who} (${what})` : who;
}

/** One line of an agent's message, for a quote: its first line, cut short. */
export function excerpt(body: string, max = 160): string {
  const first = body.trim().split(/\n/)[0] ?? "";
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

/**
 * The owner's replies, with what they answer written on top (12-24: the agents asked many
 * questions and could not tell which one he was answering): "Answering Ash's question: '...'".
 * `all` is the whole transcript, so the original is found even when this seat is only sent what is
 * new since its last turn.
 */
export function withReplies(
  messages: readonly CouncilMessage[],
  all: readonly CouncilMessage[],
  seats: CouncilSeats,
): CouncilMessage[] {
  return messages.map((m) => {
    if (m.author !== "owner" || !m.replyTo) return m;
    const original = all.find((x) => x.id === m.replyTo!.id);
    if (!original || original.author === "owner" || original.author === "system") return m;
    const who = seatName(seats, original.author);
    const line = m.replyTo.quote
      ? `(Answering ${who}'s question: "${m.replyTo.quote}")`
      : `(Replying to ${who}'s message: "${excerpt(original.body)}")`;
    return { ...m, body: `${line}\n${m.body}` };
  });
}

export function transcriptText(
  messages: readonly CouncilMessage[],
  seats: CouncilSeats = {},
): string {
  if (!messages.length) return "(nothing has been said yet)";
  return messages.map((m) => `[${label(m, seats)}]\n${m.body.trim()}`).join("\n\n");
}

/**
 * What a seat may see on its turn. In the independent round, the other agents' plans from that
 * round are left out, so each plan is its author's own. `since` leaves out what a resumed seat was
 * already sent.
 */
export function visibleFor(
  seat: CouncilSeatId,
  messages: readonly CouncilMessage[],
  opts: { independentRound?: number; since?: number } = {},
): CouncilMessage[] {
  return messages.filter((m) => {
    if (opts.since !== undefined && m.id <= opts.since) return false;
    if (
      opts.independentRound !== undefined &&
      m.round === opts.independentRound &&
      m.kind === "proposal" &&
      m.author !== seat
    )
      return false;
    return true;
  });
}

/** The room's Documents as a seat is told about them (documents/store.ts). */
export interface TurnDocuments {
  /** One paragraph for every seat: that the Documents section exists, and where its files are. */
  note: string;
  /** The documents' own text, for a seat that cannot open files. Empty when there is none. */
  text: string;
}

export interface TurnContext {
  council: CouncilRow;
  seat: CouncilSeatId;
  /** The messages this seat may see (visibleFor). */
  messages: readonly CouncilMessage[];
  /** The seats taking part right now. */
  present: readonly CouncilSeatId[];
  /** A seat resumed from a past chat: "first" on the turn its copy is made, "later" after. */
  resumed?: "first" | "later";
  /** The Council's Documents. Left out on a later turn of a resumed seat when nothing changed. */
  documents?: TurnDocuments;
}

/** The Documents part of a turn: the note for everyone, the text itself for a chat seat. */
function documentLines(t: TurnContext, me: CouncilSeatProfile): string[] {
  if (!t.documents) return [];
  return [
    t.documents.note,
    ...(me.kind === "chat" && t.documents.text
      ? [`<documents>\n${t.documents.text}\n</documents>`]
      : []),
  ];
}

/** What the seat that knows the owner is asked to be, and what the others are told about it. */
function knowerLines(me: CouncilSeatProfile, knower: CouncilSeatProfile | undefined): string[] {
  if (!knower) return [];
  if (knower.id === me.id)
    return [
      "- You know the owner. The chat you came from holds their background: their history, what they are qualified to do, and what has got in their way. In this Council you are the one who holds it. Answer the other agents' questions about the owner, and when the discussion needs something about them that nobody has said, offer it without being asked, so the owner never has to explain themselves again. Share what the task needs, not everything you know. When you do not know something about them, say so: never guess about the owner.",
    ];
  return [
    `- ${knower.name} knows the owner: it holds their background from an earlier chat. When you need to know something about the owner (their history, qualifications, limits or preferences), ask ${knower.name} by name in your reply. Do not ask the owner to explain themselves again, and do not guess.`,
  ];
}

function header(t: TurnContext): string {
  const c = t.council;
  const { lineup, doers, chats, knower } = roles(c);
  const me = lineup.find((p) => p.id === t.seat) ?? {
    ...councilProfiles({ [t.seat]: { mode: "new" } })[0]!,
  };
  if (t.resumed === "later")
    return [
      `Council "${c.title}". You are ${me.name}. New since your last turn:`,
      ...documentLines(t, me),
      `<transcript>\n${transcriptText(t.messages, c.seats)}\n</transcript>`,
    ].join("\n\n");
  const absent = lineup.filter((p) => !t.present.includes(p.id));
  // Another seat of the same kind: a separate agent, not this one speaking twice.
  const twin = lineup.find((p) => p.id !== t.seat && seatAgent(p.id) === seatAgent(t.seat));
  const named = me.name !== councilSeat(me.id).name;
  const seats = [
    doers.length
      ? `${listNames(doers.map(withProgram))} can work in the Council's project folder.`
      : "Nobody here can work with files.",
    chats.length
      ? `${listNames(chats.map(withProgram))} only ${chats.length > 1 ? "talk" : "talks"}.`
      : "Nobody here only talks.",
    "Call each other by these names.",
  ].join(" ");
  return [
    ...(t.resumed === "first"
      ? [
          "You are joining a Council as a copy of this earlier chat. Everything said in it before is still yours to use, and the original chat is left as it was.",
        ]
      : []),
    `You are ${me.name},${named ? ` a ${me.runsOn} agent and` : ""} one of ${COUNT[lineup.length] ?? lineup.length} AI agents in a Council inside Hearth, the owner's home server app. The owner is in the room and reads everything.`,
    `The seats: ${seats}${absent.length ? ` Sitting out right now: ${absent.map((p) => p.name).join(", ")}.` : ""}`,
    [
      "How to take part:",
      "- Write plain English. Be specific and brief: under 250 words unless you are drafting the plan.",
      `- Speak only as yourself, ${me.name}. Never write another agent's lines.`,
      ...(twin
        ? [
            `- ${twin.name} is a separate agent of your kind, with its own view. Do not assume it agrees with you, and do not speak for it.`,
          ]
        : []),
      ...knowerLines(me, knower),
      "- The owner's background is private. Use it to give better advice; do not repeat it back at length.",
      "- Nothing leaves this computer without the owner: no sending, submitting, posting or spending.",
      me.kind === "chat"
        ? "- You have no tools here: you cannot read files, browse or run anything. Never say you did."
        : "- Here you can read the web and work with files in the project folder. You have no connectors.",
      "- If the owner asked you something by name, answer that first.",
    ].join("\n"),
    `<task>\n${c.task.trim()}\n</task>`,
    c.background.trim()
      ? `<background>\n${c.background.trim()}\n</background>`
      : "The owner gave no background.",
    ...documentLines(t, me),
    `<transcript>\n${transcriptText(t.messages, c.seats)}\n</transcript>`,
  ].join("\n\n");
}

/**
 * Before anyone plans, the seat that knows the owner says what the others need to know about them
 * for this task, so the first plans are already written for this owner.
 */
export function briefingPrompt(t: TurnContext): string {
  return [
    header(t),
    "YOUR TURN: TELL THE COUNCIL ABOUT THE OWNER",
    "Before anyone plans: from what you know of the owner, write what the other agents need to know about them for this task, in under 250 words. Only what bears on the task: the history that matters here, what they are good at and qualified for, their limits, and what has got in their way before. Do not propose a plan yet.",
  ].join("\n\n");
}

export function roundPrompt(t: TurnContext, round: number, devil: boolean): string {
  const max = t.council.maxRounds;
  if (round === 1)
    return [
      header(t),
      "YOUR TURN: ROUND 1 (independent)",
      "Propose your own plan for the task. The other agents are writing theirs at the same time and you cannot see them yet, so do not guess at what they will say. Give the plan as short numbered steps, then one or two sentences on the biggest risk you see.",
    ].join("\n\n");
  return [
    header(t),
    `YOUR TURN: ROUND ${round} of ${max} (debate)`,
    "Read the other agents' latest plans. Say what is wrong, weak or missing in them, plainly and by name. Then give your own plan again, revised with what you now think is best.",
    ...(devil
      ? [
          "DEVIL'S ADVOCATE: this round that is you. Find the strongest objections to the plan the group is settling on, even if you like it. Argue the other side as well as it can be argued: what could go wrong, what is being assumed, what a skeptic would say. Do not soften it.",
        ]
      : []),
    "End with one line, exactly `VERDICT: AGREE` if the group's plan is now good enough to write down, or `VERDICT: KEEP DEBATING` if it is not.",
  ].join("\n\n");
}

export function synthesisPrompt(t: TurnContext): string {
  const { doers, chats } = roles(t.council);
  return [
    header(t),
    "YOUR TURN: DRAFT THE PLAN",
    `The discussion is over. Write the one plan the Council will follow, using the best of what was said. At most ${COUNCIL_MAX_STEPS} steps. Each step on its own line, in exactly this form:`,
    "1. [Owner] What to do",
    [
      `Owner is one of: ${[...doers, ...chats].map((p) => p.name).join(", ")}, You.`,
      ...(doers.length
        ? [
            `${listNames(doers.map((p) => p.name))} ${doers.length > 1 ? "do" : "does"} the work in the project folder (research, writing files).`,
          ]
        : []),
      ...(chats.length
        ? [
            `${listNames(chats.map((p) => p.name))} ${chats.length > 1 ? "write or check" : "writes or checks"} text.`,
          ]
        : []),
      "You is for things only the owner can do.",
    ].join(" "),
    "A step that sends, submits, posts or spends anything outside this computer starts its text with `OUTSIDE:`. Such a step only happens after the owner approves it, so keep those few and say exactly what would be sent and to whom.",
    "After the steps, add two or three sentences on why this plan.",
  ].join("\n\n");
}

export function objectionPrompt(t: TurnContext): string {
  return [
    header(t),
    "YOUR TURN: OBJECT ONCE, OR NOT",
    "The plan above was just drafted. You may object once. Reply with exactly `NO OBJECTION`, or with `OBJECTION:` followed by the reason and the change you want, in under 120 words.",
  ].join("\n\n");
}

const stepList = (steps: readonly CouncilStep[], seats: CouncilSeats) =>
  steps
    .map(
      (s) =>
        `${s.n}. [${s.owner === "you" ? "You" : seatName(seats, s.owner)}] ${s.outside ? "OUTSIDE: " : ""}${s.text} (${s.status})`,
    )
    .join("\n");

const OUTSIDE_FORM = [
  "If this step needs something sent, submitted, posted or paid for, do not do it. Prepare it fully (the exact words, saved to a file when it is long), then end your reply with:",
  "OUTSIDE ACTION: one line saying what would be done and to whom",
  "CONTENT: the exact text, or the name of the file that holds it",
  "Hearth turns that into a plan step the owner approves.",
].join("\n");

/** Work that needs administrator rights: asked for in one line, never with a password or sudo. */
export const ADMIN_FORM = [
  "If this step needs administrator rights on this computer (sudo, a root-owned file, a system service), do not try sudo, do not ask for a password, and do not tell the owner to open a terminal. Do what you can without them, then add one line:",
  "ADMIN RIGHTS NEEDED: what you need them for, in plain words",
  "Hearth asks the owner (Yes or No). The change itself is then made by Hearth's own assistant, Ember, as a plan the owner approves, so say exactly what should be changed.",
].join("\n");

export function workPrompt(t: TurnContext, step: CouncilStep): string {
  return [
    header(t),
    `YOUR TURN: DO STEP ${step.n}`,
    `The owner approved this plan:\n${stepList(t.council.steps, t.council.seats)}`,
    `Carry out step ${step.n} now: ${step.text}`,
    "Work only in this project folder. Use what earlier steps left there.",
    step.outside
      ? `This step reaches outside this computer, so you prepare it and the owner approves it.\n${OUTSIDE_FORM}`
      : OUTSIDE_FORM,
    ADMIN_FORM,
    "Finish with a short report: what you did, and which file to open to see it. The agents who review it may not be able to open files, so quote the lines that matter (the whole thing when it is under about 20 lines).",
  ].join("\n\n");
}

/** A step that belongs to a chat seat: it writes the text itself, in its reply. */
export function writePrompt(t: TurnContext, step: CouncilStep): string {
  return [
    header(t),
    `YOUR TURN: DO STEP ${step.n}`,
    `The owner approved this plan:\n${stepList(t.council.steps, t.council.seats)}`,
    `Step ${step.n} is yours: ${step.text}`,
    "You have no tools, so give the finished text or the finished review in your reply, complete and ready to use.",
  ].join("\n\n");
}

export function reviewPrompt(t: TurnContext, step: CouncilStep): string {
  return [
    header(t),
    `YOUR TURN: REVIEW STEP ${step.n}`,
    `Step ${step.n} was: ${step.text}. Its result is the last entry in the transcript. ${
      councilSeat(t.seat).kind === "chat"
        ? "You cannot open files, so judge the report itself"
        : "Judge the report, and read the file it names when that settles a doubt"
    }: does it do what the step asked, and is anything wrong or missing? Reply with exactly \`LOOKS GOOD\`, or list your concerns in under 120 words.`,
  ].join("\n\n");
}

export function answerPrompt(t: TurnContext): string {
  return [
    header(t),
    "YOUR TURN: ANSWER THE OWNER",
    "The owner's latest message is the last entry in the transcript. Answer it directly and briefly. If it was not meant for you and you have nothing useful to add, reply with exactly `Nothing to add.`",
  ].join("\n\n");
}

/** The one turn that may reach outside this computer: after the owner approved exactly this. */
export function outsidePrompt(council: CouncilRow, action: CouncilOutsideAction): string {
  return [
    `You are ${seatName(council.seats, action.by)}, a seat of the Council "${council.title}" inside Hearth.`,
    "YOUR TURN: APPROVED OUTSIDE ACTION",
    "The owner approved exactly one action outside this computer. Do exactly this, once, and nothing else:",
    `<action>\n${action.what}\n</action>`,
    `<content>\n${action.content}\n</content>`,
    "Use the content word for word. If you do not have a tool that can do it, say so plainly and stop: do not try another way, and do not do anything that was not approved. Then report in two or three sentences what happened, with any confirmation you were given.",
  ].join("\n\n");
}

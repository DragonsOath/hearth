import { useState } from "react";
import { Check, Copy, CornerUpLeft, MessageCircleQuestion } from "lucide-react";
import type { CouncilMessage } from "@dragon-control/core";
import { AgentBadge, KnowsYouMark } from "../agents/AgentLook";
import { PlayMessage } from "../shell/PlayMessage";
import { cx } from "../ui";
import { mentionParts } from "./mentions";
import {
  SeatAvatar,
  SwapText,
  tintInk,
  useSeatProfile,
  useSeatProfiles,
  useSpeakerColor,
  useSpeakerName,
} from "./parts";
import { oneLine, questionsIn } from "./questions";
import { messageAnchor, useRoomActions } from "./room";

const KIND_NOTE: Partial<Record<CouncilMessage["kind"], string>> = {
  synthesis: "Drafted the plan",
  objection: "On the plan",
  answer: "Answer",
  briefing: "About you",
};

/**
 * A long message folds to its first lines with "Show more" (12-24: the owner could not keep up
 * with long plans arriving). His own messages are never folded.
 */
export const isLong = (body: string) => body.length > 600 || body.split(/\n/).length > 9;

/** More questions than this fold behind "N questions for you", to keep a message calm. */
const QUESTIONS_SHOWN = 3;

/** The time a message was written, as a clock reads it. */
export const clock = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
};

const chip =
  "inline-flex min-h-9 items-center gap-1.5 rounded-md px-1.5 text-faint transition-colors duration-150 hover:text-gold focus-visible:text-gold focus-visible:outline-2 focus-visible:outline-gold";

/** What kind of message it is, in words, when that is worth saying ("Devil's advocate", "Step 2"). */
export const noteOf = (m: CouncilMessage): string | undefined =>
  m.devil
    ? "Devil's advocate"
    : m.kind === "work"
      ? `Step ${m.step ?? ""}`
      : m.kind === "review"
        ? `Review of step ${m.step ?? ""}`
        : KIND_NOTE[m.kind];

/**
 * What was said, with every agent's name in that agent's own color (the old Crew app's idea), so
 * who is being talked about is plain. The words themselves are unchanged.
 */
export function Said({ text }: { text: string }) {
  const seats = useSeatProfiles();
  const color = useSpeakerColor();
  return (
    <>
      {mentionParts(text, seats).map((part, i) =>
        typeof part === "string" ? (
          part
        ) : (
          <b
            key={i}
            className="font-semibold"
            style={{ color: tintInk(color(part.seat)) }}
            data-testid="council-mention"
            data-seat={part.seat}
          >
            {part.text}
          </b>
        ),
      )}
    </>
  );
}

/**
 * One message in the whole conversation. Who is talking is plain at a glance: the seat's picture,
 * its name in its own color, a badge for what it runs on, and a marker on the seat that knows the
 * owner. The owner's own messages sit on the other side, in their own color, with what they
 * answer quoted on top.
 *
 * "lead" is his message on top of a round's page: the same message, kept to a few lines there so
 * the answers under it stay in sight (Show more opens it).
 */
export function Message({ m, variant = "row" }: { m: CouncilMessage; variant?: "row" | "lead" }) {
  const name = useSpeakerName();
  const seat = useSeatProfile(m.author);
  const room = useRoomActions();
  const speakerColor = useSpeakerColor();
  const [open, setOpen] = useState(false);
  if (m.author === "system")
    return (
      <p
        className="council-reveal mx-auto max-w-prose text-center text-[0.82rem] leading-relaxed text-muted"
        data-testid="council-note"
      >
        {m.body}
      </p>
    );
  const mine = m.author === "owner";
  const lead = variant === "lead";
  const folds = mine
    ? lead && (m.body.length > 200 || m.body.split(/\n/).length > 2)
    : isLong(m.body);
  const color = speakerColor(m.author);
  const reading = room?.reading === m.id;
  const note = noteOf(m);
  const who = name(m.author);
  const at = clock(m.at);
  // On top of a round's page his words are one strip the width of the page: his picture, "You",
  // and what he said, kept short so the answers under it stay on the screen.
  if (lead && mine)
    return (
      <article
        id={messageAnchor(m.id)}
        className="council-reveal council-message flex scroll-mt-24 items-start gap-2.5 rounded-xl border px-3 py-2"
        style={{
          borderColor: `color-mix(in srgb, ${color} 40%, var(--color-line))`,
          background: `color-mix(in srgb, ${color} 10%, var(--color-panel))`,
        }}
        data-testid="council-message"
        data-author={m.author}
        data-kind={m.kind}
      >
        <SeatAvatar who={m.author} size="sm" />
        <div className="min-w-0 flex-1">
          <p
            className="flex flex-wrap items-center gap-x-2 text-[0.8rem]"
            data-testid="council-message-head"
          >
            <span
              className="text-[0.88rem] font-semibold text-ink"
              data-testid="council-message-name"
            >
              {who}
            </span>
            {at && (
              <time
                dateTime={m.at}
                className="text-[0.72rem] text-faint"
                data-testid="council-time"
              >
                {at}
              </time>
            )}
          </p>
          {m.replyTo && <QuoteOnReply replyTo={m.replyTo} />}
          <div
            className={cx(
              "max-w-[80ch] text-[0.93rem] leading-relaxed break-words whitespace-pre-wrap text-ink",
              folds && !open && "line-clamp-2",
            )}
            data-testid="council-message-body"
          >
            {m.body}
          </div>
          {folds && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="inline-flex min-h-9 items-center text-[0.82rem] text-gold underline decoration-gold/40 underline-offset-4 transition-colors duration-150 hover:decoration-gold focus-visible:outline-2 focus-visible:outline-gold"
              data-testid="council-show-more"
            >
              <SwapText>{open ? "Show less" : "Show more"}</SwapText>
            </button>
          )}
        </div>
      </article>
    );
  return (
    <article
      id={messageAnchor(m.id)}
      className={cx(
        "council-reveal council-message flex scroll-mt-24 gap-3",
        mine && "flex-row-reverse",
        reading && "council-reading",
      )}
      data-testid="council-message"
      data-author={m.author}
      data-kind={m.kind}
      data-reading={reading ? "true" : undefined}
    >
      <SeatAvatar who={m.author} />
      <div
        className={cx(
          "max-w-[calc(100%-3.25rem)] min-w-0 sm:max-w-[min(85%,46rem)]",
          mine && "text-right",
        )}
      >
        <p
          className={cx(
            "mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8rem]",
            mine && "justify-end",
          )}
          data-testid="council-message-head"
        >
          <span
            className="text-[0.9rem] font-semibold"
            style={{ color: mine ? "var(--color-ink)" : tintInk(color) }}
            data-testid="council-message-name"
          >
            {who}
          </span>
          {seat && <AgentBadge program={seat.agent} tint={color} />}
          {seat?.knowsMe && <KnowsYouMark />}
          {note && (
            <span
              className={cx(
                "rounded-full border px-2 py-0.5 text-[0.7rem] leading-none",
                m.devil ? "border-warn/50 text-warn" : "border-line-strong text-muted",
              )}
            >
              {note}
            </span>
          )}
          {at && (
            <time dateTime={m.at} className="text-[0.72rem] text-faint" data-testid="council-time">
              {at}
            </time>
          )}
        </p>
        {mine && m.replyTo && <QuoteOnReply replyTo={m.replyTo} />}
        <div
          className="inline-block rounded-xl border px-3.5 py-2.5 text-left text-[0.93rem] leading-relaxed break-words whitespace-pre-wrap text-ink transition-[border-color,box-shadow] duration-200"
          style={{
            borderColor: reading
              ? "var(--color-gold)"
              : `color-mix(in srgb, ${color} ${mine ? 45 : 28}%, var(--color-line))`,
            // The owner's own words sit on their own color; an agent's on the plain panel.
            background: mine
              ? `color-mix(in srgb, ${color} 12%, var(--color-panel))`
              : "var(--color-panel)",
          }}
        >
          <div className={cx(folds && !open && "line-clamp-8")} data-testid="council-message-body">
            {mine ? m.body : <Said text={m.body} />}
          </div>
          {folds && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="mt-1 inline-flex min-h-9 items-center text-[0.82rem] text-gold underline decoration-gold/40 underline-offset-4 transition-colors duration-150 hover:decoration-gold focus-visible:outline-2 focus-visible:outline-gold"
              data-testid="council-show-more"
            >
              <SwapText>{open ? "Show less" : "Show more"}</SwapText>
            </button>
          )}
        </div>
        {!mine && (
          <>
            <MessageActions m={m} who={who} />
            <Questions m={m} who={who} />
          </>
        )}
      </div>
    </article>
  );
}

/**
 * What can be done with an agent's message (12-24): hear it read aloud (the same button as
 * Ember's messages in the Lair), reply to it, and copy it.
 */
export function MessageActions({ m, who }: { m: CouncilMessage; who: string }) {
  const room = useRoomActions();
  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-x-1 text-[0.78rem]"
      data-testid="council-message-actions"
    >
      <PlayMessage text={m.body} messageKey={`council:${m.id}`} />
      {room && (
        <button
          type="button"
          className={chip}
          onClick={() => room.reply(m)}
          aria-label={`Reply to ${who}`}
          data-testid="council-reply"
        >
          <CornerUpLeft aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
          <span className="council-act-label">Reply</span>
        </button>
      )}
      <CopyButton text={`${who}: ${m.body}`} label={`Copy what ${who} said`} />
    </div>
  );
}

/** The questions in an agent's message, each one answerable by itself. */
export function Questions({ m, who }: { m: CouncilMessage; who: string }) {
  const room = useRoomActions();
  const questions = questionsIn(m.body);
  if (!room || !questions.length) return null;
  const list = (
    <ul className="mt-1 space-y-1" aria-label={`${who}'s questions for you`}>
      {questions.map((q) => {
        const done = room.answered(m.id, q);
        return (
          <li
            key={q}
            className="flex items-start gap-1.5 text-[0.82rem]"
            data-testid="council-question"
            data-answered={done ? "true" : "false"}
          >
            <button
              type="button"
              onClick={() => room.reply(m, q)}
              aria-label={`Answer ${who}'s question: ${q}`}
              className={cx(
                "inline-flex min-h-9 min-w-0 flex-1 items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-left leading-snug transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-gold",
                done
                  ? "border-line text-faint"
                  : "border-gold/35 text-ink hover:border-gold hover:bg-gold/10",
              )}
              data-testid="council-answer"
            >
              {done ? (
                <Check
                  aria-hidden
                  strokeWidth={2}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok"
                />
              ) : (
                <MessageCircleQuestion
                  aria-hidden
                  strokeWidth={1.75}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold"
                />
              )}
              <span className="min-w-0 break-words">
                <span className="sr-only">{done ? "Answered: " : "Answer: "}</span>
                {q}
              </span>
            </button>
            <CopyButton text={`${who} asked: ${q}`} label={`Copy ${who}'s question`} bare />
          </li>
        );
      })}
    </ul>
  );
  if (questions.length <= QUESTIONS_SHOWN) return list;
  return (
    <details className="mt-1 text-[0.82rem]" data-testid="council-questions-fold">
      <summary className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md text-gold">
        <MessageCircleQuestion aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
        {questions.length} questions for you
      </summary>
      {list}
    </details>
  );
}

/** On the owner's reply: who and what it answers, a tap away from the original. */
function QuoteOnReply({ replyTo }: { replyTo: NonNullable<CouncilMessage["replyTo"]> }) {
  const room = useRoomActions();
  const name = useSpeakerName();
  return (
    <button
      type="button"
      onClick={() => room?.jump(replyTo.id)}
      disabled={!room}
      className="mb-1 inline-flex max-w-full items-start gap-1.5 rounded-lg border-l-2 border-gold/60 bg-gold/5 px-2.5 py-1.5 text-left text-[0.8rem] leading-snug text-muted transition-colors duration-150 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
      aria-label={`Go to the message this answers${replyTo.quote ? `: ${replyTo.quote}` : ""}`}
      data-testid="council-reply-quote"
    >
      <CornerUpLeft aria-hidden strokeWidth={1.75} className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 break-words">
        <ReplyQuoteText replyTo={replyTo} name={name} />
      </span>
    </button>
  );
}

function ReplyQuoteText({
  replyTo,
  name,
}: {
  replyTo: NonNullable<CouncilMessage["replyTo"]>;
  name: ReturnType<typeof useSpeakerName>;
}) {
  const original = useOriginal(replyTo.id);
  const who = original ? name(original.author) : "An agent";
  return (
    <>
      <span className="font-medium text-ink">{who}</span>
      {": "}
      {replyTo.quote ?? (original ? oneLine(original.body) : "a message")}
    </>
  );
}

/** The message a reply answers, from the room's own transcript. */
function useOriginal(id: number): CouncilMessage | undefined {
  return useRoomActions()?.messages.find((m) => m.id === id);
}

/**
 * Puts words on the clipboard. Hearth is often opened by its plain address on the home network,
 * where a browser does not offer its clipboard to a page: then the older way is used (the old
 * Crew app did the same), so Copy works there too.
 */
async function toClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* refused: try the older way */
  }
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.position = "fixed";
  box.style.opacity = "0";
  document.body.appendChild(box);
  box.select();
  let ok: boolean;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  box.remove();
  return ok;
}

/**
 * Copy words (and who said them) to the clipboard, with the label saying it worked, or that it
 * could not. `words` is what the button says ("Copy all" for the whole conversation).
 */
export function CopyButton({
  text,
  label,
  bare = false,
  words = "Copy",
  testId = "council-copy",
}: {
  text: string;
  label: string;
  bare?: boolean;
  words?: string;
  testId?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copied = state === "copied";
  return (
    <button
      type="button"
      onClick={() => {
        void toClipboard(text).then((ok) => {
          setState(ok ? "copied" : "failed");
          window.setTimeout(() => setState("idle"), 1600);
        });
      }}
      aria-label={copied ? "Copied" : state === "failed" ? "Could not copy" : label}
      title={label}
      className={cx(chip, bare && "shrink-0")}
      data-testid={testId}
    >
      {copied ? (
        <Check aria-hidden strokeWidth={2} className="h-3.5 w-3.5 text-ok" />
      ) : (
        <Copy aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
      )}
      {!bare && (
        <span className="council-act-label">
          <SwapText>{copied ? "Copied" : state === "failed" ? "Could not copy" : words}</SwapText>
        </span>
      )}
    </button>
  );
}

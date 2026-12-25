import { useState } from "react";
import { Check, Copy, CornerUpLeft, MessageCircleQuestion } from "lucide-react";
import type { CouncilMessage } from "@dragon-control/core";
import { AgentBadge, KnowsYouMark } from "../agents/AgentLook";
import { PlayMessage } from "../shell/PlayMessage";
import { cx } from "../ui";
import { SeatAvatar, SwapText, speakerColor, useSeatProfile, useSpeakerName } from "./parts";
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
const clock = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
};

const chip =
  "inline-flex min-h-9 items-center gap-1.5 rounded-md px-1.5 text-faint transition-colors duration-150 hover:text-gold focus-visible:text-gold focus-visible:outline-2 focus-visible:outline-gold";

/**
 * One message. Who is talking is plain at a glance: the seat's picture, its name, a badge for what
 * it runs on, and a marker on the seat that knows the owner. The owner's own messages sit on the
 * other side, in their own color, with what they answer quoted on top.
 *
 * "column" is one agent's answer inside a round's row (pages/Council.tsx): the name on top, the
 * answer under it at the column's width, folded to the same height as its neighbours.
 */
export function Message({ m, variant = "row" }: { m: CouncilMessage; variant?: "row" | "column" }) {
  const name = useSpeakerName();
  const seat = useSeatProfile(m.author);
  const room = useRoomActions();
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
  const column = variant === "column";
  const folds =
    !mine && (column ? m.body.length > 360 || m.body.split(/\n/).length > 7 : isLong(m.body));
  const color = speakerColor(m.author);
  const reading = room?.reading === m.id;
  const note = m.devil
    ? "Devil's advocate"
    : m.kind === "work"
      ? `Step ${m.step ?? ""}`
      : m.kind === "review"
        ? `Review of step ${m.step ?? ""}`
        : column
          ? undefined
          : KIND_NOTE[m.kind];
  const who = name(m.author);
  const at = clock(m.at);
  return (
    <article
      id={messageAnchor(m.id)}
      className={cx(
        "council-reveal council-message scroll-mt-24",
        column ? "flex h-full min-w-0 flex-col" : cx("flex gap-3", mine && "flex-row-reverse"),
        reading && "council-reading",
      )}
      data-testid="council-message"
      data-author={m.author}
      data-kind={m.kind}
      data-reading={reading ? "true" : undefined}
      aria-label={column ? `${who}${note ? `, ${note}` : ""}` : undefined}
    >
      {!column && <SeatAvatar who={m.author} />}
      <div
        className={cx(
          "min-w-0",
          column ? "flex flex-1 flex-col" : "max-w-[calc(100%-3.25rem)] sm:max-w-[85%]",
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
          {column && <SeatAvatar who={m.author} size="sm" />}
          <span className="text-[0.9rem] font-semibold text-ink" data-testid="council-message-name">
            {who}
          </span>
          {seat && <AgentBadge program={seat.agent} />}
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
          className={cx(
            "rounded-xl border px-3.5 py-2.5 text-left text-[0.93rem] leading-relaxed break-words whitespace-pre-wrap text-ink transition-[border-color,box-shadow] duration-200",
            column ? "flex-1" : "inline-block",
          )}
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
          <div
            className={cx(folds && !open && (column ? "line-clamp-7" : "line-clamp-8"))}
            data-testid="council-message-body"
          >
            {m.body}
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
        {/* What can be done with an agent's message (12-24): hear it read aloud (the same button
            as Ember's messages in the Lair), reply to it, copy it, and answer its questions. */}
        {!mine && (
          <>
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
                  Reply
                </button>
              )}
              <CopyButton text={`${who}: ${m.body}`} label={`Copy what ${who} said`} />
            </div>
            <Questions m={m} who={who} />
          </>
        )}
      </div>
    </article>
  );
}

/** The questions in an agent's message, each one answerable by itself. */
function Questions({ m, who }: { m: CouncilMessage; who: string }) {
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

/** Copy words (and who said them) to the clipboard, with the label saying it worked. */
export function CopyButton({
  text,
  label,
  bare = false,
}: {
  text: string;
  label: string;
  bare?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          },
          () => undefined,
        );
      }}
      aria-label={copied ? "Copied" : label}
      title={label}
      className={cx(chip, bare && "shrink-0")}
      data-testid="council-copy"
    >
      {copied ? (
        <Check aria-hidden strokeWidth={2} className="h-3.5 w-3.5 text-ok" />
      ) : (
        <Copy aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
      )}
      {!bare && <SwapText>{copied ? "Copied" : "Copy"}</SwapText>}
    </button>
  );
}

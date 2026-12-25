import { ChevronRight, Play, Square } from "lucide-react";
import type { CouncilSeatId } from "@dragon-control/core";
import { usePhone } from "../../lib/media";
import { cx } from "../ui";
import { Message } from "./Message";
import { SeatAvatar, useSpeakerName } from "./parts";
import { roundSummary, roundTitle, type Block } from "./rounds";

type RoundBlockData = Extract<Block, { type: "round" }>;

/**
 * One round, its answers side by side (12-24, the owner: "no doom scrolling"). On a tablet or
 * computer each agent has a column of the same width, lined up at the top, two to four across with
 * nothing to scroll sideways; a long answer folds to the same height as its neighbours. On a phone
 * the answers are compact cards one under another, each opening with Show more (no swiping).
 *
 * Only the newest round is open; older ones fold to one line ("Round 1: 4 plans") that opens with a
 * tap. Play round reads every answer in order, each agent's name first.
 */
export function RoundBlock({
  block,
  open,
  thinking,
  canPlay,
  playing,
  onPlay,
  onStop,
}: {
  block: RoundBlockData;
  /** Open at first (the newest round). */
  open: boolean;
  /** Seats still writing their answer in this round: a column that shows they are at it. */
  thinking: { seat: CouncilSeatId; what: string }[];
  /** Whether voice is set up, so the round can be read aloud. */
  canPlay: boolean;
  /** Play round is reading this round now. */
  playing: boolean;
  onPlay: () => void;
  onStop: () => void;
}) {
  const phone = usePhone();
  const title = roundTitle(block);
  const columns = block.messages.length + thinking.length;
  const headingId = `${block.key}-title`;
  return (
    <section aria-labelledby={headingId} data-testid="council-round-block" data-round={block.round}>
      <details open={open} className="council-round group" data-testid="council-round-details">
        <summary
          className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-lg py-1 text-[0.75rem] tracking-[0.12em] text-faint uppercase focus-visible:outline-2 focus-visible:outline-gold [&::-webkit-details-marker]:hidden"
          data-testid="council-divider"
        >
          <ChevronRight
            aria-hidden
            strokeWidth={1.75}
            className="h-4 w-4 shrink-0 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none"
          />
          <h2 id={headingId} className="min-w-0">
            <span className="council-round-closed" data-testid="council-round-summary">
              {roundSummary(block)}
            </span>
            <span className="council-round-open" data-testid="council-round-title">
              {title}
            </span>
          </h2>
          <span className="h-px flex-1 bg-line" />
        </summary>
        {canPlay && (
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              onClick={playing ? onStop : onPlay}
              aria-pressed={playing}
              className={cx(
                "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-[0.8rem] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-gold",
                playing
                  ? "border-gold bg-gold/15 text-gold"
                  : "border-line-strong text-muted hover:text-gold",
              )}
              data-testid="council-play-round"
            >
              <span className="council-icon-swap" aria-hidden>
                <Square
                  data-shown={playing ? "true" : "false"}
                  strokeWidth={1.75}
                  className="h-3.5 w-3.5"
                />
                <Play
                  data-shown={playing ? "false" : "true"}
                  strokeWidth={1.75}
                  className="h-3.5 w-3.5"
                />
              </span>
              {playing ? "Stop reading" : "Play round"}
            </button>
          </div>
        )}
        {/* In reading order for a screen reader: one agent after another, left to right. */}
        <div
          className={cx("council-round-grid", phone ? "space-y-3" : "grid items-stretch gap-3")}
          style={
            phone
              ? undefined
              : { gridTemplateColumns: `repeat(${Math.max(columns, 1)}, minmax(0, 1fr))` }
          }
          data-testid="council-round-columns"
          data-columns={columns}
        >
          {block.messages.map((m) => (
            <Message key={m.id} m={m} variant="column" />
          ))}
          {thinking.map((t) => (
            <ThinkingColumn key={t.seat} who={t.seat} what={t.what} />
          ))}
        </div>
      </details>
    </section>
  );
}

/** A column for an agent still writing its answer: its name, and words that shimmer while it works. */
function ThinkingColumn({ who, what }: { who: CouncilSeatId; what: string }) {
  const name = useSpeakerName();
  return (
    <div
      className="council-reveal flex min-h-28 flex-col gap-2 rounded-xl border border-dashed border-line-strong p-3"
      role="status"
      data-testid="thinking"
    >
      <span className="flex items-center gap-2">
        <SeatAvatar who={who} size="sm" thinking />
        <span className="text-[0.9rem] font-semibold text-ink">{name(who)}</span>
      </span>
      <span className="council-shimmer text-[0.88rem]">
        {name(who)} is {what}
      </span>
    </div>
  );
}

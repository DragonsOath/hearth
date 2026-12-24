import type { CouncilMessage } from "@dragon-control/core";
import { AgentBadge, KnowsYouMark } from "../agents/AgentLook";
import { cx } from "../ui";
import { SeatAvatar, speakerColor, useSeatProfile, useSpeakerName } from "./parts";

const KIND_NOTE: Partial<Record<CouncilMessage["kind"], string>> = {
  synthesis: "Drafted the plan",
  objection: "On the plan",
  answer: "Answer",
  briefing: "About you",
};

/**
 * One message. Who is talking is plain at a glance: the seat's picture, its name, a badge for what
 * it runs on, and a marker on the seat that knows the owner. The owner's own messages sit on the
 * other side, in their own color.
 */
export function Message({ m }: { m: CouncilMessage }) {
  const name = useSpeakerName();
  const seat = useSeatProfile(m.author);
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
  const color = speakerColor(m.author);
  const note = m.devil
    ? "Devil's advocate"
    : m.kind === "work"
      ? `Step ${m.step ?? ""}`
      : m.kind === "review"
        ? `Review of step ${m.step ?? ""}`
        : KIND_NOTE[m.kind];
  return (
    <article
      className={cx("council-reveal flex gap-3", mine && "flex-row-reverse")}
      data-testid="council-message"
      data-author={m.author}
      data-kind={m.kind}
    >
      <SeatAvatar who={m.author} />
      <div
        className={cx("min-w-0 max-w-[calc(100%-3.25rem)] sm:max-w-[85%]", mine && "text-right")}
      >
        <p
          className={cx(
            "mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8rem]",
            mine && "justify-end",
          )}
          data-testid="council-message-head"
        >
          <span className="text-[0.9rem] font-semibold text-ink" data-testid="council-message-name">
            {name(m.author)}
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
        </p>
        <div
          className="inline-block rounded-xl border px-3.5 py-2.5 text-left text-[0.93rem] leading-relaxed break-words whitespace-pre-wrap text-ink"
          style={{
            borderColor: `color-mix(in srgb, ${color} ${mine ? 45 : 28}%, var(--color-line))`,
            // The owner's own words sit on their own color; an agent's on the plain panel.
            background: mine
              ? `color-mix(in srgb, ${color} 12%, var(--color-panel))`
              : "var(--color-panel)",
          }}
        >
          {m.body}
        </div>
      </div>
    </article>
  );
}

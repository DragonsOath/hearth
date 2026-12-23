import { useEffect, useRef, useState, type ReactNode } from "react";
import { Braces, Flame, MessageCircle, MessagesSquare, SquareTerminal, User } from "lucide-react";
import {
  COUNCIL_SEATS,
  councilSeat,
  type CouncilSeatId,
  type CouncilStepOwner,
} from "@dragon-control/core";
import { cx } from "../ui";

/**
 * The Council's small parts: who is who (a name, a color and an icon each, so four voices never
 * blur together), and the room's few moments of motion (docs/design/COUNCIL.md, "Motion").
 */

const ICONS = {
  "claude-code": SquareTerminal,
  claude: MessageCircle,
  codex: Braces,
  chatgpt: MessagesSquare,
  owner: User,
  you: User,
  system: Flame,
} as const;

export type Speaker = CouncilSeatId | "owner" | "system" | "you";

export const speakerName = (who: Speaker): string =>
  who === "owner" || who === "you" ? "You" : who === "system" ? "Hearth" : councilSeat(who).name;

/** A speaker's color: a seat's own tint, the accent for the owner, muted for Hearth's notes. */
export const speakerColor = (who: Speaker): string =>
  who === "owner" || who === "you"
    ? "var(--color-accent)"
    : who === "system"
      ? "var(--color-muted)"
      : `var(--color-${councilSeat(who).color})`;

export function SeatAvatar({
  who,
  size = "md",
  thinking = false,
  off = false,
}: {
  who: Speaker;
  size?: "sm" | "md";
  /** Working right now: a soft pulse around it. */
  thinking?: boolean;
  /** Sitting out: dimmed. */
  off?: boolean;
}) {
  const Icon = ICONS[who];
  const color = speakerColor(who);
  return (
    <span
      aria-hidden
      data-thinking={thinking ? "true" : undefined}
      className={cx(
        "council-avatar flex shrink-0 items-center justify-center rounded-full border",
        size === "sm" ? "h-7 w-7" : "h-9 w-9",
        off && "opacity-40",
      )}
      style={{
        color,
        borderColor: `color-mix(in srgb, ${color} 45%, transparent)`,
        background: `color-mix(in srgb, ${color} 12%, transparent)`,
      }}
    >
      <Icon strokeWidth={1.5} className={size === "sm" ? "h-3.5 w-3.5" : "h-[18px] w-[18px]"} />
    </span>
  );
}

/** A small chip naming a step's owner, in that owner's color. */
export function OwnerChip({ owner }: { owner: CouncilStepOwner }) {
  const color = speakerColor(owner);
  return (
    <span
      className="inline-flex items-center rounded-full border px-2 py-0.5 text-[0.72rem] leading-none font-medium whitespace-nowrap"
      style={{
        color,
        borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
        background: `color-mix(in srgb, ${color} 10%, transparent)`,
      }}
    >
      {speakerName(owner)}
    </span>
  );
}

export const OWNER_CHOICES: { value: CouncilStepOwner; label: string }[] = [
  ...COUNCIL_SEATS.map((s) => ({ value: s.id as CouncilStepOwner, label: s.name })),
  { value: "you", label: "You" },
];

const calm = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A label that changes with what its button is doing (Approve plan, Approving, Approved): the
 * old words leave upward and the new ones arrive from below, and the button keeps its width.
 * The words are real text in a polite live region, so the change is announced, not only shown.
 */
export function SwapText({ children }: { children: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(children);
  useEffect(() => {
    if (children === shown) return;
    const el = ref.current;
    if (!el || calm() || typeof el.animate !== "function") {
      setShown(children);
      return;
    }
    let live = true;
    const out = el.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateY(-40%)" },
      ],
      { duration: 120, easing: "cubic-bezier(0.4,0,1,1)" },
    );
    void out.finished
      .catch(() => undefined)
      .then(() => {
        if (!live) return;
        setShown(children);
        el.animate(
          [
            { opacity: 0, transform: "translateY(40%)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 180, easing: "cubic-bezier(0.2,0.8,0.2,1)" },
        );
      });
    return () => {
      live = false;
      out.cancel();
    };
  }, [children, shown]);
  return (
    <span ref={ref} aria-live="polite" className="inline-block">
      {shown}
    </span>
  );
}

/** Shakes its child once each time `nonce` changes: a refused form. The message does the telling. */
export function useShake<T extends HTMLElement>(nonce: number) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!nonce || !el || calm() || typeof el.animate !== "function") return;
    el.animate(
      [0, -6, 6, -4, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
      { duration: 360, easing: "ease-out" },
    );
  }, [nonce]);
  return ref;
}

/** A tick that draws itself: for the two moments the owner waited for (approved, finished). */
export function SuccessCheck({ label }: { label: string }) {
  return (
    <svg
      className="council-check h-6 w-6 shrink-0"
      viewBox="0 0 52 52"
      role="img"
      aria-label={label}
    >
      <circle cx="26" cy="26" r="24" fill="none" />
      <path fill="none" d="M15 27l7 7 15-16" />
    </svg>
  );
}

/** "Claude is debating": words that shimmer only while the work is going on. */
export function Thinking({ who, what }: { who: CouncilSeatId; what: string }) {
  return (
    <div className="council-reveal flex items-center gap-3" role="status" data-testid="thinking">
      <SeatAvatar who={who} size="sm" thinking />
      <span className="council-shimmer text-[0.9rem]">
        {speakerName(who)} is {what}
      </span>
    </div>
  );
}

export function Card({
  children,
  className,
  testId,
}: {
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      className={cx("rounded-xl border border-line bg-panel p-4 sm:p-5", className)}
    >
      {children}
    </section>
  );
}

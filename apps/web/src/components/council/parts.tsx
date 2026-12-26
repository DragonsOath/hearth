import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Flame, User } from "lucide-react";
import {
  COUNCIL_ALL_SEAT_IDS,
  councilProfiles,
  councilSeat,
  type CouncilSeatId,
  type CouncilSeatProfile,
  type CouncilSeats,
  type CouncilStepOwner,
} from "@dragon-control/core";
import { AgentPicture } from "../agents/AgentLook";
import { useWorkspace } from "../../data/api";
import { OwnerAvatar } from "../shell/OwnerAvatar";
import { cx } from "../ui";

/**
 * The Council's small parts: who is who (Ember's picture, the name the owner gave, and a color of
 * its own for every seat, so the voices never blur together), and the room's few moments of
 * motion (docs/design/COUNCIL.md, "Motion").
 */

const isSeat = (who: Speaker): who is CouncilSeatId =>
  who !== "owner" && who !== "you" && who !== "system";

export type Speaker = CouncilSeatId | "owner" | "system" | "you";

/** A Council's seats as everyone sees them, for every part of its room. */
const SeatsContext = createContext<readonly CouncilSeatProfile[]>([]);

/** Gives a room (or a team being put together) its seats' names and pictures. */
export function SeatsProvider({ seats, children }: { seats: CouncilSeats; children: ReactNode }) {
  const profiles = useMemo(() => councilProfiles(seats), [seats]);
  return <SeatsContext.Provider value={profiles}>{children}</SeatsContext.Provider>;
}

/** The seats of the room this is shown in, in speaking order. */
export const useSeatProfiles = (): readonly CouncilSeatProfile[] => useContext(SeatsContext);

/** One seat as it is shown here. Outside a room, a seat reads as its kind with the first picture. */
export function useSeatProfile(who: Speaker): CouncilSeatProfile | undefined {
  const profiles = useContext(SeatsContext);
  return useMemo(
    () =>
      isSeat(who)
        ? (profiles.find((p) => p.id === who) ?? councilProfiles({ [who]: { mode: "new" } })[0])
        : undefined,
    [profiles, who],
  );
}

/** The name on a speaker's messages: the seat's own name, "You", or "Hearth". */
export function useSpeakerName(): (who: Speaker) => string {
  const profiles = useContext(SeatsContext);
  return (who) =>
    who === "owner" || who === "you"
      ? "You"
      : who === "system"
        ? "Hearth"
        : (profiles.find((p) => p.id === who)?.name ?? councilSeat(who).name);
}

/**
 * A seat's own color (12-25, the owner: "each agent gets its own distinct color"): the first seat
 * in speaking order takes the first of six, and so on. The six are theme tokens picked to be told
 * apart with every kind of color blindness (index.css, lib/theme.ts). Color is never the only
 * sign: the picture and the name are always there too.
 */
export const seatTint = (index: number): string =>
  `var(--color-seat-${(Math.max(index, 0) % 6) + 1})`;

/**
 * A seat's color for words (its name, its name inside a message): the color leaned toward the
 * theme's own ink, so small text keeps its contrast on every theme, light or dark.
 */
export const tintInk = (color: string): string =>
  `color-mix(in oklab, ${color} 55%, var(--color-ink))`;

/**
 * A speaker's color in this room: a seat's own, the accent for the owner, muted for Hearth's
 * notes. Outside a room (a seat drawn on its own) a seat still gets a steady color.
 */
export function useSpeakerColor(): (who: Speaker) => string {
  const profiles = useContext(SeatsContext);
  return (who) => {
    if (who === "owner" || who === "you") return "var(--color-accent)";
    if (who === "system") return "var(--color-muted)";
    const at = profiles.findIndex((p) => p.id === who);
    return seatTint(at >= 0 ? at : COUNCIL_ALL_SEAT_IDS.indexOf(who));
  };
}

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
  const seat = useSeatProfile(who);
  const color = useSpeakerColor()(who);
  // The owner's own picture (Settings), as beside his messages in the Lair and the War Room
  // (12-24); the plain person icon only when he has not set one.
  const ownPicture = Boolean(useWorkspace().data?.ownerAvatarAt);
  if (who === "owner" && ownPicture)
    return (
      <span className="shrink-0" data-testid="council-owner-picture">
        <OwnerAvatar
          className={cx(
            "border border-gold/40",
            size === "sm" ? "h-7 w-7 text-[0.62rem]" : "h-10 w-10 text-[0.8rem]",
          )}
        />
      </span>
    );
  if (seat)
    return (
      <AgentPicture
        image={seat.image}
        program={seat.agent}
        tint={color}
        size={size}
        thinking={thinking}
        off={off}
      />
    );
  const Icon = who === "system" ? Flame : User;
  return (
    <span
      aria-hidden
      className={cx(
        "council-avatar relative flex shrink-0 items-center justify-center rounded-full border",
        size === "sm" ? "h-7 w-7" : "h-10 w-10",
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
  const color = useSpeakerColor()(owner);
  const name = useSpeakerName();
  return (
    <span
      className="inline-flex items-center rounded-full border px-2 py-0.5 text-[0.72rem] leading-none font-medium whitespace-nowrap"
      style={{
        color: tintInk(color),
        borderColor: `color-mix(in srgb, ${color} 55%, transparent)`,
        background: `color-mix(in srgb, ${color} 14%, transparent)`,
      }}
    >
      {name(owner)}
    </span>
  );
}

/** Who a plan step can belong to in this Council: its own seats, or the owner. */
export const ownerChoices = (
  seats: readonly CouncilSeatProfile[],
): { value: CouncilStepOwner; label: string }[] => [
  ...seats.map((p) => ({
    value: p.id as CouncilStepOwner,
    label: p.name === p.runsOn ? p.name : `${p.name} (${p.runsOn})`,
  })),
  { value: "you", label: "You" },
];

export const calm = () =>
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

/** Shakes an element once: a refused form. The message next to it does the telling. */
export function shake(el: HTMLElement | null) {
  if (!el || calm() || typeof el.animate !== "function") return;
  el.animate(
    [0, -6, 6, -4, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
    { duration: 360, easing: "ease-out" },
  );
}

/** Shakes its child once each time `nonce` changes: a refused form. The message does the telling. */
export function useShake<T extends HTMLElement>(nonce: number) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (nonce) shake(ref.current);
  }, [nonce]);
  return ref;
}

/**
 * A count that gives a small pop when it changes (a seat added or taken away), so the eye lands
 * on what moved. The digits keep their width, and the number is real text.
 */
export function PopNumber({ value, className }: { value: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useEffect(() => {
    const el = ref.current;
    if (last.current === value) return;
    last.current = value;
    if (!el || calm() || typeof el.animate !== "function") return;
    el.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }],
      {
        duration: 220,
        easing: "cubic-bezier(0.2,0.8,0.2,1)",
      },
    );
  }, [value]);
  return (
    <span ref={ref} className={cx("inline-block tabular-nums", className)}>
      {value}
    </span>
  );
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
  const name = useSpeakerName();
  return (
    <div className="council-reveal flex items-center gap-3" role="status" data-testid="thinking">
      <SeatAvatar who={who} size="sm" thinking />
      <span className="council-shimmer text-[0.9rem]">
        {name(who)} is {what}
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

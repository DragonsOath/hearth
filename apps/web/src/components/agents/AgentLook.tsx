import { useId, useState } from "react";
import {
  BookUser,
  Braces,
  Check,
  Cpu,
  MessageCircle,
  MessagesSquare,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import {
  AGENT_NAME_MAX,
  AGENT_PROGRAM_NAMES,
  EMBER_PICTURES,
  emberPicture,
  emberPictureSrc,
  type AgentProgram,
  type EmberPictureId,
} from "@dragon-control/core";
import { cx } from "../ui";
import "./agent-look.css";

/**
 * How an agent is told apart wherever several share a room (a Council's seats, the War Room's
 * agents): one of Ember's pictures, the name the owner gave it, and a badge for the program it
 * runs on. The badge is an icon and words, never a color alone.
 */

const PROGRAM_ICONS: Record<AgentProgram, LucideIcon> = {
  "claude-code": SquareTerminal,
  claude: MessageCircle,
  codex: Braces,
  chatgpt: MessagesSquare,
  ollama: Cpu,
};

/** Each program's own tint (a theme token, so every theme keeps them apart). */
const PROGRAM_TINTS: Record<AgentProgram, string> = {
  "claude-code": "var(--color-tint-gold)",
  claude: "var(--color-tint-violet)",
  codex: "var(--color-tint-teal)",
  chatgpt: "var(--color-tint-blue)",
  ollama: "var(--color-tint-red)",
};

export const programTint = (program: AgentProgram): string => PROGRAM_TINTS[program];

/** What an agent runs on, as a small badge: its program's icon and name. */
export function AgentBadge({
  program,
  className,
  tint,
}: {
  program: AgentProgram;
  className?: string;
  /** The agent's own color where it has one (a Council's seat), instead of its program's. */
  tint?: string | undefined;
}) {
  const Icon = PROGRAM_ICONS[program];
  return (
    <span
      className={cx("agent-badge", className)}
      style={{ ["--agent-tint" as string]: tint ?? PROGRAM_TINTS[program] }}
      data-testid="agent-badge"
      data-program={program}
    >
      <Icon aria-hidden strokeWidth={1.75} className="agent-badge-icon" />
      <span className="sr-only">Runs on </span>
      {AGENT_PROGRAM_NAMES[program]}
    </span>
  );
}

/** A small marker for the one agent that knows the owner. */
export function KnowsYouMark({ className }: { className?: string }) {
  return (
    <span
      className={cx("agent-knows", className)}
      title="Holds your background from an earlier chat. The other agents ask it about you."
      data-testid="agent-knows-you"
    >
      <BookUser aria-hidden strokeWidth={1.75} className="agent-badge-icon" />
      Knows you
    </span>
  );
}

/** An agent's picture: Ember, in a soft round frame tinted for what the agent runs on. */
export function AgentPicture({
  image,
  program,
  size = "md",
  thinking = false,
  off = false,
  className,
  tint,
}: {
  image: EmberPictureId;
  program?: AgentProgram | undefined;
  /** The agent's own color (a Council's seat), instead of its program's. */
  tint?: string | undefined;
  size?: "sm" | "md" | "lg";
  /** Working right now: a soft ring around it. */
  thinking?: boolean;
  /** Sitting out: dimmed. */
  off?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      data-thinking={thinking ? "true" : undefined}
      data-size={size}
      data-image={image}
      className={cx("agent-picture council-avatar", off && "opacity-40", className)}
      style={
        tint || program
          ? { ["--agent-tint" as string]: tint ?? PROGRAM_TINTS[program!] }
          : undefined
      }
    >
      <img src={emberPictureSrc(image)} alt="" draggable={false} loading="lazy" />
    </span>
  );
}

/**
 * Choosing an agent's picture: a button showing the one it wears, which opens Ember's pictures
 * right under it. A picture another agent wears cannot be taken, and says whose it is.
 */
export function PicturePicker({
  value,
  onChange,
  taken,
  program,
  tint,
  who,
  testId,
}: {
  value: EmberPictureId;
  onChange: (next: EmberPictureId) => void;
  /** Pictures the other agents wear, with each wearer's name. */
  taken: Partial<Record<EmberPictureId, string>>;
  program?: AgentProgram | undefined;
  /** The agent's own color (a Council's seat), instead of its program's. */
  tint?: string | undefined;
  /** Whose picture this is, for the button's name. */
  who: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="agent-picker" data-open={open ? "true" : "false"}>
      <button
        type="button"
        className="agent-picker-button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Change ${who}'s picture`}
        title="Change picture"
        onClick={() => setOpen((v) => !v)}
        data-testid={testId}
      >
        <AgentPicture image={value} program={program} tint={tint} size="lg" />
      </button>
      {open && (
        <div
          id={id}
          role="radiogroup"
          aria-label={`A picture for ${who}`}
          className="agent-picker-grid council-reveal"
          data-testid={testId ? `${testId}-grid` : undefined}
        >
          {EMBER_PICTURES.map((p) => {
            const worn = taken[p.id];
            const picked = p.id === value;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={picked}
                aria-label={worn ? `${p.alt}, worn by ${worn}` : p.alt}
                title={worn ? `Worn by ${worn}` : p.alt}
                disabled={Boolean(worn)}
                className="agent-picker-choice"
                data-picture={p.id}
                onClick={() => {
                  onChange(p.id);
                  setOpen(false);
                }}
              >
                <img src={emberPictureSrc(p.id)} alt="" draggable={false} loading="lazy" />
                {picked && (
                  <span className="agent-picker-tick" aria-hidden>
                    <Check strokeWidth={2.5} className="h-3 w-3" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** An agent's name, typed where it is shown. */
export function AgentNameField({
  value,
  onChange,
  onCommit,
  label,
  invalid = false,
  testId,
}: {
  value: string;
  onChange: (next: string) => void;
  /** Called when the owner leaves the field or presses Enter (for places that save at once). */
  onCommit?: (() => void) | undefined;
  label: string;
  invalid?: boolean;
  testId?: string;
}) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onCommit}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        (e.target as HTMLInputElement).blur();
      }}
      maxLength={AGENT_NAME_MAX}
      aria-label={label}
      aria-invalid={invalid || undefined}
      autoComplete="off"
      spellCheck={false}
      className="agent-name-field"
      data-testid={testId}
    />
  );
}

/**
 * The switch that marks the one agent that knows the owner. A real checkbox underneath, so it
 * works with a keyboard and a screen reader; the knob slides and its tick draws.
 */
export function KnowsMeSwitch({
  checked,
  onChange,
  disabled = false,
  who,
  testId,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  who: string;
  testId?: string;
}) {
  return (
    <label className="agent-switch" data-checked={checked ? "true" : "false"}>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={`${who} knows me`}
        data-testid={testId}
      />
      <span className="agent-switch-track" aria-hidden>
        <span className="agent-switch-knob">
          <svg viewBox="0 0 12 12" className="agent-switch-tick">
            <path d="M2.5 6.2 5 8.6 9.5 3.6" pathLength="1" />
          </svg>
        </span>
      </span>
      <span className="agent-switch-words">
        <span className="agent-switch-title">Knows me</span>
        <span className="agent-switch-help">
          This chat holds my background. The other agents ask it about me, so I never explain twice.
        </span>
      </span>
    </label>
  );
}

/** The words for a picture (what a screen reader would say if it were not decorative). */
export const pictureWords = (id: EmberPictureId): string => emberPicture(id).alt;

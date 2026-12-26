import { TODO_CATEGORY_LABEL, type TodoCategory } from "@dragon-control/core";
import { cx } from "../ui";

/**
 * Pieces the To-do page and the Lair's To-do panel share, so a task reads the same in both: the
 * tick, and the colored tag that says what kind of thing it is.
 */

/**
 * Each kind keeps a color of its own, so a list reads at a glance. These are the project tints,
 * not the status colors: red here says "a problem to fix", never "this failed".
 */
const KIND_TONE: Record<TodoCategory, string> = {
  issue: "border-tint-red/45 bg-tint-red/12 text-tint-red",
  task: "border-tint-blue/45 bg-tint-blue/12 text-tint-blue",
  idea: "border-tint-violet/45 bg-tint-violet/14 text-tint-violet",
};

export const KIND_DOT: Record<TodoCategory, string> = {
  issue: "bg-tint-red",
  task: "bg-tint-blue",
  idea: "bg-tint-violet",
};

/** Issue, Task or Idea, in its color. One width, so the titles beside it line up. */
export function KindTag({ kind, className }: { kind: TodoCategory; className?: string }) {
  return (
    <span
      className={cx(
        "inline-flex w-[3.1rem] shrink-0 justify-center rounded-full border py-px text-[0.72rem] leading-[1.35] font-medium",
        KIND_TONE[kind],
        className,
      )}
    >
      {TODO_CATEGORY_LABEL[kind]}
    </span>
  );
}

/**
 * The tick beside a task. A button with the checkbox role, so it has room for a finger while the
 * box itself stays small, and the mark can draw itself (index.css, .todo-check).
 */
export function DoneCheck({
  checked,
  label,
  onChange,
  disabled,
  edge,
}: {
  checked: boolean;
  label: string;
  onChange: () => void;
  disabled?: boolean;
  /** The box sits at the left edge of a narrower button (the Lair's panel, which has less room). */
  edge?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onChange}
      className={cx(
        "todo-check flex h-10 shrink-0 cursor-pointer items-center rounded-lg disabled:cursor-default",
        edge ? "w-7 justify-start" : "w-9 justify-center",
      )}
    >
      <span className="todo-check-box flex h-[1.15rem] w-[1.15rem] items-center justify-center rounded-[6px] border">
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true">
          <path
            d="M3.5 8.6l3 3 6-6.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    </button>
  );
}

import type { KeyboardEvent } from "react";
import { Mic } from "lucide-react";
import { isTouchOnly } from "../../lib/media";
import { cx } from "../ui";
import type { useMic } from "./useMic";

/**
 * The microphone button of Hearth's chat boxes (the Lair's, and the Council's since 12-24): press
 * to speak, press again to stop; the words go through Hearth's speech-to-text into the box. While
 * listening it turns red and moves with your voice. One button, so every chat box hears the same.
 */
export function MicButton({
  mic,
  onStart,
  label,
  className,
}: {
  mic: ReturnType<typeof useMic>;
  /** Start listening (the box remembers what was typed before). */
  onStart: () => void;
  /** "Speak to Ember", "Speak to the Council". */
  label: string;
  className?: string;
}) {
  const listening = mic.state === "listening";
  return (
    <button
      type="button"
      onClick={() => (listening ? void mic.stop() : onStart())}
      disabled={mic.state === "starting" || mic.state === "transcribing"}
      aria-pressed={listening}
      aria-label={listening ? "Stop listening" : label}
      className={cx(
        "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border transition-colors duration-200 disabled:opacity-40",
        listening
          ? "border-bad bg-bad/15 text-bad"
          : "border-line-strong text-gold hover:border-gold/60",
        className,
      )}
      data-testid="mic-button"
    >
      <Mic
        strokeWidth={1.75}
        className={cx(
          "mic-buzz h-5 w-5 transition-transform duration-75",
          listening && mic.level > 0.06 && "animate-[mic-buzz_0.18s_linear_infinite]",
        )}
        style={listening ? { scale: (1 + Math.min(mic.level, 1) * 0.35).toFixed(3) } : undefined}
      />
    </button>
  );
}

/**
 * Whether Enter in a chat box sends (the rule every Hearth chat box follows). A keyboard: Enter
 * sends, Shift+Enter is a new line. A phone's on-screen keyboard (a touchscreen and no mouse or
 * trackpad): Enter is a new line, the button sends. A browser that reports no pointer at all (a
 * remote desktop) is a keyboard. Never while a word is still being composed (phone keyboards,
 * IMEs).
 */
export function sendsOnEnter(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return false;
  return !isTouchOnly();
}

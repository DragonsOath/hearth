import { useRef, useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Loader2,
  MessageCircleQuestion,
  Mic,
  Paperclip,
  Play,
  Square,
  X,
} from "lucide-react";
import {
  COUNCIL_TEXT_MAX,
  type CouncilMessage,
  type CouncilSeatProfile,
} from "@dragon-control/core";
import { useAddRoomDocuments } from "../../data/documents";
import { useVoice } from "../../data/voice";
import type { CouncilRoom } from "../../data/council";
import { MicButton, sendsOnEnter } from "../cave/MicButton";
import { useMic } from "../cave/useMic";
import { fromPicker } from "../documents/collect";
import { cx } from "../ui";
import { SeatAvatar, SwapText, speakerColor, useSpeakerName } from "./parts";
import { oneLine, type OpenQuestion } from "./questions";
import { runLine } from "./runLine";

/** What the owner is replying to: a message, and maybe one question in it. */
export interface Replying {
  message: CouncilMessage;
  quote?: string;
}

/** Play round, while it reads: whose answer, of how many. */
export interface RoundPlayer {
  title: string;
  who: string;
  at: number;
  of: number;
}

/**
 * The Council's message box (12-24): the same parts as the Lair's chat box (MicButton for
 * Hearth's speech-to-text, the Enter rule, the paperclip), with the Council's own on top: Stop and
 * where the team is, Play round while it reads, the questions waiting for him, the quote he is
 * replying to, and the @name chips. Sticky, so all of it stays in reach while the room scrolls.
 */
export function Composer({
  room,
  lineup,
  text,
  setText,
  replying,
  setReplying,
  questions,
  onAnswer,
  sending,
  error,
  onSend,
  onRun,
  running,
  canRun,
  unread,
  onJump,
  player,
  onStopPlayer,
  inputRef,
}: {
  room: CouncilRoom;
  lineup: CouncilSeatProfile[];
  text: string;
  setText: (v: string | ((v: string) => string)) => void;
  replying: Replying | null;
  setReplying: (r: Replying | null) => void;
  questions: OpenQuestion[];
  onAnswer: (q: OpenQuestion) => void;
  sending: boolean;
  error: string | null;
  onSend: () => void;
  /** Stop, or Continue. */
  onRun: () => void;
  running: boolean;
  canRun: boolean;
  unread: number;
  onJump: () => void;
  player: RoundPlayer | null;
  onStopPlayer: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const name = useSpeakerName();
  const voice = useVoice();
  const voiceReady = Boolean(voice.data?.configured);
  const before = useRef("");
  const mic = useMic((heard) => {
    setText(before.current.trim() ? `${before.current.trimEnd()} ${heard}` : heard);
    inputRef.current?.focus();
  });
  const docs = useAddRoomDocuments({ kind: "council", id: room.id });
  const file = useRef<HTMLInputElement>(null);
  const [asked, setAsked] = useState(0);
  const question = questions.length ? questions[asked % questions.length]! : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSend();
  };

  return (
    <form onSubmit={submit} className="council-composer" data-testid="council-composer">
      {unread > 0 && (
        <div className="pointer-events-none absolute inset-x-0 -top-14 flex justify-center">
          <button
            type="button"
            onClick={onJump}
            className="council-reveal pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full border border-gold/60 bg-panel px-4 text-[0.85rem] text-gold shadow-[0_6px_20px_rgba(0,0,0,0.45)] transition-colors duration-150 hover:bg-gold/15 focus-visible:outline-2 focus-visible:outline-gold"
            data-testid="council-new-messages"
          >
            <ArrowDown aria-hidden strokeWidth={2} className="h-4 w-4" />
            {unread === 1 ? "1 new message" : `${unread} new messages`}
          </button>
        </div>
      )}
      {/* Stop is always in reach while anything runs (12-24: in the header it scrolled away, and
          the owner thought the agents would talk forever), with where they are, so it is plain
          that it ends. */}
      {(running || canRun) && (
        <div className="mb-2 flex items-center gap-2" data-testid="council-runbar">
          <p
            role="status"
            className={cx(
              "min-w-0 flex-1 px-1 text-[0.82rem] leading-snug",
              running ? "council-shimmer" : "text-muted",
            )}
            data-testid="council-running"
          >
            {running ? runLine(room) : "Stopped. Press Continue to pick it up."}
          </p>
          <button
            type="button"
            disabled={sending}
            onClick={onRun}
            aria-label={running ? "Stop" : "Continue"}
            data-testid={running ? "council-stop" : "council-continue"}
            className={cx(
              "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border px-4 text-[0.85rem] font-medium transition-colors duration-150 disabled:opacity-40",
              running
                ? "border-bad/60 text-bad hover:bg-bad/10"
                : "border-gold/60 text-gold hover:bg-gold/10",
            )}
          >
            <span className="council-icon-swap" aria-hidden>
              <Square
                data-shown={running ? "true" : "false"}
                strokeWidth={1.75}
                className="h-4 w-4"
              />
              <Play
                data-shown={running ? "false" : "true"}
                strokeWidth={1.75}
                className="h-4 w-4"
              />
            </span>
            <SwapText>{running ? "Stop" : "Continue"}</SwapText>
          </button>
        </div>
      )}
      {/* Play round, while it reads: it stays here, in reach, until it ends or is stopped. */}
      {player && (
        <div
          className="council-reveal mb-2 flex items-center gap-2 rounded-lg border border-gold/40 bg-gold/5 px-2.5 py-1.5"
          role="status"
          data-testid="council-player"
        >
          <span className="min-w-0 flex-1 text-[0.82rem] leading-snug text-ink">
            Reading {player.title}: <b className="font-semibold">{player.who}</b> ({player.at} of{" "}
            {player.of})
          </span>
          <button
            type="button"
            onClick={onStopPlayer}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border border-line-strong px-3 text-[0.8rem] text-ink transition-colors duration-150 hover:border-gold"
            data-testid="council-player-stop"
          >
            <Square aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
            Stop
          </button>
        </div>
      )}
      {room.phase === "draft" && !running && (
        <p
          className="mb-2 px-1 text-[0.78rem] leading-snug text-faint"
          data-testid="council-draft-hint"
        >
          Ask the team anything now. Press Start the discussion when you want them to plan.
        </p>
      )}
      {/* The questions waiting for him, one at a time: answer this one, or go to the next. */}
      {question && !replying && (
        <div
          className="mb-2 flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5"
          data-testid="council-open-questions"
        >
          <MessageCircleQuestion
            aria-hidden
            strokeWidth={1.75}
            className="h-4 w-4 shrink-0 text-gold"
          />
          <p className="min-w-0 flex-1 truncate text-[0.8rem] text-muted">
            <span className="text-ink">
              {questions.length === 1
                ? "1 question for you"
                : `${questions.length} questions for you`}
            </span>
            {": "}
            <span data-testid="council-open-question">
              {name(question.author)} asks, {question.quote}
            </span>
          </p>
          <button
            type="button"
            onClick={() => onAnswer(question)}
            className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-gold/50 px-3 text-[0.8rem] text-gold transition-colors duration-150 hover:bg-gold/10"
            data-testid="council-open-answer"
          >
            Answer
          </button>
          {questions.length > 1 && (
            <button
              type="button"
              onClick={() => setAsked((a) => a + 1)}
              className="inline-flex min-h-9 shrink-0 items-center rounded-md px-2 text-[0.8rem] text-muted transition-colors duration-150 hover:text-ink"
              data-testid="council-open-next"
            >
              Next
            </button>
          )}
        </div>
      )}
      {/* What he is replying to: its writer, a line of it, and X to let it go. */}
      {replying && (
        <div
          className="council-reveal mb-2 flex items-start gap-2 rounded-lg border-l-2 border-gold bg-gold/5 px-2.5 py-1.5"
          data-testid="council-replying"
        >
          <SeatAvatar who={replying.message.author} size="sm" />
          <p className="min-w-0 flex-1 text-[0.8rem] leading-snug text-muted">
            <span className="block text-ink">
              {replying.quote ? "Answering" : "Replying to"}{" "}
              <b className="font-semibold">{name(replying.message.author)}</b>
            </span>
            <span className="line-clamp-2 break-words" data-testid="council-replying-quote">
              {replying.quote ?? oneLine(replying.message.body)}
            </span>
          </p>
          <button
            type="button"
            onClick={() => setReplying(null)}
            aria-label="Cancel the reply"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted transition-colors duration-150 hover:text-ink"
            data-testid="council-replying-cancel"
          >
            <X aria-hidden strokeWidth={1.75} className="h-4 w-4" />
          </button>
        </div>
      )}
      {/* The @name chips; while replying the reply already goes to who asked. */}
      {!replying && (
        <div className="mb-2 flex flex-wrap gap-2">
          {lineup.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setText((v) => `@${s.name} ${v}`)}
              className="min-h-9 shrink-0 rounded-full border border-line-strong px-3 text-[0.78rem] text-muted transition-colors duration-150 hover:text-ink"
              style={{ borderColor: `color-mix(in srgb, ${speakerColor(s.id)} 40%, transparent)` }}
              data-testid="council-call"
            >
              @{s.name}
            </button>
          ))}
        </div>
      )}
      {mic.state === "listening" && (
        <p
          className="mb-2 px-1 text-[0.8rem] text-bad"
          role="status"
          data-testid="council-listening"
        >
          Listening… {mic.seconds}s. Press the microphone again when you are done.
        </p>
      )}
      {mic.state === "transcribing" && (
        <p className="mb-2 flex items-center gap-2 px-1 text-[0.8rem] text-muted" role="status">
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> Writing down what you said…
        </p>
      )}
      {/* The same box as the Lair's: the words, the paperclip, the microphone, Send. */}
      <div className="flex items-end gap-1.5 rounded-xl border border-line-strong bg-bg/80 p-1.5 focus-within:border-gold/60">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Message the Council</span>
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && replying) {
                setReplying(null);
                return;
              }
              // Hearth's chat-box rule, as in the Lair: Enter sends with a keyboard.
              if (!sendsOnEnter(e)) return;
              e.preventDefault();
              onSend();
            }}
            rows={text.length > 80 || text.includes("\n") ? 3 : 1}
            maxLength={COUNCIL_TEXT_MAX.message}
            autoCapitalize="sentences"
            spellCheck
            placeholder={
              replying
                ? "Your answer"
                : running
                  ? "Say something: they see it next turn"
                  : "Message the Council"
            }
            className="max-h-40 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-[0.95rem] leading-snug text-ink placeholder:text-faint focus:outline-none"
            data-testid="council-input"
          />
        </label>
        <input
          ref={file}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            void docs.add(fromPicker(e.target.files));
            e.target.value = "";
          }}
          data-testid="council-attach-input"
        />
        <button
          type="button"
          onClick={() => file.current?.click()}
          disabled={Boolean(docs.progress)}
          aria-label="Add files to this Council's Documents"
          title="Add files to this Council's Documents: every agent can read them"
          className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-faint transition-colors duration-200 hover:text-gold disabled:opacity-40"
          data-testid="council-attach"
        >
          {docs.progress ? (
            <Loader2 aria-hidden className="h-5 w-5 animate-spin" />
          ) : (
            <Paperclip aria-hidden strokeWidth={1.5} className="h-5 w-5" />
          )}
        </button>
        {voiceReady ? (
          <MicButton
            mic={mic}
            onStart={() => {
              before.current = text;
              void mic.start();
            }}
            label="Speak to the Council"
          />
        ) : (
          voice.data && (
            <span
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line text-faint"
              title="Speaking needs voice: Settings, Ember, Voice"
              aria-label="Speaking needs voice: Settings, Ember, Voice"
              role="img"
              data-testid="mic-not-set-up"
            >
              <Mic aria-hidden strokeWidth={1.75} className="h-5 w-5" />
            </span>
          )
        )}
        <button
          type="submit"
          disabled={!text.trim() || sending}
          aria-label="Send"
          data-testid="council-send"
          className="dc-primary flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-transform duration-100 active:scale-95 disabled:opacity-40"
        >
          <ArrowUp aria-hidden strokeWidth={2} className="h-5 w-5" />
        </button>
      </div>
      {(error || mic.error || docs.problems.length > 0) && (
        <p role="alert" className="mt-2 text-[0.85rem] text-bad">
          {error ?? mic.error ?? docs.problems.join(" ")}
        </p>
      )}
      {docs.progress === null && docs.notes.length > 0 && (
        <p className="mt-1 text-[0.78rem] text-muted">{docs.notes.join(" ")}</p>
      )}
    </form>
  );
}

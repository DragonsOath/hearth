import { useEffect, useState } from "react";
import { FolderOpen, Search } from "lucide-react";
import type { PastChat, PastChatList } from "@dragon-control/core";
import { ago } from "../../lib/format";
import { KnowsMeSwitch } from "../agents/AgentLook";
import { Sheet } from "../ui";

/**
 * "Resume a past chat": the chats Claude Code or Codex keep on one PC, newest first, to pick one
 * from. Used by the Council (a seat joins from it) and the War Room (a project continues from
 * it). Either way the chosen chat joins as a copy, made by the program itself: the original is
 * left as it is.
 */
export function PastChatPicker({
  who,
  program: runsOn,
  load,
  onPick,
  onClose,
  knows,
}: {
  /** Who joins from the chat, as shown: the name the owner gave it, or "Claude Code", "Codex 2". */
  who: string;
  /** Whose chats are listed. Left out, it is read from `who` (a seat called by its kind's name). */
  program?: "Claude Code" | "Codex" | undefined;
  /** Reads the list (the caller knows which PC and which program). */
  load: (query: string) => Promise<PastChatList>;
  onPick: (chat: PastChat) => void;
  onClose: () => void;
  /**
   * Where the chat is chosen and marked in one step (the War Room): whether the chat about to
   * be picked is the one that knows the owner.
   */
  knows?: { checked: boolean; onChange: (next: boolean) => void } | undefined;
}) {
  const [typed, setTyped] = useState("");
  const [list, setList] = useState<PastChatList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // A short wait while typing, so each letter is not its own search.
    const t = window.setTimeout(
      () => {
        load(typed.trim()).then(
          (l) => {
            if (!live) return;
            setList(l);
            setError(null);
          },
          (e: unknown) => {
            if (live) setError(e instanceof Error ? e.message : "The chats could not be read.");
          },
        );
      },
      typed ? 250 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [typed, load]);

  // A second seat of a kind ("Codex 2") reads the same program's chats as the first.
  const program = runsOn ?? (/^(Codex|ChatGPT)(\s|$)/.test(who) ? "Codex" : "Claude Code");
  return (
    <Sheet
      label={`Resume a past chat as ${who}`}
      eyebrow={list ? `On ${list.pc}` : "Past chats"}
      title="Resume a past chat"
      onClose={onClose}
      wide
    >
      <div
        data-testid="past-chats"
        className="council-solid -mx-6 -mt-2 -mb-8 min-h-full px-6 pt-2 pb-8"
      >
        <p className="text-[0.9rem] leading-relaxed text-muted">
          Joins as a copy; your original chat stays as it is. These are {program}&apos;s chats on{" "}
          {list?.pc ?? "this PC"}: a chat can only be resumed on the PC it was made on.
        </p>
        {knows && (
          <div className="mt-3 rounded-lg border border-line bg-raised/40 px-3 py-1">
            <KnowsMeSwitch
              checked={knows.checked}
              onChange={knows.onChange}
              who={who}
              testId="past-chats-knows"
            />
          </div>
        )}
        <label className="relative mt-4 block">
          <span className="sr-only">Search past chats</span>
          <Search
            aria-hidden
            strokeWidth={1.5}
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-faint"
          />
          <input
            type="search"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Search by title, first message or folder"
            className="min-h-11 w-full rounded-lg border border-line-strong bg-bg pr-3 pl-9 text-[0.95rem] text-ink placeholder:text-faint focus:border-gold focus:outline-none"
            data-testid="past-chats-search"
          />
        </label>
        {error ? (
          <p role="alert" className="mt-4 text-[0.9rem] text-bad">
            {error}
          </p>
        ) : !list ? (
          <div className="mt-4 space-y-2" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="shimmer h-16 rounded-lg" />
            ))}
          </div>
        ) : list.chats.length === 0 ? (
          <p className="mt-6 text-[0.9rem] text-muted" data-testid="past-chats-empty">
            {list.note ?? (typed ? "No past chat matches that." : `No past ${program} chats here.`)}
          </p>
        ) : (
          <ul className="mt-4 space-y-2">
            {list.chats.map((c, i) => (
              <li
                key={c.id}
                className="council-reveal"
                style={{ ["--i" as string]: Math.min(i, 8) }}
              >
                <button
                  type="button"
                  onClick={() => onPick(c)}
                  data-testid="past-chat"
                  className="block w-full rounded-lg border border-line bg-raised/60 px-4 py-3 text-left transition-colors duration-150 hover:border-gold focus-visible:border-gold focus-visible:outline-none"
                >
                  <span className="block text-[0.95rem] leading-snug break-words text-ink">
                    {c.title}
                  </span>
                  {c.firstMessage && c.firstMessage !== c.title && (
                    <span className="mt-1 line-clamp-2 block text-[0.8rem] text-muted">
                      {c.firstMessage}
                    </span>
                  )}
                  <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.75rem] text-faint">
                    <span>{ago(c.updatedAt)}</span>
                    {c.folder && (
                      <span className="flex min-w-0 items-center gap-1">
                        <FolderOpen
                          aria-hidden
                          strokeWidth={1.5}
                          className="h-3.5 w-3.5 shrink-0"
                        />
                        <span className="truncate">{c.folder}</span>
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type TouchEvent } from "react";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  LayoutGrid,
  MessageCircleQuestion,
  Play,
  Square,
} from "lucide-react";
import type { CouncilMessage, CouncilSeatId, CouncilView } from "@dragon-control/core";
import { AgentBadge, KnowsYouMark } from "../agents/AgentLook";
import { cx } from "../ui";
import { Message, MessageActions, Questions, Said, clock, noteOf } from "./Message";
import {
  cardsOf,
  gridShape,
  neighbour,
  pageLabel,
  pageTitle,
  type Page,
  type PageCard,
} from "./pages";
import {
  SeatAvatar,
  SwapText,
  Thinking,
  useSeatProfile,
  useSpeakerColor,
  useSpeakerName,
} from "./parts";
import { questionsIn } from "./questions";
import { messageAnchor, useRoomActions } from "./room";

/**
 * The room one round at a time (12-25, the owner: "easy reading, I would rather click than
 * scroll"). One page is on screen: his own words once on top, then a card for each agent with the
 * first lines of its answer. Previous, Next and Latest move between pages (so do the arrow keys),
 * and "Read full answer" opens one agent's answer in full, with Previous agent and Next agent to
 * go round the table. Up to four cards sit side by side; five or six are three across and two
 * down. On a phone one card shows at a time, under a wrapped row of the agents' chips.
 */

type Room = Pick<CouncilView, "maxRounds" | "steps" | "running" | "seats">;

const pagerButton =
  "inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-line-strong px-3 text-[0.85rem] text-ink transition-colors duration-150 hover:border-gold hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-default disabled:opacity-35 disabled:hover:border-line-strong disabled:hover:text-ink";

/** Previous, the page's name (press it to pick any page), Next, and Latest. */
export function Pager({
  pages,
  at,
  onGo,
  room,
  fresh,
}: {
  pages: readonly Page[];
  /** Where he is, counted from 0. */
  at: number;
  onGo: (index: number) => void;
  room: Room;
  /** Something new was said on a later page than the one he is reading. */
  fresh: boolean;
}) {
  const last = pages.length - 1;
  const page = pages[at];
  if (!page) return null;
  return (
    <nav
      className="council-pager flex flex-wrap items-center gap-2"
      aria-label="Rounds of the conversation"
      data-testid="council-pager"
    >
      <button
        type="button"
        className={pagerButton}
        disabled={at <= 0}
        onClick={() => onGo(at - 1)}
        aria-label="Previous round"
        data-testid="council-page-prev"
      >
        <ChevronLeft aria-hidden strokeWidth={1.75} className="h-4 w-4" />
        {/* A phone keeps the arrows and gives the words' room to the round's name. */}
        <span className="max-md:hidden">Previous</span>
      </button>
      <label className="relative min-w-0 flex-1 md:max-w-[22rem]">
        <span className="sr-only">Which part of the conversation to show</span>
        <select
          value={page.key}
          onChange={(e) => onGo(pages.findIndex((p) => p.key === e.target.value))}
          className="council-page-pick min-h-11 w-full min-w-0 rounded-lg border border-gold/45 bg-bg px-3 text-[0.95rem] font-medium text-ink focus-visible:outline-2 focus-visible:outline-gold"
          data-testid="council-page-pick"
        >
          {pages.map((p) => (
            <option key={p.key} value={p.key}>
              {pageLabel(p, room)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className={pagerButton}
        disabled={at >= last}
        onClick={() => onGo(at + 1)}
        aria-label="Next round"
        data-testid="council-page-next"
      >
        <span className="max-md:hidden">Next</span>
        <ChevronRight aria-hidden strokeWidth={1.75} className="h-4 w-4" />
      </button>
      <button
        type="button"
        className={cx(
          pagerButton,
          fresh && "council-latest-fresh border-gold bg-gold/15 text-gold",
        )}
        disabled={at >= last && !fresh}
        onClick={() => onGo(last)}
        aria-label={
          fresh
            ? `Latest: ${pageLabel(pages[last]!, room)}. Something new was said there.`
            : `Latest: ${pageLabel(pages[last]!, room)}`
        }
        data-fresh={fresh ? "true" : undefined}
        data-testid="council-latest"
      >
        <ChevronsRight aria-hidden strokeWidth={1.75} className="h-4 w-4" />
        Latest
        {fresh && <span aria-hidden className="council-dot" />}
      </button>
    </nav>
  );
}

/** How one agent's card stands on a page. */
type CardState = "thinking" | "answered" | "waiting" | "silent" | "off";

/**
 * One agent's card: its picture, its name in its own color and what it runs on across the top,
 * then its answer. "clip" shows the first lines and offers "Read full answer"; "open" is the whole
 * answer with everything that can be done with it. A card whose agent is still writing says so,
 * and fills when the answer comes.
 */
function AnswerCard({
  card,
  state,
  fit,
  onRead,
  onLess,
}: {
  card: PageCard;
  state: CardState;
  fit: "clip" | "open";
  onRead: () => void;
  /** A phone: the way back to the first lines sits where Read full answer was. */
  onLess?: (() => void) | undefined;
}) {
  const name = useSpeakerName();
  const color = useSpeakerColor()(card.seat);
  const seat = useSeatProfile(card.seat);
  const room = useRoomActions();
  const who = name(card.seat);
  const newest = card.messages.at(-1);
  const shown = fit === "open" ? card.messages : newest ? [newest] : [];
  const earlier = card.messages.length - shown.length;
  const asked = newest ? questionsIn(newest.body) : [];
  const waiting = asked.filter((q) => !room?.answered(newest!.id, q)).length;
  const reading = card.messages.some((m) => m.id === room?.reading);
  // Whether the answer is longer than the card shows, so "Read full answer" is only offered then.
  const body = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || fit === "open") return setMore(false);
    const measure = () => setMore(el.scrollHeight > el.clientHeight + 6);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [fit, newest?.id, newest?.body]);
  const status =
    state === "thinking"
      ? "Thinking"
      : state === "waiting"
        ? "Waiting"
        : state === "silent"
          ? "No answer"
          : state === "off"
            ? "Sitting out"
            : newest
              ? clock(newest.at)
              : "";
  return (
    <section
      className={cx("council-card", reading && "council-reading")}
      style={{ ["--seat" as string]: color }}
      aria-label={`${who}: ${state === "answered" ? "answered" : status.toLowerCase()}`}
      data-testid="council-card"
      data-seat={card.seat}
      data-state={state}
      data-fit={fit}
      data-more={more ? "true" : undefined}
    >
      <header className="council-card-head">
        <SeatAvatar
          who={card.seat}
          size="sm"
          thinking={state === "thinking"}
          off={state === "off"}
        />
        <span className="council-card-name" data-testid="council-card-name">
          {who}
        </span>
        {seat && <AgentBadge program={seat.agent} tint={color} />}
        {seat?.knowsMe && <KnowsYouMark />}
        <span
          className={cx(
            "ml-auto text-[0.75rem] whitespace-nowrap",
            state === "thinking" ? "council-shimmer" : "text-faint",
          )}
          data-testid="council-card-status"
        >
          <SwapText>{status}</SwapText>
        </span>
      </header>
      <div
        ref={body}
        className="council-card-body"
        // The whole answer scrolls inside the card on a computer: the keyboard can reach it.
        tabIndex={fit === "open" ? 0 : undefined}
        role={fit === "open" ? "group" : undefined}
        aria-label={fit === "open" ? `${who}'s full answer` : undefined}
      >
        {state === "thinking" && !shown.length && (
          <div role="status" data-testid="thinking">
            <p className="council-shimmer text-[0.9rem]">
              {who} is {card.thinking}
            </p>
            <div className="mt-3 space-y-2" aria-hidden>
              <div className="shimmer h-3 w-11/12 rounded" />
              <div className="shimmer h-3 w-4/5 rounded" />
              <div className="shimmer h-3 w-2/3 rounded" />
            </div>
          </div>
        )}
        {state !== "thinking" && !shown.length && (
          <p className="text-[0.88rem] text-faint">
            {state === "off"
              ? `${who} is sitting out.`
              : state === "waiting"
                ? `${who} has not answered yet.`
                : `${who} did not answer here.`}
          </p>
        )}
        {shown.map((m) => {
          const note = noteOf(m);
          return (
            <article
              key={m.id}
              id={messageAnchor(m.id)}
              className="council-reveal council-said scroll-mt-24"
              aria-label={`${who}${note ? `, ${note}` : ""}`}
              data-testid="council-message"
              data-author={m.author}
              data-kind={m.kind}
              data-reading={room?.reading === m.id ? "true" : undefined}
            >
              {(note || shown.length > 1) && (
                <p className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.72rem] text-faint">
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
                  {shown.length > 1 && <time dateTime={m.at}>{clock(m.at)}</time>}
                </p>
              )}
              <div className="break-words whitespace-pre-wrap" data-testid="council-message-body">
                <Said text={m.body} />
              </div>
              {fit === "open" && (
                <>
                  <MessageActions m={m} who={who} />
                  <Questions m={m} who={who} />
                </>
              )}
            </article>
          );
        })}
        {state === "thinking" && shown.length > 0 && (
          <p className="council-shimmer mt-2 text-[0.85rem]" role="status" data-testid="thinking">
            {who} is {card.thinking}
          </p>
        )}
      </div>
      {fit === "clip" && newest && (
        <footer className="council-card-foot">
          {(more || earlier > 0) && (
            <button
              type="button"
              className="council-read"
              onClick={onRead}
              aria-label={`Read ${who}'s full answer`}
              data-testid="council-read-full"
            >
              {more ? "Read full answer" : `${earlier + 1} answers here`}
              <ArrowRight aria-hidden strokeWidth={2} className="council-read-arrow h-3.5 w-3.5" />
            </button>
          )}
          {waiting > 0 && (
            <button
              type="button"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-1.5 text-[0.78rem] text-gold transition-colors duration-150 hover:bg-gold/10 focus-visible:outline-2 focus-visible:outline-gold"
              onClick={onRead}
              aria-label={`${who} has ${waiting} ${waiting === 1 ? "question" : "questions"} for you`}
              data-testid="council-card-questions"
            >
              <MessageCircleQuestion aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
              {waiting}
              <span className="council-act-label">{waiting === 1 ? "question" : "questions"}</span>
            </button>
          )}
          <MessageActions m={newest} who={who} />
        </footer>
      )}
      {fit === "open" && onLess && (
        <footer className="council-card-foot">
          <button
            type="button"
            className="council-read"
            onClick={onLess}
            data-testid="council-reader-close"
          >
            Show less
          </button>
        </footer>
      )}
    </section>
  );
}

/**
 * The agents on a page as chips, each in its own color: press one to read that agent. They wrap
 * onto a second line when they do not fit; nothing scrolls sideways. A dot marks an answer he has
 * not opened yet, and a ring the agent that is still writing.
 */
function AgentChips({
  cards,
  seat,
  onSeat,
  unread,
}: {
  cards: readonly PageCard[];
  seat: CouncilSeatId | null;
  onSeat: (seat: CouncilSeatId) => void;
  unread: (card: PageCard) => boolean;
}) {
  const name = useSpeakerName();
  const color = useSpeakerColor();
  return (
    <div
      role="group"
      aria-label="Whose answer to read"
      className="council-chips"
      data-testid="council-agent-chips"
    >
      {cards.map((c) => {
        const on = c.seat === seat;
        const fresh = !on && unread(c);
        return (
          <button
            key={c.seat}
            type="button"
            className="council-chip"
            style={{ ["--seat" as string]: color(c.seat) }}
            aria-pressed={on}
            onClick={() => onSeat(c.seat)}
            data-testid="council-agent-chip"
            data-seat={c.seat}
            data-unread={fresh ? "true" : undefined}
          >
            <SeatAvatar who={c.seat} size="sm" thinking={c.thinking !== undefined} />
            <span className="min-w-0 truncate">{name(c.seat)}</span>
            {fresh && (
              <>
                <span aria-hidden className="council-dot" />
                <span className="sr-only">, not read yet</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Sizes the cards to the window, so a page fits the screen and there is nothing to scroll for
 * (12-25: "I would rather click than scroll"). It measures what is above the cards and what is
 * under them (the notes, the message box) and gives each card's words the room that is left: a
 * tall window shows more lines, a short one fewer, and five or six agents share it over two rows.
 * Never under a few lines: on a very short screen the page scrolls a little instead.
 */
function useFitToScreen(rows: number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const area = el.closest<HTMLElement>(".council-reading-area");
    const composer = area?.parentElement?.querySelector<HTMLElement>(".council-composer") ?? null;
    let box: HTMLElement | null = null;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if (o === "auto" || o === "scroll") {
        box = p;
        break;
      }
    }
    const fit = () => {
      if (!area || !composer) return;
      const at = el.getBoundingClientRect();
      const view = box ? box.clientHeight : window.innerHeight;
      // In the War Room's frame the whole room is on the screen, so the cards get what is left
      // under everything above them. On a phone the page itself scrolls: there the cards are
      // sized so that the round, from its Previous and Next down to the message box, fits the
      // screen once it is scrolled to, and stays put while he taps through rounds and agents.
      const pager = area.querySelector<HTMLElement>("[data-testid=council-pager]");
      const bar = document.querySelector<HTMLElement>("[data-testid=phone-header]");
      const top = box
        ? at.top - box.getBoundingClientRect().top + box.scrollTop
        : at.top - (pager ?? el).getBoundingClientRect().top + (bar?.offsetHeight ?? 0) + 8;
      const under = area.getBoundingClientRect().bottom - at.bottom;
      const foot = getComputedStyle(composer);
      const box_ =
        composer.offsetHeight + (parseFloat(foot.bottom) || 0) + (parseFloat(foot.marginTop) || 0);
      // What a card needs besides its words: its header, and its row of buttons.
      const chrome = Math.max(
        0,
        ...[...el.querySelectorAll<HTMLElement>(".council-card")].map(
          (c) =>
            (c.querySelector<HTMLElement>(".council-card-head")?.offsetHeight ?? 0) +
            (c.querySelector<HTMLElement>(".council-card-foot")?.offsetHeight ?? 0) +
            2,
        ),
      );
      const gap = parseFloat(getComputedStyle(el).rowGap) || 0;
      const each = Math.floor((view - top - under - box_ - (rows - 1) * gap - 14) / rows - chrome);
      el.style.setProperty("--council-card-body", `${Math.max(each, 104)}px`);
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(fit);
    for (const x of [el, area, composer, box ?? document.documentElement]) if (x) watch.observe(x);
    window.addEventListener("resize", fit);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", fit);
    };
  });
  return ref;
}

/** One page: its heading, his words on top, the agents' cards, and Hearth's notes underneath. */
export function PageView({
  page,
  room,
  lineup,
  latest,
  single,
  wide,
  off,
  pick,
  canPlay,
  playing,
  onPlay,
  onStop,
  onPrevPage,
  onNextPage,
}: {
  page: Page;
  room: Room;
  lineup: readonly CouncilSeatId[];
  /** This is the newest page, where the agents at work are. */
  latest: boolean;
  /** A phone: one card at a time. */
  single: boolean;
  /** Room for four cards side by side (a computer); otherwise three across at most. */
  wide: boolean;
  /** Seats that are sitting out. */
  off: readonly CouncilSeatId[];
  /** An agent to show (a quote led here, or Play round is reading it). */
  pick: { seat: CouncilSeatId; n: number } | null;
  canPlay: boolean;
  playing: boolean;
  onPlay: () => void;
  onStop: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
}) {
  const cards = cardsOf(page, lineup);
  const first = cards.find((c) => c.messages.length)?.seat ?? cards[0]?.seat ?? null;
  const [seat, setSeat] = useState<CouncilSeatId | null>(first);
  // The focused reader: one agent's whole answer. On a phone it opens the one card in full.
  const [reader, setReader] = useState(false);
  const shownSeat = cards.some((c) => c.seat === seat) ? seat : first;
  const one = single || reader;
  // What he has opened, for the dot on a chip: side by side everything is open at once.
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set());
  const current = cards.find((c) => c.seat === shownSeat);
  const visible = one ? (current ? [current] : []) : cards;
  const unseen = visible.flatMap((c) => c.messages.map((m) => m.id)).filter((x) => !seen.has(x));
  if (unseen.length) setSeen(new Set([...seen, ...unseen]));
  // An agent the room asks for (a quote led here, or Play round is reading it): taken once.
  const [picked, setPicked] = useState<number | null>(null);
  if (pick && pick.n !== picked) {
    setPicked(pick.n);
    setSeat(pick.seat);
  }

  const step = (by: 1 | -1) => setSeat(neighbour(cards, shownSeat, by));
  // Arrow keys: between agents while one answer is open in the reader, between pages otherwise.
  // Not while he is typing, picking from a list, or a sheet is open over the room.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      // (A group of choices, like the two ways to read, keeps the arrows for itself too.)
      if (el?.closest("input, textarea, select, [contenteditable=true], [role=radiogroup], dialog"))
        return;
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape" && reader && !single) {
        setReader(false);
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const by = e.key === "ArrowRight" ? 1 : -1;
        if (reader && !single && cards.length > 1) setSeat(neighbour(cards, shownSeat, by));
        else if (by === 1) onNextPage();
        else onPrevPage();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A swipe left or right on the card goes to the next or previous agent (the buttons do the
  // same). Only a clearly sideways swipe counts, so reading down the page is never taken for one.
  const touch = useRef<{ x: number; y: number } | null>(null);
  const swipe = {
    onTouchStart: (e: TouchEvent) => {
      const t = e.touches[0];
      touch.current = t ? { x: t.clientX, y: t.clientY } : null;
    },
    onTouchEnd: (e: TouchEvent) => {
      const from = touch.current;
      const t = e.changedTouches[0];
      touch.current = null;
      if (!from || !t || cards.length < 2) return;
      const dx = t.clientX - from.x;
      const dy = t.clientY - from.y;
      if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 2.5) step(dx < 0 ? 1 : -1);
    },
  };

  const stateOf = (c: PageCard): CardState =>
    c.thinking !== undefined
      ? "thinking"
      : c.messages.length
        ? "answered"
        : off.includes(c.seat)
          ? "off"
          : latest && room.running
            ? "waiting"
            : "silent";
  const shape = gridShape(cards.length, wide ? 4 : 3);
  const fitRef = useFitToScreen(one ? 1 : shape.rows);
  const headingId = `${page.key}-title`;
  const read = (s: CouncilSeatId) => {
    setSeat(s);
    setReader(true);
  };
  return (
    <section
      aria-labelledby={headingId}
      className="council-page"
      data-testid="council-page"
      data-page={page.key}
      data-kind={page.kind}
      data-round={page.round}
      // One answer open in full on a tablet or computer: the room clears everything else away
      // (index.css), so the answer gets the height of the screen.
      data-reader={reader && !single ? "true" : undefined}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2
          id={headingId}
          className="min-w-0 flex-1 text-[0.78rem] tracking-[0.1em] break-words text-muted uppercase"
          data-testid="council-page-title"
        >
          {pageTitle(page, room)}
        </h2>
        {canPlay && page.answers.length > 0 && (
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
            {playing ? "Stop reading" : page.kind === "round" ? "Play round" : "Play all"}
          </button>
        )}
      </div>

      {/* His own words for this page: once, on top, never repeated on a card. */}
      {page.lead.length > 0 && (
        <div className="council-page-lead mt-2 space-y-2" data-testid="council-page-lead">
          {page.lead.map((m) => (
            <Message key={m.id} m={m} variant="lead" />
          ))}
        </div>
      )}

      {cards.length === 0 ? (
        page.lead.length > 0 && (
          <p className="mt-3 text-[0.88rem] text-muted" data-testid="council-page-empty">
            Nobody has answered this yet.
          </p>
        )
      ) : one ? (
        <div className="council-single mt-3" {...swipe}>
          <div className="flex flex-wrap items-center gap-2">
            {/* One answer needs no choosing: its card says whose it is. */}
            {cards.length > 1 && (
              <AgentChips
                cards={cards}
                seat={shownSeat}
                onSeat={setSeat}
                unread={(c) => c.messages.some((m) => !seen.has(m.id))}
              />
            )}
            {reader && !single && (
              <button
                type="button"
                className={cx(pagerButton, "ml-auto")}
                onClick={() => setReader(false)}
                data-testid="council-reader-close"
              >
                <LayoutGrid aria-hidden strokeWidth={1.75} className="h-4 w-4" />
                All answers
              </button>
            )}
          </div>
          {current && (
            <div ref={fitRef} className="mt-2" key={current.seat}>
              <AnswerCard
                card={current}
                state={stateOf(current)}
                fit={reader ? "open" : "clip"}
                onRead={() => read(current.seat)}
                onLess={single ? () => setReader(false) : undefined}
              />
            </div>
          )}
          {cards.length > 1 && (
            <div className="mt-2 flex items-center gap-2" data-testid="council-agent-nav">
              <button
                type="button"
                className={pagerButton}
                onClick={() => step(-1)}
                data-testid="council-agent-prev"
              >
                <ChevronLeft aria-hidden strokeWidth={1.75} className="h-4 w-4" />
                Previous agent
              </button>
              <span className="min-w-0 flex-1 text-center text-[0.8rem] text-muted tabular-nums">
                {cards.findIndex((c) => c.seat === shownSeat) + 1} of {cards.length}
              </span>
              <button
                type="button"
                className={pagerButton}
                onClick={() => step(1)}
                data-testid="council-agent-next"
              >
                Next agent
                <ChevronRight aria-hidden strokeWidth={1.75} className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      ) : (
        <div
          ref={fitRef}
          className="council-cards mt-3"
          style={{
            gridTemplateColumns: `repeat(${shape.columns}, minmax(0, 1fr))`,
            // One or two answers keep a readable width instead of stretching across the room.
            maxWidth: `${shape.columns * 38}rem`,
          }}
          data-testid="council-cards"
          data-columns={shape.columns}
          data-rows={shape.rows}
        >
          {cards.map((c) => (
            <AnswerCard
              key={c.seat}
              card={c}
              state={stateOf(c)}
              fit="clip"
              onRead={() => read(c.seat)}
            />
          ))}
        </div>
      )}

      <PageNotes notes={page.notes} />
    </section>
  );
}

/**
 * Hearth's own notes for a page ("That was round 3 of 3, the last one."): one quiet line, and the
 * rest behind a tap when there are several, so they never crowd the answers (the old Crew app hid
 * its system messages; these say things he may need, so they stay one tap away).
 */
function PageNotes({ notes }: { notes: readonly CouncilMessage[] }) {
  if (!notes.length) return null;
  const last = notes.at(-1)!;
  const line = "text-[0.82rem] leading-relaxed text-muted";
  return (
    <div className="council-page-notes mt-3" data-testid="council-page-notes">
      <p className={line} data-testid="council-note">
        {last.body}
      </p>
      {notes.length > 1 && (
        <details className="mt-0.5">
          <summary className="inline-flex min-h-9 cursor-pointer items-center text-[0.8rem] text-faint hover:text-ink">
            {notes.length - 1} earlier {notes.length === 2 ? "note" : "notes"} from Hearth
          </summary>
          <ul className="space-y-1">
            {notes.slice(0, -1).map((n) => (
              <li key={n.id} className={line} data-testid="council-note">
                {n.body}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * The whole conversation, for anyone who would rather scroll: every page one under another,
 * oldest first, each message under its agent's picture, name and color.
 */
export function Transcript({ pages, room }: { pages: readonly Page[]; room: Room }) {
  return (
    <div className="mx-auto max-w-[62rem] space-y-5" data-testid="council-transcript">
      {pages.map((p) => (
        <section key={p.key} className="space-y-4" data-testid="council-section" data-page={p.key}>
          <h2
            className="flex items-center gap-3 pt-2 text-[0.75rem] tracking-[0.12em] text-faint uppercase"
            data-testid="council-divider"
          >
            <span className="h-px flex-1 bg-line" />
            <span className="min-w-0 break-words">{pageTitle(p, room)}</span>
            <span className="h-px flex-1 bg-line" />
          </h2>
          {p.lead.map((m) => (
            <Message key={m.id} m={m} />
          ))}
          {p.answers.map((m) => (
            <Message key={m.id} m={m} />
          ))}
          {p.thinking.map((t) => (
            <Thinking key={t.seat} who={t.seat} what={t.what} />
          ))}
          {p.notes.map((m) => (
            <Message key={m.id} m={m} />
          ))}
        </section>
      ))}
    </div>
  );
}

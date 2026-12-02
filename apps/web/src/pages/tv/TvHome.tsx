import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { RecommendItem, RecommendResult } from "@dragon-control/core";
import { api } from "../../data/api";
import { TvFrame } from "./Tv";
import { directionOf, moveFocus } from "./dpad";

/**
 * The TV screens (docs/design/TV_APP.md): ask Ember for something to watch, see her picks as
 * posters, open one to play it in your player app or ask for it. Everything is reached with the
 * remote's arrows and OK; Back goes back one screen.
 */

type Kind = "movie" | "show";
type Screen = { name: "ask" } | { name: "title"; item: RecommendItem } | { name: "requests" };

/** Starting points, so nothing has to be typed with the remote. */
const IDEAS: { label: string; interest: string }[] = [
  { label: "Something funny", interest: "a funny, easy watch for tonight" },
  { label: "Edge of my seat", interest: "a gripping thriller with a great twist" },
  { label: "Family night", interest: "something the whole family will enjoy" },
  { label: "Feel good", interest: "a warm, feel-good story" },
  { label: "Mind-bending", interest: "clever, mind-bending science fiction" },
  { label: "Hidden gem", interest: "an overlooked gem most people missed" },
];

export function TvHome() {
  const root = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState<Screen>({ name: "ask" });
  const [kind, setKind] = useState<Kind>("movie");
  const [asked, setAsked] = useState<string | undefined>();

  const find = useMutation({
    mutationFn: (interest: string) =>
      api<RecommendResult>("POST", "/api/recommend", { kind, interest, show: "both" }),
  });

  // A title or My requests is a step in the page's history, so the remote's Back key (which the
  // Android app turns into going back a page) returns to Ask Ember instead of closing Hearth.
  const go = (next: Screen) => {
    if (screen.name === "ask" && next.name !== "ask")
      window.history.pushState({ tv: next.name }, "");
    else if (screen.name !== "ask" && next.name !== "ask")
      window.history.replaceState({ tv: next.name }, "");
    setScreen(next);
  };
  const back = () => {
    if ((window.history.state as { tv?: string } | null)?.tv) window.history.back();
    else setScreen({ name: "ask" });
  };
  useEffect(() => {
    const onPop = () => setScreen({ name: "ask" });
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // The remote: arrows move focus, Back (Escape or the browser's Back key) goes back a screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dir = directionOf(e.key);
      if (dir && root.current) {
        // Arrows inside a text box move its cursor, except up and down.
        const typing = (e.target as HTMLElement).tagName === "INPUT";
        if (typing && (dir === "left" || dir === "right")) return;
        if (moveFocus(root.current, dir)) e.preventDefault();
        return;
      }
      if (e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack") {
        if (screen.name !== "ask") {
          e.preventDefault();
          back();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen.name]);

  // Each screen starts with focus on its first control, so OK always does something.
  useEffect(() => {
    const first = root.current?.querySelector<HTMLElement>("[data-tv-start]");
    (first ?? root.current?.querySelector<HTMLElement>(".tv-focus"))?.focus();
  }, [screen, find.isSuccess]);

  const ask = (interest: string) => {
    setAsked(interest);
    find.mutate(interest);
  };

  return (
    <TvFrame>
      <div ref={root} className="flex min-h-0 flex-1 flex-col" data-testid="tv-home">
        <header className="flex items-center gap-[2vw]">
          <img src="/brand/hearth-logo.webp" alt="Hearth" className="h-[6vh] w-auto" />
          <nav className="ml-auto flex gap-[1vw]" aria-label="TV screens">
            <TvButton
              selected={screen.name !== "requests"}
              onClick={() => (screen.name === "ask" ? undefined : back())}
            >
              Ask Ember
            </TvButton>
            <TvButton
              selected={screen.name === "requests"}
              onClick={() => go({ name: "requests" })}
            >
              My requests
            </TvButton>
          </nav>
        </header>
        {screen.name === "requests" ? (
          <Requests />
        ) : screen.name === "title" ? (
          <TitleScreen item={screen.item} onBack={back} />
        ) : (
          <section className="mt-[4vh] flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-[2vw]">
              <img
                src="/brand/ember-curator.webp"
                alt=""
                className={`${find.data || find.isPending ? "h-[9vh]" : "h-[16vh]"} w-auto shrink-0 transition-[height] duration-200`}
                aria-hidden
              />
              <div className="min-w-0">
                <h1
                  className={`font-display leading-tight ${find.data || find.isPending ? "text-[2vw]" : "text-[3vw]"}`}
                >
                  What should we watch?
                </h1>
                <div className="mt-[1.5vh] flex gap-[1vw]" role="radiogroup" aria-label="Kind">
                  {(["movie", "show"] as const).map((k) => (
                    <TvButton key={k} role="radio" selected={kind === k} onClick={() => setKind(k)}>
                      {k === "movie" ? "Movies" : "Shows"}
                    </TvButton>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-[3vh] flex flex-wrap gap-[1vw]" data-testid="tv-ideas">
              {IDEAS.map((idea, i) => (
                <TvButton
                  key={idea.label}
                  onClick={() => ask(idea.interest)}
                  {...(i === 0 && !find.data ? { "data-tv-start": true } : {})}
                >
                  {idea.label}
                </TvButton>
              ))}
              <AskBox onAsk={ask} />
            </div>
            <Picks
              asking={find.isPending}
              asked={asked}
              result={find.data}
              error={find.error}
              onOpen={(item) => go({ name: "title", item })}
            />
          </section>
        )}
      </div>
    </TvFrame>
  );
}

function TvButton({
  selected,
  className = "",
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  selected?: boolean;
  "data-tv-start"?: boolean;
}) {
  return (
    <button
      type="button"
      {...(props.role === "radio" ? { "aria-checked": Boolean(selected) } : {})}
      {...(props.role !== "radio" && selected !== undefined
        ? { "aria-current": selected ? "page" : undefined }
        : {})}
      className={`tv-focus rounded-full px-[1.8vw] py-[1.2vh] text-[1.4vw] ${
        selected ? "bg-gold text-bg" : "bg-panel text-ink"
      } ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * Your own words: the TV's on-screen keyboard (or, later, the remote's voice). On a TV, a text box
 * that takes focus opens the keyboard, which then keeps the remote's arrows; so the box is a button
 * until you press OK on it, as TV apps do, and goes back to a button when the keyboard closes.
 */
function AskBox({ onAsk }: { onAsk: (interest: string) => void }) {
  const [text, setText] = useState("");
  const [typing, setTyping] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const placeholder = "Or say what you're in the mood for";
  useEffect(() => {
    if (typing) field.current?.focus();
  }, [typing]);
  const done = () => {
    setTyping(false);
    requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <form
      className="flex min-w-[30vw] flex-1 gap-[1vw]"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim().length >= 2) onAsk(text.trim());
        else done();
      }}
    >
      <label htmlFor="tv-ask" className="sr-only">
        Ask Ember in your own words
      </label>
      {typing ? (
        <input
          id="tv-ask"
          ref={field}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => setTyping(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              done();
            }
          }}
          placeholder={placeholder}
          enterKeyHint="search"
          className="min-w-0 flex-1 rounded-full bg-panel px-[1.8vw] py-[1.2vh] text-[1.4vw] text-ink outline-none ring-[0.3vw] ring-ink placeholder:text-muted"
          data-testid="tv-ask"
          maxLength={300}
        />
      ) : (
        <button
          type="button"
          ref={opener}
          onClick={() => setTyping(true)}
          className={`tv-focus min-w-0 flex-1 truncate rounded-full bg-panel px-[1.8vw] py-[1.2vh] text-left text-[1.4vw] ${text ? "text-ink" : "text-muted"}`}
          data-testid="tv-ask-open"
        >
          {text || placeholder}
        </button>
      )}
      <TvButton type="submit" disabled={text.trim().length < 2}>
        Ask
      </TvButton>
    </form>
  );
}

function Picks({
  asking,
  asked,
  result,
  error,
  onOpen,
}: {
  asking: boolean;
  asked?: string;
  result?: RecommendResult;
  error: Error | null;
  onOpen: (item: RecommendItem) => void;
}) {
  if (asking)
    return (
      <p className="mt-[5vh] text-[1.6vw] text-muted" aria-live="polite">
        Ember is choosing…
      </p>
    );
  if (error)
    return (
      <p className="mt-[5vh] text-[1.6vw] text-muted" role="alert">
        {error.message}
      </p>
    );
  if (!result) return null;
  if (!result.items.length)
    return (
      <p className="mt-[5vh] text-[1.6vw] text-muted" aria-live="polite">
        {result.missingApp ?? "Ember found nothing for that. Try another idea."}
      </p>
    );
  return (
    <div className="-mx-[1vw] mt-[2vh] min-h-0 flex-1 overflow-y-auto px-[1vw] pt-[1vw] pb-[4vh]">
      <p className="mb-[2vh] text-[1.3vw] text-muted" aria-live="polite">
        For “{asked}”{result.note ? `. ${result.note}` : ""}
      </p>
      {/* A grid that scrolls down, never sideways. */}
      <ul className="grid grid-cols-7 gap-[1.6vw]" data-testid="tv-picks">
        {result.items.map((item, i) => (
          <li key={item.key}>
            <button
              type="button"
              onClick={() => onOpen(item)}
              className="tv-focus block w-full overflow-hidden rounded-xl bg-panel text-left"
              aria-label={`${item.title}${item.year ? `, ${item.year}` : ""}. ${item.why}`}
              {...(i === 0 ? { "data-tv-start": true } : {})}
            >
              <Poster item={item} />
              <span className="block truncate px-[0.8vw] pt-[1vh] text-[1.1vw] text-ink">
                {item.title}
              </span>
              <span className="block px-[0.8vw] pb-[1vh] text-[0.95vw] text-muted">
                {[item.year, item.have ? "In your library" : item.requested ? "Requested" : null]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Poster({ item, big = false }: { item: RecommendItem; big?: boolean }) {
  // The title sits behind the picture, so a poster that is slow, empty or will not load (a
  // server that is down, a picture Seerr no longer has) still says what it is.
  const [broken, setBroken] = useState(false);
  return (
    <span
      className={`relative block aspect-[2/3] w-full overflow-hidden bg-gradient-to-b from-panel to-bg ${big ? "rounded-2xl" : ""}`}
    >
      <span
        className={`absolute inset-0 flex items-center justify-center p-[1vw] text-center font-display text-ink ${big ? "text-[2vw]" : "text-[1.3vw]"}`}
        data-testid="tv-poster-title"
      >
        {item.title}
      </span>
      {item.image && !broken ? (
        <img
          src={item.image}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
          onError={() => setBroken(true)}
        />
      ) : null}
    </span>
  );
}

interface PlayerButton {
  name: string;
  label: string;
  url?: string;
  platforms: string[];
}
interface Watch {
  places: { app: string; server: string; url: string }[];
  players: PlayerButton[];
}

/** One title: why Ember picked it, Play in your player app, or ask for it. */
function TitleScreen({ item, onBack }: { item: RecommendItem; onBack: () => void }) {
  const kind = item.kind === "show" ? "show" : "movie";
  const watch = useQuery({
    queryKey: ["tv-watch", item.key],
    queryFn: () =>
      api<Watch>(
        "GET",
        `/api/recommend/watch?kind=${kind}&title=${encodeURIComponent(item.title)}${item.year ? `&year=${item.year}` : ""}${item.tmdbId ? `&tmdb=${item.tmdbId}` : ""}`,
      ),
    enabled: Boolean(item.have),
  });
  const request = useMutation({
    mutationFn: () => {
      if (item.request?.kind !== "plan" || !item.tmdbId)
        throw new Error("Hearth can't request this one.");
      return api<{ status: string }>("POST", "/api/tv/request", {
        serviceId: item.request.serviceId,
        mediaType: item.mediaType ?? (kind === "show" ? "tv" : "movie"),
        tmdbId: item.tmdbId,
        title: item.title,
        ...(item.year ? { year: item.year } : {}),
      });
    },
  });
  // A TV runs Android (or a browser): player links meant for this kind of device, then any.
  const players = (watch.data?.players ?? []).filter(
    (p) => p.url && (!p.platforms.length || p.platforms.includes("android")),
  );
  const canRequest = !item.have && !item.requested && item.request?.kind === "plan" && item.tmdbId;

  return (
    <section
      className="mt-[4vh] grid min-h-0 flex-1 grid-cols-[22vw_1fr] gap-[4vw]"
      data-testid="tv-title"
    >
      <Poster item={item} big />
      <div className="min-w-0">
        <h1 className="font-display text-[3.2vw] leading-tight">{item.title}</h1>
        <p className="mt-[1vh] text-[1.4vw] text-muted">
          {[item.year, item.creator].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-[3vh] max-w-[50vw] text-[1.6vw] leading-relaxed text-ink">{item.why}</p>
        <div className="mt-[4vh] flex flex-wrap gap-[1vw]">
          {players.map((p, i) => (
            <TvButton
              key={p.name + p.label}
              selected
              onClick={() => {
                // On the TV app this opens the player (M3); in a browser it follows the link.
                window.location.href = p.url!;
              }}
              {...(i === 0 ? { "data-tv-start": true } : {})}
            >
              {p.label} in {p.name}
            </TvButton>
          ))}
          {item.have && watch.isSuccess && !players.length ? (
            <p className="self-center text-[1.3vw] text-muted" data-testid="tv-no-player">
              It's in your library. Add the app you watch with in Settings, Players, and Play shows
              here.
            </p>
          ) : null}
          {canRequest ? (
            request.isSuccess ? (
              <p
                className="self-center text-[1.4vw] text-ink"
                role="status"
                data-testid="tv-requested"
              >
                Asked. Approve it on your phone and it starts downloading.
              </p>
            ) : (
              <TvButton
                selected
                onClick={() => request.mutate()}
                disabled={request.isPending}
                data-tv-start
                data-testid="tv-request"
              >
                {request.isPending ? "Asking…" : "Request it"}
              </TvButton>
            )
          ) : null}
          {item.requested && !item.have ? (
            <p className="self-center text-[1.4vw] text-muted">
              Already requested. It's on its way.
            </p>
          ) : null}
          <TvButton onClick={onBack}>Back</TvButton>
        </div>
        {request.isError ? (
          <p className="mt-[2vh] text-[1.3vw] text-muted" role="alert">
            {request.error.message}
          </p>
        ) : null}
      </div>
    </section>
  );
}

const STATUS_WORDS: Record<string, string> = {
  "awaiting-approval": "Waiting for your OK on your phone",
  running: "Asking Seerr now",
  succeeded: "Requested. It downloads when it's available",
  failed: "Didn't go through",
  refused: "Hearth couldn't do this one",
  partial: "Partly done",
  cancelled: "Turned down",
  "rolled-back": "Undone",
  interrupted: "Stopped part way",
  expired: "Not approved in time",
};

function Requests() {
  const list = useQuery({
    queryKey: ["tv-requests"],
    queryFn: () =>
      api<{ requests: { id: string; title: string; status: string; createdAt: string }[] }>(
        "GET",
        "/api/tv/requests",
      ),
    refetchInterval: 15_000,
  });
  const items = list.data?.requests ?? [];
  return (
    <section className="mt-[4vh] min-h-0 flex-1 overflow-y-auto" data-testid="tv-requests">
      <h1 className="font-display text-[3vw]">My requests</h1>
      {!list.data ? (
        <p className="mt-[3vh] text-[1.5vw] text-muted">One moment…</p>
      ) : !items.length ? (
        <p className="mt-[3vh] text-[1.5vw] text-muted">
          Nothing asked for from this TV in the last two weeks.
        </p>
      ) : (
        <ul className="mt-[3vh] space-y-[1.5vh]">
          {items.map((r) => (
            <li
              key={r.id}
              className="flex items-baseline gap-[2vw] rounded-xl bg-panel px-[2vw] py-[2vh]"
            >
              <span className="text-[1.6vw] text-ink">{r.title}</span>
              <span className="ml-auto text-[1.3vw] text-muted">
                {STATUS_WORDS[r.status] ?? r.status}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

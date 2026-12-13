import { useEffect, useRef, useState } from "react";
import { ExternalLink, KeyRound, Pause, Play, Sparkles } from "lucide-react";
import { useElevenLabs, useElevenLabsActions, useElevenVoices } from "../../data/premieres";
import { Button, cx } from "../ui";

const KEYS_URL = "https://elevenlabs.io/app/developers/api-keys";
const SIGN_UP_URL = "https://elevenlabs.io/app/sign-up";

/**
 * ElevenLabs as a trailer narrator (12-09): far more natural than the built-in voices. Optional
 * and the owner's own account; a free one works (about 60 trailers a month). The key is pasted
 * once, goes to Hearth's vault, and is never shown again or sent to the browser.
 */
export function ElevenLabsNarrator({
  selected,
  onPick,
}: {
  /** The ElevenLabs voice ID picked, if one is. */
  selected?: string;
  onPick: (voice: { id: string; name: string } | undefined) => void;
}) {
  const status = useElevenLabs();
  const act = useElevenLabsActions();
  const connected = status.data?.connected === true;
  const voices = useElevenVoices(connected);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [playing, setPlaying] = useState<string>();
  const audio = useRef<HTMLAudioElement | null>(null);
  // A preview stops when the trailer section closes.
  useEffect(() => () => audio.current?.pause(), []);

  const preview = (id: string, url: string) => {
    audio.current?.pause();
    if (playing === id) return setPlaying(undefined);
    const a = new Audio(url);
    audio.current = a;
    a.onended = () => setPlaying(undefined);
    void a.play().catch(() => setPlaying(undefined));
    setPlaying(id);
  };

  if (!connected) {
    if (!open)
      return (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-9 items-center gap-1.5 text-[0.8rem] text-gold hover:underline"
          data-testid="eleven-open"
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          Want a more natural voice? Use ElevenLabs (a free account works)
        </button>
      );
    return (
      <div className="space-y-2.5 rounded-xl border border-line p-3" data-testid="eleven-connect">
        <p className="text-[0.86rem] font-semibold text-ink">Use an ElevenLabs voice</p>
        <ol className="list-decimal space-y-1 pl-5 text-[0.82rem] text-muted">
          <li>
            <a
              href={SIGN_UP_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-gold hover:underline"
            >
              Make a free ElevenLabs account <ExternalLink className="h-3 w-3" aria-hidden />
            </a>{" "}
            (or sign in to yours).
          </li>
          <li>
            Open{" "}
            <a
              href={KEYS_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-gold hover:underline"
            >
              API keys <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
            , choose <span className="text-ink">Create API key</span>, and copy it.
          </li>
          <li>Paste it here.</li>
        </ol>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act.connect.mutate(key, { onSuccess: () => setKey("") });
          }}
        >
          <label className="sr-only" htmlFor="eleven-key">
            ElevenLabs API key
          </label>
          <input
            id="eleven-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Your ElevenLabs API key"
            className="min-h-10 min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 text-[0.86rem] text-ink"
            data-testid="eleven-key"
          />
          <Button type="submit" disabled={!key.trim() || act.connect.isPending}>
            <KeyRound className="h-4 w-4" aria-hidden />
            {act.connect.isPending ? "Checking…" : "Connect"}
          </Button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="min-h-10 px-2 text-[0.8rem] text-muted hover:text-ink"
          >
            Not now
          </button>
        </form>
        {act.connect.error && (
          <p className="text-[0.8rem] text-amber" role="alert">
            {act.connect.error.message}
          </p>
        )}
        <p className="text-[0.74rem] text-faint">
          Hearth checks the key with ElevenLabs, then keeps it in its vault; it isn't shown again.
          The free plan gives 10,000 characters a month (a trailer uses about 150) and is for
          personal use.
        </p>
      </div>
    );
  }

  const left = status.data?.charactersLeft;
  return (
    <div className="space-y-2 rounded-xl border border-line p-3" data-testid="eleven-voices">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[0.86rem] font-semibold text-ink">ElevenLabs voices</p>
        <span className="text-[0.74rem] text-faint">
          {left !== undefined && `${left.toLocaleString()} characters left this month · `}
          <button
            type="button"
            onClick={() => {
              onPick(undefined);
              act.disconnect.mutate();
            }}
            className="hover:text-ink hover:underline"
          >
            Disconnect
          </button>
        </span>
      </div>
      {status.data?.error && (
        <p className="text-[0.8rem] text-amber" role="alert">
          {status.data.error}
        </p>
      )}
      {voices.error && (
        <p className="text-[0.8rem] text-amber" role="alert">
          {voices.error.message}
        </p>
      )}
      {voices.isLoading && <p className="text-[0.8rem] text-muted">Getting the voices…</p>}
      <ul
        className="grid max-h-64 gap-1 overflow-y-auto @md:grid-cols-2"
        role="radiogroup"
        aria-label="ElevenLabs voice"
      >
        {voices.data?.map((v) => (
          <li key={v.id} className="flex items-center gap-1">
            <button
              type="button"
              role="radio"
              aria-checked={selected === v.id}
              onClick={() => onPick({ id: v.id, name: v.name })}
              className={cx(
                "min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-left",
                selected === v.id ? "border-gold bg-gold/15" : "border-line hover:border-gold/50",
              )}
            >
              <span className="block truncate text-[0.84rem] text-ink">
                {v.name}
                {v.mine && <span className="text-faint"> · yours</span>}
              </span>
              {v.hint && <span className="block truncate text-[0.74rem] text-faint">{v.hint}</span>}
            </button>
            {v.previewUrl && (
              <button
                type="button"
                onClick={() => preview(v.id, v.previewUrl!)}
                aria-label={playing === v.id ? `Stop ${v.name}` : `Hear ${v.name}`}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-muted hover:text-gold"
              >
                {playing === v.id ? (
                  <Pause className="h-4 w-4" aria-hidden />
                ) : (
                  <Play className="h-4 w-4" aria-hidden />
                )}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

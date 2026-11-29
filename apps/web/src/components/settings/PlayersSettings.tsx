import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import {
  PLATFORM_NAME,
  PLAYER_PLACEHOLDERS,
  PLAYER_PLATFORMS,
  type Player,
  type PlayerKind,
  type PlayerPlatform,
  type PlayerPreset,
} from "@dragon-control/core";
import { api } from "../../data/api";
import { Button, Skeleton, Tag, cx } from "../ui";
import { FormError } from "../../pages/auth/AuthFrame";

const field =
  "min-h-11 w-full rounded-lg border border-line-strong bg-bg px-3 text-[0.9rem] text-ink focus:border-gold/60 focus:outline-none";
const KEY = ["players"];

type Draft = Omit<Player, "id"> & { id?: string; password?: string };

/**
 * Settings, Players (owner 11-28): the apps people watch in, beyond Plex's, Jellyfin's and Emby's
 * own. Each one added gets a button wherever Hearth offers Watch on Plex (Seerr, Discover).
 * The common ones are a tap; any other app is added with its own link.
 */
export function PlayersSettings() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api<{ players: Player[]; presets: PlayerPreset[] }>("GET", "/api/players"),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ["recommend-watch"] });
  };
  const save = useMutation({
    mutationFn: (d: Draft) => api<{ player: Player }>("POST", "/api/players", d),
    onSuccess: () => {
      setDraft(null);
      done();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api("DELETE", `/api/players/${encodeURIComponent(id)}`),
    onSuccess: done,
  });

  if (q.isLoading) return <Skeleton className="h-24 w-full" />;
  if (!q.data) return <FormError error={q.error as Error} />;
  const { players, presets } = q.data;
  const presetOf = (k: PlayerKind) => presets.find((p) => p.kind === k);
  // One of each app; Kodi and other apps can be added again (another Kodi box, another app).
  const offered = presets.filter(
    (p) => p.kind === "kodi" || !players.some((x) => x.kind === p.kind),
  );
  const start = (p?: PlayerPreset) =>
    setDraft(
      p
        ? {
            kind: p.kind,
            name: p.name,
            platforms: p.platforms,
            ...(p.kind === "kodi" ? { address: "", user: "kodi" } : {}),
          }
        : { kind: "custom", name: "", platforms: [], movieUrl: "", showUrl: "", server: "any" },
    );

  return (
    <div className="space-y-5" data-testid="players-settings">
      <p className="text-[0.85rem] text-muted">
        Each player you add gets its own button next to Watch on Plex, Jellyfin or Emby, in Seerr
        and Discover. Shows open at the episode you left off on where the app allows it.
      </p>

      {players.length > 0 && (
        <ul
          className="divide-y divide-line rounded-lg border border-line"
          data-testid="players-list"
        >
          {players.map((p) => (
            <li
              key={p.id}
              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3"
              data-testid="player-row"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[0.95rem] text-ink">{p.name}</p>
                <p className="text-[0.78rem] text-faint">
                  {p.kind === "kodi"
                    ? `Plays on the Kodi at ${p.address ?? "?"}`
                    : p.kind === "custom"
                      ? "Your own link"
                      : presetOf(p.kind)?.about}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Tag>
                  {p.platforms.length
                    ? p.platforms.map((x) => PLATFORM_NAME[x]).join(", ")
                    : "Every device"}
                </Tag>
                <Button tone="quiet" onClick={() => setDraft({ ...p })} data-testid="player-edit">
                  Edit
                </Button>
                <Button
                  tone="quiet"
                  onClick={() => remove.mutate(p.id)}
                  disabled={remove.isPending}
                  data-testid="player-remove"
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {!draft && (
        <div>
          <p className="mb-2 text-[0.8rem] text-faint">Add a player</p>
          <div className="flex flex-wrap gap-2">
            {offered.map((p) => (
              <Button key={p.kind} onClick={() => start(p)} data-testid={`player-add-${p.kind}`}>
                {p.name}
              </Button>
            ))}
            <Button onClick={() => start()} data-testid="player-add-custom">
              Another app
            </Button>
          </div>
        </div>
      )}

      {draft && (
        <PlayerForm
          draft={draft}
          preset={draft.kind === "custom" ? undefined : presetOf(draft.kind)}
          onChange={setDraft}
          onCancel={() => {
            setDraft(null);
            save.reset();
          }}
          onSave={() => save.mutate(draft)}
          saving={save.isPending}
          error={save.error as Error | null}
        />
      )}
      <FormError error={remove.error as Error | null} />
    </div>
  );
}

function PlayerForm({
  draft: d,
  preset,
  onChange,
  onCancel,
  onSave,
  saving,
  error,
}: {
  draft: Draft;
  preset: PlayerPreset | undefined;
  onChange: (d: Draft) => void;
  onCancel: () => void;
  onSave: () => void;
  saving: boolean;
  error: Error | null;
}) {
  const set = (patch: Partial<Draft>) => onChange({ ...d, ...patch });
  const toggle = (x: PlayerPlatform) =>
    set({
      platforms: d.platforms.includes(x) ? d.platforms.filter((y) => y !== x) : [...d.platforms, x],
    });
  return (
    <form
      className="space-y-4 rounded-lg border border-line-strong p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
      data-testid="player-form"
    >
      {preset && (
        <p className="text-[0.85rem] text-muted">
          {preset.about}{" "}
          <a
            href={preset.site}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-gold hover:underline"
          >
            Get {preset.name} <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        </p>
      )}
      <label className="block">
        <span className="mb-1 block text-[0.8rem] text-faint">Name on the button</span>
        <input
          className={field}
          value={d.name}
          maxLength={40}
          required
          onChange={(e) => set({ name: e.target.value })}
          placeholder="My player"
          data-testid="player-name"
        />
      </label>

      {d.kind === "kodi" && (
        <>
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-faint">Kodi&apos;s web address</span>
            <input
              className={field}
              value={d.address ?? ""}
              required
              onChange={(e) => set({ address: e.target.value })}
              placeholder="http://192.168.1.50:8080"
              inputMode="url"
              data-testid="player-address"
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[0.8rem] text-faint">User name</span>
              <input
                className={field}
                value={d.user ?? ""}
                onChange={(e) => set({ user: e.target.value })}
                autoComplete="off"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[0.8rem] text-faint">
                Password{d.hasPassword ? " (saved; type to replace)" : ""}
              </span>
              <input
                className={field}
                type="password"
                value={d.password ?? ""}
                onChange={(e) => set({ password: e.target.value })}
                autoComplete="new-password"
                data-testid="player-password"
              />
            </label>
          </div>
          <p className="text-[0.78rem] text-faint">
            The password is kept in Hearth&apos;s vault. Kodi plays from its own library, so the
            title needs to be in it (Kodi&apos;s Plex or Jellyfin add-on, or its own scan).
          </p>
        </>
      )}

      {d.kind === "custom" && (
        <>
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-faint">Link for a movie</span>
            <input
              className={field}
              value={d.movieUrl ?? ""}
              onChange={(e) => set({ movieUrl: e.target.value })}
              placeholder="myapp://movie?tmdb={tmdb}"
              data-testid="player-movie-url"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-faint">
              Link for a show (else the movie one)
            </span>
            <input
              className={field}
              value={d.showUrl ?? ""}
              onChange={(e) => set({ showUrl: e.target.value })}
              placeholder="myapp://play?id={id}"
              data-testid="player-show-url"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-faint">It plays from</span>
            <select
              className={field}
              value={d.server ?? "any"}
              onChange={(e) => set({ server: e.target.value as Draft["server"] })}
            >
              <option value="any">Plex, Jellyfin or Emby</option>
              <option value="plex">Plex</option>
              <option value="jellyfin">Jellyfin or Emby</option>
            </select>
          </label>
          <details className="text-[0.8rem] text-muted">
            <summary className="cursor-pointer text-faint">What a link can use</summary>
            <ul className="mt-2 grid gap-1 sm:grid-cols-2">
              {PLAYER_PLACEHOLDERS.map((x) => (
                <li key={x.key}>
                  <code className="text-gold">{`{${x.key}}`}</code> {x.about}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-faint">
              The button only shows when everything its link uses is known for that title.
            </p>
          </details>
        </>
      )}

      <fieldset>
        <legend className="mb-1 text-[0.8rem] text-faint">Show its button on</legend>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => set({ platforms: [] })}
            aria-pressed={!d.platforms.length}
            className={chip(!d.platforms.length)}
          >
            Every device
          </button>
          {PLAYER_PLATFORMS.map((x) => (
            <button
              key={x}
              type="button"
              onClick={() => toggle(x)}
              aria-pressed={d.platforms.includes(x)}
              className={chip(d.platforms.includes(x))}
              data-testid={`player-platform-${x}`}
            >
              {PLATFORM_NAME[x]}
            </button>
          ))}
        </div>
      </fieldset>

      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          tone="primary"
          type="submit"
          disabled={saving || !d.name.trim()}
          data-testid="player-save"
        >
          {saving ? "Saving…" : d.id ? "Save" : `Add ${d.name.trim() || "player"}`}
        </Button>
        <Button tone="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const chip = (on: boolean) =>
  cx(
    "min-h-11 rounded-lg border px-3 text-[0.82rem] transition-colors",
    on ? "border-gold bg-gold/10 text-gold" : "border-line-strong text-muted hover:text-ink",
  );

import { useState } from "react";
import { Check, FolderOpen, Pause, Play, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import {
  IMPORT_FORMATS,
  SYNC_INTERVALS,
  SYNC_INTERVAL_LABEL,
  TRACK_STATUS_LABEL,
  splitLinks,
  importUrlProblem,
  type ImportFormat,
  type ImporterSettings,
  type ImporterSource,
  type ImporterTrack,
  type ImporterView,
  type SyncInterval,
  type TrackStatus,
  type TrackTags,
} from "@dragon-control/core";
import { ApiError } from "../../data/api";
import { useImporter, useImporterActions, useImporterTracks } from "../../data/importer";
import { useFileRoots } from "../../data/premieres";
import { WorkspaceFrame, type TabDef } from "../command/WorkspaceFrame";
import { ToolImage } from "../panels/ToolImage";
import { FolderPicker } from "../storage/CollectionCatalog";
import { Button, EmptyState, Figure, Meter, Segmented, Skeleton, Switch, Tag, cx } from "../ui";

/**
 * The Media Importer (the owner's spec, 12-14): songs and whole playlists the person is allowed to download, into their music folder,
 * tagged and filed, then made into Plex playlists for Plexamp. Subscribed playlists are checked on
 * a schedule. Configure once, import in bulk, sync on its own, listen anywhere.
 */

type Tab = "overview" | "import" | "playlists" | "queue" | "review" | "settings";

const field =
  "mt-1 block min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-[0.92rem] text-ink placeholder:text-faint focus:border-gold/70 focus:outline-none";
const label = "block text-[0.82rem] font-semibold text-muted";

const message = (e: unknown) =>
  e instanceof ApiError || e instanceof Error ? e.message : undefined;

const AUTH_NOTICE =
  "Only import what you're allowed to download: your own recordings, free and Creative Commons music, artists who allow downloads, podcasts. Hearth doesn't get around copy protection, sign-ins or paid subscriptions.";

export function MediaImporterPanel({ onClose }: { onClose: () => void }) {
  const q = useImporter();
  const [tab, setTab] = useState<Tab>("overview");
  const v = q.data;
  const ready = Boolean(v?.settings.library);
  const tabs: TabDef<Tab>[] = ready
    ? [
        { id: "overview", label: "Overview" },
        { id: "import", label: "Import" },
        { id: "playlists", label: "Playlists" },
        { id: "queue", label: "Queue" },
        {
          id: "review",
          label: v?.overview.review ? `Needs a look (${v.overview.review})` : "Needs a look",
        },
        { id: "settings", label: "Settings" },
      ]
    : [{ id: "overview", label: "Set up" }];
  const current = ready ? tab : "overview";
  return (
    <WorkspaceFrame
      label="Media Importer"
      testId="importer-panel"
      icon={<ToolImage id="importer" />}
      title="Media Importer"
      subtitle="Songs and whole playlists into your music library, tagged and filed, and kept in step with Plex."
      tabs={tabs}
      tab={current}
      onTab={setTab}
      onClose={onClose}
      capture={{ panel: "Media Importer", tab: current }}
    >
      {q.isLoading || !v ? (
        <div className="space-y-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-40" />
        </div>
      ) : !ready ? (
        <Setup view={v} />
      ) : current === "overview" ? (
        <Overview view={v} onTab={setTab} />
      ) : current === "import" ? (
        <ImportTab view={v} onDone={() => setTab("playlists")} />
      ) : current === "playlists" ? (
        <Playlists view={v} />
      ) : current === "queue" ? (
        <Queue />
      ) : current === "review" ? (
        <Review />
      ) : (
        <SettingsTab view={v} />
      )}
    </WorkspaceFrame>
  );
}

/* ---------- Set up ---------- */

function Setup({ view }: { view: ImporterView }) {
  const roots = useFileRoots();
  const a = useImporterActions();
  const [folder, setFolder] = useState<{ rootId: string; path: string; name: string }>();
  const [picking, setPicking] = useState(false);
  const [plex, setPlex] = useState<string>(
    view.plexLibraries[0]
      ? `${view.plexLibraries[0].serviceId}|${view.plexLibraries[0].section}`
      : "",
  );
  const noDocker = view.engine.state === "no-docker";
  return (
    <div className="space-y-6" data-testid="importer-setup">
      <div className="space-y-2 text-[0.92rem] leading-relaxed text-muted">
        <p>
          Paste links to songs or whole playlists, and Hearth downloads them, works out each
          song&rsquo;s artist, album and track number, and files it in your music folder as Artist /
          Album / 01 - Title. Your Plex playlists are made to match, so they play in Plexamp on your
          phone or in the car.
        </p>
        <p>
          Setting up installs a small importer on this computer (in Docker). It only sees a hidden
          folder of its own inside your music folder.
        </p>
      </div>
      {noDocker && (
        <p
          className="rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 text-[0.88rem] text-ink"
          role="alert"
        >
          {view.engine.message ?? "Docker isn't running on this computer."} The importer needs
          Docker.
        </p>
      )}
      <div>
        <p className={label}>Your music folder</p>
        {picking && roots.data ? (
          <div className="mt-2">
            <FolderPicker
              roots={roots.data}
              onPick={(p) => {
                setFolder(p);
                setPicking(false);
              }}
              onCancel={() => setPicking(false)}
            />
          </div>
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <span className="text-[0.92rem] text-ink" data-testid="importer-folder">
              {folder ? folder.name || folder.path || "The top of that drive" : "Not picked yet"}
            </span>
            <Button type="button" onClick={() => setPicking(true)} disabled={!roots.data}>
              <FolderOpen className="h-4 w-4" /> {folder ? "Pick another" : "Pick the folder"}
            </Button>
          </div>
        )}
        <p className="mt-1 text-[0.8rem] text-faint">
          Pick the folder your Plex music library reads, so new songs show up there.
        </p>
      </div>
      <label className="block">
        <span className={label}>Plex music library</span>
        <select
          className={field}
          value={plex}
          onChange={(e) => setPlex(e.target.value)}
          data-testid="importer-plex"
        >
          <option value="">No Plex (just file the songs)</option>
          {view.plexLibraries.map((l) => (
            <option key={`${l.serviceId}|${l.section}`} value={`${l.serviceId}|${l.section}`}>
              {l.name}
              {l.folders.length ? `: ${l.folders.join(", ")}` : ""}
            </option>
          ))}
        </select>
      </label>
      <p className="text-[0.82rem] leading-relaxed text-faint">{AUTH_NOTICE}</p>
      {a.setup.error && (
        <p className="text-[0.88rem] text-warn" role="alert">
          {message(a.setup.error)}
        </p>
      )}
      <Button
        tone="primary"
        type="button"
        disabled={!folder || noDocker || a.setup.isPending}
        onClick={() => {
          const [serviceId, section] = plex.split("|");
          a.setup.mutate({
            folder: { rootId: folder!.rootId, path: folder!.path },
            ...(serviceId && section ? { plex: { serviceId, section } } : {}),
          });
        }}
      >
        {a.setup.isPending ? "Setting up (a few minutes the first time)…" : "Set up the importer"}
      </Button>
    </div>
  );
}

/* ---------- Overview ---------- */

const size = (b: number) =>
  b >= 1024 ** 3
    ? `${(b / 1024 ** 3).toFixed(1)} GB`
    : b >= 1024 ** 2
      ? `${Math.round(b / 1024 ** 2)} MB`
      : `${Math.round(b / 1024)} KB`;

function Overview({ view, onTab }: { view: ImporterView; onTab: (t: Tab) => void }) {
  const o = view.overview;
  const a = useImporterActions();
  const e = view.engine;
  return (
    <div className="space-y-6" data-testid="importer-overview">
      {(e.state !== "ready" || e.message) && (
        <p
          className="rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 text-[0.88rem] text-ink"
          role="status"
        >
          {e.message ??
            (e.state === "installing"
              ? "The importer is finishing its setup."
              : "The importer isn't running.")}
        </p>
      )}
      <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        <Figure value={o.tracks.toLocaleString()} label="Songs imported" />
        <Figure value={o.active} label="Downloading now" />
        <Figure value={o.queued.toLocaleString()} label="Waiting" />
        <Figure value={o.failed} label="Failed or unavailable" />
        <Figure value={o.review} label="Need a look" />
        <Figure value={o.subscriptions} label="Subscribed playlists" />
        <Figure value={size(o.bytes)} label="Space used" />
        <Figure
          value={o.servers.length}
          label={o.servers.length ? `Media server: ${o.servers.join(", ")}` : "Media server linked"}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button tone="primary" type="button" onClick={() => onTab("import")}>
          Import songs or playlists
        </Button>
        {o.review > 0 && (
          <Button type="button" onClick={() => onTab("review")}>
            Look at {o.review} song{o.review === 1 ? "" : "s"}
          </Button>
        )}
        <Button
          type="button"
          onClick={() => a.settings.mutate({ paused: !view.settings.paused })}
          data-testid="importer-pause-all"
        >
          {view.settings.paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
          {view.settings.paused ? "Resume all" : "Pause all"}
        </Button>
      </div>
      <p className="text-[0.8rem] text-faint">
        Into {view.settings.library}
        {e.ytdlp ? ` · yt-dlp ${e.ytdlp}` : ""}
      </p>
    </div>
  );
}

/* ---------- Import ---------- */

function ImportTab({ view, onDone }: { view: ImporterView; onDone: () => void }) {
  const a = useImporterActions();
  const [text, setText] = useState("");
  const [subscribe, setSubscribe] = useState(true);
  const [interval, setInterval] = useState<SyncInterval>(view.settings.interval);
  const links = splitLinks(text);
  const bad = links.map((l) => ({ l, p: importUrlProblem(l) })).filter((x) => x.p);
  return (
    <form
      className="space-y-5"
      data-testid="importer-import"
      onSubmit={(e) => {
        e.preventDefault();
        a.importLinks.mutate(
          { links: text, subscribe, interval },
          {
            onSuccess: () => {
              setText("");
              onDone();
            },
          },
        );
      }}
    >
      <label className="block">
        <span className={label}>Links to songs or playlists, one per line</span>
        <textarea
          className={cx(field, "min-h-36 py-2 font-mono text-[0.85rem]")}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"https://…/playlist?list=…\nhttps://…/watch?v=…"}
          data-testid="importer-links"
        />
      </label>
      {links.length > 0 && (
        <p className="text-[0.85rem] text-muted">
          {links.length} link{links.length === 1 ? "" : "s"}
          {bad.length ? `; ${bad[0]!.l} won't work: ${bad[0]!.p}` : ""}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-3 text-[0.9rem] text-ink">
          <Switch checked={subscribe} onChange={setSubscribe} label="Keep playlists in step" />
          Keep playlists in step (new songs come in on their own)
        </label>
        {subscribe && (
          <select
            className={cx(field, "mt-0 w-auto")}
            value={interval}
            onChange={(e) => setInterval(e.target.value as SyncInterval)}
            aria-label="How often"
          >
            {SYNC_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {SYNC_INTERVAL_LABEL[i]}
              </option>
            ))}
          </select>
        )}
      </div>
      <p className="text-[0.82rem] text-faint">
        Into {view.settings.library} as{" "}
        {view.settings.format === "original"
          ? "the original audio"
          : view.settings.format.toUpperCase()}
        . {AUTH_NOTICE}
      </p>
      {a.importLinks.error && (
        <p className="text-[0.88rem] text-warn" role="alert">
          {message(a.importLinks.error)}
        </p>
      )}
      <Button
        tone="primary"
        type="submit"
        disabled={!links.length || bad.length > 0 || a.importLinks.isPending}
      >
        Start import
      </Button>
    </form>
  );
}

/* ---------- Playlists ---------- */

const when = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "Not yet";

function Playlists({ view }: { view: ImporterView }) {
  const [open, setOpen] = useState<string>();
  if (!view.sources.length)
    return (
      <EmptyState title="Nothing imported yet">Paste a playlist link in the Import tab.</EmptyState>
    );
  return (
    <ul className="space-y-3" data-testid="importer-playlists">
      {view.sources.map((s) => (
        <SourceCard
          key={s.id}
          s={s}
          open={open === s.id}
          onOpen={() => setOpen(open === s.id ? undefined : s.id)}
        />
      ))}
    </ul>
  );
}

function SourceCard({ s, open, onOpen }: { s: ImporterSource; open: boolean; onOpen: () => void }) {
  const a = useImporterActions();
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  return (
    <li className="rounded-xl border border-line p-4" data-testid="importer-source">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-semibold text-ink">{s.title}</p>
          <p className="truncate text-[0.8rem] text-faint">{s.url}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {s.paused && <Tag>Paused</Tag>}
          {s.subscribed && <Tag tone="gold">{SYNC_INTERVAL_LABEL[s.interval]}</Tag>}
          {s.plexPlaylist && <Tag>In Plex</Tag>}
        </div>
      </div>
      <Meter className="mt-3" value={pct} label={`${s.title}: ${pct}% imported`} />
      <p className="mt-2 text-[0.85rem] text-muted">
        {s.total
          ? `${s.done} of ${s.total} in your library`
          : s.lastSync
            ? "No songs"
            : "Reading the playlist…"}
        {s.pending ? ` · ${s.pending} to go` : ""}
        {s.review ? ` · ${s.review} need${s.review === 1 ? "s" : ""} a look` : ""}
        {s.failed ? ` · ${s.failed} failed` : ""}
        {s.removed ? ` · ${s.removed} left the playlist (kept)` : ""}
      </p>
      <p className="text-[0.8rem] text-faint">
        Last checked {when(s.lastSync)}
        {s.nextSync ? ` · next ${when(s.nextSync)}` : ""}
      </p>
      {s.error && (
        <p className="mt-1 text-[0.85rem] text-warn" role="status">
          {s.error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" onClick={() => a.syncSource.mutate(s.id)}>
          <RefreshCw className="h-4 w-4" /> Sync now
        </Button>
        <Button type="button" onClick={() => a.editSource.mutate({ id: s.id, paused: !s.paused })}>
          {s.paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}{" "}
          {s.paused ? "Resume" : "Pause"}
        </Button>
        {s.failed > 0 && (
          <Button type="button" onClick={() => a.retryFailed.mutate(s.id)}>
            <RotateCcw className="h-4 w-4" /> Retry failed
          </Button>
        )}
        <Button tone="quiet" type="button" onClick={onOpen} aria-expanded={open}>
          {open ? "Close settings" : "Edit settings"}
        </Button>
      </div>
      {open && <SourceSettings s={s} />}
    </li>
  );
}

function SourceSettings({ s }: { s: ImporterSource }) {
  const a = useImporterActions();
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="mt-4 space-y-4 border-t border-line pt-4">
      <label className="flex items-center gap-3 text-[0.9rem] text-ink">
        <Switch
          checked={s.subscribed}
          onChange={(v) => a.editSource.mutate({ id: s.id, subscribed: v })}
          label="Keep in step"
        />
        Keep in step with the source
      </label>
      {s.subscribed && (
        <label className="block max-w-xs">
          <span className={label}>How often</span>
          <select
            className={field}
            value={s.interval}
            onChange={(e) =>
              a.editSource.mutate({ id: s.id, interval: e.target.value as SyncInterval })
            }
          >
            {SYNC_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {SYNC_INTERVAL_LABEL[i]}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {s.pending > 0 && (
          <Button type="button" onClick={() => a.cancelSource.mutate(s.id)}>
            <X className="h-4 w-4" /> Cancel the waiting songs
          </Button>
        )}
        {confirm ? (
          <>
            <Button
              type="button"
              onClick={() => a.removeSource.mutate(s.id)}
              data-testid="importer-remove-confirm"
            >
              <Trash2 className="h-4 w-4" /> Yes, remove it
            </Button>
            <Button tone="quiet" type="button" onClick={() => setConfirm(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button tone="quiet" type="button" onClick={() => setConfirm(true)}>
            <Trash2 className="h-4 w-4" /> Remove from the importer
          </Button>
        )}
      </div>
      {confirm && (
        <p className="text-[0.85rem] text-muted">
          Hearth stops checking this playlist. Songs already in your library stay, and so does its
          Plex playlist.
        </p>
      )}
    </div>
  );
}

/* ---------- Queue ---------- */

const QUEUE_VIEWS: { value: string; label: string; statuses: TrackStatus[] }[] = [
  { value: "active", label: "Active", statuses: ["downloading", "identifying"] },
  { value: "waiting", label: "Waiting", statuses: ["queued"] },
  { value: "done", label: "Done", statuses: ["done"] },
  { value: "failed", label: "Failed", statuses: ["failed", "unavailable", "cancelled"] },
];

function Queue() {
  const [which, setWhich] = useState("active");
  const view = QUEUE_VIEWS.find((x) => x.value === which)!;
  const q = useImporterTracks(view.statuses);
  const a = useImporterActions();
  return (
    <div className="space-y-4" data-testid="importer-queue">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Which songs" value={which} options={QUEUE_VIEWS} onChange={setWhich} />
        {which === "failed" && (q.data?.tracks.some((t) => t.status === "failed") ?? false) && (
          <Button type="button" onClick={() => a.retryFailed.mutate(undefined)}>
            <RotateCcw className="h-4 w-4" /> Retry all failed
          </Button>
        )}
      </div>
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : !q.data?.tracks.length ? (
        <p className="py-8 text-center text-[0.9rem] text-muted">Nothing here.</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {q.data.tracks.map((t) => (
            <TrackRow key={t.id} t={t} />
          ))}
        </ul>
      )}
      {q.data && q.data.total > q.data.tracks.length && (
        <p className="text-[0.8rem] text-faint">
          Showing the latest {q.data.tracks.length} of {q.data.total}.
        </p>
      )}
    </div>
  );
}

function TrackRow({ t }: { t: ImporterTrack }) {
  const a = useImporterActions();
  const name = t.tags?.title ? `${t.tags.artist} - ${t.tags.title}` : t.sourceTitle;
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="importer-track">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[0.92rem] text-ink">{name}</p>
        <p className="truncate text-[0.8rem] text-faint">
          {TRACK_STATUS_LABEL[t.status]}
          {t.path ? ` · ${t.path}` : ""}
          {t.error ? ` · ${t.error}` : ""}
          {t.playlists.length ? ` · ${t.playlists.join(", ")}` : ""}
        </p>
        {t.status === "downloading" && t.progress !== undefined && (
          <Meter className="mt-2" value={t.progress} label={`${name}: ${t.progress}%`} />
        )}
      </div>
      {["queued", "downloading", "identifying"].includes(t.status) && (
        <Button
          tone="quiet"
          type="button"
          onClick={() => a.cancel.mutate(t.id)}
          aria-label={`Cancel ${name}`}
        >
          <X className="h-4 w-4" /> Cancel
        </Button>
      )}
      {["failed", "unavailable", "cancelled"].includes(t.status) && (
        <Button
          tone="quiet"
          type="button"
          onClick={() => a.retry.mutate(t.id)}
          aria-label={`Try ${name} again`}
        >
          <RotateCcw className="h-4 w-4" /> Try again
        </Button>
      )}
    </li>
  );
}

/* ---------- Needs a look ---------- */

function Review() {
  const q = useImporterTracks(["review"]);
  const a = useImporterActions();
  const asked = (a.retryReview.data as { retried: number } | undefined)?.retried;
  if (q.isLoading) return <Skeleton className="h-40" />;
  if (!q.data?.tracks.length)
    return (
      <EmptyState title="Nothing to look at">
        Songs Hearth isn&rsquo;t sure about wait here.
      </EmptyState>
    );
  return (
    <div className="space-y-4" data-testid="importer-review">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-0 flex-1 text-[0.88rem] text-muted">
          Hearth wasn&rsquo;t sure about these, so they wait here instead of going into your
          library. Pick the right match, or fix the details and file it.
        </p>
        <Button
          type="button"
          disabled={a.retryReview.isPending}
          onClick={() => a.retryReview.mutate(undefined)}
        >
          <RotateCcw className="h-4 w-4" /> Ask MusicBrainz again for all
        </Button>
      </div>
      {asked !== undefined && (
        <p className="text-[0.85rem] text-muted" role="status">
          Asking again about {asked} song{asked === 1 ? "" : "s"}. The ones it recognizes go into
          your library; the rest come back here.
        </p>
      )}
      {q.data.tracks.map((t) => (
        <ReviewCard key={t.id} t={t} />
      ))}
    </div>
  );
}

function ReviewCard({ t }: { t: ImporterTrack }) {
  const a = useImporterActions();
  const [tags, setTags] = useState<TrackTags>(
    t.tags ?? { artist: "", title: "", album: "", albumArtist: "" },
  );
  const set = (k: keyof TrackTags) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setTags((x) => ({
      ...x,
      [k]:
        k === "year" || k === "track"
          ? e.target.value
            ? Number(e.target.value)
            : undefined
          : e.target.value,
    }));
  const err = message(a.accept.error) ?? message(a.cancel.error);
  return (
    <div className="rounded-xl border border-line p-4" data-testid="importer-review-card">
      <p className="font-semibold text-ink">{t.sourceTitle}</p>
      <p className="text-[0.85rem] text-muted">{t.review}</p>
      {t.candidates && t.candidates.length > 0 && (
        <ul className="mt-3 space-y-2">
          {t.candidates.slice(0, 3).map((c, i) => (
            <li
              key={c.recordingId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-raised px-3 py-2"
            >
              <span className="min-w-0 text-[0.88rem] text-ink">
                {c.artist} - {c.title}
                <span className="text-faint">
                  {c.album ? ` · ${c.album}` : ""}
                  {c.year ? ` (${c.year})` : ""} · {c.confidence}% sure
                </span>
              </span>
              <Button type="button" onClick={() => a.accept.mutate({ id: t.id, candidate: i })}>
                <Check className="h-4 w-4" /> This one
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {(
          [
            ["artist", "Artist"],
            ["title", "Title"],
            ["album", "Album"],
            ["albumArtist", "Album artist"],
            ["year", "Year"],
            ["track", "Track number"],
          ] as [keyof TrackTags, string][]
        ).map(([k, l]) => (
          <label key={k} className="block">
            <span className={label}>{l}</span>
            <input
              className={field}
              value={tags[k] === undefined ? "" : String(tags[k])}
              inputMode={k === "year" || k === "track" ? "numeric" : undefined}
              onChange={set(k)}
            />
          </label>
        ))}
      </div>
      {err && (
        <p className="mt-2 text-[0.88rem] text-warn" role="alert">
          {err}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          tone="primary"
          type="button"
          disabled={!tags.artist?.trim() || !tags.title?.trim() || a.accept.isPending}
          onClick={() => a.accept.mutate({ id: t.id, tags })}
        >
          File it with these details
        </Button>
        <Button tone="quiet" type="button" onClick={() => a.cancel.mutate(t.id)}>
          Skip this song
        </Button>
      </div>
    </div>
  );
}

/* ---------- Settings ---------- */

function SettingsTab({ view }: { view: ImporterView }) {
  const a = useImporterActions();
  const s = view.settings;
  const [layout, setLayout] = useState(s.layout);
  const [bandwidth, setBandwidth] = useState(String(s.bandwidthKBs || ""));
  const save = (
    patch: Partial<Omit<ImporterSettings, "plex" | "library">> & {
      plex?: ImporterSettings["plex"] | null;
    },
  ) => a.settings.mutate(patch);
  const plexValue = s.plex ? `${s.plex.serviceId}|${s.plex.section}` : "";
  return (
    <div className="max-w-xl space-y-6" data-testid="importer-settings">
      <div>
        <p className={label}>Music folder</p>
        <p className="mt-1 text-[0.92rem] text-ink">{s.library}</p>
      </div>
      <label className="block">
        <span className={label}>Plex music library</span>
        <select
          className={field}
          value={plexValue}
          onChange={(e) => {
            const lib = view.plexLibraries.find(
              (l) => `${l.serviceId}|${l.section}` === e.target.value,
            );
            save({
              plex: lib ? { serviceId: lib.serviceId, section: lib.section, name: lib.name } : null,
            });
          }}
        >
          <option value="">No Plex (just file the songs)</option>
          {view.plexLibraries.map((l) => (
            <option key={`${l.serviceId}|${l.section}`} value={`${l.serviceId}|${l.section}`}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className={label}>Format</span>
        <select
          className={field}
          value={s.format}
          onChange={(e) => save({ format: e.target.value as ImportFormat })}
        >
          {IMPORT_FORMATS.map((f) => (
            <option key={f} value={f}>
              {f === "original" ? "Original (best quality, no conversion)" : f.toUpperCase()}
            </option>
          ))}
        </select>
        {s.format === "flac" && (
          <p className="mt-1 text-[0.82rem] text-muted">
            Online songs are already compressed. Saving them as FLAC makes bigger files but
            can&rsquo;t bring back quality that was lost; Original keeps the best there is at its
            own size.
          </p>
        )}
      </label>
      {["mp3", "m4a", "opus"].includes(s.format) && (
        <label className="block max-w-xs">
          <span className={label}>Quality</span>
          <select
            className={field}
            value={s.quality}
            onChange={(e) =>
              save({ quality: Number(e.target.value) as ImporterSettings["quality"] })
            }
          >
            {[128, 192, 256, 320].map((k) => (
              <option key={k} value={k}>
                {k} kbit/s
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={label}>Songs at a time</span>
          <select
            className={field}
            value={s.concurrency}
            onChange={(e) => save({ concurrency: Number(e.target.value) })}
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={label}>Speed limit (KB/s, empty for none)</span>
          <input
            className={field}
            inputMode="numeric"
            value={bandwidth}
            onChange={(e) => setBandwidth(e.target.value.replace(/\D/g, ""))}
            onBlur={() => save({ bandwidthKBs: Number(bandwidth) || 0 })}
          />
        </label>
      </div>
      <label className="block max-w-xs">
        <span className={label}>New playlists are checked</span>
        <select
          className={field}
          value={s.interval}
          onChange={(e) => save({ interval: e.target.value as SyncInterval })}
        >
          {SYNC_INTERVALS.map((i) => (
            <option key={i} value={i}>
              {SYNC_INTERVAL_LABEL[i]}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className={label}>Folder layout</span>
        <input
          className={cx(field, "font-mono text-[0.85rem]")}
          value={layout}
          onChange={(e) => setLayout(e.target.value)}
          onBlur={() => layout !== s.layout && save({ layout })}
        />
        <span className="mt-1 block text-[0.8rem] text-faint">
          Words you can use:{" "}
          {"{albumartist} {artist} {album} {year} {track} {disc} {title} {genre}"}
        </span>
      </label>
      <label className="block max-w-xs">
        <span className={label}>File on its own when Hearth is at least</span>
        <select
          className={field}
          value={s.sureAt}
          onChange={(e) => save({ sureAt: Number(e.target.value) })}
        >
          {[70, 80, 85, 90, 95].map((n) => (
            <option key={n} value={n}>
              {n}% sure
            </option>
          ))}
        </select>
      </label>
      {a.settings.error && (
        <p className="text-[0.88rem] text-warn" role="alert">
          {message(a.settings.error)}
        </p>
      )}
      <div className="border-t border-line pt-4">
        <p className={label}>Downloader</p>
        <p className="mt-1 text-[0.88rem] text-muted">
          yt-dlp {view.engine.ytdlp ?? "isn't installed"}. Sites change often; update it when songs
          start failing. It only changes when you press this.
        </p>
        <Button
          className="mt-2"
          type="button"
          disabled={a.updateYtdlp.isPending}
          onClick={() => a.updateYtdlp.mutate()}
        >
          <RefreshCw className="h-4 w-4" />{" "}
          {a.updateYtdlp.isPending ? "Updating…" : "Update yt-dlp"}
        </Button>
        {a.updateYtdlp.error && (
          <p className="mt-1 text-[0.88rem] text-warn">{message(a.updateYtdlp.error)}</p>
        )}
      </div>
    </div>
  );
}

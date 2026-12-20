import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Play, Trash2 } from "lucide-react";
import {
  VAULT_DELETE_CHUNK,
  type SharedVaultView,
  type VaultFile,
  type VaultSpace,
} from "@dragon-control/core";
import { api } from "../../data/api";
import { vaultThumb } from "../../data/sharedVault";
import { ago } from "../../lib/format";
import { ApproveDialog, useApproveHere } from "../jobs/ApproveHere";
import { Button, EmptyState, Meter, Segmented, Skeleton, cx } from "../ui";

/**
 * Free up space (12-20): the vault's files by size, its duplicates, and who and which folder
 * holds what. Deleting is one plan the owner approves; it never touches anyone's phone, and the
 * phone never sends the file again (the person gets a short note).
 */

const size = (b: number) =>
  b >= 1024 ** 4
    ? `${(b / 1024 ** 4).toFixed(1)} TB`
    : b >= 1024 ** 3
      ? `${(b / 1024 ** 3).toFixed(1)} GB`
      : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;

type View = "quick" | "browse" | "usage";
type Sort = "size" | "newest" | "oldest";

export function FreeUpSpace({ view }: { view: SharedVaultView }) {
  const serviceId = view.immich!.serviceId;
  const q = useQuery({
    queryKey: ["shared-vault", "space"],
    queryFn: () => api<VaultSpace>("GET", "/api/shared-vault/space"),
  });
  const [tab, setTab] = useState<View>("quick");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<Sort>("size");
  const [who, setWho] = useState("");
  const [folder, setFolder] = useState("");
  const [kind, setKind] = useState<"" | "photo" | "video">("");
  const [before, setBefore] = useState("");
  const c = useApproveHere(serviceId, "From Shared Vault in Hearth: freeing up space.");
  const s = q.data;
  const byId = useMemo(() => new Map((s?.files ?? []).map((f) => [f.id, f])), [s]);
  const chosenBytes = [...chosen].reduce((n, id) => n + (byId.get(id)?.bytes ?? 0), 0);
  if (c.job?.status === "succeeded" && chosen.size) {
    setChosen(new Set());
    void q.refetch();
  }

  const browse = useMemo(() => {
    const list = (s?.files ?? []).filter(
      (f) =>
        (!who || f.byUserId === who) &&
        (!folder || f.folderId === folder) &&
        (!kind || f.type === kind) &&
        (!before || (f.takenAt ?? "") < before),
    );
    if (sort === "newest") list.sort((a, b) => (b.takenAt ?? "").localeCompare(a.takenAt ?? ""));
    if (sort === "oldest") list.sort((a, b) => (a.takenAt ?? "").localeCompare(b.takenAt ?? ""));
    return list;
  }, [s, who, folder, kind, before, sort]);

  if (q.isLoading || !s)
    return (
      <div className="space-y-3">
        <Skeleton className="h-16" />
        <Skeleton className="h-64" />
      </div>
    );

  const toggle = (ids: string[], on?: boolean) => {
    const next = new Set(chosen);
    for (const id of ids) {
      const want = on ?? !next.has(id);
      if (want) next.add(id);
      else next.delete(id);
    }
    setChosen(next);
  };
  const remove = () => {
    const ids = [...chosen];
    const steps = [];
    for (let i = 0; i < ids.length; i += VAULT_DELETE_CHUNK)
      steps.push({
        kind: "app-immich-control" as const,
        params: { op: "vault-items-delete", body: ids.slice(i, i + VAULT_DELETE_CHUNK).join(",") },
      });
    void c.proposeMany(steps, `Free up ${size(chosenBytes)} in Shared Vault`);
  };
  // Every copy after the first in each duplicate group (the biggest is kept).
  const extraCopies = s.duplicates.flatMap((g) => g.slice(1));

  return (
    <div className="space-y-4" data-testid="vault-space">
      <div className="rounded-xl border border-line p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[0.95rem] text-ink">
            Shared Vault holds <strong>{size(s.totalBytes)}</strong>
            {s.disk && ` · Immich's drive: ${size(s.disk.used)} of ${size(s.disk.size)}`}
          </p>
          {s.partial && <p className="text-[0.78rem] text-muted">The first 5,000 files</p>}
        </div>
        {s.disk && (
          <Meter value={(100 * s.disk.used) / Math.max(1, s.disk.size)} label="Immich's drive" />
        )}
      </div>

      <Segmented
        label="Free up space"
        value={tab}
        options={[
          { value: "quick", label: "Quick wins" },
          { value: "browse", label: "Browse" },
          { value: "usage", label: "Usage" },
        ]}
        onChange={setTab}
      />

      {tab === "quick" ? (
        <div className="space-y-5">
          <section aria-labelledby="vault-dups" className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="vault-dups" className="flex-1 text-[0.95rem] text-ink">
                Duplicates
              </h3>
              {extraCopies.length > 0 && (
                <Button onClick={() => toggle(extraCopies, true)} data-testid="vault-pick-dups">
                  Keep one copy of each ({extraCopies.length} to remove)
                </Button>
              )}
            </div>
            {!s.duplicates.length ? (
              <p className="text-[0.84rem] text-muted">No duplicates found.</p>
            ) : (
              <ul className="space-y-2">
                {s.duplicates.map((g) => (
                  <li key={g.join()} className="flex flex-wrap gap-1.5">
                    {g.map((id, i) => {
                      const f = byId.get(id);
                      return f ? (
                        <Tile
                          key={id}
                          f={f}
                          serviceId={serviceId}
                          on={chosen.has(id)}
                          onToggle={() => toggle([id])}
                          note={i === 0 ? "Kept" : undefined}
                        />
                      ) : null;
                    })}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="vault-big" className="space-y-2">
            <h3 id="vault-big" className="text-[0.95rem] text-ink">
              Biggest files
            </h3>
            <FileRows
              files={s.files.slice(0, 20)}
              serviceId={serviceId}
              chosen={chosen}
              onToggle={toggle}
            />
          </section>
          <p className="text-[0.8rem] text-muted">
            Shrink videos (a smaller copy that still looks the same on a TV) comes later: Immich has
            no way yet to swap in a smaller file.
          </p>
        </div>
      ) : tab === "browse" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-[0.84rem]">
            <Select
              label="Sort"
              value={sort}
              onChange={(v) => setSort(v as Sort)}
              options={[
                ["size", "Biggest first"],
                ["newest", "Newest first"],
                ["oldest", "Oldest first"],
              ]}
            />
            <Select
              label="Person"
              value={who}
              onChange={setWho}
              options={[
                ["", "Everyone"],
                ...s.people.map((p) => [p.userId, p.name] as [string, string]),
              ]}
            />
            <Select
              label="Folder"
              value={folder}
              onChange={setFolder}
              options={[
                ["", "Every folder"],
                ...s.folders.map((f) => [f.id, f.name] as [string, string]),
              ]}
            />
            <Select
              label="Type"
              value={kind}
              onChange={(v) => setKind(v as "" | "photo" | "video")}
              options={[
                ["", "Photos and videos"],
                ["photo", "Photos"],
                ["video", "Videos"],
              ]}
            />
            <label className="flex items-center gap-1.5 text-muted">
              Taken before
              <input
                type="date"
                value={before}
                onChange={(e) => setBefore(e.target.value)}
                className="min-h-10 rounded-lg border border-line bg-panel px-2 text-ink"
              />
            </label>
          </div>
          {browse.length ? (
            <FileRows
              files={browse.slice(0, 300)}
              serviceId={serviceId}
              chosen={chosen}
              onToggle={toggle}
            />
          ) : (
            <EmptyState title="Nothing matches">Try fewer filters.</EmptyState>
          )}
        </div>
      ) : (
        <div className="grid gap-5 @2xl:grid-cols-2">
          {[
            {
              title: "By person",
              rows: s.people.map((p) => ({ key: p.userId, ...p })),
              pick: (k: string) => {
                setWho(k);
                setFolder("");
              },
            },
            {
              title: "By folder",
              rows: s.folders.map((f) => ({ key: f.id, ...f })),
              pick: (k: string) => {
                setFolder(k);
                setWho("");
              },
            },
          ].map((g) => (
            <section key={g.title} className="space-y-2" aria-label={g.title}>
              <h3 className="text-[0.95rem] text-ink">{g.title}</h3>
              <ul className="space-y-2">
                {g.rows.map((r) => (
                  <li key={r.key}>
                    <button
                      type="button"
                      onClick={() => {
                        g.pick(r.key);
                        setSort("size");
                        setTab("browse");
                      }}
                      className="block w-full space-y-1 rounded-lg p-2 text-left hover:bg-raised"
                      data-testid="vault-usage-row"
                    >
                      <span className="flex justify-between text-[0.86rem] text-ink">
                        <span>{r.name}</span>
                        <span className="text-muted">
                          {size(r.bytes)} · {r.files.toLocaleString()} files
                        </span>
                      </span>
                      <Meter value={(100 * r.bytes) / Math.max(1, s.totalBytes)} label={r.name} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {chosen.size > 0 && (
        <div
          className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-gold/50 bg-panel/95 p-2 shadow-xl backdrop-blur"
          role="toolbar"
          aria-label="Chosen files"
          data-testid="vault-space-bar"
        >
          <p className="flex-1 px-1 text-[0.88rem] text-ink" data-testid="vault-space-total">
            {chosen.size.toLocaleString()} chosen · {size(chosenBytes)}
          </p>
          <Button tone="quiet" onClick={() => setChosen(new Set())}>
            Clear
          </Button>
          <Button
            tone="primary"
            className="gap-1.5"
            onClick={remove}
            disabled={c.busy}
            data-testid="vault-space-delete"
          >
            <Trash2 strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Delete from the vault
          </Button>
        </div>
      )}
      <p className="text-[0.78rem] text-muted">
        Deleting removes it from the vault for everyone. It never touches anyone's phone: their copy
        stays, it is never sent again, and they get a short note.
      </p>
      <ApproveDialog c={c} />
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <label className="flex items-center gap-1.5 text-muted">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-10 rounded-lg border border-line bg-panel px-2 text-ink"
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function Tile({
  f,
  serviceId,
  on,
  onToggle,
  note,
}: {
  f: VaultFile;
  serviceId: string;
  on: boolean;
  onToggle: () => void;
  note?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cx(
        "relative h-20 w-20 overflow-hidden rounded-md border-2",
        on ? "border-gold" : "border-transparent",
      )}
      aria-label={`${f.name}, ${size(f.bytes)}${note ? `, ${note.toLowerCase()}` : ""}`}
    >
      <img
        src={vaultThumb(serviceId, f.id)}
        alt=""
        loading="lazy"
        className="h-full w-full object-cover"
      />
      {note && (
        <span className="absolute inset-x-0 bottom-0 bg-black/60 text-[0.66rem] text-white">
          {note}
        </span>
      )}
      {on && (
        <span className="absolute top-1 right-1 rounded-full bg-gold p-0.5 text-[#1a0d05]">
          <Check strokeWidth={2.5} className="h-3 w-3" aria-hidden />
        </span>
      )}
    </button>
  );
}

function FileRows({
  files,
  serviceId,
  chosen,
  onToggle,
}: {
  files: VaultFile[];
  serviceId: string;
  chosen: Set<string>;
  onToggle: (ids: string[], on?: boolean) => void;
}) {
  return (
    <ul className="divide-y divide-line rounded-xl border border-line" aria-label="Files">
      {files.map((f) => (
        <li key={f.id}>
          <label className="flex cursor-pointer items-center gap-3 p-2" data-testid="vault-file">
            <input type="checkbox" checked={chosen.has(f.id)} onChange={() => onToggle([f.id])} />
            <span className="relative h-12 w-12 shrink-0 overflow-hidden rounded bg-raised">
              <img
                src={vaultThumb(serviceId, f.id)}
                alt=""
                loading="lazy"
                className="h-full w-full object-cover"
              />
              {f.type === "video" && (
                <Play
                  strokeWidth={2}
                  className="absolute right-0.5 bottom-0.5 h-3 w-3 text-white"
                  aria-hidden
                />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[0.86rem] text-ink">{f.name}</span>
              <span className="block truncate text-[0.76rem] text-muted">
                {f.by ?? "Someone"} · {f.folderName}
                {f.takenAt && ` · ${new Date(f.takenAt).toLocaleDateString()}`}
                {f.addedAt && ` · added ${ago(f.addedAt).toLowerCase()}`}
              </span>
            </span>
            <span className="shrink-0 text-[0.86rem] text-ink">{size(f.bytes)}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Film,
  MessageCircle,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  MoreHorizontal,
  Pencil,
  Play,
  Send,
  Share2,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  VAULT_COLORS,
  VAULT_DISK_WARN_PERCENT,
  VAULT_ITEM_NAME_MAX,
  VAULT_NAME_MAX,
  vaultActivityWords,
  type SharedVaultView,
  type VaultColor,
  type VaultEventView,
  type VaultFolder,
  type VaultInviteMade,
  type VaultItem,
  type VaultPerson,
} from "@dragon-control/core";
import {
  useSharedVault,
  useVaultActions,
  useVaultEvents,
  useVaultItems,
  useVaultTv,
  vaultOriginal,
  vaultThumb,
  vaultVideo,
} from "../../data/sharedVault";
import { ago } from "../../lib/format";
import { useFileRoots, usePremiereActions } from "../../data/premieres";
import { deskSearch, keyOf, panelsFrom, withPanel } from "../desk/layout";
import { WorkspaceFrame, type TabDef } from "../command/WorkspaceFrame";
import { QrCode } from "../devices/QrCode";
import { ApproveDialog, useApproveHere } from "../jobs/ApproveHere";
import { ToolImage } from "../panels/ToolImage";
import { Dialog } from "./Dialog";
import { FreeUpSpace } from "./FreeUpSpace";
import { OutsideAccess } from "./OutsideAccess";
import { Button, EmptyState, Monogram, Segmented, Skeleton, Tag, cx } from "../ui";
import { useCaveMaybe } from "../shell/cave-context";

/**
 * Shared Vault (12-20): friends and family photo sharing in the owner's own Immich. Folders are
 * Immich shared albums; every change to Immich (a new folder, people in or out, a cover, someone's
 * space) is a plan approved right here. Finishing an event and invites are Hearth's own records.
 */

type Tab = "folders" | "people" | "space";

/** Each folder colour as a ring and a soft wash (event folders are coloured, the everyday one plain). */
const TINT: Record<VaultColor, { ring: string; dot: string; label: string }> = {
  plain: { ring: "border-line", dot: "bg-muted", label: "Plain" },
  ember: { ring: "border-[#ff7a1a]/70", dot: "bg-[#ff7a1a]", label: "Ember" },
  gold: { ring: "border-gold/70", dot: "bg-gold", label: "Gold" },
  rose: { ring: "border-[#f06292]/70", dot: "bg-[#f06292]", label: "Rose" },
  sky: { ring: "border-[#4fa3ff]/70", dot: "bg-[#4fa3ff]", label: "Sky" },
  leaf: { ring: "border-[#3ddc97]/70", dot: "bg-[#3ddc97]", label: "Leaf" },
  violet: { ring: "border-[#b39ddb]/70", dot: "bg-[#b39ddb]", label: "Violet" },
};

const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
const bytes = (b?: number) =>
  b === undefined
    ? ""
    : b >= 1024 ** 3
      ? `${(b / 1024 ** 3).toFixed(1)} GB`
      : `${Math.round(b / 1024 ** 2)} MB`;

/**
 * Deleting a folder (12-23: the owner couldn't find it under the "..." menu). The card's trash
 * button, the folder's Delete button and the menu item all propose this one plan; its approval
 * pop-up says what happens (the folder goes, the people it was shared with lose it, no photo is
 * deleted), so there is no second confirm before it.
 */
export function deleteFolderPlan(folder: Pick<VaultFolder, "albumId" | "name">) {
  return {
    kind: "app-immich-control" as const,
    params: { op: "vault-folder-delete", albumId: folder.albumId },
    title: `Delete the folder "${folder.name}"`,
  };
}

/**
 * A list that lets a removed item stay a moment, marked leaving, so its card can fade out where it
 * was instead of snapping away (the CSS does the motion; reduced motion makes it instant).
 */
export function useLeaving<T extends { id: string }>(items: T[], ms = 240) {
  const [seen, setSeen] = useState(items);
  const [ghosts, setGhosts] = useState<{ item: T; index: number }[]>([]);
  if (items !== seen) {
    const ids = new Set(items.map((i) => i.id));
    const gone = seen.map((item, index) => ({ item, index })).filter((g) => !ids.has(g.item.id));
    setSeen(items);
    setGhosts([...ghosts.filter((g) => !ids.has(g.item.id)), ...gone]);
  }
  useEffect(() => {
    if (!ghosts.length) return;
    const t = setTimeout(() => setGhosts([]), ms);
    return () => clearTimeout(t);
  }, [ghosts, ms]);
  const ids = new Set(items.map((i) => i.id));
  const out = items.map((item) => ({ item, leaving: false }));
  for (const g of ghosts)
    if (!ids.has(g.item.id))
      out.splice(Math.min(g.index, out.length), 0, { item: g.item, leaving: true });
  return out;
}

/** Ember's draft_vault_invite: "invite:<folderId>:p:<personId>" or "invite:<folderId>:n:<name>". */
export function inviteDraft(
  tab: string | undefined,
): { folderId: string; personId?: string; name?: string } | undefined {
  const m = /^invite:([0-9a-f-]{36}):(p|n):(.*)$/.exec(tab ?? "");
  if (!m) return undefined;
  const value = (() => {
    try {
      return decodeURIComponent(m[3]!);
    } catch {
      return "";
    }
  })();
  return {
    folderId: m[1]!,
    ...(m[2] === "p" ? { personId: value } : { name: value.slice(0, VAULT_NAME_MAX) }),
  };
}

export function SharedVaultPanel({ onClose, draft }: { onClose: () => void; draft?: string }) {
  const q = useSharedVault();
  const [drafted, setDrafted] = useState(() => inviteDraft(draft));
  // Ember's open_vault_setup: "outside" opens Set up outside access (the owner pastes the token),
  // once per request.
  const [setupOutside, setSetupOutside] = useState(draft === "outside");
  // A new request from Ember while the panel is open (React's "adjust state when a prop changes").
  const [lastDraft, setLastDraft] = useState(draft);
  if (draft !== lastDraft) {
    setLastDraft(draft);
    if (draft === "outside") setSetupOutside(true);
  }
  const setupStarted = useCallback(() => setSetupOutside(false), []);
  const cave = useCaveMaybe();
  const withEmber = cave && (
    <Button
      onClick={() => cave.ask("Set up Shared Vault for me.")}
      className="gap-1.5"
      data-testid="vault-setup-ember"
    >
      <MessageCircle strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Set it up with Ember
    </Button>
  );
  const [tab, setTab] = useState<Tab>("folders");
  const [open, setOpen] = useState<string>();
  const v = q.data;
  const tabs: TabDef<Tab>[] = [
    { id: "folders", label: "Folders" },
    { id: "people", label: "Manage People" },
    { id: "space", label: "Free up space" },
  ];
  const folder = v?.folders.find((f) => f.id === open);
  return (
    <WorkspaceFrame
      label="Shared Vault"
      testId="shared-vault-panel"
      icon={<ToolImage id="shared-vault" />}
      title="Shared Vault"
      subtitle="Photos and videos with friends and family, kept in your own Immich."
      tabs={tabs}
      tab={tab}
      onTab={(t) => {
        setTab(t);
        setOpen(undefined);
      }}
      onClose={onClose}
      capture={{ panel: "Shared Vault", tab }}
    >
      {q.isLoading || !v ? (
        <div className="space-y-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-48" />
        </div>
      ) : !v.immich ? (
        <EmptyState title="Shared Vault keeps photos in Immich" action={withEmber}>
          Add Immich to Hearth, with its administrator key, and Shared Vault opens here. Ask Ember
          to set it up if you don't have it yet.
        </EmptyState>
      ) : tab === "people" ? (
        <People view={v} />
      ) : tab === "space" ? (
        <FreeUpSpace view={v} />
      ) : folder ? (
        <FolderView view={v} folder={folder} onBack={() => setOpen(undefined)} />
      ) : (
        <Folders
          view={v}
          setupOutside={setupOutside}
          onSetupStarted={setupStarted}
          withEmber={withEmber}
          onOpen={setOpen}
          onPeople={() => setTab("people")}
          onSpace={() => setTab("space")}
        />
      )}
      {v?.immich && drafted && (
        <InviteDialog
          view={v}
          folderId={drafted.folderId}
          {...(drafted.personId && v.people.some((p) => p.id === drafted.personId)
            ? { personId: drafted.personId }
            : {})}
          {...(drafted.name ? { initialName: drafted.name } : {})}
          fromEmber
          onClose={() => setDrafted(undefined)}
        />
      )}
    </WorkspaceFrame>
  );
}

/* ---------- Main view ---------- */

function Folders({
  view,
  setupOutside,
  onSetupStarted,
  withEmber,
  onOpen,
  onPeople,
  onSpace,
}: {
  view: SharedVaultView;
  setupOutside: boolean;
  onSetupStarted: () => void;
  withEmber: ReactNode;
  onOpen: (id: string) => void;
  onPeople: () => void;
  onSpace: () => void;
}) {
  const [inviting, setInviting] = useState<string | true>();
  const [making, setMaking] = useState(false);
  const active = useMemo(() => view.folders.filter((f) => f.status === "active"), [view.folders]);
  const done = useMemo(() => view.folders.filter((f) => f.status === "done"), [view.folders]);
  const activeCards = useLeaving(active);
  const doneCards = useLeaving(done);
  const c = useApproveHere(view.immich!.serviceId, "From Shared Vault in Hearth.");
  const remove = (f: VaultFolder) => {
    const d = deleteFolderPlan(f);
    void c.propose(d.kind, d.params, d.title);
  };
  return (
    <div className="@container space-y-5">
      {view.problem && (
        <p className="rounded-xl border border-warn/40 p-3 text-[0.84rem] text-warn" role="alert">
          Immich did not answer just now: {view.problem}
        </p>
      )}
      {view.disk && view.disk.usedPercent >= VAULT_DISK_WARN_PERCENT && (
        <div
          className="flex flex-wrap items-center gap-3 rounded-xl border border-warn/40 p-3"
          role="alert"
          data-testid="vault-disk-warning"
        >
          <HardDrive strokeWidth={1.5} className="h-5 w-5 shrink-0 text-warn" aria-hidden />
          <p className="min-w-0 flex-1 text-[0.86rem] text-ink">
            The drive the photos are kept on is {view.disk.usedPercent}% full
            {view.disk.available ? ` (${view.disk.available} left)` : ""}. When it fills, nobody can
            add photos.
          </p>
          <Button tone="primary" onClick={onSpace} data-testid="vault-disk-fix">
            Free up space
          </Button>
        </div>
      )}
      {view.immichOld && view.inviteBase && <OldImmich view={view} old={view.immichOld} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          tone="primary"
          className="min-h-12 gap-2 px-5 text-[1rem]"
          onClick={() => setInviting(true)}
          disabled={!active.length}
          data-testid="vault-send-invite"
        >
          <Send strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Send Invite
        </Button>
        <Button
          className="min-h-12 gap-2 px-5 text-[1rem]"
          onClick={() => setMaking(true)}
          data-testid="vault-new-folder"
        >
          <FolderPlus strokeWidth={1.5} className="h-4 w-4" aria-hidden /> New Folder
        </Button>
        <button
          type="button"
          onClick={onPeople}
          className="ml-auto inline-flex min-h-10 items-center gap-1.5 px-2 text-[0.86rem] text-muted hover:text-ink"
          data-testid="vault-manage-people"
        >
          <Users strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Manage People
        </button>
        <button
          type="button"
          onClick={onSpace}
          className="inline-flex min-h-10 items-center gap-1.5 px-2 text-[0.86rem] text-muted hover:text-ink"
          data-testid="vault-free-up-space"
        >
          <HardDrive strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Free up space
        </button>
      </div>
      <OutsideAccess startOpen={setupOutside} onStarted={onSetupStarted} />

      {!view.folders.length ? (
        <EmptyState
          title="No folders yet"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button tone="primary" onClick={() => setMaking(true)}>
                Make the first folder
              </Button>
              {withEmber}
            </div>
          }
        >
          A folder is one shared album: an everyday one for family photos, or one per event (a
          wedding, a trip) that you mark done when it is over.
        </EmptyState>
      ) : (
        <ul className="grid gap-3 @lg:grid-cols-2 @4xl:grid-cols-3" aria-label="Active folders">
          {activeCards.map(({ item: f, leaving }) => (
            <FolderCard
              key={f.id}
              view={view}
              folder={f}
              leaving={leaving}
              onOpen={() => onOpen(f.id)}
              onDelete={() => remove(f)}
            />
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <section aria-labelledby="vault-finished" className="space-y-2">
          <h3 id="vault-finished" className="eyebrow text-muted">
            Finished
          </h3>
          <ul className="grid gap-3 @lg:grid-cols-2 @4xl:grid-cols-3" aria-label="Finished folders">
            {doneCards.map(({ item: f, leaving }) => (
              <FolderCard
                key={f.id}
                view={view}
                folder={f}
                leaving={leaving}
                onOpen={() => onOpen(f.id)}
                onDelete={() => remove(f)}
              />
            ))}
          </ul>
        </section>
      )}
      {inviting && (
        <InviteDialog
          view={view}
          folderId={typeof inviting === "string" ? inviting : undefined}
          onClose={() => setInviting(undefined)}
        />
      )}
      {making && <NewFolderDialog view={view} onClose={() => setMaking(false)} />}
      <ApproveDialog c={c} />
    </div>
  );
}

function Faces({ members }: { members: VaultFolder["members"] }) {
  const shown = members.slice(0, 5);
  return (
    <span className="flex -space-x-2" aria-label={members.map((m) => m.name).join(", ")}>
      {shown.map((m) => (
        <Monogram
          key={m.userId}
          name={m.name}
          className="h-7 w-7 border-2 border-panel text-[0.66rem]"
        />
      ))}
      {members.length > shown.length && (
        <span className="grid h-7 w-7 place-items-center rounded-full border-2 border-panel bg-raised text-[0.66rem] text-muted">
          +{members.length - shown.length}
        </span>
      )}
    </span>
  );
}

export function FolderCard({
  view,
  folder: f,
  leaving = false,
  onOpen,
  onDelete,
}: {
  view: SharedVaultView;
  folder: VaultFolder;
  /** Just deleted: it fades out where it was (useLeaving keeps it a moment). */
  leaving?: boolean;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const tint = TINT[f.color];
  return (
    <li
      className={cx("vault-card group/card relative", leaving && "vault-card-leaving")}
      aria-hidden={leaving || undefined}
      data-testid={leaving ? "vault-folder-leaving" : undefined}
    >
      <button
        type="button"
        onClick={onOpen}
        className={cx(
          "group block w-full overflow-hidden rounded-2xl border-2 bg-panel text-left transition-colors hover:border-gold/60",
          tint.ring,
          f.status === "done" && "opacity-80",
        )}
        data-testid="vault-folder"
        data-name={f.name}
      >
        <div className="relative aspect-[16/9] bg-raised">
          {f.coverId ? (
            <img
              src={vaultThumb(view.immich!.serviceId, f.coverId, "preview")}
              alt=""
              loading="lazy"
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="grid h-full place-items-center text-muted">
              <ImageIcon strokeWidth={1.2} className="h-8 w-8" aria-hidden />
            </span>
          )}
          <span className="absolute top-2 left-2 flex gap-1.5">
            {f.isDefault && <Tag>Everyday</Tag>}
            {f.status === "done" && <Tag>Done</Tag>}
            {f.madeBy && <Tag>Made by {f.madeBy}</Tag>}
          </span>
        </div>
        <div className="space-y-2 p-3">
          <div className="flex items-center gap-2">
            <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", tint.dot)} aria-hidden />
            <p className="min-w-0 flex-1 truncate text-[1rem] text-ink">{f.name}</p>
            <Faces members={f.members} />
          </div>
          <p className="text-[0.8rem] text-muted">
            {count(f.photos, "photo")} · {count(f.videos, "video")}
          </p>
          <p className="text-[0.8rem] text-ink/90" data-testid="vault-activity">
            {f.latest
              ? `${vaultActivityWords(f.latest)}, ${ago(f.latest.at).toLowerCase()}`
              : "Nothing shared yet"}
          </p>
        </div>
      </button>
      {/* A sibling of the card's button, never inside it, so a tap here can't open the folder. */}
      <button
        type="button"
        aria-label={`Delete ${f.name}`}
        title="Delete folder"
        tabIndex={leaving ? -1 : undefined}
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          e.preventDefault();
          onDelete();
        }}
        className="vault-card-delete absolute top-2 right-2 grid h-10 w-10 place-items-center rounded-full border border-line-strong bg-panel/85 text-muted backdrop-blur-sm hover:border-bad/60 hover:bg-bad/15 hover:text-bad focus-visible:text-bad"
        data-testid="vault-folder-delete"
      >
        <Trash2 strokeWidth={1.5} className="h-4 w-4" aria-hidden />
      </button>
    </li>
  );
}

/* ---------- Inside a folder ---------- */

function FolderView({
  view,
  folder,
  onBack,
}: {
  view: SharedVaultView;
  folder: VaultFolder;
  onBack: () => void;
}) {
  const [who, setWho] = useState("");
  const [kind, setKind] = useState<"all" | "videos" | "events">("all");
  const [viewing, setViewing] = useState<number>();
  const [menu, setMenu] = useState(false);
  const [members, setMembers] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [copying, setCopying] = useState(false);
  const [tv, setTv] = useState(false);
  const studio = useSendToStudio(folder);
  const items = useVaultItems(folder.id, {
    ...(who ? { userId: who } : {}),
    videos: kind === "videos",
  });
  const list = useMemo(() => items.data?.pages.flatMap((p) => p.items) ?? [], [items.data]);
  const act = useVaultActions();
  const c = useApproveHere(view.immich!.serviceId, "From Shared Vault in Hearth.");
  const serviceId = view.immich!.serviceId;
  const removeFolder = () => {
    const d = deleteFolderPlan(folder);
    void c.propose(d.kind, d.params, d.title);
  };

  // Grouped by the day it was taken.
  const days = useMemo(() => {
    const out: { day: string; items: { item: VaultItem; index: number }[] }[] = [];
    list.forEach((item, index) => {
      const day = item.takenAt
        ? new Date(item.takenAt).toLocaleDateString(undefined, {
            weekday: "short",
            day: "numeric",
            month: "long",
            year: "numeric",
          })
        : "No date";
      const last = out.at(-1);
      if (last?.day === day) last.items.push({ item, index });
      else out.push({ day, items: [{ item, index }] });
    });
    return out;
  }, [list]);

  return (
    <div className="@container space-y-4" data-testid="vault-folder-view">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-10 items-center gap-1 pr-2 text-[0.86rem] text-muted hover:text-ink"
        >
          <ArrowLeft strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Folders
        </button>
        <h3 className="min-w-0 flex-1 truncate text-[1.1rem] text-ink">
          <span
            className={cx("mr-2 inline-block h-2.5 w-2.5 rounded-full", TINT[folder.color].dot)}
            aria-hidden
          />
          {folder.name}
        </h3>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          tone="primary"
          className="gap-1.5"
          disabled={folder.status === "done"}
          title={folder.status === "done" ? "Reopen it to invite someone" : undefined}
          onClick={() => setInviting(true)}
          data-testid="vault-folder-invite"
        >
          <Send strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Send Invite
        </Button>
        <Button className="gap-1.5" onClick={() => setMembers(true)} data-testid="vault-members">
          <Users strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Members
        </Button>
        <div className="relative">
          <Button
            aria-label="More for this folder"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
            data-testid="vault-folder-menu"
          >
            <MoreHorizontal strokeWidth={1.5} className="h-4 w-4" aria-hidden />
          </Button>
          {menu && (
            <div
              role="menu"
              className="absolute right-0 z-20 mt-1 w-56 rounded-xl border border-line-strong bg-panel p-1 shadow-xl"
            >
              {[
                { label: "Rename", run: () => setRenaming(true) },
                folder.copy
                  ? {
                      label: "Stop keeping the copy",
                      run: () => act.stopCopy.mutate(folder.id),
                    }
                  : { label: "Copy for Studio and TV", run: () => setCopying(true) },
                {
                  label: folder.status === "done" ? "Reopen" : "Mark done",
                  run: () =>
                    act.setDone.mutate({ folderId: folder.id, done: folder.status !== "done" }),
                },
                { label: "Delete folder", run: removeFolder },
              ].map((m) => (
                <button
                  key={m.label}
                  type="button"
                  role="menuitem"
                  className="block w-full rounded-lg px-3 py-2 text-left text-[0.86rem] text-ink hover:bg-raised"
                  onClick={() => {
                    setMenu(false);
                    m.run();
                  }}
                >
                  {m.label}
                </button>
              ))}
              <div className="flex flex-wrap gap-1.5 px-3 py-2" role="group" aria-label="Colour">
                {VAULT_COLORS.map((col) => (
                  <button
                    key={col}
                    type="button"
                    aria-label={TINT[col].label}
                    aria-pressed={folder.color === col}
                    onClick={() => act.setColor.mutate({ folderId: folder.id, color: col })}
                    className={cx(
                      "h-6 w-6 rounded-full border-2",
                      TINT[col].dot,
                      folder.color === col ? "border-ink" : "border-transparent",
                    )}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={removeFolder}
          disabled={c.pending}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-bad/50 px-4 text-[0.85rem] font-medium tracking-wide text-bad transition-colors duration-200 hover:border-bad hover:bg-bad/10 disabled:cursor-not-allowed disabled:opacity-40"
          data-testid="vault-folder-delete-open"
        >
          <Trash2 strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Delete
        </button>
      </div>

      {folder.copy && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel p-3"
          data-testid="vault-copy"
        >
          <HardDrive strokeWidth={1.5} className="h-5 w-5 shrink-0 text-muted" aria-hidden />
          <p className="min-w-0 flex-1 text-[0.84rem] text-muted">
            Copied to <span className="text-ink">{folder.copy.hostPath || folder.copy.path}</span>:{" "}
            {count(folder.copy.files, "file")}, {bytes(folder.copy.bytes) || "0 MB"}, kept in step.
            {folder.copy.problem && <span className="block text-warn">{folder.copy.problem}</span>}
          </p>
          <Button
            onClick={() => studio.send()}
            disabled={studio.busy}
            data-testid="vault-to-studio"
          >
            <Share2 strokeWidth={1.5} className="mr-1.5 h-4 w-4" aria-hidden /> Send to Studio
          </Button>
          <Button onClick={() => setTv(true)} data-testid="vault-show-on-tv">
            Show on TV
          </Button>
        </div>
      )}
      {studio.error && <p className="text-[0.84rem] text-amber">{studio.error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-[0.84rem] text-muted">
          Shared by
          <select
            value={who}
            onChange={(e) => setWho(e.target.value)}
            className="min-h-10 rounded-lg border border-line bg-panel px-2 text-ink"
            data-testid="vault-filter-person"
          >
            <option value="">Everyone</option>
            {folder.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.owner ? `${m.name} (you)` : m.name}
              </option>
            ))}
          </select>
        </label>
        <Segmented
          label="Show"
          value={kind}
          options={[
            { value: "all", label: "Everything" },
            { value: "videos", label: "Videos only" },
            ...(folder.isDefault ? [{ value: "events" as const, label: "Events" }] : []),
          ]}
          onChange={setKind}
        />
      </div>

      {kind === "events" ? (
        <EventsView serviceId={serviceId} folder={folder} />
      ) : items.isLoading ? (
        <Skeleton className="h-64" />
      ) : !list.length ? (
        <EmptyState title="Nothing here yet">
          {who || kind === "videos"
            ? "Nothing matches. Try Everyone, or Everything."
            : "When people add photos or videos to this folder, they show up here."}
        </EmptyState>
      ) : (
        <div className="space-y-4">
          {days.map((d) => (
            <section key={d.day} aria-label={d.day}>
              <h4 className="mb-1.5 text-[0.8rem] text-muted">{d.day}</h4>
              <ul className="grid grid-cols-3 gap-1 @md:grid-cols-4 @2xl:grid-cols-6 @5xl:grid-cols-8">
                {d.items.map(({ item, index }) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => setViewing(index)}
                      className="relative block aspect-square w-full overflow-hidden rounded-md bg-raised"
                      aria-label={`${item.type === "video" ? "Video" : "Photo"} from ${item.by ?? "someone"}`}
                      data-testid="vault-item"
                    >
                      <img
                        src={vaultThumb(serviceId, item.id)}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                      {item.type === "video" && (
                        <span className="absolute right-1 bottom-1 rounded-full bg-black/60 p-1 text-white">
                          <Play strokeWidth={2} className="h-3 w-3" aria-hidden />
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {items.hasNextPage && (
            <Button onClick={() => void items.fetchNextPage()} disabled={items.isFetchingNextPage}>
              {items.isFetchingNextPage ? "Loading..." : "Show more"}
            </Button>
          )}
        </div>
      )}

      {viewing !== undefined && list[viewing] && (
        <Viewer
          serviceId={serviceId}
          folder={folder}
          items={list}
          index={viewing}
          onIndex={setViewing}
          onCover={(id) =>
            void c.propose(
              "app-immich-control",
              { op: "vault-folder-cover", albumId: folder.albumId, assetId: id },
              `Use a new cover photo for "${folder.name}"`,
            )
          }
          onClose={() => setViewing(undefined)}
        />
      )}
      {members && <MembersDialog view={view} folder={folder} onClose={() => setMembers(false)} />}
      {copying && <CopyDialog folder={folder} onClose={() => setCopying(false)} />}
      {tv && (
        <TvDialog
          folder={folder}
          onAdd={(server, path) =>
            void c.propose(
              "app-jellyfin-control",
              {
                op: "add-library",
                name: `Shared Vault · ${folder.name}`,
                type: "homevideos",
                path,
              },
              `Show "${folder.name}" on the TV through ${server.name}`,
              server.serviceId,
            )
          }
          onClose={() => setTv(false)}
        />
      )}
      {inviting && (
        <InviteDialog view={view} folderId={folder.id} onClose={() => setInviting(false)} />
      )}
      {renaming && (
        <NameDialog
          title={`Rename "${folder.name}"`}
          initial={folder.name}
          action="Rename"
          onClose={() => setRenaming(false)}
          onSave={(name) => {
            setRenaming(false);
            void c.propose(
              "app-immich-control",
              { op: "vault-folder-rename", albumId: folder.albumId, name },
              `Rename "${folder.name}" to "${name}"`,
            );
          }}
        />
      )}
      <ApproveDialog c={c} />
    </div>
  );
}

/* ---------- Viewer ---------- */

function Viewer({
  serviceId,
  folder,
  items,
  index,
  onIndex,
  onCover,
  onClose,
}: {
  serviceId: string;
  folder: VaultFolder;
  items: VaultItem[];
  index: number;
  onIndex: (i: number) => void;
  onCover: (assetId: string) => void;
  onClose: () => void;
}) {
  const item = items[index]!;
  const act = useVaultActions();
  const studio = useSendToStudio(folder);
  const [naming, setNaming] = useState(false);
  const prev = () => index > 0 && onIndex(index - 1);
  const next = () => index < items.length - 1 && onIndex(index + 1);
  const [touch, setTouch] = useState<number>();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const when = item.addedAt ? ago(item.addedAt).toLowerCase() : "";
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      className="fixed inset-0 z-[78] flex flex-col bg-black"
      data-testid="vault-viewer"
      onTouchStart={(e) => setTouch(e.touches[0]?.clientX)}
      onTouchEnd={(e) => {
        const end = e.changedTouches[0]?.clientX;
        if (touch === undefined || end === undefined) return;
        if (end - touch > 60) prev();
        if (touch - end > 60) next();
        setTouch(undefined);
      }}
    >
      <div className="flex flex-wrap items-center gap-2 p-3 text-white">
        <Monogram name={item.by ?? "?"} className="h-8 w-8 text-[0.7rem]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[0.95rem]" data-testid="vault-viewer-title" title={item.name}>
            {item.title}
          </p>
          <p className="text-[0.8rem] text-white/70" data-testid="vault-viewer-who">
            Shared by {item.by ?? "someone"}
            {when ? `, ${when}` : ""}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="rounded-md p-2 hover:bg-white/10"
        >
          <X strokeWidth={1.5} className="h-5 w-5" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {item.type === "video" ? (
          <video
            key={item.id}
            src={vaultVideo(folder.id, item.id)}
            controls
            autoPlay
            playsInline
            className="h-full w-full object-contain"
          />
        ) : (
          <img
            key={item.id}
            src={vaultThumb(serviceId, item.id, "preview")}
            alt={item.name}
            className="h-full w-full object-contain"
          />
        )}
        {index > 0 && (
          <button
            type="button"
            aria-label="Previous"
            onClick={prev}
            className="absolute left-2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}
        {index < items.length - 1 && (
          <button
            type="button"
            aria-label="Next"
            onClick={next}
            className="absolute right-2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-1 p-2 text-white">
        <Button
          tone="quiet"
          className="gap-1.5 text-white"
          title={
            folder.copy
              ? "Open Studio on this folder: a poster, a trailer, cast bubbles"
              : "Copy this folder for Studio and TV first (the folder's menu)"
          }
          disabled={!folder.copy || studio.busy}
          onClick={() => studio.send()}
          data-testid="vault-viewer-studio"
        >
          <Share2 strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Send to Studio
        </Button>
        <a
          href={vaultOriginal(folder.id, item.id)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-[0.86rem] hover:bg-white/10"
          data-testid="vault-download"
        >
          <Download strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Download original
        </a>
        <Button
          tone="quiet"
          className="gap-1.5 text-white"
          onClick={() => setNaming(true)}
          data-testid="vault-rename-item"
        >
          <Pencil strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Rename
        </Button>
        {item.type === "photo" && (
          <Button
            tone="quiet"
            className="gap-1.5 text-white"
            onClick={() => onCover(item.id)}
            disabled={folder.coverId === item.id}
            data-testid="vault-set-cover"
          >
            <Check strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Set as folder cover
          </Button>
        )}
      </div>
      {naming && (
        <NameDialog
          title="Rename"
          initial={item.title.replace(/\.[A-Za-z0-9]{1,5}$/, "")}
          action="Save"
          max={VAULT_ITEM_NAME_MAX}
          above
          onSave={(name) =>
            act.nameItem.mutate(
              { folderId: folder.id, assetId: item.id, name },
              { onSuccess: () => setNaming(false) },
            )
          }
          onClose={() => setNaming(false)}
        />
      )}
    </div>,
    document.body,
  );
}

/** The everyday folder by event (Hearth only: nothing is made or moved in Immich). */
function EventsView({ serviceId, folder }: { serviceId: string; folder: VaultFolder }) {
  const q = useVaultEvents(folder.id, true);
  const act = useVaultActions();
  const [open, setOpen] = useState<string>();
  const [naming, setNaming] = useState<VaultEventView>();
  if (q.isLoading) return <Skeleton className="h-64" />;
  const events = q.data?.events ?? [];
  if (!events.length)
    return (
      <EmptyState title="No events yet">Photos added here are grouped by day and place.</EmptyState>
    );
  const years = [...new Set(events.map((e) => e.year))].sort((a, b) => b - a);
  return (
    <div className="space-y-5" data-testid="vault-events">
      <p className="text-[0.8rem] text-muted">
        Grouped here by time and place. Nothing moves in Immich; renaming changes only what Hearth
        shows.
      </p>
      {years.map((y) => (
        <section key={y} aria-label={String(y)} className="space-y-2">
          <h4 className="text-[0.86rem] text-muted">{y}</h4>
          <ul className="space-y-2">
            {events
              .filter((e) => e.year === y)
              .map((e) => (
                <li
                  key={e.id}
                  className="rounded-xl border border-line bg-panel"
                  data-testid="vault-event"
                >
                  <div className="flex items-center gap-3 p-2">
                    <button
                      type="button"
                      onClick={() => setOpen(open === e.id ? undefined : e.id)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      aria-expanded={open === e.id}
                    >
                      <img
                        src={vaultThumb(serviceId, e.coverId)}
                        alt=""
                        loading="lazy"
                        className="h-14 w-14 shrink-0 rounded-md object-cover"
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-[0.95rem] text-ink">{e.name}</span>
                        <span className="block text-[0.8rem] text-muted">
                          {count(e.count, e.kind === "saved" ? "image" : "photo or video").replace(
                            "photo or videos",
                            "photos and videos",
                          )}
                          {e.looksLike && ` · same time as ${e.looksLike.name}`}
                        </span>
                      </span>
                    </button>
                    <Button
                      tone="quiet"
                      onClick={() => setNaming(e)}
                      data-testid="vault-event-rename"
                    >
                      <Pencil strokeWidth={1.5} className="h-4 w-4" aria-hidden />
                      <span className="sr-only">Rename {e.name}</span>
                    </Button>
                  </div>
                  {open === e.id && (
                    <ul className="grid grid-cols-3 gap-1 p-2 pt-0 @md:grid-cols-4 @2xl:grid-cols-6">
                      {e.ids.map((id) => (
                        <li key={id}>
                          <a
                            href={vaultOriginal(folder.id, id)}
                            target="_blank"
                            rel="noreferrer"
                            className="block aspect-square overflow-hidden rounded-md bg-raised"
                          >
                            <img
                              src={vaultThumb(serviceId, id)}
                              alt=""
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
      {naming && (
        <NameDialog
          title={`Rename "${naming.name}"`}
          initial={naming.name}
          action="Save"
          onSave={(name) =>
            act.nameEvent.mutate(
              { eventId: naming.id, name },
              { onSuccess: () => setNaming(undefined) },
            )
          }
          onClose={() => setNaming(undefined)}
        />
      )}
    </div>
  );
}

/** Send to Studio: the folder's copy becomes a Studio folder, and Studio opens beside. */
function useSendToStudio(folder: VaultFolder) {
  const premieres = usePremiereActions();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const [error, setError] = useState<string>();
  return {
    busy: premieres.addFolder.isPending,
    error,
    send: () => {
      const copy = folder.copy;
      if (!copy) return;
      setError(undefined);
      premieres.addFolder.mutate(
        { rootId: copy.rootId, path: copy.path, name: `Shared Vault · ${folder.name}` },
        {
          onSuccess: () => {
            const base = pathname === "/" ? new URLSearchParams(params) : new URLSearchParams();
            const next = withPanel(pathname === "/" ? panelsFrom(params) : [], {
              kind: "tool",
              id: "premieres",
            });
            navigate(`/${deskSearch(base, next, keyOf({ kind: "tool", id: "premieres" }))}`);
          },
          onError: (e) =>
            setError(
              /isn't there/.test(e.message)
                ? "The copy isn't on the drive yet. Give it a minute, then try again."
                : e.message,
            ),
        },
      );
    },
  };
}

/** Copy for Studio and TV: which drive the folder's copy goes on. */
function CopyDialog({ folder, onClose }: { folder: VaultFolder; onClose: () => void }) {
  const roots = useFileRoots();
  const act = useVaultActions();
  const drives = (roots.data ?? []).filter((r) => r.kind !== "sample");
  const [root, setRoot] = useState<string>();
  const chosen = root ?? drives[0]?.id;
  return (
    <Dialog title="Copy for Studio and TV" onClose={onClose} testId="vault-copy-dialog">
      <div className="space-y-3">
        <p className="text-[0.86rem] text-muted">
          Hearth copies every photo and video in {folder.name} to a folder called Shared Vault on
          the drive you choose, with readable names, and keeps it in step: new ones are added, and
          ones taken out of the folder go. It takes as much space again as the folder.
        </p>
        {roots.isLoading ? (
          <Skeleton className="h-16" />
        ) : !drives.length ? (
          <p className="text-[0.86rem] text-amber">
            Hearth has no drives it can write to. Add one in Storage & Files.
          </p>
        ) : (
          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-[0.84rem] text-muted">On the drive</legend>
            {drives.map((d) => (
              <label key={d.id} className="flex items-center gap-2 text-[0.9rem] text-ink">
                <input
                  type="radio"
                  name="vault-copy-root"
                  checked={chosen === d.id}
                  onChange={() => setRoot(d.id)}
                />
                {d.label}
                <span className="text-[0.8rem] text-muted">{d.path}</span>
              </label>
            ))}
          </fieldset>
        )}
        {act.startCopy.error && (
          <p className="text-[0.84rem] text-amber">{act.startCopy.error.message}</p>
        )}
        <div className="flex justify-end gap-2">
          <Button tone="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            tone="primary"
            disabled={!chosen || act.startCopy.isPending}
            onClick={() =>
              chosen &&
              act.startCopy.mutate({ folderId: folder.id, rootId: chosen }, { onSuccess: onClose })
            }
            data-testid="vault-copy-start"
          >
            Copy it
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Show on TV: a library in Jellyfin or Emby (a plan you approve), or Plex's own steps. */
function TvDialog({
  folder,
  onAdd,
  onClose,
}: {
  folder: VaultFolder;
  onAdd: (server: { serviceId: string; name: string }, path: string) => void;
  onClose: () => void;
}) {
  const q = useVaultTv(folder.id, true);
  const servers = q.data?.servers ?? [];
  return (
    <Dialog title={`Show ${folder.name} on TV`} onClose={onClose} testId="vault-tv-dialog">
      <div className="space-y-3">
        {q.isLoading ? (
          <Skeleton className="h-16" />
        ) : !servers.length ? (
          <p className="text-[0.86rem] text-muted">
            Hearth has no Jellyfin, Emby or Plex yet. Add one, and the copy becomes a library on the
            TV.
          </p>
        ) : (
          <ul className="space-y-2">
            {servers.map((s) => (
              <li key={s.serviceId} className="rounded-xl border border-line p-3">
                <p className="text-[0.92rem] text-ink">{s.name}</p>
                {s.app !== "plex" && s.path ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 text-[0.8rem] text-muted">
                      A Home videos and photos library called "Shared Vault · {folder.name}",
                      reading {s.path}.
                    </p>
                    <Button
                      tone="primary"
                      onClick={() => {
                        onAdd(s, s.path!);
                        onClose();
                      }}
                      data-testid="vault-tv-add"
                    >
                      Add the library
                    </Button>
                  </div>
                ) : s.app === "plex" ? (
                  <p className="mt-1 text-[0.8rem] text-muted">
                    In Plex: Add Library, choose Other Videos or Photos, and add the folder{" "}
                    <span className="text-ink">{q.data?.hostPath}</span> as Plex sees it. Hearth
                    can't add Plex libraries itself.
                  </p>
                ) : (
                  <p className="mt-1 text-[0.8rem] text-amber">{s.reason}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <Button tone="quiet" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/* ---------- Dialogs ---------- */

function NameDialog({
  title,
  initial = "",
  action,
  onSave,
  onClose,
  max = VAULT_NAME_MAX,
  above = false,
}: {
  title: string;
  initial?: string;
  action: string;
  onSave: (name: string) => void;
  onClose: () => void;
  max?: number;
  above?: boolean;
}) {
  const [name, setName] = useState(initial);
  const clean = name.trim().replace(/\s+/g, " ");
  return (
    <Dialog title={title} onClose={onClose} testId="vault-name-dialog" above={above}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (clean) onSave(clean);
        }}
        className="space-y-3"
      >
        <input
          autoFocus
          value={name}
          maxLength={max}
          onChange={(e) => setName(e.target.value)}
          className="min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-ink"
          aria-label="Name"
        />
        <div className="flex justify-end gap-2">
          <Button tone="quiet" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button tone="primary" type="submit" disabled={!clean}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function NewFolderDialog({ view, onClose }: { view: SharedVaultView; onClose: () => void }) {
  const [name, setName] = useState("");
  const [color, setColor] = useState<VaultColor>("ember");
  const [everyday, setEveryday] = useState(!view.folders.some((f) => f.isDefault));
  const people = view.people.filter((p) => p.status === "active" && p.userId);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const c = useApproveHere(view.immich!.serviceId, "From Shared Vault in Hearth: a new folder.");
  const clean = name.trim().replace(/\s+/g, " ");
  const duplicate = view.folders.some((f) => f.name.toLowerCase() === clean.toLowerCase());
  // Made: close, so the new folder shows in the list (refreshed when the plan finished) and Make it
  // can't be pressed again for a second copy.
  useEffect(() => {
    if (c.done && !c.open) onClose();
  }, [c.done, c.open, onClose]);
  return (
    <Dialog title="New Folder" onClose={onClose} testId="vault-new-folder-dialog">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!clean || duplicate || c.sent || c.busy) return;
          void c.propose(
            "app-immich-control",
            {
              op: "vault-folder-create",
              name: clean,
              color: everyday ? "plain" : color,
              body: [...chosen].join(","),
              ...(everyday ? { isDefault: true } : {}),
            },
            `Make the Shared Vault folder "${clean}"`,
          );
        }}
      >
        <label className="block space-y-1 text-[0.84rem] text-muted">
          Name
          <input
            autoFocus
            value={name}
            maxLength={VAULT_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder="Beach weekend"
            className="min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-ink"
            data-testid="vault-folder-name"
          />
        </label>
        <label className="flex items-center gap-2 text-[0.86rem] text-ink">
          <input
            type="checkbox"
            checked={everyday}
            onChange={(e) => setEveryday(e.target.checked)}
          />
          The everyday folder (photos go here when no event is on)
        </label>
        {!everyday && (
          <div role="group" aria-label="Colour" className="flex flex-wrap gap-2">
            {VAULT_COLORS.filter((x) => x !== "plain").map((col) => (
              <button
                key={col}
                type="button"
                aria-label={TINT[col].label}
                aria-pressed={color === col}
                onClick={() => setColor(col)}
                className={cx(
                  "h-8 w-8 rounded-full border-2",
                  TINT[col].dot,
                  color === col ? "border-ink" : "border-transparent",
                )}
              />
            ))}
          </div>
        )}
        {people.length > 0 && (
          <fieldset className="space-y-1.5">
            <legend className="text-[0.84rem] text-muted">Share it with</legend>
            {people.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-[0.88rem] text-ink">
                <input
                  type="checkbox"
                  checked={chosen.has(p.userId!)}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(p.userId!);
                    else next.delete(p.userId!);
                    setChosen(next);
                  }}
                />
                {p.name}
              </label>
            ))}
          </fieldset>
        )}
        {duplicate ? (
          <p className="text-[0.84rem] text-amber" data-testid="vault-folder-duplicate">
            There is already a folder called {clean}. Choose another name.
          </p>
        ) : (
          <p className="text-[0.8rem] text-muted">
            You approve it in the next step. New people join with an invite.
          </p>
        )}
        {c.error && <p className="text-[0.84rem] text-amber">{c.error}</p>}
        <div className="flex justify-end gap-2">
          <Button tone="quiet" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            tone="primary"
            type="submit"
            disabled={!clean || duplicate || c.busy || c.sent}
            data-testid="vault-folder-make"
          >
            Make it
          </Button>
        </div>
      </form>
      <ApproveDialog c={c} />
    </Dialog>
  );
}

function InviteDialog({
  view,
  folderId,
  personId,
  initialName = "",
  fromEmber = false,
  onClose,
}: {
  view: SharedVaultView;
  folderId?: string;
  personId?: string;
  initialName?: string;
  /** Ember filled it in; the owner still makes the link. */
  fromEmber?: boolean;
  onClose: () => void;
}) {
  const active = view.folders.filter((f) => f.status === "active");
  const [picked, setFolder] = useState(folderId ?? "");
  // From the folders as they are now: Ember can get an invite ready for a folder made a moment
  // ago, before the panel has read it (12-21), and the list can change while this is open.
  const folder = active.some((f) => f.id === picked)
    ? picked
    : folderId && active.some((f) => f.id === folderId)
      ? folderId
      : (active[0]?.id ?? "");
  const [name, setName] = useState(initialName);
  const [made, setMade] = useState<VaultInviteMade>();
  const [copied, setCopied] = useState(false);
  const act = useVaultActions();
  const person = view.people.find((p) => p.id === personId);
  const clean = name.trim().replace(/\s+/g, " ");
  const canShare = typeof navigator !== "undefined" && "share" in navigator;
  return (
    <Dialog
      title={
        made
          ? `Invite for ${made.person.name}`
          : person
            ? `Invite ${person.name} again`
            : "Send Invite"
      }
      onClose={onClose}
      testId="vault-invite-dialog"
    >
      {!made ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!folder || (!person && !clean)) return;
            act.invite.mutate(
              { folderId: folder, ...(person ? { personId: person.id } : { name: clean }) },
              { onSuccess: setMade },
            );
          }}
        >
          {!person && (
            <label className="block space-y-1 text-[0.84rem] text-muted">
              Their name
              <input
                autoFocus
                value={name}
                maxLength={VAULT_NAME_MAX}
                onChange={(e) => setName(e.target.value)}
                placeholder="Mindy"
                className="min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-ink"
                data-testid="vault-invite-name"
              />
            </label>
          )}
          <label className="block space-y-1 text-[0.84rem] text-muted">
            To the folder
            <select
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              className="min-h-11 w-full rounded-lg border border-line bg-raised px-2 text-ink"
            >
              {active.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          {fromEmber && (
            <p className="text-[0.84rem] text-gold" data-testid="vault-invite-from-ember">
              Ember got this ready. Check it, then make the invite: only you see the link.
            </p>
          )}
          <p className="text-[0.8rem] text-muted">
            The link is for this one person, works once, and stops working after 7 days.
          </p>
          {!view.inviteBase && (
            <p className="text-[0.84rem] text-amber" data-testid="vault-invite-needs-outside">
              Set up outside access first (on the Folders tab), so the invite has a link they can
              open from their own phone.
            </p>
          )}
          {act.invite.error && (
            <p className="text-[0.84rem] text-amber">{act.invite.error.message}</p>
          )}
          <div className="flex justify-end gap-2">
            <Button tone="quiet" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button
              tone="primary"
              type="submit"
              disabled={(!person && !clean) || !folder || !view.inviteBase || act.invite.isPending}
              data-testid="vault-invite-make"
            >
              <UserPlus strokeWidth={1.5} className="mr-1.5 h-4 w-4" aria-hidden /> Make the invite
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-3" data-testid="vault-invite-ready">
          <p
            className="rounded-xl border border-line bg-raised p-3 text-[0.9rem] text-ink"
            data-testid="vault-invite-message"
          >
            {made.message}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              tone="primary"
              className="gap-1.5"
              onClick={() => {
                void navigator.clipboard?.writeText(made.message).then(() => setCopied(true));
              }}
              data-testid="vault-invite-copy"
            >
              <Copy strokeWidth={1.5} className="h-4 w-4" aria-hidden />{" "}
              {copied ? "Copied" : "Copy"}
            </Button>
            {canShare && (
              <Button
                className="gap-1.5"
                onClick={() => void navigator.share({ text: made.message }).catch(() => undefined)}
              >
                <Share2 strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Share
              </Button>
            )}
          </div>
          <div className="flex flex-col items-center gap-1 pt-2">
            <QrCode text={made.link} size={200} label={`Invite link for ${made.person.name}`} />
            <p className="text-[0.78rem] text-muted">
              Or they scan this with their phone's camera.
            </p>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function MembersDialog({
  view,
  folder,
  onClose,
}: {
  view: SharedVaultView;
  folder: VaultFolder;
  onClose: () => void;
}) {
  const c = useApproveHere(
    view.immich!.serviceId,
    "From Shared Vault in Hearth: who is in a folder.",
  );
  const inIt = new Set(folder.members.map((m) => m.userId));
  const others = view.people.filter(
    (p) => p.status === "active" && p.userId && !inIt.has(p.userId),
  );
  const pending = view.invites.filter((i) => i.folderId === folder.id && i.status === "pending");
  return (
    <Dialog title={`Members of "${folder.name}"`} onClose={onClose} testId="vault-members-dialog">
      <ul className="space-y-1.5">
        {folder.members.map((m) => (
          <li key={m.userId} className="flex items-center gap-2 text-[0.9rem] text-ink">
            <Monogram name={m.name} className="h-8 w-8 text-[0.7rem]" />
            <span className="flex-1">
              {m.name}
              {m.owner && <span className="text-muted"> (you)</span>}
            </span>
            {!m.owner && (
              <Button
                tone="quiet"
                onClick={() =>
                  void c.propose(
                    "app-immich-control",
                    { op: "vault-member-remove", albumId: folder.albumId, userId: m.userId },
                    `Take ${m.name} out of "${folder.name}"`,
                  )
                }
              >
                Remove from folder
              </Button>
            )}
          </li>
        ))}
        {pending.map((i) => (
          <li key={i.id} className="flex items-center gap-2 text-[0.9rem] text-muted">
            <Monogram
              name={view.people.find((p) => p.id === i.personId)?.name ?? "?"}
              className="h-8 w-8 text-[0.7rem] opacity-60"
            />
            <span className="flex-1">
              {view.people.find((p) => p.id === i.personId)?.name ?? "Someone"}: invited, not joined
              yet
            </span>
          </li>
        ))}
      </ul>
      {others.length > 0 && (
        <div className="mt-4 space-y-1.5">
          <p className="text-[0.84rem] text-muted">Add someone who already joined</p>
          {others.map((p) => (
            <Button
              key={p.id}
              className="mr-2 gap-1.5"
              onClick={() =>
                void c.propose(
                  "app-immich-control",
                  { op: "vault-member-add", albumId: folder.albumId, userId: p.userId! },
                  `Add ${p.name} to "${folder.name}"`,
                )
              }
            >
              <UserPlus strokeWidth={1.5} className="h-4 w-4" aria-hidden /> {p.name}
            </Button>
          ))}
        </div>
      )}
      <ApproveDialog c={c} />
    </Dialog>
  );
}

/* ---------- Manage People ---------- */

function People({ view }: { view: SharedVaultView }) {
  const act = useVaultActions();
  const c = useApproveHere(
    view.immich!.serviceId,
    "From Shared Vault in Hearth: someone's account.",
  );
  const [resend, setResend] = useState<VaultPerson>();
  const [quota, setQuota] = useState<VaultPerson>();
  const people = view.people.filter((p) => p.status !== "removed");
  const folderName = (id: string) => view.folders.find((f) => f.id === id)?.name;
  if (!people.length)
    return (
      <EmptyState title="Nobody invited yet">
        Send an invite from a folder, and everyone you invite shows up here.
      </EmptyState>
    );
  return (
    <div className="space-y-2">
      <ul className="space-y-2" aria-label="People">
        {people.map((p) => {
          const pending = view.invites.find((i) => i.personId === p.id && i.status === "pending");
          const expired =
            !pending && p.status === "invited"
              ? view.invites.find((i) => i.personId === p.id && i.status === "expired")
              : undefined;
          return (
            <li
              key={p.id}
              className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3"
              data-testid="vault-person"
              data-name={p.name}
            >
              <Monogram name={p.name} className="h-10 w-10 text-[0.8rem]" />
              <div className="min-w-0 flex-1">
                <p className="text-[0.95rem] text-ink">
                  {p.name}{" "}
                  {p.status === "invited" && (
                    <Tag tone="gold">{expired ? "Invite ran out" : "Invited, not joined yet"}</Tag>
                  )}
                </p>
                <p className="text-[0.8rem] text-muted">
                  {p.folderIds.map(folderName).filter(Boolean).join(", ") || "No folders"}
                  {p.usedBytes !== undefined && ` · ${bytes(p.usedBytes)} of ${p.quotaGB} GB`}
                  {p.lastActiveAt && ` · last shared ${ago(p.lastActiveAt).toLowerCase()}`}
                  {p.iphone && " · on an iPhone"}
                </p>
                {p.iphone?.problem && (
                  <p className="text-[0.8rem] text-gold" data-testid="vault-iphone-problem">
                    {p.iphone.problem}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {p.status === "invited" ? (
                  <>
                    <Button onClick={() => setResend(p)} data-testid="vault-resend">
                      Resend
                    </Button>
                    {pending && (
                      <Button
                        tone="quiet"
                        onClick={() => act.cancelInvite.mutate(pending.id)}
                        data-testid="vault-cancel-invite"
                      >
                        Cancel
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <Button tone="quiet" onClick={() => setQuota(p)}>
                      Space
                    </Button>
                    <Button
                      tone="quiet"
                      onClick={() =>
                        void c.propose(
                          "app-immich-control",
                          { op: "vault-person-remove", userId: p.userId! },
                          `Remove ${p.name} from Shared Vault`,
                        )
                      }
                      data-testid="vault-remove-person"
                    >
                      Remove person
                    </Button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {resend && (
        <InviteDialog
          view={view}
          personId={resend.id}
          folderId={view.invites.find((i) => i.personId === resend.id)?.folderId}
          onClose={() => setResend(undefined)}
        />
      )}
      {quota && (
        <NameDialog
          title={`Space for ${quota.name}, in GB`}
          initial={String(quota.quotaGB)}
          action="Change it"
          onClose={() => setQuota(undefined)}
          onSave={(v) => {
            setQuota(undefined);
            const gb = Math.trunc(Number(v));
            if (gb > 0)
              void c.propose(
                "app-immich-control",
                { op: "vault-quota", userId: quota.userId!, quotaGB: gb },
                `Give ${quota.name} ${gb} GB`,
              );
          }}
        />
      )}
      <ApproveDialog c={c} />
    </div>
  );
}

/**
 * Immich before 4.0 can't take a video over 100 MB through the tunnel (Cloudflare's limit per
 * request; 4.0 takes it in pieces). Updating is a plan the owner approves, never automatic.
 */
function OldImmich({ view, old }: { view: SharedVaultView; old: { version: string } }) {
  const c = useApproveHere(view.immich!.serviceId, "From Shared Vault in Hearth: long videos.");
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-xl border border-gold/40 bg-gold/5 p-3"
      data-testid="vault-immich-old"
    >
      <Film strokeWidth={1.5} className="h-5 w-5 shrink-0 text-gold" aria-hidden />
      <p className="min-w-0 flex-1 text-[0.86rem] text-ink">
        Long videos over 100 MB need Immich 4.0 or newer to come in from outside. Yours is{" "}
        {old.version}: update Immich to fix it. Until then they wait on the phone, and everything
        else still comes in.
      </p>
      <Button
        tone="primary"
        disabled={c.busy || c.sent}
        onClick={() =>
          void c.propose(
            "compose-update-image",
            {},
            "Update Immich so long videos can come in from outside",
          )
        }
        data-testid="vault-immich-update"
      >
        Update Immich
      </Button>
      {c.error && <p className="w-full text-[0.82rem] text-amber">{c.error}</p>}
      <ApproveDialog c={c} />
    </div>
  );
}

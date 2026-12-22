import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Globe, Power, ShieldCheck } from "lucide-react";
import { vaultNameWarning, type CloudflareDashboard } from "@dragon-control/core";
import { useDashboard } from "../../data/dashboards";
import {
  addCloudflare,
  useVaultOutside,
  vaultOutsideNames,
  vaultOutsideSteps,
} from "../../data/sharedVault";
import { ApproveDialog, useApproveHere } from "../jobs/ApproveHere";
import { Button } from "../ui";
import { Dialog } from "./Dialog";

/**
 * Outside access: invite links and phones away from home reach Shared Vault through a tunnel on
 * the owner's own free Cloudflare account. Only the invite page and Immich are reachable, never
 * Hearth itself. Setting it up and turning it off are protected plans, approved right here.
 */

/** Cloudflare's token page with the three permissions Hearth needs already chosen. */
const TOKEN_PAGE = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(
  JSON.stringify([
    { key: "argotunnel", type: "edit" },
    { key: "dns", type: "edit" },
    { key: "zone", type: "read" },
  ]),
)}&name=${encodeURIComponent("Hearth Shared Vault")}&accountId=*&zoneId=all`;

const link = "inline-flex items-center gap-1 text-gold underline-offset-2 hover:underline";

/** The value once typing has paused, so each keystroke doesn't look the name up. */
function useSettled<T>(value: T, ms = 700): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export function OutsideAccess({
  startOpen = false,
  onStarted,
}: {
  startOpen?: boolean;
  /** Ember's request was carried out: it opens the setup once, not on every refresh. */
  onStarted?: () => void;
}) {
  const q = useVaultOutside();
  const [opened, setOpen] = useState(false);
  // Ember's open_vault_setup (step outside) opens it too, until the owner closes it.
  const open = opened || startOpen;
  const close = () => {
    setOpen(false);
    onStarted?.();
  };
  const cf = q.data?.cloudflare[0];
  const c = useApproveHere(cf?.id ?? "", "From Shared Vault in Hearth: outside access.");
  if (!q.data) return null;
  const on = q.data.on;
  const turnOff = cf && (
    <Button
      tone="quiet"
      className="gap-1.5"
      disabled={c.busy}
      onClick={async () => {
        const { steps } = await vaultOutsideSteps({ serviceId: cf.id, turn: "off" });
        void c.proposeMany(steps, "Turn off Shared Vault's outside access");
      }}
      data-testid="vault-outside-off"
    >
      <Power strokeWidth={1.5} className="h-4 w-4" aria-hidden /> Turn off
    </Button>
  );
  const unfinished = q.data.unfinished;
  if (unfinished)
    return (
      <section
        className="flex flex-wrap items-center gap-3 rounded-xl border border-amber/40 bg-amber/5 p-3"
        data-testid="vault-outside-unfinished"
      >
        <Globe strokeWidth={1.5} className="h-5 w-5 shrink-0 text-amber" aria-hidden />
        <p className="min-w-0 flex-1 text-[0.84rem] text-muted">
          <span className="text-ink">Outside access is only partly set up.</span> Invite links
          don&apos;t work yet. Turn it off to remove what Hearth made on Cloudflare for{" "}
          {unfinished.joinHost} and {unfinished.photosHost}, then set it up again.
        </p>
        {turnOff}
        {c.error && <p className="w-full text-[0.82rem] text-amber">{c.error}</p>}
        <ApproveDialog c={c} />
      </section>
    );
  if (on)
    return (
      <section
        className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-raised/40 p-3"
        data-testid="vault-outside-on"
      >
        <ShieldCheck strokeWidth={1.5} className="h-5 w-5 shrink-0 text-live" aria-hidden />
        <div className="min-w-0 flex-1 text-[0.84rem]">
          <p className="text-ink">Invite links work from anywhere</p>
          <p className="text-muted">
            Invites open at <span className="text-ink">{on.joinHost}</span>, and phones away from
            home send photos to <span className="text-ink">{on.photosHost}</span>. Nothing else of
            Hearth is reachable from outside.
          </p>
        </div>
        {turnOff}
        {c.error && <p className="w-full text-[0.82rem] text-amber">{c.error}</p>}
        <ApproveDialog c={c} />
      </section>
    );
  return (
    <section
      className="flex flex-wrap items-center gap-3 rounded-xl border border-gold/30 bg-gold/5 p-3"
      data-testid="vault-outside-off-card"
    >
      <Globe strokeWidth={1.5} className="h-5 w-5 shrink-0 text-gold" aria-hidden />
      <p className="min-w-0 flex-1 text-[0.84rem] text-muted">
        <span className="text-ink">Invites need outside access first.</span> It is a free tunnel on
        your own Cloudflare account that reaches the invite page and your photos, never the rest of
        Hearth.
      </p>
      <Button tone="primary" onClick={() => setOpen(true)} data-testid="vault-outside-setup">
        Set up outside access
      </Button>
      {open && <SetUp cloudflareId={cf?.id} onClose={close} />}
    </section>
  );
}

function SetUp({ cloudflareId, onClose }: { cloudflareId?: string; onClose: () => void }) {
  return (
    <Dialog title="Set up outside access" onClose={onClose} testId="vault-outside-dialog">
      {cloudflareId ? <Choose cloudflareId={cloudflareId} onClose={onClose} /> : <AddCloudflare />}
    </Dialog>
  );
}

function AddCloudflare() {
  const qc = useQueryClient();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <form
      className="space-y-3 text-[0.86rem]"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        try {
          await addCloudflare(token.trim());
          setToken("");
          await qc.invalidateQueries({ queryKey: ["shared-vault", "outside"] });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-muted">
        It needs a free Cloudflare account with your domain on it. Two steps, once:
      </p>
      <ol className="list-decimal space-y-2 pl-5 text-ink">
        <li>
          <a href={TOKEN_PAGE} target="_blank" rel="noreferrer" className={link}>
            Make a token on Cloudflare <ExternalLink strokeWidth={1.5} className="h-3.5 w-3.5" />
          </a>
          <p className="text-[0.8rem] text-muted">
            The right permissions are already chosen. Tap <b>Continue to summary</b>, then{" "}
            <b>Create Token</b>, and copy it.
          </p>
        </li>
        <li>
          Paste it here. It goes straight into Secure Vault; nobody, Ember included, sees it again.
        </li>
      </ol>
      <input
        type="password"
        autoComplete="off"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        placeholder="Cloudflare API token"
        aria-label="Cloudflare API token"
        className="min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-ink"
        data-testid="vault-cf-token"
      />
      {error && <p className="text-amber">{error}</p>}
      <div className="flex justify-end">
        <Button tone="primary" type="submit" disabled={token.trim().length < 20 || busy}>
          Add Cloudflare
        </Button>
      </div>
    </form>
  );
}

function Choose({ cloudflareId, onClose }: { cloudflareId: string; onClose: () => void }) {
  const d = useDashboard(cloudflareId, true, 60_000);
  const data: CloudflareDashboard | undefined =
    d.data?.data?.app === "cloudflare" ? d.data.data : undefined;
  const zones = data?.zones ?? [];
  const [zone, setZone] = useState<string>();
  const chosen = zone ?? zones[0]?.name;
  const [joinHost, setJoin] = useState<string>();
  const [photosHost, setPhotos] = useState<string>();
  // Names the owner saw a warning for and chose to use anyway.
  const [useAnyway, setUseAnyway] = useState<Set<string>>(new Set());
  const c = useApproveHere(cloudflareId, "From Shared Vault in Hearth: outside access.");
  // Two names nothing uses yet (12-21: a wildcard made photos.<domain> look free while a site at
  // home answered there), and then whether the names typed already reach something.
  const suggested = useQuery({
    queryKey: ["shared-vault", "outside", "names", chosen ?? ""],
    queryFn: () => vaultOutsideNames({ zone: chosen! }),
    enabled: Boolean(chosen),
    staleTime: 5 * 60_000,
  });
  const join = (joinHost ?? suggested.data?.join?.host ?? "").trim().toLowerCase();
  const photos = (photosHost ?? suggested.data?.photos?.host ?? "").trim().toLowerCase();
  const typed = joinHost !== undefined || photosHost !== undefined;
  const settledJoin = useSettled(join);
  const settledPhotos = useSettled(photos);
  const checked = useQuery({
    queryKey: ["shared-vault", "outside", "names", chosen ?? "", settledJoin, settledPhotos],
    queryFn: () =>
      vaultOutsideNames({ zone: chosen!, joinHost: settledJoin, photosHost: settledPhotos }),
    enabled: Boolean(chosen && typed && settledJoin && settledPhotos),
    staleTime: 60_000,
  });
  const checks = typed ? checked.data : suggested.data;
  const warning = (role: "join" | "photos", host: string) => {
    const x = checks?.[role];
    return x && x.host === host ? vaultNameWarning(x, role) : undefined;
  };
  const warnings = { join: warning("join", join), photos: warning("photos", photos) };
  const checking =
    suggested.isFetching ||
    checked.isFetching ||
    (typed && (settledJoin !== join || settledPhotos !== photos)) ||
    checks?.join?.host !== join ||
    checks?.photos?.host !== photos;
  const unanswered = (["join", "photos"] as const).filter(
    (r) => warnings[r] && !useAnyway.has(r === "join" ? join : photos),
  );
  // Set up: close (the card shows it is on) so it can't be sent a second time.
  useEffect(() => {
    if (c.done && !c.open) onClose();
  }, [c.done, c.open, onClose]);
  if (d.isLoading) return <p className="text-[0.86rem] text-muted">Reading Cloudflare…</p>;
  if (d.data?.error || !data)
    return (
      <p className="text-[0.86rem] text-amber" role="alert">
        Cloudflare could not be read: {d.data?.error?.message ?? d.error?.message}
      </p>
    );
  if (!zones.length)
    return (
      <p className="text-[0.86rem] text-muted">
        This Cloudflare token reaches no domains. Add your domain to Cloudflare, or make a token
        that includes it.
      </p>
    );
  const input = "min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-ink";
  return (
    <form
      className="space-y-3 text-[0.86rem]"
      onSubmit={async (e) => {
        e.preventDefault();
        if (c.sent || c.busy || checking || unanswered.length) return;
        const { steps } = await vaultOutsideSteps({
          serviceId: cloudflareId,
          turn: "on",
          zone: chosen!,
          joinHost: join,
          photosHost: photos,
          inUseOk: [join, photos].filter(
            (h, i) => useAnyway.has(h) && warnings[i === 0 ? "join" : "photos"],
          ),
        });
        void c.proposeMany(steps, "Set up Shared Vault's outside access");
      }}
    >
      <label className="block space-y-1 text-muted">
        Your domain
        <select
          value={chosen}
          onChange={(e) => {
            setZone(e.target.value);
            setJoin(undefined);
            setPhotos(undefined);
            setUseAnyway(new Set());
          }}
          className={input}
          data-testid="vault-outside-zone"
        >
          {zones.map((z) => (
            <option key={z.id}>{z.name}</option>
          ))}
        </select>
      </label>
      <label className="block space-y-1 text-muted">
        Invite links open at
        <input
          value={join}
          onChange={(e) => setJoin(e.target.value)}
          className={input}
          data-testid="vault-outside-join"
        />
      </label>
      <NameWarning
        text={warnings.join}
        host={join}
        useAnyway={useAnyway}
        setUseAnyway={setUseAnyway}
        testId="vault-outside-join-warning"
      />
      <label className="block space-y-1 text-muted">
        Phones send photos to
        <input
          value={photos}
          onChange={(e) => setPhotos(e.target.value)}
          className={input}
          data-testid="vault-outside-photos"
        />
      </label>
      <NameWarning
        text={warnings.photos}
        host={photos}
        useAnyway={useAnyway}
        setUseAnyway={setUseAnyway}
        testId="vault-outside-photos-warning"
      />
      {checking && join && photos && (
        <p className="text-[0.8rem] text-muted" data-testid="vault-outside-checking">
          Checking that nothing uses these names yet…
        </p>
      )}
      <p className="text-[0.8rem] text-muted">
        Hearth makes a tunnel only for Shared Vault and adds these two addresses to your domain. It
        checks first that nothing answers at them, and never changes an address you already use
        without asking. You approve it in the next step and confirm it is you.
      </p>
      {c.error && <p className="text-amber">{c.error}</p>}
      <div className="flex justify-end gap-2">
        <Button tone="quiet" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button
          tone="primary"
          type="submit"
          disabled={c.busy || c.sent || checking || unanswered.length > 0 || !join || !photos}
          data-testid="vault-outside-go"
        >
          Set it up
        </Button>
      </div>
      <ApproveDialog c={c} />
    </form>
  );
}

/** Under an address: what already answers there, and the owner's choice to use it anyway. */
function NameWarning({
  text,
  host,
  useAnyway,
  setUseAnyway,
  testId,
}: {
  text: string | undefined;
  host: string;
  useAnyway: Set<string>;
  setUseAnyway: (s: Set<string>) => void;
  testId: string;
}) {
  if (!text) return null;
  return (
    <div
      className="space-y-1.5 rounded-lg border border-amber/40 bg-amber/5 p-2.5 text-[0.8rem]"
      role="alert"
      data-testid={testId}
    >
      <p className="text-ink">{text}</p>
      <label className="flex items-center gap-2 text-muted">
        <input
          type="checkbox"
          checked={useAnyway.has(host)}
          onChange={(e) => {
            const next = new Set(useAnyway);
            if (e.target.checked) next.add(host);
            else next.delete(host);
            setUseAnyway(next);
          }}
        />
        Use {host} anyway
      </label>
    </div>
  );
}

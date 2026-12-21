import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Globe, Power, ShieldCheck } from "lucide-react";
import type { CloudflareDashboard } from "@dragon-control/core";
import { useDashboard } from "../../data/dashboards";
import { addCloudflare, useVaultOutside, vaultOutsideSteps } from "../../data/sharedVault";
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

export function OutsideAccess() {
  const q = useVaultOutside();
  const [open, setOpen] = useState(false);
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
      {open && <SetUp cloudflareId={cf?.id} onClose={() => setOpen(false)} />}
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
  const c = useApproveHere(cloudflareId, "From Shared Vault in Hearth: outside access.");
  if (c.job?.status === "succeeded" && !c.open) onClose();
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
  const join = joinHost ?? `join.${chosen}`;
  const photos = photosHost ?? `photos.${chosen}`;
  const input = "min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-ink";
  return (
    <form
      className="space-y-3 text-[0.86rem]"
      onSubmit={async (e) => {
        e.preventDefault();
        const { steps } = await vaultOutsideSteps({
          serviceId: cloudflareId,
          turn: "on",
          zone: chosen!,
          joinHost: join,
          photosHost: photos,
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
      <label className="block space-y-1 text-muted">
        Phones send photos to
        <input
          value={photos}
          onChange={(e) => setPhotos(e.target.value)}
          className={input}
          data-testid="vault-outside-photos"
        />
      </label>
      <p className="text-[0.8rem] text-muted">
        Hearth makes a tunnel only for Shared Vault and adds these two addresses to your domain. It
        never changes an address you already use. You approve it in the next step and confirm it is
        you.
      </p>
      {c.error && <p className="text-amber">{c.error}</p>}
      <div className="flex justify-end gap-2">
        <Button tone="quiet" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button tone="primary" type="submit" disabled={c.busy} data-testid="vault-outside-go">
          Set it up
        </Button>
      </div>
      <ApproveDialog c={c} />
    </form>
  );
}

import { ExternalLink, Globe, Images } from "lucide-react";
import type { CloudflareDashboard as Data, CloudflareTunnel } from "@dragon-control/core";
import { useDashboard } from "../../data/dashboards";
import type { AppViewProps } from "../panels/registry";
import { Skeleton, cx } from "../ui";

/**
 * Cloudflare from Hearth, read from Cloudflare's own API: your domains, and every tunnel with
 * whether its connector is up and which addresses it sends where. Shared Vault's tunnel comes
 * first and links to the Shared Vault panel, where it is set up and turned off (a protected plan).
 * Everything else about a domain stays in Cloudflare's dashboard.
 */

const CONSOLE = "https://dash.cloudflare.com";
const eyebrow = "mb-1 text-[0.72rem] tracking-wide text-faint uppercase";

const TONE: Record<CloudflareTunnel["status"], { word: string; cls: string }> = {
  healthy: { word: "Up", cls: "bg-live" },
  degraded: { word: "Up, some connections lost", cls: "bg-amber" },
  down: { word: "Down", cls: "bg-alert" },
  inactive: { word: "Never started", cls: "bg-faint" },
};

function Tunnel({ t }: { t: CloudflareTunnel }) {
  const tone = TONE[t.status];
  return (
    <li
      className={cx(
        "rounded-xl border p-3",
        t.vault ? "border-gold/40 bg-gold/5" : "border-line bg-raised/40",
      )}
      data-testid="cf-tunnel"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", tone.cls)} aria-hidden />
        <span className="font-medium text-ink">{t.vault ? "Shared Vault" : t.name}</span>
        <span className="text-[0.78rem] text-muted">
          {tone.word}
          {t.connections ? ` · ${t.connections} connections` : ""}
        </span>
        {t.vault && (
          <a
            href={`/?panels=${encodeURIComponent("tool:shared-vault")}`}
            className="ml-auto inline-flex items-center gap-1 text-[0.78rem] text-gold hover:underline"
          >
            <Images strokeWidth={1.5} className="h-3.5 w-3.5" /> Shared Vault panel
          </a>
        )}
      </div>
      {t.routes.length > 0 ? (
        <ul className="mt-2 grid gap-1 text-[0.8rem]">
          {t.routes.map((r) => (
            <li key={r.hostname} className="flex flex-wrap gap-x-2">
              <span className="text-ink">{r.hostname}</span>
              <span className="text-faint">leads to</span>
              <span className="break-all text-muted">{r.service}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-[0.8rem] text-faint">Its addresses are set in Cloudflare.</p>
      )}
    </li>
  );
}

export function CloudflareDashboard({ serviceId, name }: AppViewProps) {
  const q = useDashboard(serviceId, true, 60_000);
  const d: Data | undefined = q.data?.data?.app === "cloudflare" ? q.data.data : undefined;
  if (q.isLoading) return <Skeleton className="h-48" />;
  if (q.error || q.data?.error || !d)
    return (
      <div className="rounded-xl border border-amber/40 p-4 text-[0.88rem]" data-testid="cf-error">
        <p className="text-amber">{name} could not be read right now.</p>
        <p className="mt-1 text-muted">{q.error?.message ?? q.data?.error?.message}</p>
        <p className="mt-1 text-[0.8rem] text-faint">
          Cloudflare keeps your domains and tunnels in its own service. Make an API token in
          Cloudflare (My Profile, API Tokens) with Cloudflare Tunnel: Edit, DNS: Edit and Zone:
          Read, and add it to Secure Vault for this service with the address
          https://api.cloudflare.com.
        </p>
      </div>
    );
  return (
    <div className="grid gap-4" data-testid="cf-dashboard">
      <section>
        <p className={eyebrow}>Tunnels</p>
        {d.tunnels.length ? (
          <ul className="grid gap-2">
            {d.tunnels.map((t) => (
              <Tunnel key={t.id} t={t} />
            ))}
          </ul>
        ) : (
          <p className="text-[0.85rem] text-muted">
            No tunnels yet. Shared Vault makes one when you set up outside access in its panel.
          </p>
        )}
      </section>
      <section>
        <p className={eyebrow}>Domains</p>
        <ul className="flex flex-wrap gap-2">
          {d.zones.map((z) => (
            <li
              key={z.id}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[0.82rem] text-ink"
            >
              <Globe strokeWidth={1.5} className="h-3.5 w-3.5 text-faint" /> {z.name}
              {z.status !== "active" && <span className="text-amber">({z.status})</span>}
            </li>
          ))}
        </ul>
      </section>
      <p className="text-[0.74rem] text-faint">
        Read from Cloudflare's API every minute · Everything else about your domains is set in
        Cloudflare.{" "}
        <a
          href={CONSOLE}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-gold underline-offset-2 hover:underline"
        >
          Open Cloudflare <ExternalLink strokeWidth={1.5} className="h-3.5 w-3.5" />
        </a>
      </p>
    </div>
  );
}

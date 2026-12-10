import { ShieldAlert, ShieldCheck, ShieldOff, ShieldQuestion } from "lucide-react";
import { useState } from "react";
import { PROTECTION_WORDS, type ProtectionRecord } from "@dragon-control/core";
import { useCheckProtection, useTorrentProtection } from "../../data/protection";
import { Button, cx } from "../ui";

/**
 * A torrent app's VPN protection, the same everywhere in Hearth (12-10): protected, needs a VPN,
 * being checked, not protected, disconnected, or can't be checked; why, what to do, and what each
 * check found. Hearth only sends downloads to a protected one.
 */

const TONE = {
  good: "border-live/40 text-live",
  neutral: "border-line-strong text-muted",
  attention: "border-amber/50 text-amber",
  critical: "border-alert/50 text-alert",
} as const;

const CHECK_NAMES: Record<ProtectionRecord["checks"][number]["id"], string> = {
  network: "Its network",
  route: "Where traffic goes",
  firewall: "Kill switch",
  exit: "What the internet sees",
  dns: "DNS",
  ipv6: "IPv6",
};

function Icon({ r }: { r: ProtectionRecord }) {
  const I =
    r.state === "protected"
      ? ShieldCheck
      : r.state === "unprotected" || r.state === "awaiting-vpn"
        ? ShieldOff
        : r.state === "disconnected"
          ? ShieldAlert
          : ShieldQuestion;
  return <I strokeWidth={1.5} className="h-4 w-4 shrink-0" aria-hidden />;
}

export function ProtectionCard({ record: r }: { record: ProtectionRecord }) {
  const check = useCheckProtection();
  const [open, setOpen] = useState(r.state !== "protected");
  const w = PROTECTION_WORDS[r.state];
  const checked = Date.parse(r.checkedAt) > 0;
  return (
    <div
      className={cx("rounded-xl border p-3 text-[0.86rem]", TONE[w.tone])}
      data-testid="torrent-protection"
      data-state={r.state}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Icon r={r} />
        <span className="font-semibold">{w.label}</span>
        <span className="text-muted">
          {w.allowed
            ? "Hearth sends it downloads."
            : "Hearth sends it nothing to download until this is fixed."}
        </span>
        <span className="ml-auto flex items-center gap-2">
          {checked && (
            <span className="text-[0.76rem] text-faint">
              Checked {new Date(r.checkedAt).toLocaleTimeString()}
            </span>
          )}
          <Button
            tone="quiet"
            disabled={check.isPending || r.state === "verifying"}
            onClick={() => check.mutate(r.serviceId)}
          >
            {check.isPending || r.state === "verifying" ? "Checking…" : "Check now"}
          </Button>
        </span>
      </div>
      <p className="mt-1.5 text-ink">{r.reason}</p>
      {r.fix && <p className="mt-1 text-ink">{r.fix}</p>}
      {r.checks.length > 0 && (
        <>
          <button
            type="button"
            className="mt-2 text-[0.8rem] text-muted underline underline-offset-2"
            aria-expanded={open}
            onClick={() => setOpen((x) => !x)}
          >
            {open ? "Hide what Hearth checked" : "What Hearth checked"}
          </button>
          {open && (
            <ul className="mt-2 space-y-1 text-[0.82rem]" data-testid="protection-checks">
              {r.checks.map((c) => (
                <li key={c.id} className="flex gap-2">
                  <span
                    className={cx(
                      "w-14 shrink-0 font-semibold",
                      c.result === "pass"
                        ? "text-live"
                        : c.result === "fail"
                          ? "text-alert"
                          : "text-muted",
                    )}
                  >
                    {c.result === "pass" ? "OK" : c.result === "fail" ? "Problem" : "Unknown"}
                  </span>
                  <span className="text-ink">
                    <span className="text-muted">{CHECK_NAMES[c.id]}: </span>
                    {c.detail}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {check.error && <p className="mt-2 text-alert">{check.error.message}</p>}
    </div>
  );
}

/** One torrent app's protection (its overview). */
export function TorrentProtectionStatus({ serviceId }: { serviceId: string }) {
  const q = useTorrentProtection();
  const r = q.data?.clients.find((c) => c.serviceId === serviceId);
  if (!r) return null;
  return <ProtectionCard record={r} />;
}

/** Every torrent app that isn't protected right now (Download Health), or nothing. */
export function TorrentProtectionSummary() {
  const q = useTorrentProtection();
  const notOk = (q.data?.clients ?? []).filter((c) => c.state !== "protected");
  if (!notOk.length) return null;
  return (
    <section className="space-y-2" aria-label="Torrent apps' VPN protection">
      {notOk.map((r) => (
        <div key={r.serviceId}>
          <p className="mb-1 text-[0.8rem] text-muted">{r.name}</p>
          <ProtectionCard record={r} />
        </div>
      ))}
    </section>
  );
}

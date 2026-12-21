import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { api } from "../../data/api";
import { ConfirmIdentity } from "../../pages/auth/ConfirmIdentity";
import { cx } from "../ui";
import { SecurityNetwork } from "./SecurityNetwork";

/**
 * Settings > Security, the top of the page (docs/design/SECURITY_PAGE.md): one dial that sets
 * every row (Relaxed, Balanced, Strict; Custom after any single change), one row per setting with
 * what it means and which choice is recommended, and what is always on. Only rows Hearth enforces
 * today are shown. Every change asks you to confirm it's you, and is audited; Ember can explain
 * these and never change them.
 */

type Preset = "relaxed" | "balanced" | "strict";
interface Posture {
  rows: Record<string, string | number>;
  preset: Preset | "custom";
  enforced: string[];
  alwaysOn: { name: string; why: string }[];
  fullAccessOn: boolean;
}

const PRESETS: { id: Preset; label: string; hint: string }[] = [
  { id: "relaxed", label: "Relaxed", hint: "Ember gets on with small fixes; fewer questions." },
  {
    id: "balanced",
    label: "Balanced",
    hint: "Ember asks before fixing. Recommended for most homes.",
  },
  {
    id: "strict",
    label: "Strict",
    hint: "Ember only looks and explains; every change waits for you.",
  },
];

interface RowDef {
  key: string;
  title: string;
  options: { value: string | number; label: string; hint: string }[];
  /** Balanced's value: shown as Recommended. */
  recommended: string | number;
}

const ROWS: RowDef[] = [
  {
    key: "emberAutonomy",
    title: "What Ember does on its own",
    recommended: "ask",
    options: [
      {
        value: "watch",
        label: "Watch only",
        hint: "It tells you what it sees. Nothing is investigated or changed.",
      },
      {
        value: "diagnose",
        label: "Diagnose",
        hint: "It investigates and explains, without changing anything.",
      },
      {
        value: "ask",
        label: "Ask before fixing",
        hint: "It prepares a fix and waits for your approval.",
      },
      {
        value: "fix-small",
        label: "Fix small things",
        hint: "Routine repairs happen on their own; it tells you after.",
      },
    ],
  },
  {
    key: "emberCommands",
    title: "Ember's commands",
    recommended: "every-change",
    options: [
      {
        value: "every-change",
        label: "Ask before every change",
        hint: "Reading runs; anything that changes something waits for you.",
      },
      {
        value: "risky",
        label: "Ask before risky steps",
        hint: "Small changes in its project run; restarts, deletes and installs wait for you.",
      },
    ],
  },
  {
    key: "fullAccessHours",
    title: "Full access",
    recommended: 1,
    options: [
      { value: 0, label: "Not allowed", hint: "Ember's commands always follow the level above." },
      {
        value: 1,
        label: "Allowed for an hour",
        hint: "When you turn it on, it turns itself off after an hour.",
      },
      { value: 8, label: "Allowed for 8 hours", hint: "For a long session of work together." },
    ],
  },
  {
    key: "updates",
    title: "Updates",
    recommended: "easy",
    options: [
      {
        value: "easy",
        label: "Easy",
        hint: "A new release is offered as soon as it is out. Every update is checked before it runs.",
      },
      {
        value: "careful",
        label: "Careful",
        hint: "A release is offered only after it has been out 3 days, so others find any problem first.",
      },
    ],
  },
  {
    key: "sessionDays",
    title: "Stay signed in",
    recommended: 90,
    options: [
      {
        value: 90,
        label: "90 days",
        hint: "A device you chose to remember stays signed in while you keep using it.",
      },
      { value: 30, label: "30 days", hint: "Signed out after a month without use." },
      {
        value: 7,
        label: "7 days",
        hint: "Signed out after a week without use. Devices already signed in follow this too.",
      },
    ],
  },
  {
    key: "passkey",
    title: "Signing in on a new device",
    recommended: "optional",
    options: [
      {
        value: "optional",
        label: "Passkey or password",
        hint: "Either works. A passkey is safer and quicker.",
      },
      {
        value: "required",
        label: "Passkey only",
        hint: "The password still confirms it's you once signed in. Lost your passkey? Your recovery key gets you back in.",
      },
    ],
  },
  {
    key: "lockout",
    title: "Wrong passwords",
    recommended: "standard",
    options: [
      {
        value: "standard",
        label: "Standard",
        hint: "After 5 wrong tries, sign-in pauses, starting at 30 seconds and growing to 15 minutes.",
      },
      {
        value: "strong",
        label: "Strong",
        hint: "After 3 wrong tries, sign-in pauses, starting at a minute and growing to an hour.",
      },
    ],
  },
];

export function SecurityPosture() {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState<(() => void) | null>(null);
  const [error, setError] = useState<string>();
  const posture = useQuery({
    queryKey: ["security-posture"],
    queryFn: () => api<Posture>("GET", "/api/security"),
  });
  const change = useMutation({
    mutationFn: (body: { preset: Preset } | { row: string; value: string | number }) =>
      api<Posture>("PUT", "/api/security", body),
    onMutate: () => setError(undefined),
    onError: (e, body) => {
      const message = e instanceof Error ? e.message : String(e);
      if (/Confirm it's you/i.test(message)) setConfirming(() => () => change.mutate(body));
      else setError(message);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["security-posture"] });
      void qc.invalidateQueries({ queryKey: ["full-access"] });
    },
  });
  const data = posture.data;
  if (!data) return null;
  const busy = change.isPending;
  return (
    <section
      className="space-y-5"
      data-testid="security-posture"
      aria-labelledby="security-posture-title"
    >
      <div>
        <h2 id="security-posture-title" className="text-[1.05rem] font-medium text-ink">
          How careful Hearth is
        </h2>
        <p className="mt-1 text-[0.84rem] leading-relaxed text-muted">
          One choice sets everything below. Change any single row and this shows Custom.
        </p>
        <div
          role="radiogroup"
          aria-label="Security preset"
          className="mt-3 grid gap-2 sm:grid-cols-3"
        >
          {PRESETS.map((p) => {
            const on = data.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                data-testid={`security-preset-${p.id}`}
                disabled={busy}
                onClick={() => change.mutate({ preset: p.id })}
                className={cx(
                  "min-h-11 rounded-xl border px-4 py-3 text-left transition-colors duration-200",
                  on
                    ? "border-gold/60 bg-gold/10"
                    : "border-line hover:border-line-strong hover:bg-raised",
                )}
              >
                <span className={cx("block text-[0.92rem]", on ? "text-gold" : "text-ink")}>
                  {p.label}
                </span>
                <span className="mt-0.5 block text-[0.8rem] leading-relaxed text-muted">
                  {p.hint}
                </span>
              </button>
            );
          })}
        </div>
        {data.preset === "custom" && (
          <p className="mt-2 text-[0.82rem] text-gold" data-testid="security-custom">
            Custom: your own mix of the settings below.
          </p>
        )}
      </div>

      {confirming && (
        <ConfirmIdentity
          reason="Confirm it's you to change a security setting."
          onConfirmed={() => {
            const retry = confirming;
            setConfirming(null);
            retry();
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-[0.84rem] text-bad">
          {error}
        </p>
      )}

      {ROWS.filter((r) => data.enforced.includes(r.key)).map((row) => (
        <div key={row.key} className="space-y-2" data-testid={`security-row-${row.key}`}>
          <h3 className="text-[0.95rem] text-ink">{row.title}</h3>
          <div role="radiogroup" aria-label={row.title} className="grid gap-2">
            {row.options.map((o) => {
              const on = data.rows[row.key] === o.value;
              return (
                <button
                  key={String(o.value)}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={busy}
                  onClick={() => change.mutate({ row: row.key, value: o.value })}
                  className={cx(
                    "min-h-11 rounded-xl border px-4 py-2.5 text-left transition-colors duration-200",
                    on
                      ? "border-gold/60 bg-gold/10"
                      : "border-line hover:border-line-strong hover:bg-raised",
                  )}
                >
                  <span
                    className={cx(
                      "flex flex-wrap items-center gap-2 text-[0.9rem]",
                      on ? "text-gold" : "text-ink",
                    )}
                  >
                    {o.label}
                    {o.value === row.recommended && (
                      <span className="rounded-full border border-live/40 px-2 py-0.5 text-[0.7rem] text-live">
                        Recommended
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[0.8rem] leading-relaxed text-muted">
                    {o.hint}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}

      <SecurityNetwork />

      <div data-testid="security-always-on">
        <h3 className="text-[0.95rem] text-ink">Always on</h3>
        <p className="mt-1 text-[0.82rem] text-muted">
          These protect you whatever you choose above.
        </p>
        <ul className="mt-2 space-y-2">
          {data.alwaysOn.map((a) => (
            <li key={a.name} className="flex gap-2.5">
              <ShieldCheck
                className="mt-0.5 h-4 w-4 shrink-0 text-live"
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="text-[0.86rem] leading-relaxed">
                <span className="text-ink">{a.name}.</span>{" "}
                <span className="text-muted">{a.why}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

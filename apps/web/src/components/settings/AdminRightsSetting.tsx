import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { Fingerprint, FolderPlus, ShieldCheck, X } from "lucide-react";
import {
  ADMIN_RIGHTS_PASSWORD_NOTE,
  RIGHTS_GROUPS,
  type AdminRightsView,
  type RightsAction,
  type RightsGroup,
  type RightsRequest,
  type RightsScope,
} from "@dragon-control/core";
import {
  applyRights,
  tapForRights,
  useAdminRights,
  useRightsOff,
  useRightsRefresh,
  type RightsResult,
} from "../../data/adminRights";
import { scrollVertically } from "../../lib/scroll";
import { passkeyProblem } from "../RootApprovalPrompt";
import { Button, Switch, Tag, cx } from "../ui";

/**
 * Settings, Security: "Admin rights for Ember". One switch, off until the owner turns it on.
 * Turning it on sets up Hearth's admin helper without a terminal: a tap of their passkey, then
 * their computer's password once (used to run Hearth's own setup, then forgotten). Off is instant.
 * Ember can ask for this (the card in a conversation links here) but can never do any of it.
 *
 * Motion (high-craft-motion): the labels swap as a step moves on (tr-swap), the work in progress
 * shimmers (tr-shimmer), a wrong password shakes its field beside the message (tr-shake), the
 * tick draws itself when it is on (tr-check), and a link from Ember glows the switch once
 * (ar-flash). All of it stills under reduced motion.
 */

type Flow =
  | { step: "idle" }
  /** What will happen, before the passkey tap. */
  | { step: "review"; action: RightsAction; scope?: RightsScope }
  /** After the tap: the computer's password. A wrong one spends the tap, so `ticket` empties. */
  | { step: "password"; action: RightsAction; scope?: RightsScope; ticket?: string }
  | { step: "working"; action: RightsAction }
  | { step: "done"; message: string };

const ACTION_WORDS: Record<RightsAction, { go: string; busy: string }> = {
  on: { go: "Turn on", busy: "Turning on" },
  change: { go: "Save", busy: "Saving" },
  remove: { go: "Remove it", busy: "Removing it" },
  repair: { go: "Set it up again", busy: "Setting it up again" },
};

/** A button's words, rising in when they change. */
function Swap({ children }: { children: string }) {
  return (
    <span key={children} className="tr-swap">
      {children}
    </span>
  );
}

function Tick() {
  return (
    <svg viewBox="0 0 20 20" className="tr-check h-5 w-5 shrink-0" aria-hidden="true">
      <path
        d="M4.5 10.5l3.5 3.5 7.5-8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** What admin rights include, in plain words. */
export function scopeWords(scope: RightsScope): string[] {
  const lines: string[] = [];
  for (const g of RIGHTS_GROUPS)
    if (scope.groups.includes(g.id))
      lines.push(
        g.needsFolders && scope.roots.length ? `${g.label}: ${scope.roots.join(", ")}` : g.label,
      );
  if (scope.units.length)
    lines.push(`Start and stop these system services: ${scope.units.join(", ")}`);
  return lines;
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 flex flex-wrap items-start gap-2">
      <code
        className="min-w-0 flex-1 rounded-lg border border-line bg-bg/60 px-3 py-2 text-[0.78rem] break-all text-ink"
        data-testid="admin-rights-command"
      >
        {text}
      </code>
      <Button
        tone="quiet"
        aria-live="polite"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        <Swap>{copied ? "Copied" : "Copy"}</Swap>
      </Button>
    </div>
  );
}

/** Folders, what is included, and system services: the same editor the first time and later. */
function ScopeEditor({
  scope,
  onChange,
  ask,
}: {
  scope: RightsScope;
  onChange: (next: RightsScope) => void;
  /** What Ember said the work needs, marked so the owner sees why it is ticked. */
  ask?: RightsRequest["want"];
}) {
  const [folder, setFolder] = useState("");
  const [unit, setUnit] = useState("");
  const toggle = (g: RightsGroup) =>
    onChange({
      ...scope,
      groups: scope.groups.includes(g) ? scope.groups.filter((x) => x !== g) : [...scope.groups, g],
    });
  const add = (kind: "roots" | "units", raw: string) => {
    const v = raw.trim().replace(/(.)\/+$/, "$1");
    if (!v || scope[kind].includes(v)) return;
    onChange({ ...scope, [kind]: [...scope[kind], v] });
  };
  const chip = (kind: "roots" | "units", v: string) => (
    <li
      key={v}
      className="inline-flex items-center gap-1 rounded-lg border border-line bg-raised py-1 pr-1 pl-2.5 text-[0.8rem] text-ink"
    >
      <span className="break-all">{v}</span>
      {(ask?.root === v || ask?.unit === v) && <Tag tone="gold">Ember asked</Tag>}
      <button
        type="button"
        aria-label={`Remove ${v}`}
        className="flex h-9 w-9 items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-bg hover:text-ink focus-visible:text-ink"
        onClick={() => onChange({ ...scope, [kind]: scope[kind].filter((x) => x !== v) })}
      >
        <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
      </button>
    </li>
  );
  const input =
    "min-h-11 min-w-0 flex-1 rounded-lg border border-line-strong bg-panel px-3 text-[0.86rem] text-ink placeholder:text-faint focus:border-gold/60 focus:outline-none";
  return (
    <div className="space-y-4" data-testid="admin-rights-editor">
      <fieldset className="space-y-1">
        <legend className="mb-1 text-[0.8rem] tracking-wide text-faint uppercase">Includes</legend>
        {RIGHTS_GROUPS.map((g) => (
          <label
            key={g.id}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg px-2 py-2 transition-colors duration-150 hover:bg-raised"
          >
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0 accent-gold"
              checked={scope.groups.includes(g.id)}
              onChange={() => toggle(g.id)}
              data-testid={`admin-rights-group-${g.id}`}
            />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2 text-[0.9rem] text-ink">
                {g.label}
                {ask?.group === g.id && <Tag tone="gold">Ember asked</Tag>}
              </span>
              <span className="block text-[0.8rem] leading-relaxed text-muted">{g.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div>
        <h4 className="mb-1.5 text-[0.8rem] tracking-wide text-faint uppercase">Folders</h4>
        {scope.roots.length ? (
          <ul className="mb-2 flex flex-wrap gap-1.5">
            {scope.roots.map((r) => chip("roots", r))}
          </ul>
        ) : (
          <p className="mb-2 text-[0.82rem] text-muted">
            None. File changes need at least one folder.
          </p>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add("roots", folder);
            setFolder("");
          }}
        >
          <label htmlFor="admin-rights-folder" className="sr-only">
            Add a folder (its full path)
          </label>
          <input
            id="admin-rights-folder"
            className={input}
            placeholder="/srv/docker"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <Button type="submit" disabled={!folder.trim()}>
            <FolderPlus className="h-4 w-4" strokeWidth={1.7} aria-hidden /> Add
          </Button>
        </form>
      </div>
      <details className="group">
        <summary className="min-h-11 cursor-pointer py-2 text-[0.84rem] text-muted hover:text-ink">
          System services ({scope.units.length})
        </summary>
        <p className="mb-2 text-[0.8rem] leading-relaxed text-muted">
          Services Ember may start, stop and restart, by their systemd name. Hearth&apos;s own are
          never included.
        </p>
        {scope.units.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-1.5">
            {scope.units.map((u) => chip("units", u))}
          </ul>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add("units", unit);
            setUnit("");
          }}
        >
          <label htmlFor="admin-rights-unit" className="sr-only">
            Add a system service
          </label>
          <input
            id="admin-rights-unit"
            className={input}
            placeholder="caddy.service"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <Button type="submit" disabled={!unit.trim()}>
            Add
          </Button>
        </form>
      </details>
    </div>
  );
}

/**
 * The scope a flow starts from: what is set now, or what Hearth suggests. What Ember asked for is
 * never added by itself: it is offered beside the list, named as hers, for the owner to add.
 */
function startScope(view: AdminRightsView): RightsScope {
  const from = view.scope ?? view.suggested;
  return { roots: [...from.roots], groups: [...from.groups], units: [...from.units] };
}

/** What Ember asked to include that the scope lacks, in words, with the scope it would make. */
function emberOffer(
  scope: RightsScope,
  want?: RightsRequest["want"],
): { what: string; next: RightsScope } | undefined {
  if (!want) return undefined;
  const next: RightsScope = {
    roots: [...scope.roots],
    groups: [...scope.groups],
    units: [...scope.units],
  };
  const what: string[] = [];
  if (want.root && !next.roots.includes(want.root)) {
    next.roots.push(want.root);
    if (!next.groups.includes("files")) next.groups.push("files");
    what.push(`the folder ${want.root}`);
  }
  if (want.unit && !next.units.includes(want.unit)) {
    next.units.push(want.unit);
    what.push(`the system service ${want.unit}`);
  }
  if (want.group && !next.groups.includes(want.group)) {
    next.groups.push(want.group);
    const g = RIGHTS_GROUPS.find((x) => x.id === want.group);
    what.push(g ? `"${g.label}"` : want.group);
  }
  return what.length ? { what: what.join(" and "), next } : undefined;
}

export function AdminRightsSetting() {
  const q = useAdminRights();
  const off = useRightsOff();
  const refresh = useRightsRefresh();
  const { hash } = useLocation();
  const [params] = useSearchParams();
  const [flow, setFlow] = useState<Flow>({ step: "idle" });
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{
    text: string;
    field?: boolean;
    detail?: string;
    command?: string;
  }>();
  const [shake, setShake] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const linked = hash === "#admin-rights";
  const view = q.data;
  const asked = view?.requests.find((r) => r.id === params.get("ask"));
  // Only a question that is still waiting is "answered" by what happens here.
  const answering = asked?.status === "waiting" ? asked.id : undefined;
  const from = params.get("from");
  const back = from && from.startsWith("/") && !from.startsWith("//") ? from : undefined;

  // A wrong password: the message is in the alert, focus goes back to the field.
  useEffect(() => {
    if (shake) field.current?.focus();
  }, [shake]);
  // A link straight here (Ember's Yes): the switch is brought into view, and again once the rows
  // above it have loaded and pushed it down, so the owner lands on it, not near it.
  const loaded = Boolean(view);
  useEffect(() => {
    if (!linked || !loaded) return;
    const show = () => box.current && scrollVertically(box.current, "center");
    const timers = [0, 350, 900].map((ms) => window.setTimeout(show, ms));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [linked, loaded]);

  if (q.isLoading) return <p className="text-[0.85rem] text-faint">Loading…</p>;
  if (!view)
    return (
      <p className="text-[0.86rem] text-muted" data-testid="admin-rights">
        Only you can see this, signed in to Hearth.
      </p>
    );

  const on = view.state === "on";
  const blocked = view.blocked;
  const reset = () => {
    setFlow({ step: "idle" });
    setEditing(false);
    setPassword("");
    setProblem(undefined);
  };
  const finish = (r: RightsResult, action: RightsAction, scope?: RightsScope) => {
    refresh(r.view);
    if (r.ok) {
      setProblem(undefined);
      setEditing(false);
      setFlow({ step: "done", message: r.message });
      return;
    }
    const wrong = r.problem === "wrong-password";
    setProblem({
      text: r.message,
      field: wrong,
      ...(r.detail ? { detail: r.detail } : {}),
      ...(r.command ? { command: r.command } : {}),
    });
    if (wrong) {
      // The tap was spent on that try: the next one asks for the passkey again.
      setFlow({ step: "password", action, ...(scope ? { scope } : {}) });
      setShake((n) => n + 1);
    } else setFlow({ step: "review", action, ...(scope ? { scope } : {}) });
  };
  /** Passkey first. Then the password step, or straight to work when none is needed. */
  const tap = async (action: RightsAction, scope?: RightsScope) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const t = await tapForRights(action, scope);
      if (t.needsPassword) {
        setFlow({ step: "password", action, ...(scope ? { scope } : {}), ticket: t.ticket });
        return;
      }
      setFlow({ step: "working", action });
      finish(await applyRights(t.ticket, "", answering), action, scope);
    } catch (e) {
      setProblem({ text: passkeyProblem(e) });
      setFlow({ step: "review", action, ...(scope ? { scope } : {}) });
    } finally {
      setBusy(false);
    }
  };
  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (flow.step !== "password" || !password || busy) return;
    const { action, scope } = flow;
    const typed = password;
    setBusy(true);
    setProblem(undefined);
    try {
      // A second try starts with a fresh tap: one tap, one try.
      const ticket = flow.ticket ?? (await tapForRights(action, scope)).ticket;
      setPassword("");
      setFlow({ step: "working", action });
      finish(await applyRights(ticket, typed, answering), action, scope);
    } catch (err) {
      setProblem({ text: passkeyProblem(err) });
      setFlow({ step: "password", action, ...(scope ? { scope } : {}) });
    } finally {
      setBusy(false);
    }
  };
  const toggle = (next: boolean) => {
    if (busy || off.isPending) return;
    if (!next) {
      reset();
      off.mutate();
      return;
    }
    setProblem(undefined);
    setFlow({
      step: "review",
      action: "on",
      ...(view.state === "off" ? { scope: startScope(view) } : {}),
    });
  };
  const scopeNow = view.scope ?? view.suggested;
  const reviewing = flow.step === "review" ? flow : undefined;
  const words = (action: RightsAction) => ACTION_WORDS[action];

  let panel: ReactNode = null;
  if (flow.step === "review") {
    const { action, scope } = flow;
    const resume = action === "on" && view.state === "paused";
    const offer = scope && !resume ? emberOffer(scope, asked?.want) : undefined;
    panel = (
      <div className="ar-rise space-y-3 rounded-xl border border-gold/30 bg-bg/60 p-4 sm:p-5">
        {action === "remove" ? (
          <p className="text-[0.88rem] leading-relaxed text-muted">
            This removes the admin helper from {view.computer}. Its own log and the backups it made
            are kept.
          </p>
        ) : action === "repair" ? (
          <p className="text-[0.88rem] leading-relaxed text-muted">
            This sets the admin helper up again as it is: it gets this release&apos;s version and
            trusts the passkey you use now if none is trusted yet.
          </p>
        ) : resume ? (
          <p className="text-[0.88rem] leading-relaxed text-muted">
            The admin helper is already set up on {view.computer}, so this only needs your passkey.
          </p>
        ) : scope ? (
          <>
            <h4 className="text-[0.92rem] text-ink">
              {action === "on" ? "What admin rights will include" : "What admin rights include"}
            </h4>
            {offer && (
              <p
                className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-gold/40 bg-gold/10 px-3 py-2 text-[0.86rem] leading-relaxed text-ink"
                data-testid="admin-rights-offer"
              >
                <Tag tone="gold">Ember asked</Tag>
                <span className="min-w-0 break-words">Also include {offer.what}?</span>
                <Button
                  onClick={() => setFlow({ step: "review", action, scope: offer.next })}
                  data-testid="admin-rights-offer-add"
                >
                  Add it
                </Button>
              </p>
            )}
            {editing ? (
              <ScopeEditor
                scope={scope}
                ask={asked?.want}
                onChange={(next) => setFlow({ step: "review", action, scope: next })}
              />
            ) : (
              <>
                <ul
                  className="list-disc space-y-1 pl-5 text-[0.86rem] leading-relaxed text-ink"
                  data-testid="admin-rights-includes"
                >
                  {scopeWords(scope).map((w) => (
                    <li key={w} className="break-words">
                      {w}
                    </li>
                  ))}
                </ul>
                <Button tone="quiet" onClick={() => setEditing(true)}>
                  Change what&apos;s included
                </Button>
              </>
            )}
            <p className="text-[0.8rem] leading-relaxed text-muted">
              Nothing else on {view.computer} is covered, and you can change this later.
            </p>
          </>
        ) : null}
        {view.passkeys.length === 0 ? (
          <p
            className="text-[0.86rem] leading-relaxed text-gold"
            data-testid="admin-rights-no-passkey"
          >
            Add a passkey first (Passkeys, further down this page). Every admin step is approved
            with one.{" "}
            <button type="button" className="min-h-9 px-1 text-muted underline" onClick={reset}>
              Cancel
            </button>
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              tone="primary"
              disabled={busy}
              onClick={() => void tap(action, scope)}
              data-testid="admin-rights-tap"
            >
              <Fingerprint className="h-4 w-4" strokeWidth={1.7} aria-hidden />
              <Swap>{busy ? "Waiting for your passkey" : "Use your passkey"}</Swap>
            </Button>
            <Button tone="quiet" disabled={busy} onClick={reset}>
              Cancel
            </Button>
          </div>
        )}
        {!resume && view.needsPassword && view.passkeys.length > 0 && (
          <p className="text-[0.8rem] text-muted">Then your computer&apos;s password, once.</p>
        )}
        {action === "on" && !resume && view.passkeys.length > 1 && (
          <p className="text-[0.8rem] leading-relaxed text-muted" data-testid="admin-rights-which">
            The passkey you use now is the one that approves admin steps afterwards.
          </p>
        )}
      </div>
    );
  } else if (flow.step === "password") {
    panel = (
      <form
        className="ar-rise space-y-3 rounded-xl border border-gold/30 bg-bg/60 p-4 sm:p-5"
        onSubmit={(e) => void submitPassword(e)}
        data-testid="admin-rights-password-form"
      >
        <label htmlFor="admin-rights-password" className="block text-[0.92rem] text-ink">
          Your computer&apos;s password
        </label>
        <p id="admin-rights-password-hint" className="text-[0.82rem] leading-relaxed text-muted">
          The one you use for <span className="text-ink">{view.account}</span> on{" "}
          <span className="text-ink">{view.computer}</span>. Hearth uses it once, to set this up as
          administrator, then forgets it. It is never saved, and Ember never sees it.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            key={shake}
            ref={field}
            id="admin-rights-password"
            name="hearth-computer-password"
            type="password"
            // Not a password for this site: password managers should neither fill nor save it.
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby="admin-rights-password-hint"
            aria-invalid={problem?.field ? true : undefined}
            className={cx(
              "min-h-11 min-w-0 flex-1 rounded-lg border bg-panel px-3 text-[0.92rem] text-ink focus:outline-none",
              problem?.field
                ? "tr-shake border-bad focus:border-bad"
                : "border-line-strong focus:border-gold/60",
            )}
            data-testid="admin-rights-password"
          />
          <Button type="submit" tone="primary" disabled={!password || busy}>
            {!flow.ticket && <Fingerprint className="h-4 w-4" strokeWidth={1.7} aria-hidden />}
            <Swap>{busy ? "Waiting for your passkey" : words(flow.action).go}</Swap>
          </Button>
          <Button tone="quiet" disabled={busy} onClick={reset}>
            Cancel
          </Button>
        </div>
        {!flow.ticket && (
          <p className="text-[0.8rem] text-muted">Each try starts with a tap of your passkey.</p>
        )}
      </form>
    );
  } else if (flow.step === "working") {
    panel = (
      <p
        role="status"
        className="ar-rise rounded-xl border border-gold/30 bg-bg/60 p-4 text-[0.9rem]"
        data-testid="admin-rights-working"
      >
        <span className="tr-shimmer">{words(flow.action).busy}…</span>
      </p>
    );
  } else if (flow.step === "done") {
    panel = (
      <div
        role="status"
        className="ar-rise flex flex-wrap items-center gap-3 rounded-xl border border-live/40 bg-bg/60 p-4"
        data-testid="admin-rights-done"
      >
        <span className="flex min-w-0 flex-1 items-start gap-2 text-[0.9rem] text-live">
          <Tick />
          <span>
            {flow.message}
            {on && asked && asked.surface !== "plan" && " Ember is carrying on."}
          </span>
        </span>
        {back && (
          <Link
            to={back}
            className="inline-flex min-h-11 items-center rounded-lg border border-gold/40 px-4 text-[0.85rem] text-gold transition-colors duration-200 hover:bg-gold/10"
            data-testid="admin-rights-back"
          >
            Back to your conversation
          </Link>
        )}
      </div>
    );
  }

  return (
    <div
      ref={box}
      className={cx("space-y-4 rounded-xl", linked && "ar-flash")}
      data-testid="admin-rights"
      data-state={view.state}
    >
      {asked && asked.status === "waiting" && (
        <p
          className="rounded-lg border border-gold/40 bg-gold/10 px-3 py-2 text-[0.86rem] leading-relaxed text-ink"
          data-testid="admin-rights-asked"
        >
          Ember asked for this: <span className="text-gold">{asked.reason}</span>
        </p>
      )}
      <div className="flex items-start gap-3">
        {blocked ? (
          <span className="pt-1.5">
            <Tag tone="neutral">
              {blocked.kind === "not-linux" ? blocked.title : "Not available"}
            </Tag>
          </span>
        ) : (
          <Switch checked={on} onChange={toggle} label="Admin rights for Ember" />
        )}
        <div className="min-w-0 flex-1 pt-2">
          <p className="text-[0.9rem] leading-relaxed text-ink">
            Lets Ember make changes that need administrator rights on this computer, like files your
            account can&apos;t change, Compose projects and drive health. Every change still needs
            your approval and your passkey.
          </p>
          {!on && !blocked && view.state !== "paused" && view.needsPassword && (
            <p className="mt-1 text-[0.82rem] text-muted" data-testid="admin-rights-password-note">
              {ADMIN_RIGHTS_PASSWORD_NOTE}
            </p>
          )}
          <p
            className={cx("mt-1 text-[0.82rem]", on ? "text-live" : "text-muted")}
            aria-live="polite"
            data-testid="admin-rights-state"
          >
            {view.summary}
          </p>
        </div>
      </div>

      {blocked && (
        <div
          className="rounded-xl border border-amber/40 p-4 text-[0.86rem]"
          data-testid="admin-rights-blocked"
        >
          <p className="text-amber">{blocked.title}</p>
          <p className="mt-1 leading-relaxed text-muted">{blocked.detail}</p>
          {blocked.command && <Command text={blocked.command} />}
        </div>
      )}

      {view.lockedUntil && (
        <p role="alert" className="text-[0.84rem] text-bad" data-testid="admin-rights-locked">
          The computer&apos;s password was wrong too many times. You can try again after{" "}
          {new Date(view.lockedUntil).toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit",
          })}
          .
        </p>
      )}

      {panel}

      {problem && (
        <div role="alert" className="text-[0.86rem]" data-testid="admin-rights-problem">
          <p className="text-bad">{problem.text}</p>
          {problem.detail && (
            <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-line bg-bg/60 p-3 text-[0.76rem] whitespace-pre-wrap text-muted">
              {problem.detail}
            </pre>
          )}
          {problem.command && <Command text={problem.command} />}
        </div>
      )}
      {off.isError && (
        <p role="alert" className="text-[0.84rem] text-bad">
          Couldn&apos;t turn it off. Try again.
        </p>
      )}

      {view.state === "problem" && flow.step === "idle" && (
        <div
          className="rounded-xl border border-amber/40 p-4 text-[0.86rem]"
          data-testid="admin-rights-broken"
        >
          <ul className="list-disc space-y-1 pl-5 text-muted">
            {(view.problems ?? []).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          {!blocked && (
            <Button className="mt-3" onClick={() => setFlow({ step: "review", action: "repair" })}>
              Set it up again
            </Button>
          )}
        </div>
      )}

      {view.state === "paused" && !blocked && flow.step === "idle" && (
        <Button
          tone="quiet"
          onClick={() => {
            setProblem(undefined);
            setFlow({ step: "review", action: "remove" });
          }}
          data-testid="admin-rights-remove"
        >
          Remove the helper from this computer
        </Button>
      )}

      {on && view.scope && !reviewing && flow.step !== "password" && (
        <div className="space-y-2" data-testid="admin-rights-scope">
          <h4 className="flex items-center gap-2 text-[0.8rem] tracking-wide text-faint uppercase">
            <ShieldCheck className="h-4 w-4 text-live" strokeWidth={1.8} aria-hidden />
            What it includes
          </h4>
          <ul className="list-disc space-y-1 pl-5 text-[0.86rem] leading-relaxed text-ink">
            {scopeWords(scopeNow).map((w) => (
              <li key={w} className="break-words">
                {w}
              </li>
            ))}
            {view.scope.otherOperations.length > 0 && (
              <li className="break-words text-muted">
                Also set at the computer: {view.scope.otherOperations.join(", ")}
              </li>
            )}
          </ul>
          {view.trusted && (
            <p className="text-[0.8rem] leading-relaxed text-muted">
              {view.trusted.length
                ? `Its changes are approved with: ${view.trusted.map((k) => `${k.name} (id ending ${k.idEnd})`).join(", ")}. A passkey you add later counts after you remove the helper and turn this on again.`
                : "No passkey is trusted to approve its changes yet."}
            </p>
          )}
          {!blocked && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                onClick={() => {
                  setProblem(undefined);
                  setEditing(true);
                  setFlow({
                    step: "review",
                    action: "change",
                    scope: startScope(view),
                  });
                }}
                data-testid="admin-rights-change"
              >
                Change what&apos;s included
              </Button>
              <Button
                tone="quiet"
                onClick={() => {
                  setProblem(undefined);
                  setFlow({ step: "review", action: "remove" });
                }}
                data-testid="admin-rights-remove"
              >
                Remove the helper from this computer
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

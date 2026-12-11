import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../data/api";
import { useLocation } from "react-router";
import {
  VPN_LOGIN_PAGES,
  VPN_PROVIDERS,
  type HomelabNeed,
  type HomelabStep,
  type VpnProvider,
} from "@dragon-control/core";
import {
  useConfirmBuildStep,
  useHomelabBuild,
  useProposeBuildStep,
  useSaveBuildVpn,
  useTailscaleLink,
} from "../../data/plan";
import { Button, LinkButton, cx } from "../ui";
import { openApp } from "./BuildNext";
import { FormError } from "../../pages/auth/AuthFrame";
import { CopyPassword } from "./CopyPassword";
import { ApproveDialog, useApproveJob } from "../jobs/ApproveHere";
import { copyText } from "../../lib/clipboard";

/**
 * Build my plan, step by step (docs/design/BUILDER.md): every step in order with where it stands,
 * and, under a step, what the owner needs to do first. Nothing here installs anything by itself:
 * "Next step" makes the step a plan, and the plan waits for their approval like any other.
 */

const MARK: Record<HomelabStep["status"], { text: string; className: string }> = {
  done: { text: "Done", className: "text-live" },
  running: { text: "Under way", className: "text-gold" },
  "awaiting-approval": { text: "Waiting for your OK", className: "text-gold" },
  "needs-you": { text: "Needs you", className: "text-gold" },
  ready: { text: "Next", className: "text-ink" },
  failed: { text: "Didn't finish", className: "text-bad" },
  waiting: { text: "Later", className: "text-faint" },
};

const field =
  "mt-1 min-h-11 w-full rounded-lg border border-line-strong bg-bg px-3 text-[0.9rem] text-ink";

function Dot({ status }: { status: HomelabStep["status"] }) {
  return (
    <span
      aria-hidden
      className={cx(
        "mt-1.5 inline-block h-3 w-3 shrink-0 rounded-full border",
        status === "done" && "border-live bg-live",
        (status === "running" || status === "awaiting-approval") &&
          "animate-pulse border-gold bg-gold/60",
        status === "needs-you" && "border-gold",
        status === "ready" && "border-ink",
        status === "failed" && "border-bad bg-bad/40",
        status === "waiting" && "border-line-strong",
      )}
    />
  );
}

/** A command to paste into a terminal, with a Copy button. */
function CopyCommand({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      {/* Long commands scroll sideways: focusable, so a keyboard can scroll them too. */}
      <pre
        tabIndex={0}
        aria-label="Command"
        className="mt-2 overflow-x-auto rounded-lg border border-line bg-bg px-3 py-2 text-[0.78rem] text-ink focus-visible:outline-2 focus-visible:outline-gold"
      >
        {command}
      </pre>
      <Button
        tone="quiet"
        className="mt-1"
        onClick={() => void copyText(command).then(() => setCopied(true))}
      >
        {copied ? "Copied" : label}
      </Button>
    </>
  );
}

/**
 * Docker or Tailscale needs administrator rights: two ways, side by side, with the reason above
 * (the step's detail). Neither is pushed: the helper's fixed list and source are shown, and the
 * vendor's own commands are the other way.
 */
export function HelperNeed({ need }: { need: Extract<HomelabNeed, { kind: "helper" }> }) {
  // One button and the computer's own password box, where this PC's Hearth can do it (12-05, the
  // owner: a beginner should never go into a terminal and type a command).
  const q = useQuery({
    queryKey: ["app-window"],
    queryFn: () => api<{ app: boolean; helper?: boolean }>("GET", "/api/app-window"),
    staleTime: Infinity,
    retry: false,
  });
  const [asked, setAsked] = useState(false);
  const terminal = <TerminalWays need={need} />;
  if (q.data?.helper)
    return (
      <div className="mt-2 space-y-2" data-testid="helper-button">
        <Button
          tone="primary"
          onClick={() => {
            setAsked(true);
            window.location.href = "hearth://helper";
          }}
          data-testid="helper-install"
        >
          Install it: type your computer&apos;s password
        </Button>
        <p className="text-[0.82rem] leading-relaxed text-muted" aria-live="polite">
          {asked
            ? "Your computer's password box is open (it may be behind this window). Type the password you sign in to this computer with. This step carries on by itself once it's done."
            : "Your computer asks for its password once, in its own box. It sets up Hearth's admin helper, which can only install Docker and Tailscale, and only when you approve."}
        </p>
        <details className="text-[0.8rem] text-faint">
          <summary className="cursor-pointer hover:text-gold">Prefer a terminal?</summary>
          {terminal}
        </details>
      </div>
    );
  return terminal;
}

/** The two terminal ways: the helper's one command, or the vendor's own install. */
function TerminalWays({ need }: { need: Extract<HomelabNeed, { kind: "helper" }> }) {
  return (
    <div className="mt-2 grid gap-3 sm:grid-cols-2" data-testid="helper-choice">
      <section className="rounded-xl border border-line p-3" aria-label="Set up the admin helper">
        <h4 className="text-[0.86rem] font-medium text-ink">Set up the admin helper (once)</h4>
        <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
          A root service that runs only these operations, each time you approve one:
        </p>
        <ul className="mt-1 list-disc pl-5 text-[0.82rem] leading-relaxed text-muted">
          {need.helper.can.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
          It has no shell and runs no other commands.{" "}
          <a
            className="text-gold underline"
            href={need.helper.source}
            target="_blank"
            rel="noreferrer"
          >
            Its source
          </a>
          . Paste this in a terminal on this computer and type your password when asked:
        </p>
        <CopyCommand command={need.command} label="Copy the command" />
      </section>
      <section className="rounded-xl border border-line p-3" aria-label="Install it yourself">
        <h4 className="text-[0.86rem] font-medium text-ink">Or install it yourself</h4>
        <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
          The official commands, run once in a terminal on this computer (
          <a
            className="text-gold underline"
            href={need.yourself.docs}
            target="_blank"
            rel="noreferrer"
          >
            their instructions
          </a>
          ):
        </p>
        <CopyCommand command={need.yourself.commands.join("\n")} label="Copy the commands" />
        <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">{need.yourself.after}</p>
      </section>
    </div>
  );
}

export function VpnNeed({ provider: given }: { provider?: VpnProvider }) {
  const save = useSaveBuildVpn();
  const [provider, setProvider] = useState<VpnProvider>(given ?? "proton");
  const wireguardOnly = provider === "airvpn";
  const [type, setType] = useState<"openvpn" | "wireguard">("openvpn");
  const t = wireguardOnly ? "wireguard" : type;
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [file, setFile] = useState("");
  const custom = provider === "custom";
  const fileIsWg = /\[Interface\]/i.test(file);
  const fileAsksLogin = !fileIsWg && /^\s*auth-user-pass\s*$/m.test(file);
  return (
    <form
      className="mt-2 rounded-xl border border-line p-3"
      aria-label="Your VPN login"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          custom
            ? {
                provider,
                type: fileIsWg ? "wireguard" : "openvpn",
                config: file,
                ...(a ? { username: a } : {}),
                ...(b ? { password: b } : {}),
              }
            : t === "wireguard"
              ? { provider, type: t, privateKey: a, ...(b ? { addresses: b } : {}) }
              : { provider, type: t, username: a, password: b },
          {
            onSuccess: () => {
              setA("");
              setB("");
              setFile("");
            },
          },
        );
      }}
    >
      <p className="mb-2 text-[0.82rem] leading-relaxed text-muted">
        qBittorrent downloads only through your VPN. Its login goes straight into Secure Vault: your
        AI never sees it.
      </p>
      {/* The usual mix-up (11-22): the VPN app's sign-in is not the pair VPN connections use. */}
      {custom ? (
        <p className="mb-3 text-[0.84rem] leading-relaxed text-ink" data-testid="vpn-own-file">
          Any VPN works. In your VPN's account, look for <strong>manual setup</strong> (or
          WireGuard, or OpenVPN) and download its <strong>.conf</strong> or <strong>.ovpn</strong>{" "}
          file. Choose it here or paste what&apos;s in it. Before anything downloads, Hearth checks
          that it really protects qBittorrent.
        </p>
      ) : (
        <div
          className="mb-3 rounded-lg border border-gold/40 bg-gold/5 p-3 text-[0.84rem] text-ink"
          data-testid="vpn-login-where"
        >
          <p>
            This is <strong>not</strong> the username and password you sign in to{" "}
            {VPN_PROVIDERS[provider].name} with. {VPN_PROVIDERS[provider].name} gives VPN
            connections a separate pair
            {VPN_LOGIN_PAGES[provider]
              ? `: ${VPN_LOGIN_PAGES[provider]!.where}.`
              : " (often under OpenVPN or manual setup)."}
          </p>
          {VPN_LOGIN_PAGES[provider] && (
            <a
              href={VPN_LOGIN_PAGES[provider]!.url}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex min-h-10 items-center rounded-lg border border-gold px-3 text-[0.84rem] font-semibold text-gold"
            >
              Open {VPN_PROVIDERS[provider].name}&apos;s page for it
            </a>
          )}
          <p className="mt-2 text-[0.78rem] text-muted">Copy each one there and paste it here.</p>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[0.82rem] text-muted">
          Your VPN
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as VpnProvider)}
            className={field}
          >
            {(Object.keys(VPN_PROVIDERS) as VpnProvider[]).map((p) => (
              <option key={p} value={p}>
                {VPN_PROVIDERS[p].name}
              </option>
            ))}
          </select>
        </label>
        {custom && (
          <label className="block text-[0.82rem] text-muted sm:col-span-2">
            Your VPN&apos;s file (WireGuard .conf or OpenVPN .ovpn)
            <input
              type="file"
              accept=".conf,.ovpn,.txt"
              data-testid="vpn-file-pick"
              className="mt-1 block w-full text-[0.84rem] text-ink"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void f.text().then(setFile);
              }}
            />
            <textarea
              value={file}
              onChange={(e) => setFile(e.target.value)}
              rows={6}
              spellCheck={false}
              autoComplete="off"
              placeholder={"[Interface]\nPrivateKey = ...\n\n[Peer]\nEndpoint = ..."}
              data-testid="vpn-file"
              className={`${field} font-mono text-[0.8rem]`}
            />
          </label>
        )}
        {!wireguardOnly && !custom && (
          <label className="block text-[0.82rem] text-muted">
            Login type
            <select
              value={type}
              onChange={(e) => setType(e.target.value as "openvpn" | "wireguard")}
              className={field}
            >
              <option value="openvpn">Username and password (OpenVPN)</option>
              <option value="wireguard">WireGuard private key</option>
            </select>
          </label>
        )}
        {(!custom || fileAsksLogin) && (
          <label className="block text-[0.82rem] text-muted">
            {custom
              ? "OpenVPN username (this file asks for one)"
              : t === "wireguard"
                ? "WireGuard private key"
                : provider === "proton"
                  ? "OpenVPN / IKEv2 username"
                  : "OpenVPN username"}
            <input
              value={a}
              onChange={(e) => setA(e.target.value)}
              type={t === "wireguard" ? "password" : "text"}
              // Never the browser's saved login for Hearth (11-22: Chrome filled the owner's own
              // email and password here, and Gluetun got those instead of the VPN's login).
              name="vpn-login-user"
              autoComplete="off"
              data-lpignore="true"
              data-1p-ignore=""
              data-testid="vpn-user"
              className={field}
            />
          </label>
        )}
        {(!custom || fileAsksLogin) && (
          <label className="block text-[0.82rem] text-muted">
            {custom
              ? "OpenVPN password"
              : t === "wireguard"
                ? "Address (if your VPN gives one)"
                : provider === "proton"
                  ? "OpenVPN / IKEv2 password"
                  : "OpenVPN password"}
            <input
              value={b}
              onChange={(e) => setB(e.target.value)}
              type={t === "wireguard" ? "text" : "password"}
              name="vpn-login-secret"
              autoComplete="new-password"
              data-lpignore="true"
              data-1p-ignore=""
              data-testid="vpn-pass"
              className={field}
            />
          </label>
        )}
      </div>
      <Button
        tone="primary"
        type="submit"
        className="mt-3"
        disabled={
          save.isPending ||
          (custom ? !file.trim() || (fileAsksLogin && (!a || !b)) : !a || (t === "openvpn" && !b))
        }
      >
        {save.isPending ? "Saving…" : custom ? "Save my VPN file" : "Save my VPN login"}
      </Button>
      <FormError error={save.error} />
    </form>
  );
}

export function TailscaleNeed({ url: given }: { url?: string }) {
  const link = useTailscaleLink();
  const url = link.data?.url ?? given;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center rounded-lg bg-gold px-4 text-[0.88rem] text-bg hover:bg-gold-bright"
        >
          Sign in to Tailscale
        </a>
      )}
      <Button tone="quiet" disabled={link.isPending} onClick={() => link.mutate()}>
        {link.isPending ? "Getting a link…" : url ? "Get a new link" : "Get the sign-in link"}
      </Button>
      <p className="w-full text-[0.8rem] text-faint">
        Use a free Tailscale account. Then add the Tailscale app on your phone with the same
        account, and your apps open from anywhere.
      </p>
    </div>
  );
}

/**
 * A step that failed while its app runs and answers: Hearth's own check may be what failed
 * (11-22), so the owner can say it works. It is a plan they approve, and Hearth notes it.
 */
function ConfirmWorks({ step }: { step: HomelabStep }) {
  const confirm = useConfirmBuildStep();
  return (
    <div
      className="mt-2 rounded-xl border border-line p-3 text-[0.82rem]"
      data-testid="build-confirm-box"
    >
      <p className="leading-relaxed text-muted">
        {step.name} runs and answers on its address. If you open it and can sign in, Hearth&apos;s
        own check is what failed: tell Hearth it works and the build carries on.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button tone="primary" disabled={confirm.isPending} onClick={() => confirm.mutate(step.id)}>
          I checked it myself, it works: continue
        </Button>
        {step.url && (
          <Button tone="quiet" onClick={() => openApp(step.url!, step.id)}>
            Open {step.name}
          </Button>
        )}
        <CopyPassword app={step.id} />
      </div>
      <FormError error={confirm.error} />
    </div>
  );
}

export function BuildProgress({
  aiName,
  vpnAbove = false,
}: {
  aiName: string;
  /** The VPN login form is shown above, before the Build button (11-22): not again here. */
  vpnAbove?: boolean;
}) {
  const build = useHomelabBuild();
  const propose = useProposeBuildStep();
  const ap = useApproveJob();
  const b = build.data;
  const { hash } = useLocation();
  const loaded = Boolean(b);
  // A link to one step (#build-step-tailscale) lands on it, once the steps are on the page.
  useEffect(() => {
    if (!loaded || !hash.startsWith("#build-step-")) return;
    const el = document.getElementById(hash.slice(1));
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  }, [loaded, hash]);
  if (!b) return null;
  const next = b.steps.find((s) => s.id === b.next);
  return (
    <section
      className="rounded-2xl border border-line-strong p-5"
      aria-label="Building your homelab"
      data-testid="build-progress"
    >
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[1.05rem] text-ink">Building your homelab</h3>
        <span className="text-[0.8rem] text-faint">
          {b.steps.filter((s) => s.status === "done").length} of {b.steps.length} done
        </span>
      </div>
      <p className="mb-4 text-[0.84rem] leading-relaxed text-muted">
        One step at a time, each one only after you approve it. Your files are never moved or
        deleted.{b.drive ? ` Your movies and shows stay where they are, on ${b.drive}.` : ""}
      </p>
      {b.blocker && (
        <p className="mb-4 rounded-lg border border-gold/40 bg-gold/5 px-3 py-2 text-[0.86rem] text-ink">
          {b.blocker}
        </p>
      )}
      <ol className="space-y-3" data-testid="build-steps">
        {b.steps.map((s) => (
          <li
            key={s.id}
            id={`build-step-${s.id}`}
            tabIndex={-1}
            className="flex scroll-mt-24 gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-gold/60"
            data-testid={`build-step-${s.id}`}
            data-status={s.status}
          >
            <Dot status={s.status} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[0.95rem] text-ink">{s.name}</span>
                <span className={cx("text-[0.78rem]", MARK[s.status].className)}>
                  {MARK[s.status].text}
                </span>
              </div>
              <p className="text-[0.82rem] leading-relaxed text-muted">{s.detail ?? s.what}</p>
              {s.jobId && (s.status === "awaiting-approval" || s.status === "failed") && (
                <button
                  type="button"
                  onClick={() => ap.show(s.jobId!)}
                  className="text-[0.82rem] text-gold underline underline-offset-2"
                >
                  {s.status === "awaiting-approval" ? "Review and approve it" : "See what happened"}
                </button>
              )}
              {s.status === "needs-you" && s.need?.kind === "helper" && (
                <HelperNeed need={s.need} />
              )}
              {s.status === "needs-you" && s.need?.kind === "vpn-login" && !vpnAbove && (
                <VpnNeed {...(s.need.provider ? { provider: s.need.provider } : {})} />
              )}
              {/* The VPN turned the login down: the way past is right here, not elsewhere (11-22). */}
              {s.id === "qbittorrent" &&
                s.status === "failed" &&
                /turned down the VPN login|did not accept the WireGuard key/.test(
                  s.detail ?? "",
                ) && (
                  <VpnNeed
                    {...(b.downloads?.vpn && b.downloads.vpn in VPN_PROVIDERS
                      ? { provider: b.downloads.vpn as VpnProvider }
                      : {})}
                  />
                )}
              {s.status === "needs-you" && s.need?.kind === "open-app" && (
                <Button
                  tone="primary"
                  className="mt-2"
                  onClick={() => openApp((s.need as { url: string }).url, s.id)}
                >
                  {s.need.label}
                </Button>
              )}
              {s.status === "needs-you" && s.need?.kind === "open-app" && (
                <div className="mt-2">
                  <CopyPassword app={s.id} />
                </div>
              )}
              {s.status === "done" && s.url && (
                <button
                  type="button"
                  onClick={() => openApp(s.url!, s.id)}
                  className="mt-1 text-[0.82rem] text-gold underline underline-offset-2"
                >
                  Open {s.name}
                </button>
              )}
              {s.status === "done" && s.url && (
                <div className="mt-1.5">
                  <CopyPassword app={s.id} />
                </div>
              )}
              {s.status === "failed" && s.answering && <ConfirmWorks step={s} />}
              {s.status === "needs-you" && s.need?.kind === "tailscale-login" && (
                <TailscaleNeed {...(s.need.url ? { url: s.need.url } : {})} />
              )}
            </div>
          </li>
        ))}
      </ol>
      {b.notBuilt.length > 0 && (
        <p className="mt-4 text-[0.8rem] leading-relaxed text-faint">
          Not built by Hearth yet: {b.notBuilt.map((x) => `${x.name} (${x.why})`).join("; ")}
        </p>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        {b.conversationId && (
          <LinkButton to={`/ask/${encodeURIComponent(b.conversationId)}`} tone="outline">
            Back to {aiName}
          </LinkButton>
        )}
        {next && (
          <Button
            tone={b.conversationId ? "quiet" : "outline"}
            disabled={propose.isPending}
            onClick={() =>
              propose.mutate(next.id, {
                // The approval opens right here, so you never leave setup to give it.
                onSuccess: (j) => {
                  if (j.status === "awaiting-approval") ap.show(j.id);
                },
              })
            }
            data-testid="build-next"
          >
            {propose.isPending
              ? "Making the plan…"
              : next.status === "failed"
                ? `Try ${next.name} again`
                : `Next step: ${next.name}`}
          </Button>
        )}
        {propose.data?.status === "awaiting-approval" && (
          <button
            type="button"
            onClick={() => ap.show(propose.data!.id)}
            className="text-[0.86rem] text-gold underline underline-offset-2"
          >
            Review and approve it
          </button>
        )}
        {b.done && (
          <p role="status" className="text-[0.9rem] text-live">
            Everything in your plan is built.
          </p>
        )}
      </div>
      <FormError error={propose.error} />
      <ApproveDialog c={ap} />
    </section>
  );
}

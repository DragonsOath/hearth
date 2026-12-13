import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Download } from "lucide-react";
import { ApiError, api } from "../../data/api";
import { ConfirmIdentity } from "../../pages/auth/ConfirmIdentity";
import { Button } from "../ui";
import { copyText } from "../../lib/clipboard";

/** The logins Hearth made for the apps it set up (usernames and vault entries, no passwords). */
interface BuildLogin {
  app: string;
  name: string;
  username?: string;
  secretId: string;
}
export function useBuildLogins() {
  return useQuery({
    queryKey: ["build-logins"],
    queryFn: () => api<{ logins: BuildLogin[] }>("GET", "/api/plan/build/logins"),
    staleTime: 60_000,
  });
}

/** Clears what Hearth copied, if it is still what is on the clipboard (never someone's later copy). */
function clearLater(value: string, ms = 30_000) {
  setTimeout(() => {
    void navigator.clipboard
      ?.readText?.()
      .then((now) => (now === value ? copyText("") : undefined))
      .catch(() => undefined);
  }, ms);
}

/**
 * Copy password, beside each Open button for an app Hearth set up (11-29): a strong password per
 * app is only useful if signing in is one tap. It reveals just that app's password after you
 * confirm it's you (Secure Vault's own rule), copies it, and clears it again after 30 seconds.
 */
export function CopyPassword({ app, compact = false }: { app: string; compact?: boolean }) {
  const logins = useBuildLogins();
  const login = logins.data?.logins.find((l) => l.app === app);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  if (!login) return null;
  const copy = async () => {
    if (busy.current) return;
    busy.current = true;
    setError(undefined);
    try {
      const { value } = await api<{ value: string }>(
        "POST",
        `/api/vault/secrets/${encodeURIComponent(login.secretId)}/reveal`,
        {},
      );
      await copyText(value);
      clearLater(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 30_000);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setConfirming(true);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
    }
  };
  return (
    <span className="inline-flex max-w-full flex-col gap-1" data-testid="copy-password">
      <span className="inline-flex flex-wrap items-center gap-2">
        {login.username && !compact && (
          <span className="text-[0.82rem] text-muted">
            Username <span className="font-mono text-ink">{login.username}</span>
          </span>
        )}
        <Button tone="outline" onClick={() => void copy()} data-testid="copy-password-button">
          {copied ? (
            <Check strokeWidth={1.75} className="h-4 w-4 text-live" aria-hidden />
          ) : (
            <Copy strokeWidth={1.75} className="h-4 w-4" aria-hidden />
          )}
          {copied ? "Password copied" : "Copy password"}
        </Button>
      </span>
      {copied && (
        <span role="status" className="text-[0.76rem] text-faint">
          Paste it into {login.name}&apos;s sign-in. It clears from the clipboard in 30 seconds. Let
          your browser save it, and you won&apos;t need it again.
        </span>
      )}
      {confirming && (
        <ConfirmIdentity
          reason={`Confirm it's you to copy ${login.name}'s password.`}
          onConfirmed={() => {
            setConfirming(false);
            void copy();
          }}
        />
      )}
      {error && (
        <span role="alert" className="text-[0.78rem] text-bad">
          {error}
        </span>
      )}
    </span>
  );
}

/**
 * Every saved login in one file for a password manager (Chrome, Apple Passwords, Bitwarden,
 * 1Password and the rest import it), so each app's sign-in is saved before it is ever used.
 */
export function ExportLogins() {
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<{ count: number; skipped: number }>();
  const [error, setError] = useState<string>();
  const run = async () => {
    setError(undefined);
    try {
      const r = await api<{ csv: string; count: number; skipped: number }>(
        "POST",
        "/api/logins/export",
        {},
      );
      const url = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "hearth-logins.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setDone({ count: r.count, skipped: r.skipped });
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setConfirming(true);
      else setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="rounded-xl border border-line-strong p-4" data-testid="export-logins">
      <p className="text-[0.92rem] text-ink">Save every login in your password manager</p>
      <p className="mt-1 text-[0.8rem] text-muted">
        Downloads one file with each app&apos;s address, username and password. Import it in Chrome
        (Passwords, then Import), Apple Passwords, Bitwarden, 1Password or another manager, and
        every sign-in is filled in for you. The file holds your passwords in plain text, so delete
        it right after importing.
      </p>
      {confirming ? (
        <div className="mt-3">
          <ConfirmIdentity
            reason="Confirm it's you to download your logins."
            onConfirmed={() => {
              setConfirming(false);
              void run();
            }}
          />
        </div>
      ) : (
        <Button className="mt-3" onClick={() => void run()} data-testid="export-logins-button">
          <Download strokeWidth={1.75} className="h-4 w-4" aria-hidden /> Download my logins
        </Button>
      )}
      {done && (
        <p role="status" className="mt-2 text-[0.8rem] text-live" data-testid="export-logins-done">
          Downloaded {done.count} {done.count === 1 ? "login" : "logins"} as hearth-logins.csv.
          Import it, then delete the file.
          {done.skipped
            ? ` ${done.skipped} protected ${done.skipped === 1 ? "one was" : "ones were"} left out: unlock Secure Vault to include them.`
            : ""}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[0.8rem] text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

/** The download box on the plan page, once the build has made a login for some app. */
export function ExportBuildLogins() {
  const logins = useBuildLogins();
  if (!logins.data?.logins.length) return null;
  return (
    <div className="mt-6">
      <ExportLogins />
    </div>
  );
}

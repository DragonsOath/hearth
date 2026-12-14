import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { Fingerprint } from "lucide-react";
import { Button } from "../../components/ui";
import {
  passkeysSupported,
  useAddPasskey,
  useAuthStatus,
  useJoinHub,
  useSetup,
} from "../../data/auth";
import { useUpdateSettings } from "../../data/api";
import { AuthFrame, FormError, TextField } from "./AuthFrame";
import { RecoveryKeyPanel } from "./RecoveryKey";
import { LinkPc } from "./LinkPc";

type Step = "secure" | "recovery" | "passkey";
type Mode = "ask" | "new" | "link" | "join";

/**
 * The recovery key, kept in this tab only until "I have saved my recovery key" (12-13, the
 * chaotic-user pass): a refresh on that screen used to lose the only copy without a word.
 */
const KEPT = "hearth-setup-recovery";
const keptKey = () => {
  try {
    return sessionStorage.getItem(KEPT) ?? undefined;
  } catch {
    return undefined;
  }
};
const keep = (v: string | null) => {
  try {
    if (v) sessionStorage.setItem(KEPT, v);
    else sessionStorage.removeItem(KEPT);
  } catch {
    /* a private window: the reminder on Home and the welcome still covers it */
  }
};

/** After the account: the welcome, starting with connecting Ember's AI. */
const NEXT_NEW = "/welcome?step=where";

/** "Fingerprint" on phones, "Windows Hello" or similar on computers: keep it generic and plain. */
export function defaultPasskeyName(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "Android phone";
  if (/iPhone|iPad/i.test(ua)) return "iPhone or iPad";
  if (/Windows/i.test(ua)) return "Windows computer";
  if (/Macintosh/i.test(ua)) return "Mac";
  return "This device";
}

export function SetupPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const status = useAuthStatus();
  const setup = useSetup();
  const saved = useUpdateSettings();
  const addPasskey = useAddPasskey();
  const [kept] = useState(keptKey);
  const [step, setStep] = useState<Step>(kept ? "recovery" : "secure");
  const recoveryKey = setup.data?.recoveryKey ?? kept;
  const [code, setCode] = useState(params.get("code") ?? "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);
  // A new Hearth, or this PC joins one you already have (docs/design/ONE_ACCOUNT.md).
  // First: "Already have a Hearth account?" Linking needs only the Hearth API key.
  // The choice is in the address, so the browser's Back returns to "What are you setting up?"
  // instead of leaving Hearth (12-13).
  const asked = params.get("mode");
  const mode: Mode =
    asked === "new" || asked === "nas"
      ? "new"
      : asked === "link"
        ? "link"
        : params.get("join")
          ? "join"
          : "ask";
  const setMode = (m: Mode | "nas") =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (m === "ask") n.delete("mode");
      else n.set("mode", m);
      return n;
    });
  // "Set up a NAS": the next step opens with the NAS picked.
  const nasFirst = asked === "nas";
  const next = nasFirst ? `${NEXT_NEW}&where=nas` : NEXT_NEW;
  const [joinLink, setJoinLink] = useState(params.get("join") ?? "");
  const join = useJoinHub();

  if (join.data) {
    return (
      <AuthFrame eyebrow="Joined" title={`This PC is part of ${join.data.hubName}`}>
        <p className="mb-6 text-[0.9rem] leading-relaxed text-muted" role="status">
          Its projects and systems now show up in your Hearth. Use Hearth from there, on any device.
        </p>
        <a
          href={join.data.hubUrl}
          className="flex min-h-11 w-full items-center justify-center rounded-lg bg-gold px-4 text-[0.9rem] text-bg hover:bg-gold-bright"
        >
          Open your Hearth
        </a>
      </AuthFrame>
    );
  }

  if (mode === "ask" && step === "secure" && status.data && !status.data.claimed) {
    return (
      <AuthFrame eyebrow="Welcome" title="Welcome to Hearth" stage="account">
        <p className="mb-6 text-[0.95rem] leading-relaxed text-ink">What are you setting up?</p>
        <div className="space-y-3">
          <FirstChoice
            title="Set up a new Hearth"
            line="First time with Hearth. Next it asks whether you already have apps, or are starting fresh."
            onClick={() => setMode("new")}
            testId="setup-new"
          />
          <FirstChoice
            title="Connect to my existing Hearth"
            line="Premium members: you already use Hearth on another PC, and this PC joins it with your connect code."
            onClick={() => setMode("link")}
            testId="setup-link"
          />
          <FirstChoice
            title="Set up a NAS"
            line="Hearth runs here and looks after your NAS (Synology, TrueNAS, Unraid and the like)."
            onClick={() => setMode("nas")}
            testId="setup-nas"
          />
        </div>
        <p
          className="mt-5 rounded-xl border border-line p-3 text-[0.82rem] leading-relaxed text-muted"
          data-testid="setup-for-someone-else"
        >
          <span className="text-ink">Setting this PC up for someone else?</span> Choose{" "}
          <strong className="text-ink">Set up a new Hearth</strong> and let its owner make their own
          password. Then join it to your Hearth from Settings, PCs and devices, Join another Hearth,
          and hand it over when you&apos;re done. It stays theirs the whole time.
        </p>
        <p className="mt-3 text-[0.8rem] leading-relaxed text-faint">
          Nothing online is created: Hearth lives on your own computers.
        </p>
      </AuthFrame>
    );
  }

  // Stays up once linked (this PC then counts as set up) to say so and point to your Hearth.
  if (mode === "link" && step === "secure") {
    return (
      <AuthFrame eyebrow="Welcome" title="Link to your Hearth" stage="account">
        <LinkPc setupCode={params.get("code") ?? ""} onBack={() => setMode("ask")} />
      </AuthFrame>
    );
  }

  if (mode === "join" && step === "secure" && !status.data?.claimed) {
    return (
      <AuthFrame eyebrow="Welcome" title="Join your Hearth" stage="account">
        <p className="mb-6 text-[0.9rem] leading-relaxed text-muted">
          This PC joins a Hearth you already have. Get a join link there: PCs and devices, Link
          another Hearth.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            join.mutate({ link: joinLink.trim(), setupCode: code.trim() });
          }}
        >
          <TextField
            id="join-link"
            label="Join link"
            hint="Starts with your Hearth's address, like http://192.168.1.10:7600/join?code=..."
            value={joinLink}
            onChange={(e) => setJoinLink(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            required
          />
          <TextField
            id="setup-code"
            label="This PC's setup code"
            hint="Shown where Hearth was installed on this PC. It proves you are at it."
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            required
          />
          <Button tone="primary" type="submit" className="w-full" disabled={join.isPending}>
            {join.isPending ? "Joining" : "Join"}
          </Button>
          <FormError error={join.error} />
        </form>
        <Button tone="quiet" className="mt-4 w-full" onClick={() => setMode("new")}>
          Start a new Hearth instead
        </Button>
      </AuthFrame>
    );
  }

  // Already set up and not in the middle of setting it up: sign in instead.
  if (step === "secure" && !setup.data && status.data?.claimed) {
    return <Navigate to={status.data.signedIn ? "/" : "/login"} replace />;
  }

  if (step === "recovery" && recoveryKey) {
    return (
      <AuthFrame eyebrow="Step 2 of 3" title="Save your recovery key" wide stage="account">
        <RecoveryKeyPanel
          recoveryKey={recoveryKey}
          onDone={() => {
            keep(null);
            saved.mutate({ recoveryKeySaved: true });
            if (passkeysSupported()) setStep("passkey");
            else navigate(next, { replace: true });
          }}
          doneLabel={passkeysSupported() ? "Continue" : "Next: Your homelab"}
        />
      </AuthFrame>
    );
  }

  if (step === "passkey") {
    const done = addPasskey.data;
    return (
      <AuthFrame eyebrow="Step 3 of 3" title="Unlock with your fingerprint" stage="account">
        {done ? (
          <>
            <p className="mb-6 text-[0.9rem] leading-relaxed text-muted" role="status">
              {done.unlocksVault
                ? "Passkey added. It signs you in and unlocks protected secrets."
                : "Passkey added. It signs you in; your password unlocks protected secrets on this device."}
            </p>
            <Button
              tone="primary"
              className="w-full"
              onClick={() => navigate(next, { replace: true })}
            >
              Next: Your homelab
            </Button>
          </>
        ) : (
          <>
            <p className="mb-6 text-[0.9rem] leading-relaxed text-muted">
              Sign in with this device's fingerprint, face, or Windows Hello instead of typing your
              password. You can add more devices later in Settings.
            </p>
            <Button
              tone="primary"
              className="w-full"
              disabled={addPasskey.isPending}
              onClick={() => addPasskey.mutate(defaultPasskeyName())}
            >
              <Fingerprint strokeWidth={1.25} className="h-5 w-5" />
              {addPasskey.isPending ? "Waiting for your device" : "Add a passkey"}
            </Button>
            <Button
              tone="quiet"
              className="mt-3 w-full"
              onClick={() => navigate(next, { replace: true })}
            >
              Not now. Next: Your homelab
            </Button>
            <FormError error={addPasskey.error} />
          </>
        )}
      </AuthFrame>
    );
  }

  return (
    <AuthFrame eyebrow="Welcome" title="Secure Hearth" stage="account">
      <p className="mb-6 text-[0.9rem] leading-relaxed text-muted">
        First, make this installation yours. Nobody else on your network can use it once this is
        done.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (password !== confirm) {
            setMismatch(true);
            return;
          }
          setMismatch(false);
          setup.mutate(
            { code, password },
            {
              onSuccess: (r) => {
                keep(r.recoveryKey);
                setStep("recovery");
              },
            },
          );
        }}
      >
        <TextField
          id="setup-code"
          label="Setup code"
          hint="Shown where Hearth was installed. It proves you are at the machine."
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <TextField
          id="new-password"
          label="Password"
          type="password"
          hint="At least 12 characters. A short sentence is easy to remember and hard to guess."
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          minLength={12}
          required
        />
        <TextField
          id="confirm-password"
          label="Password again"
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          autoComplete="new-password"
          required
        />
        {mismatch && (
          <p role="alert" className="mb-4 text-[0.85rem] text-bad">
            The two passwords do not match.
          </p>
        )}
        <Button tone="primary" type="submit" className="w-full" disabled={setup.isPending}>
          {setup.isPending ? "Securing" : "Secure Hearth"}
        </Button>
        <FormError error={setup.error} />
      </form>
      <Button
        tone="quiet"
        className="mt-4 w-full"
        onClick={() => setMode("link")}
        data-testid="setup-join"
      >
        Already have Hearth on another PC? Link to it instead
      </Button>
    </AuthFrame>
  );
}

function FirstChoice({
  title,
  line,
  onClick,
  testId,
}: {
  title: string;
  line: string;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-20 w-full flex-col items-start gap-1 rounded-xl border border-line-strong p-4 text-left transition-colors hover:border-gold/60 focus-visible:border-gold"
      data-testid={testId}
    >
      <span className="text-[1.02rem] text-ink">{title}</span>
      <span className="text-[0.84rem] leading-relaxed text-muted">{line}</span>
    </button>
  );
}

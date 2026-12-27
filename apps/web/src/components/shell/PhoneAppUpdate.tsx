import { useState } from "react";
import { Download } from "lucide-react";
import { useHealth } from "../../useHealth";

/** The Hearth phone app this page runs in, and what it can do. Undefined in a browser. */
interface HearthAppBridge {
  version?: () => string;
  /** Since 0.135: downloads the new app and hands it to Android's own Update screen. */
  updateApp?: (url: string) => void;
}

function hearthApp(): HearthAppBridge | undefined {
  return (window as { HearthApp?: HearthAppBridge }).HearthApp;
}

/** "0.133.0" to [0, 133, 0]; undefined for anything else (a test build, "0.0.1-dev"). */
function parts(v: string | undefined): number[] | undefined {
  const m = v?.match(/^(\d+)\.(\d+)\.(\d+)$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Whether `app` is an older version than `hearth`. False when either is not a release. */
export function appIsOlder(app: string | undefined, hearth: string | undefined): boolean {
  const a = parts(app);
  const h = parts(hearth);
  if (!a || !h || (a[0] === 0 && a[1] === 0)) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== h[i]) return a[i]! < h[i]!;
  return false;
}

/** Hearth's own phone app for that version, from Hearth's releases. */
export function phoneAppUrl(version: string): string {
  return `https://github.com/DragonsOath/hearth/releases/download/v${version}/hearth-${version}-android.apk`;
}

/**
 * The phone app is older than this Hearth (owner 12-27: "it needs to be easy to update the app.
 * Instead you have to give me a link"). One tap: the app downloads the new version and Android
 * shows its own Update screen. An app from before that could do it opens the download instead.
 */
export function PhoneAppUpdate() {
  const app = hearthApp();
  const { state } = useHealth(5 * 60_000);
  const [started, setStarted] = useState(false);
  const mine = app?.version?.();
  const hearth = state.kind === "ready" ? state.report.version : undefined;
  if (!app || !hearth || !appIsOlder(mine, hearth)) return null;
  const url = phoneAppUrl(hearth);
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-t border-gold/30 bg-gold/5 px-4 py-2"
      data-testid="phone-app-update"
    >
      <p className="min-w-0 flex-1 basis-48 text-[0.82rem] leading-snug text-ink">
        {started
          ? "Downloading. Android will ask you to tap Update."
          : `This app is out of date (${mine}). Hearth is ${hearth}.`}
      </p>
      <button
        type="button"
        disabled={started}
        onClick={() => {
          setStarted(true);
          if (app.updateApp) app.updateApp(url);
          // An older app: the download opens in the phone's browser, then tap it to install.
          else window.location.href = url;
          window.setTimeout(() => setStarted(false), 20_000);
        }}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-gold px-3 text-[0.86rem] text-gold hover:bg-gold/10 disabled:opacity-60"
      >
        <Download className="h-4 w-4" aria-hidden /> Update app
      </button>
    </div>
  );
}

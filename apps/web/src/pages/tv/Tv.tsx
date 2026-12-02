import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { QrCode } from "../../components/devices/QrCode";
import { ApiError } from "../../data/api";
import {
  pollTvLink,
  startTvLink,
  useAuthStatus,
  type TvPollStatus,
  type TvStart,
} from "../../data/auth";
import { appHearthAddress, phoneApproveUrl } from "./approveUrl";
import { TvHome } from "./TvHome";

/**
 * Hearth on a TV (docs/design/TV_APP.md). Signed out, it shows a code and a QR: you approve it
 * on your phone and nothing is typed with the remote. Signed in, it opens the TV screens.
 */
export function TvPage() {
  const { data } = useAuthStatus();
  if (!data) return <TvFrame />;
  if (!data.claimed)
    return (
      <TvFrame>
        <TvMessage title="Hearth is not set up yet">
          Set Hearth up on a computer or phone first, then open it here again.
        </TvMessage>
      </TvFrame>
    );
  if (data.signedIn) return <TvHome />;
  return <TvSignIn />;
}

/** The ten-foot frame: dark, large type, safe margins for TVs that crop the edges. */
export function TvFrame({ children }: { children?: React.ReactNode }) {
  return (
    <main
      id="main"
      className="tv-root flex min-h-dvh flex-col bg-bg px-[5vw] py-[5vh] text-ink"
      aria-busy={children ? undefined : true}
    >
      {children}
    </main>
  );
}

function TvMessage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="m-auto max-w-[60vw] text-center">
      <h1 className="font-display text-[3.2vw] leading-tight text-ink">{title}</h1>
      <p className="mt-[2vh] text-[1.6vw] leading-relaxed text-muted">{children}</p>
    </div>
  );
}

type Phase =
  | { kind: "starting" }
  | { kind: "waiting"; link: TvStart }
  | { kind: "denied" }
  | { kind: "error"; message: string };

function TvSignIn() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const [round, setRound] = useState(0);
  const again = useRef<HTMLButtonElement>(null);

  // Start a request, then check every few seconds. A code that runs out is replaced by itself,
  // so a TV left on this screen always shows a working code.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = async () => {
      try {
        const link = await startTvLink();
        if (stopped) return;
        setPhase({ kind: "waiting", link });
        const check = async () => {
          if (stopped) return;
          let status: TvPollStatus;
          try {
            status = (await pollTvLink(link.deviceCode)).status;
          } catch {
            // A dropped connection: keep trying, the code is still good.
            status = "waiting";
          }
          if (stopped) return;
          if (status === "approved") {
            void queryClient.invalidateQueries({ queryKey: ["auth"] });
            return;
          }
          if (status === "denied") return setPhase({ kind: "denied" });
          if (status === "expired") return void start();
          timer = setTimeout(() => void check(), link.interval * 1000);
        };
        timer = setTimeout(() => void check(), link.interval * 1000);
      } catch (e) {
        if (stopped) return;
        setPhase({
          kind: "error",
          message:
            e instanceof ApiError && e.status === 403
              ? "A TV signs in at home or over Tailscale, not from the internet. Open Hearth here with its home or Tailscale address."
              : e instanceof Error
                ? e.message
                : "Hearth did not answer.",
        });
      }
    };
    void start();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [round, queryClient]);

  // The remote's OK lands on the one button there is.
  useEffect(() => {
    if (phase.kind === "denied" || phase.kind === "error") again.current?.focus();
  }, [phase.kind]);

  const approveUrl =
    phase.kind === "waiting" ? phoneApproveUrl(phase.link.approveUrl, appHearthAddress()) : "";

  return (
    <TvFrame>
      <header className="flex items-center gap-[1.5vw]">
        <img src="/brand/hearth-logo.webp" alt="Hearth" className="h-[7vh] w-auto" />
      </header>
      {phase.kind === "waiting" ? (
        <section
          className="m-auto grid w-full max-w-[85vw] grid-cols-[1fr_auto] items-center gap-[6vw]"
          data-testid="tv-sign-in"
        >
          <div>
            <h1 className="font-display text-[3.4vw] leading-tight">Sign in this TV</h1>
            <ol className="mt-[3vh] space-y-[1.6vh] text-[1.7vw] leading-snug text-muted">
              <li>1. Scan the code with your phone's camera.</li>
              <li>2. Check the code matches, and tap Approve.</li>
            </ol>
            <p className="mt-[4vh] text-[1.3vw] text-muted">Code on this TV</p>
            <p
              className="mt-[1vh] font-mono text-[5.5vw] leading-none tracking-[0.12em] text-gold"
              data-testid="tv-user-code"
              aria-label={`Code ${phase.link.userCode.split("").join(" ")}`}
            >
              {phase.link.userCode}
            </p>
            <p className="mt-[3vh] text-[1.2vw] text-muted">
              No camera? On a signed-in phone or computer, open{" "}
              <span className="text-ink">{new URL(approveUrl).host}/tv/approve</span> and enter the
              code. It changes every 10 minutes.
            </p>
          </div>
          <div className="rounded-2xl bg-white p-[1.2vw]">
            <QrCode
              text={approveUrl}
              size={Math.round(Math.min(window.innerHeight * 0.45, 420))}
              label="QR code to approve this TV on your phone"
            />
          </div>
        </section>
      ) : phase.kind === "starting" ? (
        <TvMessage title="Getting a code…">One moment.</TvMessage>
      ) : (
        <div className="m-auto text-center">
          <TvMessage title={phase.kind === "denied" ? "Turned down" : "Could not sign in"}>
            {phase.kind === "denied"
              ? "Someone turned this TV down on their phone. Start again to get a new code."
              : phase.message}
          </TvMessage>
          <button
            ref={again}
            type="button"
            onClick={() => {
              setPhase({ kind: "starting" });
              setRound((r) => r + 1);
            }}
            className="tv-focus mt-[4vh] rounded-full bg-gold px-[3vw] py-[1.6vh] text-[1.6vw] font-medium text-bg"
          >
            Start again
          </button>
        </div>
      )}
    </TvFrame>
  );
}

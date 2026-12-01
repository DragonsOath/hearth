import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Tv } from "lucide-react";
import { Button } from "../../components/ui";
import { useAuthStatus, useDecideTvLink, useTvLink } from "../../data/auth";
import { AuthFrame, FormError, TextField } from "./AuthFrame";
import { ConfirmIdentity } from "./ConfirmIdentity";

/**
 * Approving a TV (docs/design/TV_APP.md): the QR on the TV opens this page with its code, so
 * the phone shows which device is asking and one tap signs it in. Check the code matches the
 * TV before approving: that is what stops someone else's request riding on yours.
 */
export function TvApprovePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const status = useAuthStatus();
  const [code, setCode] = useState(params.get("code") ?? "");
  const [typed, setTyped] = useState(code);
  const [label, setLabel] = useState("Living room TV");
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<"approved" | "denied" | null>(null);
  const link = useTvLink(code);
  const decide = useDecideTvLink();

  if (done)
    return (
      <AuthFrame eyebrow="TV" title={done === "approved" ? "TV approved" : "TV turned down"}>
        <p className="mb-6 text-[0.9rem] leading-relaxed text-muted" data-testid="tv-approve-done">
          {done === "approved"
            ? `${label.trim() || "The TV"} signs in by itself in a few seconds. You can remove it any time from PCs and devices.`
            : "The TV was told no. Nothing was signed in."}
        </p>
        <Button tone="primary" onClick={() => navigate("/", { replace: true })}>
          Back to Hearth
        </Button>
      </AuthFrame>
    );

  const approve = () =>
    decide.mutate(
      { code, approve: true, label: label.trim() || undefined },
      {
        onSuccess: () => setDone("approved"),
        onError: (e) => {
          if (/Confirm it's you/.test(e.message)) setConfirming(true);
        },
      },
    );

  return (
    <AuthFrame eyebrow="TV" title="Sign in a TV">
      {!code || link.isError ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setCode(typed.trim());
          }}
        >
          <p className="mb-4 text-[0.9rem] leading-relaxed text-muted">
            Type the code shown on the TV.
          </p>
          <TextField
            id="tv-code"
            label="Code on the TV"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="ABCD-1234"
            data-testid="tv-approve-code"
          />
          <Button tone="primary" type="submit" disabled={!typed.trim()}>
            Find the TV
          </Button>
          {link.isError ? <FormError error={link.error} /> : null}
        </form>
      ) : !link.data ? (
        <p className="text-[0.9rem] text-muted" aria-busy="true">
          Finding the TV…
        </p>
      ) : (
        <div data-testid="tv-approve">
          <div className="mb-5 flex items-start gap-3 rounded-xl border border-line bg-bg/60 p-4">
            <Tv className="mt-0.5 size-5 shrink-0 text-gold" aria-hidden />
            <div className="text-[0.9rem] leading-relaxed">
              <p className="text-ink">A TV wants to sign in to Hearth.</p>
              <p className="text-muted">
                {link.data.device}. Code{" "}
                <span className="font-mono text-ink">{code.toUpperCase()}</span>: check it matches
                the TV screen.
              </p>
              <p className="mt-2 text-muted">
                A TV can ask Ember, see picks and ask for requests. Anything that changes your setup
                still waits for you to approve it.
              </p>
            </div>
          </div>
          <TextField
            id="tv-label"
            label="Call it"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={60}
            data-testid="tv-approve-label"
          />
          {confirming || (status.data && status.data.recentlyVerified === false) ? (
            <ConfirmIdentity
              reason="Confirm it's you to approve the TV."
              onConfirmed={() => {
                setConfirming(false);
                approve();
              }}
            />
          ) : (
            <div className="flex flex-wrap gap-3">
              <Button
                tone="primary"
                onClick={approve}
                disabled={decide.isPending}
                data-testid="tv-approve-yes"
              >
                Approve
              </Button>
              <Button
                onClick={() =>
                  decide.mutate({ code, approve: false }, { onSuccess: () => setDone("denied") })
                }
                disabled={decide.isPending}
              >
                Not me
              </Button>
            </div>
          )}
          {decide.isError && !confirming ? <FormError error={decide.error} /> : null}
        </div>
      )}
    </AuthFrame>
  );
}

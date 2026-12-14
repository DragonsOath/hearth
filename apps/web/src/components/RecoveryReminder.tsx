import { Link } from "react-router";
import { KeyRound } from "lucide-react";
import { useWorkspace } from "../data/api";

/**
 * The recovery key made with the account was never confirmed as saved: the setup screen was
 * refreshed or closed before "I have saved my recovery key" (12-13, the chaotic-user pass). It is
 * the only way back in after a forgotten password, so Hearth says so until a new one is made.
 */
export function RecoveryReminder({ className = "" }: { className?: string }) {
  const ws = useWorkspace();
  if (!ws.data?.recoveryKeyUnsaved) return null;
  return (
    <div
      role="status"
      className={`flex items-start gap-3 rounded-xl border border-warn/50 bg-warn/10 p-4 text-[0.88rem] leading-relaxed ${className}`}
      data-testid="recovery-reminder"
    >
      <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-warn" strokeWidth={1.6} aria-hidden />
      <p className="text-ink">
        Your recovery key was never saved. It is the only way back in if you forget your password.{" "}
        <Link to="/settings#security" className="text-gold underline">
          Make a new one now
        </Link>{" "}
        (Settings, Security, Replace recovery key) and keep it somewhere safe.
      </p>
    </div>
  );
}

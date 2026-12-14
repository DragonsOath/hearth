import { useSyncExternalStore } from "react";
import { WifiOff } from "lucide-react";
import { useHearthReachable } from "../data/api";

function useOnline() {
  return useSyncExternalStore(
    (l) => {
      window.addEventListener("online", l);
      window.addEventListener("offline", l);
      return () => {
        window.removeEventListener("online", l);
        window.removeEventListener("offline", l);
      };
    },
    () => navigator.onLine,
  );
}

/**
 * Lost touch with Hearth (12-13, the chaotic-user pass): this device went offline, or Hearth is
 * restarting. Said plainly, with what keeps going, so a page that can't update never pretends
 * everything is fine.
 */
export function ConnectionNotice() {
  const online = useOnline();
  const reachable = useHearthReachable();
  if (online && reachable) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-warn/40 bg-warn/10 px-4 py-2 text-[0.86rem] text-ink"
      data-testid="connection-notice"
    >
      <WifiOff className="h-4 w-4 shrink-0 text-warn" strokeWidth={1.6} aria-hidden />
      {online
        ? "Can't reach Hearth right now. It may be restarting. This page catches up by itself when it's back."
        : "This device is offline. Anything Hearth is doing keeps going on your server; this page catches up when you're back online."}
    </div>
  );
}

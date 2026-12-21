import { directReach, type DirectReach } from "../../auth/exposure";
import type { FindingDraft } from "../store";
import { MIN, type Analyzer } from "./types";

const WEEK = 7 * 24 * 60 * MIN;

/**
 * Hearth was reached straight from the internet, with no proxy in between (security checklist
 * F10). Usually a router port forward or UPnP rule the owner forgot. Said once, with the time and
 * port; the visitor's address is never kept.
 */
export function exposureAnalyzer(read: () => DirectReach | undefined = directReach): Analyzer {
  return {
    id: "security.internet-reach",
    source: "security",
    label: "Reached from the internet",
    intervalMs: 5 * MIN,
    async run({ environment }) {
      const seen = read();
      const drafts: FindingDraft[] = [];
      if (environment === "real" && seen && Date.now() - seen.last < WEEK) {
        const when = new Date(seen.last).toLocaleString();
        const port = seen.port ? `port ${seen.port}` : "Hearth's port";
        drafts.push({
          key: "exposure:reached-from-internet",
          kind: "recommendation",
          nature: "risk",
          signature: String(seen.first),
          severity: "high",
          title: "Hearth was reached straight from the internet",
          summary: `A device on the internet connected to Hearth directly, with no proxy in between, most recently at ${when}.`,
          why: "Hearth is meant to be reached at home, over Tailscale, or through a proxy you set up. A direct connection from the internet usually means a router port forward or UPnP rule you may not know about.",
          nextSteps: [
            `If you did not set this up, close ${port} on your router (port forwarding and UPnP).`,
            "To reach Hearth from outside, use Tailscale or a reverse proxy instead of opening the port.",
          ],
          evidence: [
            { label: "First seen", value: new Date(seen.first).toLocaleString() },
            { label: "Most recent", value: when },
            { label: "Connections", value: String(seen.count) },
          ],
          resources: [],
        });
      }
      return {
        status: "ok",
        // Behind Docker's bridge network or another NAT every connection looks local, so this
        // can only see what reaches Hearth's own socket.
        note: "Watches for connections from the internet straight to Hearth. Behind Docker's bridge network or other address translation, those can't be told apart from home.",
        drafts,
        covered: (key) => key.startsWith("exposure:"),
      };
    },
  };
}

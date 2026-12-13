import type { Run } from "../../investigation/checks";
import {
  kernelLogArgs,
  parseKernelLog,
  readNics,
  riskyNic,
  type HostFiles,
} from "../../investigation/readings";
import type { FindingDraft } from "../store";
import { DAY, HOUR, MIN, clock, type Analyzer } from "./types";

/**
 * Known problems (docs/design/INVESTIGATION.md): faults with a clear signature that most people
 * would never diagnose, watched for on the machine Hearth runs on, so Hearth finds them before
 * anyone has to describe a symptom. Each one was learned from a real incident.
 *
 * 1. A network card's send queue freezing (2026-12-11: a show kept stopping with a loading
 *    circle; Realtek RTL8125 on the r8169 driver). Signature: the card's tx_timeout counter
 *    rises, or the kernel logs "NETDEV WATCHDOG".
 */

/** A freeze counts as current for this long after the last sign of it. */
export const ACTIVE_MS = 30 * MIN;
/** Signs further apart than this are separate episodes. */
const EPISODE_GAP_MS = HOUR;
/** Two episodes in this window: it keeps happening, recommend the lasting fix. */
const REPEAT_WINDOW_MS = 7 * DAY;

interface Memo {
  txTimeouts?: Record<string, number>;
  lastSign?: Record<string, string>;
  episodes?: Record<string, string[]>;
  /** The kernel log is read from here on (UTC, journalctl's format). */
  kernelSince?: string;
}

const journalTime = (d: Date) => `${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;

export function knownProblemsAnalyzer(deps: {
  files: HostFiles;
  run: Run;
  /** Tests: run on any system (the readings are fake). */
  anyPlatform?: boolean;
}): Analyzer {
  return {
    id: "host.known-problems",
    source: "host",
    label: "Known hardware and driver faults",
    intervalMs: 5 * MIN,
    async run({ now, memo, environment }) {
      const covered = (key: string) => key.startsWith("known:");
      // Real installs only: sample data and tests have no hardware of their own to watch.
      if (environment !== "real") return { status: "off", drafts: [], covered: () => false };
      if (process.platform !== "linux" && !deps.anyPlatform)
        return {
          status: "off",
          note: "Watches network cards and the kernel log on Linux.",
          drafts: [],
          covered: () => false,
        };
      const was = (memo as Memo | null) ?? {};
      let nics;
      try {
        nics = await readNics(deps.files);
      } catch {
        return {
          status: "unavailable",
          note: "This machine doesn't list its network cards where Linux keeps them.",
          drafts: [],
          covered: () => false,
          memo: was,
        };
      }
      let kernelRead: boolean;
      let events: ReturnType<typeof parseKernelLog> = [];
      try {
        const r = await deps.run("journalctl", kernelLogArgs(was.kernelSince ?? "-24h"), 30_000);
        kernelRead = r.code === 0;
        events = parseKernelLog(r.out);
      } catch {
        kernelRead = false;
      }

      const txTimeouts: Record<string, number> = {};
      const lastSign = { ...was.lastSign };
      const episodes: Record<string, string[]> = {};
      const drafts: FindingDraft[] = [];
      for (const n of nics) {
        txTimeouts[n.name] = n.txTimeouts;
        const before = was.txTimeouts?.[n.name];
        const rose = before !== undefined && n.txTimeouts > before;
        const logged = events.filter((e) => e.kind === "nic-tx-timeout" && e.subject === n.name);
        const signAt = rose
          ? now
          : logged.length
            ? new Date(logged.at(-1)!.at ?? now.toISOString())
            : undefined;
        let eps = (was.episodes?.[n.name] ?? []).filter(
          (t) => now.getTime() - Date.parse(t) < REPEAT_WINDOW_MS,
        );
        if (signAt && !Number.isNaN(signAt.getTime())) {
          const prev = lastSign[n.name] ? Date.parse(lastSign[n.name]!) : undefined;
          if (prev === undefined || signAt.getTime() - prev > EPISODE_GAP_MS)
            eps = [...eps, signAt.toISOString()];
          if (prev === undefined || signAt.getTime() > prev)
            lastSign[n.name] = signAt.toISOString();
        }
        episodes[n.name] = eps;
        const risky = riskyNic(n);
        const last = lastSign[n.name];
        const active = last !== undefined && now.getTime() - Date.parse(last) < ACTIVE_MS;
        const resources = [{ kind: "host" as const, id: "local", name: n.name }];
        if (active) {
          const repeated = eps.length >= 2;
          drafts.push({
            key: `known:nic-tx-timeout:${n.name}`,
            kind: "problem",
            nature: "degraded",
            severity: "high",
            title: repeated
              ? `The network card ${n.name} keeps freezing`
              : `The network card ${n.name} froze`,
            summary: `Its send queue stopped ${clock(last!, now)}. While that happens, sending slows to a crawl: videos stop with a loading circle and remote access crawls, while downloads look fine.`,
            why: "Everything this server sends (streams, web pages, remote access) goes through this card. Receiving keeps working, so it looks like the TV or the app is at fault when it isn't.",
            nextSteps: [
              "Reset the network link: unplug the server's network cable for 10 seconds and plug it back in. Streams recover within seconds.",
              ...(repeated && risky
                ? [
                    `It has happened ${eps.length} times this week, so the lasting fix is worth it: ${risky.remedy}. Ask Ember to plan it.`,
                  ]
                : repeated
                  ? [
                      "It has happened more than once this week: ask Ember to look at the card's driver and firmware for a lasting fix.",
                    ]
                  : []),
            ],
            evidence: [
              {
                label: "Network card",
                value: `${n.name}${risky ? `, ${risky.card}` : ""} on the ${n.driver ?? "unknown"} driver`,
              },
              {
                label: "Send queue frozen (since the driver loaded)",
                value: `${n.txTimeouts} times`,
                at: now.toISOString(),
              },
              ...logged.slice(-2).map((e) => ({
                label: "Kernel log",
                value: e.line,
                ...(e.at ? { at: e.at } : {}),
              })),
              ...(eps.length > 1 ? [{ label: "Times this week", value: String(eps.length) }] : []),
            ],
            resources,
            signature: `nic-tx-timeout:${n.name}`,
          });
        } else if (risky && n.up) {
          drafts.push({
            key: `known:risky-nic:${n.name}`,
            kind: "observation",
            nature: "risk",
            severity: "low",
            title: `${n.name} is a network card known to freeze on Linux`,
            summary: `The ${risky.card} on the ${risky.driver} driver can stop sending under load, which makes videos pause. It's working now; Hearth watches it and will tell you if it happens.`,
            why: "Knowing ahead means a stalled stream gets the right fix in seconds instead of an evening of guessing.",
            nextSteps: [`If it ever freezes, the lasting fix is ${risky.remedy}.`],
            evidence: [
              { label: "Network card", value: `${n.name}: ${risky.card}, driver ${n.driver}` },
              {
                label: "Send queue frozen since the driver loaded",
                value: `${n.txTimeouts} times`,
              },
            ],
            resources,
          });
        }
      }
      return {
        status: kernelRead ? "ok" : "partial",
        ...(kernelRead
          ? {}
          : {
              note: "Hearth's account can't read the kernel log; network card counters are still watched.",
            }),
        drafts,
        covered,
        memo: { txTimeouts, lastSign, episodes, kernelSince: journalTime(now) } satisfies Memo,
      };
    },
  };
}

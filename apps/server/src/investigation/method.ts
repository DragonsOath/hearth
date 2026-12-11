/**
 * How Ember investigates "it's slow / it keeps stopping / it's broken" (docs/design/INVESTIGATION.md).
 * Learned from 2026-12-11: a show kept stopping, the investigation followed an old runbook
 * instead of the evidence, changed settings on guesses, and read the kernel log last. The
 * kernel log named the cause (the server's network card freezing) in one line.
 */

/** Plain-language complaints, the path they travel, and where to look first. */
export const SYMPTOM_MAP: { says: string; path: string; first: string }[] = [
  {
    says: "stopping, pausing, buffering, a loading circle, stuttering",
    path: "the player, the home network, the server's network card, the media server, its disk",
    first:
      "the media server's own sessions (bitrate, transcoding, throttling: app_api), check_my_setup while it plays (frozen network cards, resent data for the server and the media server's own network, pressure, kernel log), then the disk the file is on",
  },
  {
    says: "slow, laggy, takes forever, freezing up",
    path: "the machine itself: memory, disks, processor, network",
    first:
      "check_my_setup (pressure, swapping, the kernel log, network errors), then the busiest processes and containers (host_diagnose processes, resource_history)",
  },
  {
    says: "can't reach it, the page won't load, it's down",
    path: "the device, DNS, the reverse proxy and its certificate, the container, the app",
    first:
      "the service's container and health (get_service), its logs, the proxy and certificate, DNS (host_diagnose dns), listening ports",
  },
  {
    says: "downloads are stuck, nothing is downloading",
    path: "the request app, the indexers, the download client, the VPN",
    first:
      "torrent protection and the VPN, the download client's queue, the indexers' tests, the request app's queue and its errors",
  },
  {
    says: "it's broken, something's wrong (nothing more)",
    path: "everything",
    first: "check_my_setup, then ask one plain question about what they were doing",
  },
];

export const INVESTIGATION_METHOD = [
  "How to investigate a problem (the owner, 12-11: 'make self-hosting boring'; people say 'my movie keeps pausing', never 'my network card is freezing'). Work from the evidence, never from a remembered fix or a first theory:",
  "1. Understand. Read what they said for what it rules in and out (a downloaded file rules out the internet; 'lowering the quality didn't help' means something is badly broken, not just slow; 'the server itself is slow' points at the server). Ask at most one or two plain questions that change where you look: what were they doing, on which device, since when, is it everything or one thing, did anything change.",
  "2. Map the path the complaint travels (from the services, hosts and dependencies Hearth knows), using the symptom map below.",
  "3. Measure broadly, read only, before going deep anywhere: check_my_setup first (it includes the kernel log, network cards, resent data inside each container's own network, and pressure), then the checks the map names. For something that comes and goes, measure while it is happening. Change no setting, and never touch the owner's own devices (pausing or playing their TV, phone or player), without asking first.",
  "4. Narrow down and prove. Follow what stands out until one piece of evidence explains every symptom. A cause that explains only some of them is not the cause yet: say so and keep looking. State facts about their hardware only after checking them.",
  "5. Fix, the smallest safe step first, through plans the owner approves when it needs approval. If an earlier fix for the same complaint didn't hold, distrust it and investigate again.",
  "6. Check the same measurement again. Fixed means the number changed (for example resent data from 3% to almost none), not that the change went in.",
  "7. Learn: offer draft_report with the cause, the evidence that gave it away, the fix, how it was verified, and whether the cause was confirmed or inferred.",
  `Symptom map (where to start, not a recipe; known problems speed it up but never replace measuring):\n${SYMPTOM_MAP.map((s) => `- "${s.says}": path: ${s.path}. First: ${s.first}.`).join("\n")}`,
].join("\n");

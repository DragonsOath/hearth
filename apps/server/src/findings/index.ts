import type { BackupStatus } from "@dragon-control/core";
import { releasesAnalyzer } from "./analyzers/releases";
import type { ContainerTools } from "../actions/tools";
import type { DbHandle } from "../db/client";
import type { MonitorProbes } from "../monitor/probes";
import { appsAnalyzer } from "./analyzers/apps";
import { downloadsAnalyzer } from "./analyzers/downloads";
import { nearMissAnalyzer } from "./analyzers/near-misses";
import { lifecycleAnalyzer } from "./analyzers/crucible-lifecycle";
import { seedingAnalyzer } from "./analyzers/seeding";
import { blueprintAnalyzer } from "./analyzers/blueprint";
import { dockerAnalyzer } from "./analyzers/docker";
import { backupAnalyzer, hostAnalyzer } from "./analyzers/host";
import { incidentsAnalyzer } from "./analyzers/incidents";
import { knownProblemsAnalyzer } from "./analyzers/known-problems";
import { realRun } from "../admin/host";
import { hostFiles, type HostFiles } from "../investigation/readings";
import type { Run } from "../investigation/checks";
import { securityAnalyzer } from "./analyzers/security";
import { exposureAnalyzer } from "./analyzers/exposure";
import { storageAnalyzer } from "./analyzers/storage";
import { drivesAnalyzer } from "./analyzers/drives";
import { raidAnalyzer } from "./analyzers/raid";
import { FindingsEngine } from "./engine";
import { Findings } from "./store";

export { FindingsEngine } from "./engine";
export { Findings } from "./store";

/** Hearth's analyzers, in the order they run (cheap database reads first). */
export function createFindingsEngine(
  handle: DbHandle,
  deps: {
    probes: MonitorProbes;
    containers: ContainerTools;
    backups?: { status(): Promise<BackupStatus> };
    /** RAID arrays (Storage > RAID / Arrays). */
    raid?: () => Promise<import("@dragon-control/core").RaidReport>;
    /** Drive Health: each drive's report with its trends (undefined: not readable here). */
    drives?: () => Promise<import("@dragon-control/core").SmartReport[] | undefined>;
    /** What live seeding rules did that the owner hasn't seen (apps/service.ts). */
    seeding?: Parameters<typeof seedingAnalyzer>[0];
    /** The Lab Blueprint failing or going stale (blueprint/service.ts). */
    blueprint?: Parameters<typeof blueprintAnalyzer>[0];
    /** The machine Hearth runs on, for known hardware and driver faults (Linux, real installs). */
    host?: { files: HostFiles; run: Run };
  },
): FindingsEngine {
  return new FindingsEngine(handle, new Findings(handle), [
    incidentsAnalyzer(),
    appsAnalyzer(),
    downloadsAnalyzer(),
    nearMissAnalyzer(),
    lifecycleAnalyzer(),
    ...(deps.seeding ? [seedingAnalyzer(deps.seeding)] : []),
    releasesAnalyzer(),
    hostAnalyzer(),
    knownProblemsAnalyzer(deps.host ?? { files: hostFiles(), run: realRun }),
    dockerAnalyzer(deps.probes),
    storageAnalyzer(deps.probes),
    ...(deps.raid ? [raidAnalyzer(deps.raid)] : []),
    ...(deps.drives ? [drivesAnalyzer(deps.drives)] : []),
    ...(deps.backups ? [backupAnalyzer(deps.backups)] : []),
    ...(deps.blueprint ? [blueprintAnalyzer(deps.blueprint)] : []),
    securityAnalyzer(deps.containers),
    exposureAnalyzer(),
  ]);
}

import path from "node:path";
import { SERVER_ROOT } from "../config";
import type { Engine } from "../engine/service";
import type { RoomDocuments } from "../documents/store";
import { realSeats, seatHealth, type SeatPrograms } from "./runners";
import { Council, type CouncilJobs } from "./service";

/**
 * The Council on this Hearth: its seats run on the same Claude Code and Codex programs the
 * War Room found, and its work happens in War Room project folders. Under DC_FAKE_AGENT (tests)
 * the programs are a stand-in that answers the way the real ones do (fake-cli.cjs).
 */
export function setUpCouncil(o: {
  engine: Engine;
  dataDir: string;
  jobs?: CouncilJobs;
  fullAccess?: () => Promise<boolean>;
  fake?: boolean;
  /** Each Council's Documents (the owner's files, for every seat). */
  documents?: RoomDocuments;
  /** A seat asked for admin rights (admin/admin-rights.ts shows the owner the question). */
  askAdminRights?: (councilId: string, reason: string) => void;
}): Council {
  const standIn = (cli: string) => [path.join(SERVER_ROOT, "src", "council", "fake-cli.cjs"), cli];
  const programs = (): SeatPrograms =>
    o.fake
      ? {
          claude: process.execPath,
          codex: process.execPath,
          claudePre: standIn("claude"),
          codexPre: standIn("codex"),
        }
      : {
          claude: o.engine.engines["claude-code"]?.binary ?? null,
          codex: o.engine.engines.codex?.binary ?? null,
        };
  return new Council({
    db: o.engine.opts.db,
    projects: o.engine.projects,
    seats: realSeats(programs),
    health: seatHealth(programs),
    chatDir: path.join(o.dataDir, "council-chat"),
    ...(o.engine.opts.sessionStores ? { stores: o.engine.opts.sessionStores } : {}),
    ...(o.jobs ? { jobs: o.jobs } : {}),
    ...(o.fullAccess ? { fullAccess: o.fullAccess } : {}),
    ...(o.askAdminRights ? { askAdminRights: o.askAdminRights } : {}),
    ...(o.documents ? { documents: o.documents } : {}),
  });
}

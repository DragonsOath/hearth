import type { DashboardBriefing, Workspace } from "@dragon-control/core";
import { attentionIncidents } from "./format";

/**
 * What needs the owner, counted the same everywhere (Home's headline, the top bar, the
 * sidebar): incidents (live, so a new one counts at once), Hearth's other findings that need
 * attention, plans waiting for approval that no finding already shows, and text requests.
 */
/**
 * Where "N things need you" goes: Home's list of them. Incidents alone are on the Incidents
 * page, but findings and plans waiting for approval are not, so it opened to a page without them.
 */
export const NEEDS_YOU_HREF = "/#needs-you";

export function attentionItems(ws: Workspace, briefing: DashboardBriefing | undefined) {
  const incidents = attentionIncidents(ws);
  const all = [...(briefing?.attention ?? []), ...(briefing?.worthKnowing ?? [])];
  const byIncident = new Map(all.filter((f) => f.incidentId).map((f) => [f.incidentId!, f]));
  const findings = (briefing?.attention ?? []).filter((f) => !f.incidentId);
  const linkedJobs = new Set(all.map((f) => f.jobId).filter(Boolean));
  // A text request (the Request line) shows as its own card, with the poster and who asked; the
  // plan behind it is the same approval, so it is not listed a second time as a job.
  const textJobs = new Set(ws.textRequests?.jobIds ?? []);
  const jobs = ws.pendingJobs.filter((j) => !linkedJobs.has(j.id) && !textJobs.has(j.id));
  const texts = ws.textRequests?.waiting ?? 0;
  // Ember asked "Give me admin rights?" and waits for Yes or No.
  const adminRights = ws.adminRights?.waiting ?? 0;
  return {
    incidents,
    byIncident,
    findings,
    jobs,
    /** How many text requests wait on the owner (their cards are read from /api/text-requests). */
    texts,
    /** How many of Ember's requests for admin rights wait (read from /api/admin/rights). */
    adminRights,
    count: incidents.length + findings.length + jobs.length + texts + adminRights,
  };
}

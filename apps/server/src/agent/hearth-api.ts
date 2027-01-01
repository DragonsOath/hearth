import { randomBytes } from "node:crypto";

/**
 * Ember using Hearth itself (the owner, 2026-11-02: "Ember should be able to do anything inside
 * Hearth"): the hearth_api tool calls Hearth's own API inside the process, as the owner but
 * marked as Ember. The rules below are enforced where every request is signed in
 * (auth/routes.ts), so no tool, prompt or page can widen them:
 *
 * - Reads: anything, except sign-in, the vault, credentials, access keys, Premium codes, grants and
 *   licence keys, and the AI tool endpoint.
 * - Changes: only the owner's own Hearth content (projects and their tasks, to-dos, release
 *   watches, the Lair's panels and layouts, workspaces, findings, memory), and the draft of the
 *   automated rows lineup (LINEUP_DRAFT below: a draft is Hearth's own record and reaches no
 *   app). Settings, security, services, notifications, devices, updates and approving plans are
 *   not changed this way.
 * - Ember's session never counts as "it's you just now", so anything that needs the owner to
 *   confirm it is them is refused too.
 *
 * Everything else in Hearth (settings, services, notifications, panels' settings...) Ember changes
 * only through a plan the owner approves (the hearth-api-call step, the owner's OK of 2026-11-02),
 * run with EMBER_PLAN_SECRET under planRefusal(): never sign-in, the vault, credentials, keys,
 * Ember's own permissions (agents, Full access, autonomy, automatic repairs, host administration),
 * approving plans, Hearth updates, pairing PCs and devices, or restoring backups.
 */

/** Set on in-process requests only; the secret never leaves the process. */
export const EMBER_HEADER = "x-hearth-ember";
export const EMBER_SECRET = randomBytes(32).toString("base64url");

/** Never read or changed by Ember through this door. */
const NEVER = [
  /^\/api\/auth(\/|$)/,
  /^\/api\/vault(\/|$)/,
  /^\/api\/credentials(\/|$)/,
  /^\/api\/keys(\/|$)/,
  /^\/api\/mcp(\/|$)/,
  /^\/api\/test(\/|$)/,
  // Premium codes, grants and licence keys (11-13, Flint: "Ember can never create or see
  // codes"). Only the plain status (GET /api/premium) stays readable.
  /^\/api\/premium\/.+/,
  // What is inside the owner's files (12-20): Ember lists and finds files by name here, and reads
  // them only through its own file tools (masked, audited, within the host scope).
  /^\/api\/files\/(preview|open)(\/|$)/,
  // The Council (12-23): the owner's private background and transcripts, and its approvals, are
  // theirs alone. Their past chats with Claude Code and Codex are too.
  /^\/api\/council(\/|$)/,
  /^\/api\/engine\/sessions(\/|$)/,
  /^\/api\/engine\/projects\/[^/]+\/resume-from$/,
  // A room's Documents (12-24): the owner's own files, given to that room's agents only.
  /^\/api\/documents(\/|$)/,
  // The Request line (12-24): other people's texts, and approvals that are the owner's alone. A
  // text is something a stranger may have written, so Ember never reads the list. Ember sets the
  // Request line up from GET /api/request-line (no texts, no key) and request-line plan steps.
  /^\/api\/text-requests(\/|$)/,
  /^\/api\/text-relay(\/|$)/,
  // Notifications in the Hearth app (12-28): turning a phone on makes that phone's key, and a
  // key is the owner's alone. Ember changes what goes to a phone like any other destination
  // (What goes where), never the phone's key or its line of notifications.
  /^\/api\/notifications\/app(\/|$)/,
  /^\/api\/app-notify(\/|$)/,
  // Admin rights for Ember (12-25): the switch, its passkey tap and the computer's password are
  // the owner's alone. Ember asks through her own tool (request_admin_rights) and never comes here.
  /^\/api\/admin\/rights(\/|$)/,
];

/** The owner's own Hearth content: Ember may add to, change and remove it when asked. */
const CHANGES = [
  /^\/api\/projects(\/|$)/,
  /^\/api\/todos(\/|$)/,
  /^\/api\/watches(\/|$)/,
  // Briefs and watches (11-13): they only send messages; a change to a system is still a plan.
  /^\/api\/briefs(\/|$)/,
  /^\/api\/desk(\/|$)/,
  /^\/api\/workspaces(\/|$)/,
  /^\/api\/findings(\/|$)/,
  /^\/api\/memory(\/|$)/,
  // The Lab Blueprint's notes: things Hearth can't see, written into the blueprint.
  /^\/api\/blueprint\/notes$/,
  // The Crucible's suggested rules (11-18): Ember translates the owner's own words into a rule
  // the panel shows; the owner adds or dismisses it, and Save is still an approved plan.
  /^\/api\/crucible\/suggestions(\/|$)/,
  // Checking a torrent app's VPN protection again (12-10): it only looks, from inside its network.
  /^\/api\/torrent-protection\/[^/]+\/check$/,
  // Shared Vault's setup (12-21, part E): checking outside access's names (public DNS and HTTPS)
  // and describing its steps only look; setting it up is still the plan the owner approves.
  /^\/api\/shared-vault\/outside\/(names|steps)$/,
];

export type HearthMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Set beside EMBER_HEADER on Ember's own requests: the conversation she is working in, so a sheet
 * she edits can show beside it (the automated rows lineup, app.ts). Read only on a request that
 * carried EMBER_SECRET, so nothing outside the process can set it.
 */
export const EMBER_CONVERSATION_HEADER = "x-hearth-ember-conversation";

/** A lineup row's id as Hearth makes them (core newRowId). */
const ROW = "ar-[a-z0-9]{4,20}";

/**
 * The draft of the Ember Automated Rows lineup (12-31, the owner: "add 6 rows to my lineup" took
 * a plan per edit, and the only real gate is the change on Plex). Ember edits the draft directly,
 * like the owner's other content: each of these only rewrites the draft Hearth keeps (and its
 * undo list, or which conversation the lineup's sheet shows beside). None of them sends anything
 * to Plex: they read the library to pick titles, nothing more (apps/auto-rows.ts edit()).
 *
 * An exact list of method and address, on this Hearth only, so a new lineup route is out of
 * Ember's direct reach until it is added here on purpose. Not here, on purpose, because each
 * changes what is on Plex, what Hearth does on its own, or whether the feature is on:
 * enable, disable, approve (the plan that publishes), refresh-now, pause, resume, schedule,
 * rollback, conversation. Those stay a plan the owner approves, or the owner's own button.
 * A plan made from an earlier draft is refused when it runs (the draft's version no longer
 * matches), so an edit here never changes what an approval already shown puts on Plex.
 */
const LINEUP_DRAFT: { method: HearthMethod; path: RegExp }[] = [
  // The whole draft, checked like any edit.
  { method: "PUT", path: /^\/api\/home-rows\/auto\/draft$/ },
  // Add a row; change one (name, size, pin, schedules, source); remove one.
  { method: "POST", path: /^\/api\/home-rows\/auto\/rows$/ },
  { method: "PUT", path: new RegExp(`^/api/home-rows/auto/rows/${ROW}$`) },
  { method: "DELETE", path: new RegExp(`^/api/home-rows/auto/rows/${ROW}$`) },
  // A different idea, different titles, hand-picked or vetoed titles, in or out of a library.
  {
    method: "POST",
    path: new RegExp(`^/api/home-rows/auto/rows/${ROW}/(replace|refresh|titles|libraries)$`),
  },
  // Order within a library, a starting lineup, a library in or out, undo, back to what is live,
  // and showing the lineup's sheet beside the conversation.
  {
    method: "POST",
    path: /^\/api\/home-rows\/auto\/(order|surprise|libraries|undo|discard|show)$/,
  },
];

/** Whether this is one of the lineup draft's edits (the exact method and address). */
export const isLineupDraftEdit = (method: string, url: string) => {
  const path = url.split("?")[0]!;
  return LINEUP_DRAFT.some((d) => d.method === method && d.path.test(path));
};

/**
 * The address a request reaches: one sent through another PC's link (/api/on/<pc>/vault/...) is
 * that PC's /api/vault/..., so the same rules apply to it as to this Hearth's own.
 */
function reached(path: string): string {
  return path.replace(/^\/api\/on\/[^/]+(?=\/)/, "/api");
}

/** Set on a plan step's in-process request (hearth-api-call), after the owner approved it. */
export const EMBER_PLAN_SECRET = randomBytes(32).toString("base64url");

/** Never changed by a plan either: Ember's own permissions, approvals, updates, new access. */
/**
 * Security settings (Settings > Security, and the network facts behind them): Ember may read them
 * to explain and recommend, never change them, not even through a plan the owner approves. An AI
 * never decides its own permissions (12-21).
 */
const SECURITY = /^\/api\/security(\/|$)/;

const PLAN_NEVER = [
  ...NEVER,
  SECURITY,
  /^\/api\/jobs(\/|$)/,
  /^\/api\/plan(\/|$)/,
  /^\/api\/actions(\/|$)/,
  /^\/api\/updates(\/|$)/,
  /^\/api\/agent(\/|$)/,
  /^\/api\/engine(\/|$)/,
  /^\/api\/autonomy(\/|$)/,
  /^\/api\/jurisdiction(\/|$)/,
  /^\/api\/admin(\/|$)/,
  /^\/api\/owner(\/|$)/,
  /^\/api\/pcs(\/|$)/,
  /^\/api\/devices(\/|$)/,
  /^\/api\/demo(\/|$)/,
  // Backups and their keys. Bringing back a removed system, watch or memory is not a restore of
  // a backup: those routes are ordinary undo, and plans may use them.
  /^\/api\/backups(\/|$)/,
  // The Lab Blueprint's folder, key, updates, key test and import are the owner's alone. Ember
  // reads the blueprint and writes notes, nothing else.
  /^\/api\/blueprint(\/(setup|update|test-key|import)(\/|$)|$)/,
  // Copying another Hearth's layout takes that Hearth's API key: typed by the owner only.
  /^\/api\/layout\/(share|preview|copy)(\/|$)/,
];

/**
 * What an approved plan may change: an allow list (12-20, the owner), so a new part of Hearth is
 * out of a plan's reach until it is added here. Hearth's settings (minus PERMISSION_SETTINGS), the
 * apps it watches, notifications, dashboards and layouts, and the owner's own content. Not here,
 * on purpose: the owner's own browser and sign-ins (browser, logins, captures), files on disk
 * (storage, importer, attachments; plans use their own typed steps for files), adding systems
 * (discovery), the AI's own spending and look (ai), and Hearth's machinery (incidents, monitor,
 * work, history, setup-check, getting-started, talk, tv).
 */
const PLAN_MAY = [
  /^\/api\/(settings|services|notifications|home|home-rows|layout|desk|workspaces|projects|todos|watches|briefs|findings|memory|crucible|recommend|movie-nights|premieres|media-announce|players|download-health|torrent-protection|paid-indexers|catalog|voice)(\/|$)/,
  /^\/api\/blueprint\/notes$/,
];

/** Settings a plan may not set: they decide what Hearth and Ember may do on their own. */
const PERMISSION_SETTINGS = ["liveRepairs"];

/** Why a plan step may not make this request, or undefined when it may (once approved). */
export function planRefusal(method: string, url: string, body?: string): string | undefined {
  const path = url.split("?")[0]!;
  // Any escape (%76ault is /api/vault once Fastify decodes it) would slip past the lists, which
  // match the address as written; Hearth's own addresses never need one (12-19).
  if (!path.startsWith("/api/") || /\.\.|\/\/|\\|%/.test(path))
    return "That is not one of Hearth's addresses.";
  if (method === "GET") return "A plan step only changes things; read with hearth_api instead.";
  if (PLAN_NEVER.some((r) => r.test(path) || r.test(reached(path))))
    return "Not even with your approval: sign-in, the vault, keys, Ember's own permissions, approving plans, updates, pairing and backups stay yours alone, on the screen.";
  if (!PLAN_MAY.some((r) => r.test(reached(path))))
    return "A plan can change Hearth's settings, apps, notifications, dashboards and the owner's own content. This part of Hearth isn't one a plan can change: the owner does it on the screen.";
  if (reached(path) === "/api/settings" && body) {
    try {
      const keys = Object.keys(JSON.parse(body) as Record<string, unknown>);
      const bad = keys.filter((k) => PERMISSION_SETTINGS.includes(k));
      if (bad.length)
        return `Not even with your approval: ${bad.join(", ")} decides what Hearth may do on its own. Change it in Settings.`;
    } catch {
      return "The body is not valid JSON.";
    }
  }
  return undefined;
}

/**
 * Why Ember may not make this request, or undefined when it may. `exists` false (no route at that
 * address and method): only the never-list refuses; anything else answers "not found" with the
 * methods the address takes, rather than sending Ember into a plan that can only fail (11-15).
 */
export function emberRefusal(method: string, url: string, exists = true): string | undefined {
  const path = url.split("?")[0]!;
  // Any escape (%76ault is /api/vault once Fastify decodes it) would slip past the lists, which
  // match the address as written; Hearth's own addresses never need one (12-19).
  if (!path.startsWith("/api/") || /\.\.|\/\/|\\|%/.test(path))
    return "That is not one of Hearth's addresses.";
  if (NEVER.some((r) => r.test(path) || r.test(reached(path))))
    return "Sign-in, the vault, credentials, access keys and Premium codes and grants are the owner's alone: Ember never reads or changes them.";
  if (!exists || method === "GET" || method === "HEAD") return undefined;
  if (SECURITY.test(path) || SECURITY.test(reached(path)))
    return "Security settings are the owner's to change, in Settings, Security. Ember can explain them and recommend a change, never make one.";
  if (CHANGES.some((r) => r.test(reached(path)))) return undefined;
  if (isLineupDraftEdit(method, path)) return undefined;
  if (/^\/api\/home-rows\/auto(\/|$)/.test(reached(path)))
    return 'Not changed directly: this puts the automated rows on Plex, or turns them on, off or on a schedule, so the owner approves it. You edit the draft directly (hearth_help "automated rows" lists the addresses); when it is ready, tell the owner to press Approve & enable or Apply changes in the lineup. Anything else here goes through propose_job: one hearth-api-call step (serviceId "hearth", params method, path, body, why).';
  return 'Not changed directly: this part of Hearth changes only through a plan the owner approves. Propose it with propose_job: one hearth-api-call step (serviceId "hearth", params method, path, body, why).';
}

/**
 * The methods Hearth takes at the address Ember asked for, when it is a real address asked with
 * the wrong method (11-15: Ember sent PATCH /api/home-rows/<id>, which only takes PUT and DELETE,
 * got a bare "not found" with no near match, and gave up on the saved row).
 */
export function methodsAt(
  routes: readonly { method: string; url: string }[],
  path: string,
): string[] {
  const want = path.split("?")[0]!;
  const found = new Set<string>();
  for (const r of routes) {
    if (r.method === "HEAD" || !r.url.startsWith("/api/")) continue;
    const pattern = r.url
      .split("/")
      .map((part) =>
        part.startsWith(":")
          ? "[^/]+"
          : part === "*"
            ? ".*"
            : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("/");
    if (new RegExp(`^${pattern}$`).test(want)) found.add(r.method);
  }
  return [...found].sort();
}

/**
 * Hearth's real addresses closest to one Ember guessed (11-14: it asked for /api/storage/history,
 * got "not found", answered from a snapshot, and elsewhere read Hearth's source code to find an
 * address). Scored by the words the two share, so /api/storage/history finds /api/storage-center.
 */
export function closestRoutes(
  routes: readonly { method: string; url: string }[],
  method: string,
  guess: string,
  max = 8,
): string[] {
  const words = (p: string) =>
    p
      .split("?")[0]!
      .toLowerCase()
      .split(/[/\-_.]+/)
      .filter((w) => w && w !== "api" && !w.startsWith(":"));
  const want = words(guess);
  if (!want.length) return [];
  const seen = new Set<string>();
  return routes
    .filter((r) => r.method === method && r.url.startsWith("/api/"))
    .filter((r) => !seen.has(r.url) && seen.add(r.url))
    .map((r) => {
      const have = words(r.url);
      let score = 0;
      for (const w of want) {
        if (have.includes(w)) score += 2;
        else if (w.length > 3 && have.some((h) => h.startsWith(w) || w.startsWith(h))) score += 1;
      }
      // The first word (the feature) counts most; shorter addresses first on a tie.
      if (have[0] && have[0] === want[0]) score += 2;
      return { url: r.url, score, len: have.length };
    })
    .filter((r) => r.score >= 2)
    .sort((a, b) => b.score - a.score || a.len - b.len || a.url.localeCompare(b.url))
    .slice(0, max)
    .map((r) => r.url);
}

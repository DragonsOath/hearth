import type { EditTarget } from "./EditProject";

/**
 * Delete project, from a project's edit window (12-24, the owner): what each kind of project asks
 * the server, what the confirm says goes and stays, and the steps of the two-press confirm. Kept
 * apart from the dialog so each part is tested on its own (projectDelete.test.ts).
 */

/** Where the delete goes: Hearth's own API, or the War Room on the PC the project lives on. */
export type DeleteRequest =
  { via: "api"; path: string } | { via: "war-room"; path: string; on?: string };

export function deleteRequest(target: EditTarget): DeleteRequest {
  if (target.kind === "lair")
    return { via: "api", path: `/api/projects/${encodeURIComponent(target.id)}` };
  // A Council's shared folder is a War Room project on this Hearth: the Council goes with it.
  if (target.council)
    return {
      via: "api",
      path: `/api/council/${encodeURIComponent(target.council.id)}/project`,
    };
  // Its own route (never the War Room's delete for good, which removes the folder).
  return {
    via: "war-room",
    path: `projects/${encodeURIComponent(target.slug)}/keep-files`,
    ...(target.pc ? { on: target.pc } : {}),
  };
}

/** What the confirm lists: what leaves Hearth, and what is not touched. Plain and true. */
export function deleteCopy(target: EditTarget): { goes: string[]; stays: string[] } {
  const card = "The project card on Home";
  // (Only a War Room project and a Council have a Documents section.)
  const docs = "Hearth's copies of its Documents";
  if (target.kind === "lair")
    return {
      goes: [card, "Its checklist and its chats with Ember"],
      stays: [
        "Files on your drives",
        "Notes it saved to memory, and its plan history",
        "Your Claude and Codex chat histories",
        "Anything outside Hearth",
      ],
    };
  if (target.council)
    return {
      goes: [card, "The Council's room, its team and their chats", docs],
      stays: [
        "Its folder and every file in it",
        "Your Claude and Codex chat histories",
        "Anything outside Hearth",
      ],
    };
  return {
    goes: [card, "Its War Room chat, tasks and saved sessions", docs],
    stays: [
      "Its folder and every file in it",
      "Your Claude and Codex chat histories",
      "Anything outside Hearth",
    ],
  };
}

/** A failure in plain words. The server's own message is plain already; a missing route is not. */
export function deleteFailure(target: EditTarget, err: unknown): string {
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 404 && target.kind === "war-room" && !target.council && target.pc)
    return "The Hearth on that PC is older and can't delete a project from here yet. Update it, then try again.";
  if (status === 404) return "It was already deleted. Close this window and Home will catch up.";
  const msg = err instanceof Error ? err.message.trim() : "";
  return msg || "It could not be deleted. Nothing was removed.";
}

/** The confirm's steps: closed, asking (Cancel focused), deleting, or asking again after a failure. */
export type DeleteState =
  | { step: "closed" }
  | { step: "asking"; error?: string; tries: number }
  | { step: "deleting"; tries: number };

export type DeleteEvent =
  | { type: "open" }
  | { type: "cancel" }
  | { type: "confirm" }
  | { type: "failed"; error: string }
  | { type: "done" };

/**
 * Only "confirm" while asking deletes, so the first press (open) never does. A failure goes back
 * to asking with its message and the project kept; nothing closes until the delete succeeded.
 */
export function deleteFlow(s: DeleteState, e: DeleteEvent): DeleteState {
  switch (e.type) {
    case "open":
      return s.step === "closed" ? { step: "asking", tries: 0 } : s;
    case "cancel":
      return s.step === "deleting" ? s : { step: "closed" };
    case "confirm":
      return s.step === "asking" ? { step: "deleting", tries: s.tries + 1 } : s;
    case "failed":
      return s.step === "deleting" ? { step: "asking", error: e.error, tries: s.tries } : s;
    case "done":
      return { step: "closed" };
  }
}

/**
 * Whether the owner is in Hearth right now (12-29: "I don't want a notification on Discord every
 * time Ember asks me for something"). A signed-in page asks Hearth for something every few seconds
 * while it is open and in front (a page in the background stops asking), so a request from the
 * owner's session in the last two minutes means they will see the question in Hearth itself.
 */
export const PRESENT_MS = 2 * 60_000;

let seenAt = 0;

/** The owner's signed-in page asked for something. */
export function markOwnerSeen(now = Date.now()): void {
  seenAt = now;
}

/** The owner was in Hearth within the last two minutes. */
export function ownerInHearth(now = Date.now()): boolean {
  return now - seenAt < PRESENT_MS;
}

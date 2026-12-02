/**
 * Sessions limited to one screen (a paired home tablet; a TV): the request hook in auth/routes.ts
 * keeps them to their own routes. WebSocket upgrades never pass through that hook, so socket
 * handlers must ask this too: only a full session may open the War Room's live connection, its
 * terminals, or a browser socket to another PC.
 */
export const LIMITED_SESSION_METHODS: readonly string[] = ["home", "tv"];

export function isFullSession(session: unknown): boolean {
  if (!session || typeof session !== "object") return false;
  const method = (session as { method?: unknown }).method;
  return typeof method === "string" && !LIMITED_SESSION_METHODS.includes(method);
}

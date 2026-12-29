import type { APIRequestContext } from "@playwright/test";

/**
 * Every stand-in Sonarr (and request app) a test adds answers from the same stand-in, so one that
 * an earlier test left behind looks like a second Sonarr holding the same shows. A test that
 * needs to know which Sonarr a plan acts on pauses the others for its duration: Hearth leaves a
 * paused system alone. `resumeOthers` puts them back.
 */
export async function pauseOthers(request: APIRequestContext, mine: string[]): Promise<string[]> {
  const ws = (await (await request.get("/api/workspace")).json()) as {
    services: { id: string; localUrl?: string }[];
  };
  const others = ws.services
    .filter((s) => !mine.includes(s.id) && /:(8989|8990|5055)\/?$/.test(s.localUrl ?? ""))
    .map((s) => s.id);
  for (const id of others)
    await request.put(`/api/services/${id}/lifecycle`, { data: { lifecycle: "paused" } });
  return others;
}

export async function resumeOthers(request: APIRequestContext, ids: string[]): Promise<void> {
  for (const id of ids)
    await request.put(`/api/services/${id}/lifecycle`, { data: { lifecycle: "active" } });
}

import type { Fetch } from "../apps/http";

/**
 * Jellyfin and Emby keep their API keys in their own database, not a settings file Hearth can
 * read, so for an existing server Hearth signs in once with an administrator's login, asks the
 * server for a key of its own ("Hearth", reused when there is one), signs that session out, and
 * keeps only the key. The login is used for this one exchange and never stored.
 */

export type MediaApp = "jellyfin" | "emby";
export const MEDIA_NAME: Record<MediaApp, string> = { jellyfin: "Jellyfin", emby: "Emby" };

export class MediaSignInError extends Error {}

const CLIENT =
  'MediaBrowser Client="Hearth", Device="Hearth", DeviceId="hearth-key-setup", Version="1"';

export async function makeMediaKey(
  fetchImpl: Fetch,
  app: MediaApp,
  base: string,
  login: { username: string; password: string },
): Promise<string> {
  const name = MEDIA_NAME[app];
  const root = base.replace(/\/+$/, "");
  const send = async (path: string, init: { method?: string; token?: string; body?: unknown }) => {
    try {
      return await fetchImpl(`${root}${path}`, {
        method: init.method ?? "GET",
        headers: {
          Accept: "application/json",
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
          Authorization: init.token ? `${CLIENT}, Token="${init.token}"` : CLIENT,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new MediaSignInError(`Couldn't reach ${name} at ${root}. Is it running?`);
    }
  };

  const auth = await send("/Users/AuthenticateByName", {
    method: "POST",
    body: { Username: login.username, Pw: login.password },
  });
  if (auth.status === 401 || auth.status === 403)
    throw new MediaSignInError(`${name} turned down that user name or password.`);
  if (!auth.ok) throw new MediaSignInError(`${name} answered ${auth.status} to the sign-in.`);
  const session = (await auth.json()) as {
    AccessToken?: string;
    User?: { Policy?: { IsAdministrator?: boolean } };
  };
  const token = session.AccessToken;
  if (!token) throw new MediaSignInError(`${name} accepted the sign-in but gave no session.`);
  try {
    if (session.User?.Policy?.IsAdministrator === false)
      throw new MediaSignInError(
        `That account isn't an administrator in ${name}. Only an administrator can make an API key, so sign in with one.`,
      );
    const list = async () => {
      const r = await send("/Auth/Keys", { token });
      if (!r.ok)
        throw new MediaSignInError(`${name} answered ${r.status} when listing its API keys.`);
      return (
        ((await r.json()) as { Items?: { AccessToken?: string; AppName?: string }[] }).Items ?? []
      );
    };
    const ours = (items: { AccessToken?: string; AppName?: string }[]) =>
      items.filter((k) => k.AppName === "Hearth" && k.AccessToken).at(-1)?.AccessToken;
    let key = ours(await list());
    if (!key) {
      // Jellyfin names the parameter "app", Emby "App".
      const made = await send(`/Auth/Keys?${app === "emby" ? "App" : "app"}=Hearth`, {
        method: "POST",
        token,
      });
      if (!made.ok)
        throw new MediaSignInError(`${name} answered ${made.status} when making the key.`);
      key = ours(await list());
    }
    if (!key) throw new MediaSignInError(`${name} made no API key for Hearth.`);
    return key;
  } finally {
    // Only the key is kept: the sign-in's own session is ended either way.
    await send("/Sessions/Logout", { method: "POST", token }).catch(() => undefined);
  }
}

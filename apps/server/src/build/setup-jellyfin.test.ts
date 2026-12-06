import { describe, expect, it } from "vitest";
import { setupJellyfin } from "./setup";

// 12-05 laptop test: adding a library waited for its scan of a 100 GB USB drive, the call timed
// out, the step "failed" while Jellyfin was fine, and its login was never saved. Jellyfin also
// called itself by its container's id. A stand-in Jellyfin records what Hearth asked of it.

function fakeJellyfin() {
  const calls: string[] = [];
  let config: Record<string, unknown> = { ServerName: "41646d66a8d2", Other: 1 };
  const folders: { Name: string; Locations: string[] }[] = [];
  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.search}`);
    const p = url.pathname;
    if (p === "/System/Info/Public") return json({ StartupWizardCompleted: true });
    if (p === "/Users/AuthenticateByName") return json({ AccessToken: "tok" });
    if (p === "/Auth/Keys") return json({ Items: [{ AccessToken: "key", AppName: "Hearth" }] });
    if (p === "/Library/VirtualFolders" && method === "GET") return json(folders);
    if (p === "/Library/VirtualFolders" && method === "POST") {
      folders.push({ Name: url.searchParams.get("name")!, Locations: [] });
      return new Response(null, { status: 204 });
    }
    if (p === "/Library/Refresh") return new Response(null, { status: 204 });
    if (p === "/System/Configuration" && method === "GET") return json(config);
    if (p === "/System/Configuration" && method === "POST") {
      config = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 204 });
    }
    return json({}, 404);
  };
  return { calls, fetch, config: () => config };
}

describe("setupJellyfin", () => {
  it("adds libraries without waiting for their scan, scans after, and names the server", async () => {
    const jf = fakeJellyfin();
    const r = await setupJellyfin(
      "http://jf:8096",
      { username: "sam", password: "pw" },
      [
        { name: "Movies", type: "movies", path: "/media/Movies" },
        { name: "Shows", type: "tvshows", path: "/media/TV Shows" },
      ],
      { fetch: jf.fetch as never, wait: async () => undefined },
      "Hearth",
    );
    expect(r.apiKey).toBe("key");
    const adds = jf.calls.filter((c) => c.startsWith("POST /Library/VirtualFolders"));
    expect(adds).toHaveLength(2);
    for (const a of adds) expect(a).toContain("refreshLibrary=false");
    expect(jf.calls).toContain("POST /Library/Refresh");
    // Named, with the rest of its settings kept as they were.
    expect(jf.config()).toEqual({ ServerName: "Hearth", Other: 1 });
  });
});

describe("setupSeerr", () => {
  it("signs in without the address when Seerr's own page already has it, then finishes setup", async () => {
    const { setupSeerr } = await import("./setup");
    const calls: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === "/api/v1/status") return new Response("{}");
      if (url.pathname === "/api/v1/auth/jellyfin") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        if (body.hostname)
          return new Response(JSON.stringify({ error: "Jellyfin hostname already configured" }), {
            status: 500,
          });
        return new Response("{}", { headers: { "set-cookie": "connect.sid=abc; Path=/" } });
      }
      if (url.pathname === "/api/v1/settings/jellyfin/library/sync")
        return new Response(JSON.stringify([{ id: "m", enabled: false }]));
      if (url.pathname.startsWith("/api/v1/settings/jellyfin/library/")) return new Response("{}");
      if (url.pathname === "/api/v1/settings/main")
        return new Response(JSON.stringify({ apiKey: "seerr-key" }));
      if (url.pathname === "/api/v1/settings/initialize") return new Response("{}");
      return new Response("{}", { status: 404 });
    };
    const r = await setupSeerr(
      "http://seerr:5055",
      { host: "jellyfin", port: 8096, username: "sam", password: "pw", email: "s@x" },
      { fetch: fetch as never, wait: async () => undefined },
    );
    expect(r.apiKey).toBe("seerr-key");
    expect(bodies.map((b) => Boolean(b.hostname))).toEqual([true, false]);
    expect(calls).toContain("PUT /api/v1/settings/jellyfin/library/m");
    expect(calls).toContain("POST /api/v1/settings/initialize");
  });
});

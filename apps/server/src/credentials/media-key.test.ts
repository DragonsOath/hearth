import { describe, expect, it } from "vitest";
import { fakeJellyfin } from "../apps/fake-jellyfin";
import { makeMediaKey } from "./media-key";

describe("signing in to Jellyfin or Emby to make Hearth's key", () => {
  it("makes a key named Hearth, then signs that session out", async () => {
    const jf = fakeJellyfin();
    const key = await makeMediaKey(jf.fetch, "jellyfin", "http://10.0.0.5:8096/", {
      username: "alex",
      password: "e2e-pass",
    });
    expect(key).toMatch(/^e2e-made-/);
    expect(jf.keys().apiKeys).toEqual([{ token: key, app: "Hearth" }]);
    expect(jf.keys().loggedOut).toHaveLength(1);
    // Again: the same key is reused, not a second one made.
    const again = await makeMediaKey(jf.fetch, "jellyfin", "http://10.0.0.5:8096", {
      username: "alex",
      password: "e2e-pass",
    });
    expect(again).toBe(key);
    expect(jf.keys().apiKeys).toHaveLength(1);
  });

  it("uses Emby's own parameter name", async () => {
    const emby = fakeJellyfin({ emby: true });
    await makeMediaKey(emby.fetch, "emby", "http://10.0.0.95:8096", {
      username: "alex",
      password: "e2e-pass",
    });
    expect(emby.keys().apiKeys[0]!.app).toBe("Hearth");
  });

  it("says plainly when the login is wrong, or not an administrator", async () => {
    const jf = fakeJellyfin();
    await expect(
      makeMediaKey(jf.fetch, "jellyfin", "http://j:8096", { username: "alex", password: "no" }),
    ).rejects.toThrow(/turned down that user name or password/);
    await expect(
      makeMediaKey(jf.fetch, "jellyfin", "http://j:8096", {
        username: "kid",
        password: "e2e-pass",
      }),
    ).rejects.toThrow(/isn't an administrator/);
    // The refused administrator check still ends the session it opened.
    expect(jf.keys().loggedOut).toHaveLength(1);
    expect(jf.keys().apiKeys).toHaveLength(0);
  });

  it("says when the server can't be reached", async () => {
    await expect(
      makeMediaKey(
        async () => {
          throw new Error("ECONNREFUSED");
        },
        "jellyfin",
        "http://j:8096",
        { username: "a", password: "b" },
      ),
    ).rejects.toThrow(/Couldn't reach Jellyfin/);
  });
});

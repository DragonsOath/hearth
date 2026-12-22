import { describe, expect, it } from "vitest";
import { cameraDownload, cameraLinkFor } from "./camera-download";

const rel = (tag: string, camera: boolean, draft = false) => ({
  tag_name: tag,
  draft,
  assets: [
    { name: `hearth-${tag.slice(1)}-android.apk` },
    ...(camera ? [{ name: "hearth-camera.apk" }] : []),
  ],
});

function github(list: unknown[] | Error) {
  let asked = 0;
  const fetchImpl = (async () => {
    asked++;
    if (list instanceof Error) throw list;
    return new Response(JSON.stringify(list), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, asked: () => asked };
}

describe("where the invite page gets Hearth Camera", () => {
  it("this Hearth's own release, never the newest stable one (which can be older)", async () => {
    // 12-21: fast ran 0.118.0, stable 0.117.1 had no camera app, and .../latest/... answered 404.
    const gh = github([rel("v0.118.0", true), rel("v0.117.1", false)]);
    const link = await cameraDownload({ version: () => "0.118.0", ...gh })();
    expect(link).toBe(
      "https://github.com/DragonsOath/hearth/releases/download/v0.118.0/hearth-camera.apk",
    );
    expect(link).not.toContain("/latest/");
  });

  it("the newest release that carries it, when this version's own release doesn't", async () => {
    const gh = github([
      rel("v0.120.0", true, true), // a draft: not out yet
      rel("v0.119.0", false),
      rel("v0.118.0", true),
      rel("v0.118.1", true),
    ]);
    expect(await cameraDownload({ version: () => "0.119.0", ...gh })()).toBe(
      cameraLinkFor("0.118.1"),
    );
  });

  it("this version's own release when GitHub can't be asked, and asks again later", async () => {
    let t = 0;
    const gh = github(new Error("offline"));
    const get = cameraDownload({ version: () => "0.118.0", now: () => t, ...gh });
    expect(await get()).toBe(cameraLinkFor("0.118.0"));
    expect(await get()).toBe(cameraLinkFor("0.118.0"));
    expect(gh.asked()).toBe(1);
    t += 6 * 60_000;
    await get();
    expect(gh.asked()).toBe(2);
  });

  it("no link for a version that isn't one, unless a release has the app", async () => {
    expect(
      await cameraDownload({ version: () => "dev build", ...github(new Error("x")) })(),
    ).toBeUndefined();
    expect(
      await cameraDownload({ version: () => "dev build", ...github([rel("v0.118.0", true)]) })(),
    ).toBe(cameraLinkFor("0.118.0"));
  });
});

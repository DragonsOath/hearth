import { describe, expect, it } from "vitest";
import {
  RIGHTS_GROUPS,
  adminRightsHref,
  adminRightsMarker,
  adminRightsQuestion,
  adminRightsReason,
} from "./admin-rights";

describe("Admin rights for Ember: the words and links everything shares", () => {
  it("asks in the owner's own wording, with the password said up front", () => {
    expect(adminRightsQuestion("updating Sonarr's Compose file.")).toBe(
      "I need admin rights for this: updating Sonarr's Compose file. Give me admin rights? You'll be asked for your computer's password once.",
    );
    expect(adminRightsQuestion("  moving a folder  ")).toContain("for this: moving a folder. Give");
  });

  it("trims a reason in one pass and keeps it short, however long or oddly spaced it is", () => {
    expect(adminRightsReason("  moving a folder. . \t\n")).toBe("moving a folder");
    expect(adminRightsReason("v1.2 of the file")).toBe("v1.2 of the file");
    expect(adminRightsReason(" .. ")).toBe("");
    // The shape that makes a careless pattern crawl: a long run of spaces that is not the end.
    const hostile = `fix${"\t".repeat(400_000)}x`;
    const started = Date.now();
    const out = adminRightsReason(hostile);
    expect(Date.now() - started).toBeLessThan(200);
    expect(out).toBe("fix");
    expect(adminRightsQuestion(hostile).length).toBeLessThan(450);
    // The line a Council seat writes is matched without crossing lines, so it stays quick too.
    const lines = `${"\n".repeat(200_000)}ADMIN RIGHTS NEEDED: move /etc/caddy`;
    const t0 = Date.now();
    expect(adminRightsMarker(lines)).toBe("move /etc/caddy");
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it("Yes goes to the switch itself, remembering what asked and only a page of Hearth to return to", () => {
    expect(adminRightsHref()).toBe("/settings#admin-rights");
    expect(adminRightsHref({ id: "a b" }, "/ask/123?x=1")).toBe(
      "/settings?ask=a%20b&from=%2Fask%2F123%3Fx%3D1#admin-rights",
    );
    // Never another site.
    expect(adminRightsHref({ id: "r" }, "//evil.example")).toBe("/settings?ask=r#admin-rights");
    expect(adminRightsHref({ id: "r" }, "https://evil.example")).toBe(
      "/settings?ask=r#admin-rights",
    );
  });

  it("reads an agent's one-line request, and nothing else in its reply", () => {
    expect(adminRightsMarker("Done.\nADMIN RIGHTS NEEDED: restarting caddy.service\nMore.")).toBe(
      "restarting caddy.service",
    );
    expect(adminRightsMarker("I might need admin rights later.")).toBeUndefined();
    expect(adminRightsMarker("ADMIN RIGHTS NEEDED: x")).toBeUndefined();
  });

  it("names every group once, each with operations, and suggests only the safe ones first", () => {
    const ids = RIGHTS_GROUPS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    const all = RIGHTS_GROUPS.flatMap((g) => [...g.operations]);
    expect(new Set(all).size).toBe(all.length);
    expect(RIGHTS_GROUPS.filter((g) => g.byDefault).map((g) => g.id)).toEqual([
      "files",
      "drive-read",
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_PLEZY, readPlezyPrefs, themeVars } from "./plezyPrefs";
import { plezyPlay } from "./PlezyPanel";

describe("the Plezy panel's settings", () => {
  it("falls back to Plezy's defaults for anything missing, unknown or damaged", () => {
    expect(readPlezyPrefs(null)).toEqual(DEFAULT_PLEZY);
    expect(readPlezyPrefs("{not json")).toEqual(DEFAULT_PLEZY);
    const p = readPlezyPrefs(JSON.stringify({ theme: "neon", view: "list", hero: "yes" }));
    expect(p.theme).toBe("dark");
    expect(p.view).toBe("list");
    expect(p.hero).toBe(true);
  });

  it("picks a readable label colour on each theme's accent", () => {
    expect(themeVars("dark", false)["--pz-on-accent"]).toBe("#0e0f12");
    expect(themeVars("paper", false)["--pz-on-accent"]).toBe("#ffffff");
    expect(themeVars("system", true)["--pz-bg"]).toBe("#f7f7f8");
  });

  it("writes Plezy's own play link, or none without a server id", () => {
    expect(plezyPlay("abc123", "42")).toBe("plezy://play?server=abc123&id=42");
    expect(plezyPlay("abc123", "7", true)).toBe("plezy://play?server=abc123&id=7&mode=next");
    expect(plezyPlay(undefined, "42")).toBeUndefined();
  });
});

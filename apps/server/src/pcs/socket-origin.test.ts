import { describe, expect, it } from "vitest";
import { sameSiteSocket } from "./routes";

describe("PC sockets refuse a page on another site (security checklist F11)", () => {
  it("lets Hearth's own page and non-browser clients in", () => {
    expect(sameSiteSocket({ host: "hearth.local:7700", origin: "http://hearth.local:7700" })).toBe(
      true,
    );
    expect(
      sameSiteSocket({
        host: "127.0.0.1:7700",
        "x-forwarded-host": "hearth.example.com",
        origin: "https://hearth.example.com",
      }),
    ).toBe(true);
    expect(sameSiteSocket({ host: "hearth.local:7700" })).toBe(true);
  });

  it("refuses another site, a sandboxed frame and an unreadable Origin", () => {
    expect(sameSiteSocket({ host: "hearth.local:7700", origin: "https://evil.example" })).toBe(
      false,
    );
    expect(sameSiteSocket({ host: "hearth.local:7700", origin: "null" })).toBe(false);
    expect(sameSiteSocket({ host: "hearth.local:7700", origin: "::" })).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { logRequest, redactUrl } from "./log-redact";

describe("request logs", () => {
  it("never keep sign-in codes or tokens", () => {
    expect(redactUrl("/api/home/music-assistant/back?state=abc&code=eyJhbGci.x.y")).toBe(
      "/api/home/music-assistant/back?state=%5Bredacted%5D&code=%5Bredacted%5D",
    );
    expect(redactUrl("/api/home/music?page=2")).toBe("/api/home/music?page=2");
    expect(redactUrl("/plain")).toBe("/plain");
    expect(logRequest({ method: "GET", url: "/x?token=1" }).url).not.toContain("=1");
    // The phone's report of who texted is sent in a header; an old one in the address is hidden.
    expect(redactUrl("/api/text-relay/outbox?wait=50&saw=Mom")).toBe(
      "/api/text-relay/outbox?wait=50&saw=%5Bredacted%5D",
    );
    const logged = JSON.stringify(
      logRequest({ method: "GET", url: "/api/text-relay/outbox?wait=50", hostname: "h", ip: "1" }),
    );
    expect(logged).not.toMatch(/saw|x-hearth/i);
  });
});

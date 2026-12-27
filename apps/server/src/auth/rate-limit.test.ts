import { describe, expect, it } from "vitest";
import { LIMITS, RateLimiter, limitFor } from "./rate-limit";

/** Security checklist F4: heavy work is limited per signed-in device. */

describe("security checklist (F4): limits on heavy work", () => {
  it("knows heavy work, searches and changes by the route they matched", () => {
    expect(limitFor("POST", "/api/discovery/scan")).toBe("heavy");
    expect(limitFor("POST", "/api/backups/run")).toBe("heavy");
    expect(limitFor("POST", "/api/engine/skills/:id/run")).toBe("heavy");
    expect(limitFor("POST", "/api/notifications/channels/:id/test")).toBe("heavy");
    expect(limitFor("GET", "/api/files/search")).toBe("search");
    expect(limitFor("HEAD", "/api/memory/search")).toBe("search");
    expect(limitFor("PATCH", "/api/settings")).toBe("change");
    expect(limitFor("GET", "/api/workspace")).toBeUndefined();
    // Admin rights for Ember: every step that can end in sudo is heavy work, and the reads that
    // look at the admin helper are counted too.
    for (const step of ["begin", "confirm", "apply"])
      expect(limitFor("POST", `/api/admin/rights/${step}`)).toBe("heavy");
    expect(limitFor("GET", "/api/admin/rights")).toBe("search");
    expect(limitFor("GET", "/api/admin/elevation")).toBe("search");
    expect(limitFor("POST", "/api/admin/rights/off")).toBe("change");
    // Not by the raw address: an unmatched request has no route here.
    expect(limitFor("POST", undefined)).toBeUndefined();
    expect(limitFor("GET", "/assets/index.js")).toBeUndefined();
    expect(limitFor("POST", "/api/test/fake-apps")).toBeUndefined();
  });

  it("allows the limit in a minute, then says how long to wait, and starts again", () => {
    let now = 0;
    const l = new RateLimiter(() => now);
    for (let i = 0; i < LIMITS.heavy.max; i++)
      expect(l.take("phone", "heavy", "POST /api/discovery/scan")).toBeUndefined();
    now = 20_000;
    expect(l.take("phone", "heavy", "POST /api/discovery/scan")).toBe(40);
    // Another device, and another kind of heavy work, have their own counts.
    expect(l.take("laptop", "heavy", "POST /api/discovery/scan")).toBeUndefined();
    expect(l.take("phone", "heavy", "POST /api/backups/run")).toBeUndefined();
    now = 60_000;
    expect(l.take("phone", "heavy", "POST /api/discovery/scan")).toBeUndefined();
  });
});

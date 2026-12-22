import { describe, expect, it } from "vitest";
import { vaultEvents, type VaultMoment } from "./shared-vault";

const at = (s: string) => new Date(s).toISOString();
const m = (id: string, takenAt: string, place?: string, camera = true): VaultMoment => ({
  id,
  takenAt: at(takenAt),
  camera,
  ...(place ? { place } : {}),
});

describe("Shared Vault events (the everyday folder, grouped in Hearth)", () => {
  it("groups by time, names by the place most share, else the time of day", () => {
    const ev = vaultEvents(
      [
        m("a", "2026-12-15T16:00:00Z", "Lakeside"),
        m("b", "2026-12-15T17:30:00Z", "Lakeside"),
        m("c", "2026-12-15T19:00:00Z", "Pine Bay"),
        // More than four hours later: a new event, with no location.
        m("d", "2026-12-16T09:00:00Z"),
        m("e", "2026-12-16T10:00:00Z"),
      ],
      "UTC",
    );
    expect(ev.map((e) => [e.name, e.ids])).toEqual([
      ["Dec 16 Wed · Morning", ["d", "e"]],
      ["Dec 15 Tue · Lakeside", ["a", "b", "c"]],
    ]);
    expect(ev[1]).toMatchObject({ id: "ev-a", kind: "event", year: 2026 });
  });

  it("puts single photos in Everyday by month, and screenshots on their own, last", () => {
    const ev = vaultEvents(
      [
        m("a", "2026-11-02T12:00:00Z"),
        m("b", "2026-11-20T12:00:00Z"),
        m("s", "2026-12-01T12:00:00Z", undefined, false),
        m("c", "2026-12-03T12:00:00Z"),
      ],
      "UTC",
    );
    expect(ev.map((e) => [e.kind, e.name, e.ids])).toEqual([
      ["everyday", "Everyday · December", ["c"]],
      ["everyday", "Everyday · November", ["a", "b"]],
      ["saved", "Screenshots and saved", ["s"]],
    ]);
  });

  it("keeps an event's id while its first photo stays, so a rename sticks", () => {
    const before = vaultEvents(
      [m("a", "2026-12-15T16:00:00Z"), m("b", "2026-12-15T17:00:00Z")],
      "UTC",
    );
    const after = vaultEvents(
      [
        m("a", "2026-12-15T16:00:00Z"),
        m("b", "2026-12-15T17:00:00Z"),
        m("z", "2026-12-15T18:00:00Z"),
      ],
      "UTC",
    );
    expect(after[0]!.id).toBe(before[0]!.id);
  });
});

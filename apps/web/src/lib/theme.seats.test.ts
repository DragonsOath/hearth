import { describe, expect, it } from "vitest";
import { PRESETS, SEAT_COLORS, contrast, derive, seatColorsFor } from "./theme";

// A Council's six seat colors (12-25): one per seat, told apart on every theme's surface. The
// color-blindness figures come from the data-viz palette check (run by hand, see SEAT_COLORS);
// what can be checked here is that each color stands off every surface Hearth can have.

const hex = (v: string | undefined): v is string => /^#[0-9a-f]{6}$/i.test(v ?? "");

describe("the Council's seat colors", () => {
  it("are six different colors for a dark surface and six for a light one", () => {
    expect(new Set(SEAT_COLORS.dark).size).toBe(6);
    expect(new Set(SEAT_COLORS.light).size).toBe(6);
  });

  it("stand 3:1 off the background and panels of every built-in theme", () => {
    for (const [name, preset] of Object.entries(PRESETS)) {
      const surfaces = [preset.tokens.bg, preset.tokens.panel, preset.tokens.raised].filter(hex);
      const colors = seatColorsFor(preset.tokens.bg);
      for (const s of surfaces)
        for (const c of colors)
          expect(contrast(c, s), `${c} on ${name} ${s}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("stand 3:1 off a theme made from the owner's own two colors", () => {
    for (const [primary, secondary] of [
      ["#3d8bff", "#e2ae4a"],
      ["#ff3b30", "#000000"],
      ["#22c55e", "#f5f5f5"],
    ] as const) {
      const t = derive(primary, secondary);
      for (const c of seatColorsFor(t.bg))
        expect(contrast(c, t.bg!), `${c} on ${t.bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("uses the light steps only on a light surface", () => {
    expect(seatColorsFor("#070b14")).toBe(SEAT_COLORS.dark);
    // The Hearth theme's glass is not a plain color: it sits over a dark room.
    expect(seatColorsFor("rgb(7 4 3 / 0.35)")).toBe(SEAT_COLORS.dark);
    expect(seatColorsFor(undefined)).toBe(SEAT_COLORS.dark);
    expect(seatColorsFor("#fcfcfb")).toBe(SEAT_COLORS.light);
    for (const c of SEAT_COLORS.light) expect(contrast(c, "#fcfcfb")).toBeGreaterThanOrEqual(3);
  });
});

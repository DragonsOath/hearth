import { describe, expect, it } from "vitest";
import { ALWAYS_ON, applyPreset, changeRow, PRESETS, presetOf, withDefaults } from "./posture";

describe("the Security page's presets", () => {
  it("each preset sets every row to its own values, and is recognised as itself", () => {
    for (const p of ["relaxed", "balanced", "strict"] as const) {
      const rows = applyPreset(withDefaults(undefined), p);
      expect(rows).toEqual(PRESETS[p]);
      expect(presetOf(rows)).toBe(p);
    }
  });

  it("a new Hearth is Balanced", () => {
    expect(presetOf(withDefaults(undefined))).toBe("balanced");
  });

  it("one changed row is Custom; changing it back is the preset again", () => {
    const b = withDefaults(undefined);
    const changed = changeRow(b, "sessionDays", 14);
    expect(presetOf(changed)).toBe("custom");
    expect(presetOf(changeRow(changed, "sessionDays", 90))).toBe("balanced");
  });

  it("refuses values a row doesn't take", () => {
    const b = withDefaults(undefined);
    expect(() => changeRow(b, "passkey", "never")).toThrow(/isn't a value/);
    expect(() => changeRow(b, "sessionDays", 0)).toThrow();
    expect(() => changeRow(b, "fullAccessHours", 999)).toThrow();
    expect(() => changeRow(b, "nope" as never, 1)).toThrow(/isn't a security setting/);
  });

  it("a preset never opens Hearth to the internet, and never closes it if the owner chose it", () => {
    const open = changeRow(withDefaults(undefined), "remote", "internet");
    for (const p of ["relaxed", "balanced", "strict"] as const) {
      expect(applyPreset(open, p).remote).toBe("internet");
      expect(applyPreset(withDefaults(undefined), p).remote).not.toBe("internet");
    }
  });

  it("Strict is stricter than Balanced on every row that has a direction", () => {
    expect(PRESETS.strict.fullAccessHours).toBe(0);
    expect(PRESETS.strict.passkey).toBe("required");
    expect(PRESETS.strict.sessionDays).toBeLessThan(PRESETS.balanced.sessionDays);
    expect(PRESETS.strict.inviteHours).toBeLessThan(PRESETS.balanced.inviteHours);
    expect(PRESETS.relaxed.inviteHours).toBeGreaterThan(PRESETS.balanced.inviteHours);
  });

  it("lists what is always on, each with a reason", () => {
    expect(ALWAYS_ON.length).toBeGreaterThanOrEqual(5);
    for (const a of ALWAYS_ON) expect(a.why.length).toBeGreaterThan(20);
    expect(JSON.stringify(ALWAYS_ON)).not.toMatch(/—/);
  });

  it("Careful updates come with a 3-day wait, and Easy has none", () => {
    const careful = changeRow(withDefaults(undefined), "updates", "careful");
    expect(careful.updateWaitDays).toBe(3);
    const easy = changeRow(careful, "updates", "easy");
    expect(easy.updateWaitDays).toBe(0);
    expect(presetOf(easy)).toBe("balanced");
  });
});

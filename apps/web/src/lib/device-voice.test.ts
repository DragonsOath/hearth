import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceVoiceSetting } from "./device-voice";

/** A browser with its own voices (speechSynthesis) and this device's storage. */
function browser(saved?: unknown) {
  const store = new Map<string, string>();
  if (saved !== undefined) store.set("hearth.deviceVoice", JSON.stringify(saved));
  vi.stubGlobal("window", { speechSynthesis: {} });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
}

describe("Ember speaks in Hearth's voice, not the browser's (12-23)", () => {
  beforeEach(() => browser());
  afterEach(() => vi.unstubAllGlobals());

  it("is the default, even in a browser that has voices of its own", () => {
    expect(deviceVoiceSetting().source).toBe("hearth");
  });

  it("moves a device that never chose to Hearth's voice", () => {
    browser({ rate: 1.1 });
    expect(deviceVoiceSetting()).toEqual({ source: "hearth", rate: 1.1 });
  });

  it("keeps an explicit earlier pick of this device's voice", () => {
    browser({ source: "device", voice: "Microsoft Aria" });
    expect(deviceVoiceSetting()).toEqual({ source: "device", voice: "Microsoft Aria" });
  });

  it("uses Hearth's voice where the browser has none of its own", () => {
    browser({ source: "device" });
    vi.stubGlobal("window", {});
    expect(deviceVoiceSetting().source).toBe("hearth");
  });
});

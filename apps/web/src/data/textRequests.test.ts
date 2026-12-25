import { describe, expect, it } from "vitest";
import {
  appLineStatus,
  hearthAppLine,
  inOlderHearthApp,
  textRequestPoster,
} from "./textRequests";

// The Hearth app for Android offers the Request line to the page it shows (window.HearthApp).

const app = (status: unknown) => ({
  HearthApp: {
    requestLineStatus: () => (typeof status === "string" ? status : JSON.stringify(status)),
    requestLineStart: () => undefined,
    requestLineStop: () => undefined,
  },
});

describe("the Hearth app's Request line", () => {
  it("is only there inside a version of the app that has it", () => {
    expect(hearthAppLine({})).toBeUndefined();
    // An older app: it can disconnect, and knows nothing about texts.
    expect(hearthAppLine({ HearthApp: { disconnect: () => undefined } })).toBeUndefined();
    expect(hearthAppLine(app({ supported: true }))).toBeDefined();
    // The page tells an older app to update, and a browser nothing of the kind.
    expect(inOlderHearthApp({ HearthApp: { disconnect: () => undefined } })).toBe(true);
    expect(inOlderHearthApp(app({ supported: true }))).toBe(false);
    expect(inOlderHearthApp({})).toBe(false);
  });

  it("reads what the app says about this phone, and nothing it did not say", () => {
    const full = { supported: true, on: true, permission: true, phone: "Pixel 7" };
    expect(appLineStatus(hearthAppLine(app(full)))).toEqual(full);
    expect(appLineStatus(hearthAppLine(app({})))).toEqual({
      supported: false,
      on: false,
      permission: false,
      phone: "Android phone",
    });
    expect(appLineStatus(hearthAppLine(app("not json")))).toBeUndefined();
    expect(appLineStatus(undefined)).toBeUndefined();
  });
});

describe("a text request's poster", () => {
  it("is loaded through Hearth, never straight from the internet", () => {
    expect(
      textRequestPoster({
        serviceId: "seerr 1",
        title: { mediaType: "movie", tmdbId: 1, title: "Dune", poster: "/abc.jpg" },
      }),
    ).toBe("/api/services/seerr%201/dashboard/poster?path=%2Fabc.jpg");
    expect(
      textRequestPoster({ title: { mediaType: "movie", tmdbId: 1, title: "Dune" } }),
    ).toBeUndefined();
  });
});

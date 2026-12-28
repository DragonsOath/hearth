import { describe, expect, it } from "vitest";
import { appNoticesStatus, hearthAppNotices, inAppWithoutNotices } from "./appNotices";

// The Hearth app for Android offers its notifications to the page it shows (window.HearthApp).
const app = (status: unknown) => ({
  HearthApp: {
    noticesStatus: () => (typeof status === "string" ? status : JSON.stringify(status)),
    noticesAsk: () => undefined,
    noticesStart: () => undefined,
    noticesStop: () => undefined,
    noticesSettings: () => undefined,
  },
});

describe("notifications in the Hearth app, as the page sees them", () => {
  it("is offered only inside an app that has them", () => {
    expect(hearthAppNotices({})).toBeUndefined();
    expect(hearthAppNotices({ HearthApp: { disconnect: () => undefined } })).toBeUndefined();
    expect(hearthAppNotices(app({ supported: true }))).toBeDefined();
    // An app from before notifications: the page says to update it.
    expect(inAppWithoutNotices({ HearthApp: { disconnect: () => undefined } })).toBe(true);
    expect(inAppWithoutNotices(app({ supported: true }))).toBe(false);
    expect(inAppWithoutNotices({})).toBe(false);
  });

  it("reads what the app says about itself", () => {
    expect(
      appNoticesStatus(
        hearthAppNotices(
          app({
            supported: true,
            on: true,
            id: "app-1a2b3c4d",
            permission: "granted",
            muted: ["weekly", 7],
            phone: "Pixel 9",
          }),
        ),
      ),
    ).toEqual({
      supported: true,
      on: true,
      id: "app-1a2b3c4d",
      permission: "granted",
      muted: ["weekly"],
      phone: "Pixel 9",
    });
  });

  it("takes anything unclear as off and not asked yet, never as on", () => {
    expect(appNoticesStatus(hearthAppNotices(app({})))).toEqual({
      supported: false,
      on: false,
      permission: "ask",
      muted: [],
      phone: "Android phone",
    });
    expect(appNoticesStatus(hearthAppNotices(app({ on: "yes", permission: "maybe" })))?.on).toBe(
      false,
    );
    expect(appNoticesStatus(hearthAppNotices(app("{oops")))).toBeUndefined();
    expect(appNoticesStatus(undefined)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { appIsOlder, phoneAppUrl } from "./PhoneAppUpdate";

describe("the phone app update", () => {
  it("is offered only when the app is an older release than Hearth", () => {
    expect(appIsOlder("0.133.0", "0.135.0")).toBe(true);
    expect(appIsOlder("0.135.0", "0.135.0")).toBe(false);
    expect(appIsOlder("0.136.0", "0.135.0")).toBe(false);
    expect(appIsOlder("0.99.4", "0.135.0")).toBe(true);
    expect(appIsOlder("1.0.0", "0.135.0")).toBe(false);
    // A test build or an unknown version never nags.
    expect(appIsOlder("0.0.1", "0.135.0")).toBe(false);
    expect(appIsOlder(undefined, "0.135.0")).toBe(false);
    expect(appIsOlder("0.133.0", "0.135.0-dev")).toBe(false);
  });

  it("downloads Hearth's own app for that version", () => {
    expect(phoneAppUrl("0.135.0")).toBe(
      "https://github.com/DragonsOath/hearth/releases/download/v0.135.0/hearth-0.135.0-android.apk",
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  appKnownHomes,
  hearthAppAddresses,
  pairLink,
  signInAddresses,
  type HearthAddress,
} from "./devices";
import { isHomeOnly } from "../pages/auth/Pair";

/** Add a device and the Hearth app never point a device at an address it cannot sign in at. */

const lan: HearthAddress = {
  url: "http://192.168.1.77:7600",
  kind: "home",
  label: "Home",
  signIn: true,
};
const tailscale: HearthAddress = {
  url: "http://100.101.5.9:7600",
  kind: "tailscale",
  label: "Tailscale",
  signIn: true,
};
const internet: HearthAddress = {
  url: "https://hearth-home.example.com",
  kind: "internet",
  label: "The internet address (no sign-in with a code)",
  signIn: false,
};

describe("the addresses a device can be signed in at", () => {
  it("leaves out the internet address, and keeps an older Hearth's list as it is", () => {
    expect(signInAddresses([lan, tailscale, internet])).toEqual([lan, tailscale]);
    expect(signInAddresses([internet])).toEqual([]);
    expect(signInAddresses(undefined)).toEqual([]);
    // A Hearth from before this said nothing about signing in: every address counts.
    const old = { url: "http://192.168.1.77:7600", kind: "home", label: "Home" } as HearthAddress;
    expect(signInAddresses([old])).toEqual([old]);
  });

  it("puts the other addresses in the QR code, for the app to use whichever it can reach", () => {
    expect(pairLink("http://192.168.1.77:7600/", "ABCD-EFGH")).toBe(
      "http://192.168.1.77:7600/pair?code=ABCD-EFGH",
    );
    const link = pairLink(lan.url, "ABCD-EFGH", [lan.url, tailscale.url]);
    expect(link).toBe(
      "http://192.168.1.77:7600/pair?code=ABCD-EFGH&alt=http%3A%2F%2F100.101.5.9%3A7600",
    );
    // A browser that scans it still lands on the plain pair page with the code.
    const u = new URL(link);
    expect([u.origin, u.pathname, u.searchParams.get("code")]).toEqual([
      lan.url,
      "/pair",
      "ABCD-EFGH",
    ]);
    expect(u.searchParams.get("alt")).toBe(tailscale.url);
  });
});

describe("the Hearth app's own address", () => {
  it("is only there inside the app, and what the app knows is read safely", () => {
    expect(hearthAppAddresses({})).toBeUndefined();
    const app = hearthAppAddresses({
      HearthApp: {
        address: () => internet.url,
        homeAddresses: () => JSON.stringify([lan.url, tailscale.url, 7]),
      },
    })!;
    expect(app.address()).toBe(internet.url);
    expect(appKnownHomes(app)).toEqual([lan.url, tailscale.url]);
    // An older app, or nonsense: nothing known, never a crash.
    expect(appKnownHomes(hearthAppAddresses({ HearthApp: { address: () => "" } }))).toEqual([]);
    expect(
      appKnownHomes(
        hearthAppAddresses({ HearthApp: { address: () => "", homeAddresses: () => "{oops" } }),
      ),
    ).toEqual([]);
    expect(appKnownHomes(undefined)).toEqual([]);
  });

  it("recognizes the refusal that means: only at home or on Tailscale", () => {
    expect(isHomeOnly(new Error("That only works on your home network or Tailscale."))).toBe(true);
    expect(
      isHomeOnly(
        new Error(
          "That only works on your home network or Tailscale. Hearth counted this as the internet because it was opened at x with no proxy information.",
        ),
      ),
    ).toBe(true);
    expect(isHomeOnly(new Error("That code is not right, or it ran out."))).toBe(false);
    expect(isHomeOnly(null)).toBe(false);
  });
});

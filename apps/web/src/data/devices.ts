import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "./api";

/** An address other devices can open this Hearth at. */
export interface HearthAddress {
  url: string;
  kind: "this-page" | "home" | "tailscale" | "internet";
  label: string;
  /**
   * A device can be signed in with a code here, and the Request line's phone can use it. False
   * for the internet address: both only work on the home network or Tailscale.
   */
  signIn?: boolean;
}

/** The addresses a device can be signed in at (home and Tailscale), in the order to try them. */
export const signInAddresses = (list: HearthAddress[] | undefined) =>
  (list ?? []).filter((a) => a.signIn !== false);

/**
 * The Hearth app for Android, where this page is open inside a version that can change its own
 * address: switch to the home address with one tap, or open its connect screen, instead of the
 * owner clearing the app's data.
 */
export interface HearthAppAddresses {
  address(): string;
  /** "home", "tailscale" or "internet". */
  addressKind?(): string;
  /** The home and Tailscale addresses the app knows, as a JSON list. */
  homeAddresses?(): string;
  rememberHomes?(json: string): void;
  /** Switches to the first home or Tailscale address that answers; `code` signs it in there. */
  useHome?(code: string): void;
  changeAddress?(): void;
}

export function hearthAppAddresses(win: unknown = window): HearthAppAddresses | undefined {
  const app = (win as { HearthApp?: Partial<HearthAppAddresses> }).HearthApp;
  return app && typeof app.address === "function" ? (app as HearthAppAddresses) : undefined;
}

/** The home addresses the app already knows (from a QR code, or told by a signed-in page). */
export function appKnownHomes(app: HearthAppAddresses | undefined): string[] {
  try {
    const list = JSON.parse(app?.homeAddresses?.() ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export interface Reachable {
  addresses: HearthAddress[];
  /** Hearth listens on this PC only, with nothing in front of it: other devices cannot reach it. */
  localOnly: boolean;
}

export function useAddresses() {
  return useQuery({
    queryKey: ["devices", "addresses"],
    queryFn: () => api<Reachable>("GET", "/api/devices/addresses"),
  });
}

/** A one-time code that signs one device in (needs a fresh "it's you"). */
/** Open to my home network: Hearth changes its own setting and restarts. */
export function useOpenNetwork() {
  return useMutation({
    mutationFn: () =>
      api<{ ok: boolean; message: string }>("POST", "/api/devices/open-network", {}),
  });
}

/** A one-time code: a device with all of Hearth, or a home tablet with the home dashboard only. */
export function useDeviceCode() {
  return useMutation({
    mutationFn: (purpose: "device" | "home" = "device") =>
      api<Reachable & { code: string; expiresAt: string }>("POST", "/api/devices/codes", {
        purpose,
      }),
  });
}

/**
 * The link a device opens to sign in with a code (what the QR holds). `others`: the other
 * addresses this Hearth answers at, so the Hearth app can use whichever it can reach (the home
 * network first, then Tailscale) and keep them for later.
 */
export const pairLink = (base: string, code: string, others: string[] = []) => {
  const here = base.replace(/\/$/, "");
  const alt = others.map((o) => o.replace(/\/$/, "")).filter((o) => o && o !== here);
  return `${here}/pair?code=${encodeURIComponent(code)}${
    alt.length ? `&alt=${encodeURIComponent(alt.join(","))}` : ""
  }`;
};

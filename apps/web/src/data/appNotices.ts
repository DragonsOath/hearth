import { useQuery } from "@tanstack/react-query";
import type { AppNoticeCategory } from "@dragon-control/core";
import { api } from "./api";

/**
 * Notifications in the Hearth app on a phone (owner 12-28): what the app offers the page it
 * shows, and what Hearth knows about the phones that turned them on.
 */

/** What the Hearth app for Android offers a page it shows (apps/android, Notices). */
export interface HearthAppNotices {
  /** JSON: { supported, on, id, permission, muted, phone }. */
  noticesStatus(): string;
  /**
   * Says in one line why Android will ask, then asks for its notification permission. The page
   * hears the answer as a "hearth-notices" event and reads the status again.
   */
  noticesAsk(): void;
  /** Turns notifications on with this phone's key (made by Hearth, shown once) and its id. */
  noticesStart(key: string, id: string): void;
  noticesStop(): void;
  /** Opens Android's own notification settings for Hearth (its Notification categories). */
  noticesSettings(): void;
}

export interface AppNoticesStatus {
  /** This device can show notifications (a phone or tablet, not a TV). */
  supported: boolean;
  /** Notifications are on for this phone. */
  on: boolean;
  /** This phone's id in Hearth, once it has turned them on. */
  id?: string;
  /** Android's own answer: allowed, refused, or not asked yet. */
  permission: "granted" | "denied" | "ask";
  /** Categories switched off in Android's own settings. */
  muted: string[];
  /** The phone's own name ("Pixel 9"). */
  phone: string;
}

/** The event the app sends the page when something about its notifications changed. */
export const APP_NOTICES_EVENT = "hearth-notices";

/** The app's notifications, when this page is open inside a version of the app that has them. */
export function hearthAppNotices(win: unknown = window): HearthAppNotices | undefined {
  const app = (win as { HearthApp?: Partial<HearthAppNotices> }).HearthApp;
  return app &&
    typeof app.noticesStatus === "function" &&
    typeof app.noticesStart === "function" &&
    typeof app.noticesAsk === "function"
    ? (app as HearthAppNotices)
    : undefined;
}

/** Inside a Hearth app from before notifications: it has to be updated first. */
export function inAppWithoutNotices(win: unknown = window): boolean {
  return Boolean((win as { HearthApp?: unknown }).HearthApp) && !hearthAppNotices(win);
}

export function appNoticesStatus(app: HearthAppNotices | undefined): AppNoticesStatus | undefined {
  if (!app) return undefined;
  try {
    const s = JSON.parse(app.noticesStatus()) as Partial<AppNoticesStatus>;
    return {
      supported: s.supported === true,
      on: s.on === true,
      ...(typeof s.id === "string" && s.id ? { id: s.id.slice(0, 40) } : {}),
      permission: s.permission === "granted" || s.permission === "denied" ? s.permission : "ask",
      muted: Array.isArray(s.muted) ? s.muted.filter((m) => typeof m === "string") : [],
      phone: typeof s.phone === "string" && s.phone ? s.phone.slice(0, 60) : "Android phone",
    };
  } catch {
    return undefined;
  }
}

/** A phone that has notifications turned on, as Hearth lists it (never its key). */
export interface AppDevice {
  id: string;
  name: string;
  enabled: boolean;
  addedAt?: string;
  /** When the phone last fetched its notifications. */
  lastSeenAt?: string;
  /** "Requests waiting for you", this phone's own switch. */
  requests: boolean;
  routes: string[];
}

export interface AppNoticesView {
  categories: AppNoticeCategory[];
  devices: AppDevice[];
}

export const useAppNotices = (enabled = true) =>
  useQuery({
    queryKey: ["app-notices"],
    queryFn: () => api<AppNoticesView>("GET", "/api/notifications/app"),
    enabled,
  });

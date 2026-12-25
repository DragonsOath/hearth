import { PHONE_QUERY } from "../../lib/media";

/**
 * Where a Council is opened (12-24). On a tablet or computer it lives in the War Room, with the
 * War Room's look (/war-room/council). On a phone, where the War Room's page is for a tablet or
 * computer, it stays in the app's own layout (/council), which is made for a phone. Each address
 * sends the other kind of screen to its own, so an old or shared link always lands well.
 */
export function councilHref(id?: string, phone = isPhoneNow()): string {
  const base = phone ? "/council" : "/war-room/council";
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}

function isPhoneNow(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.(PHONE_QUERY).matches);
}

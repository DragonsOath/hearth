/**
 * Other sites open in the PC's own browser, not in Hearth's window (12-03, the owner: "Why am I
 * constantly getting logged out of everything? Proton Pass, Google, all my proxies"). Hearth's
 * window has its own browser profile (so it is its own app on the taskbar), and a link opened
 * from it used to open in that profile: none of the person's sign-ins, passwords or extensions
 * are there. In Hearth's window, a link to another site goes through the installer's hearth://
 * handler, which hands it to the default browser. Only when this PC's handler can do that.
 */
import { api } from "../data/api";
import { inAppWindow } from "./appWindow";

type Check = { app: boolean; browse?: boolean };

let browse: boolean | undefined;
let asking: Promise<void> | undefined;

function ask() {
  asking ??= api<Check>("GET", "/api/app-window")
    .then((r) => {
      browse = r.app && r.browse === true;
    })
    .catch(() => {
      // Not signed in yet, or no answer: ask again later.
      asking = undefined;
    });
  return asking;
}

/** The address, when it is another site (http or https) and not Hearth itself. */
export function otherSite(href: string, here: string = window.location.href): string | undefined {
  try {
    const u = new URL(href, here);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    if (u.origin === new URL(here).origin) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

/** The hearth:// link that opens an address in the PC's default browser. */
export function browseLink(url: string) {
  return `hearth://browse/?u=${encodeURIComponent(url)}`;
}

function hand(url: string) {
  window.location.href = browseLink(url);
}

export function installExternalLinks() {
  if (!inAppWindow()) return;
  void ask();
  document.addEventListener(
    "click",
    (e) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.hasAttribute("download")) return;
      const url = otherSite(a.href);
      if (!url) return;
      if (browse !== true) {
        if (browse === undefined) void ask();
        return;
      }
      e.preventDefault();
      hand(url);
    },
    true,
  );
  // window.open(url, "_blank", "noopener") hands back no window, so nothing relies on it: the same.
  // Popups Hearth keeps a handle on (sign-in windows it watches) stay as they are.
  const open = window.open.bind(window);
  window.open = (url?: string | URL, target?: string, features?: string) => {
    const to = url ? otherSite(String(url)) : undefined;
    if (to && browse === true && /noopener/.test(features ?? "")) {
      hand(to);
      return null;
    }
    return open(url, target, features);
  };
}

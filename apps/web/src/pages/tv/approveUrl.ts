/**
 * The address a phone opens to approve this TV. Hearth builds it from the address the TV reached
 * it on; inside the Hearth app that is the app's own 127.0.0.1 forwarder (so the microphone works),
 * which a phone can't open. The app says its real Hearth address, and that is used instead.
 */
export function phoneApproveUrl(approveUrl: string, appAddress: string | undefined): string {
  if (!appAddress) return approveUrl;
  let real: URL;
  try {
    real = new URL(appAddress);
  } catch {
    return approveUrl;
  }
  if (real.protocol !== "http:" && real.protocol !== "https:") return approveUrl;
  const url = new URL(approveUrl);
  return new URL(url.pathname + url.search, real.origin).toString();
}

/** The Hearth app's real Hearth address, when this page runs inside it (Android's HearthApp). */
export function appHearthAddress(win: Window = window): string | undefined {
  const app = (win as { HearthApp?: { address?: () => string } }).HearthApp;
  try {
    return app?.address?.() || undefined;
  } catch {
    return undefined;
  }
}

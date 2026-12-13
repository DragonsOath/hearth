/**
 * Copies text, on any page (12-08, the owner: "the copy button doesn't work"). Browsers only
 * offer the clipboard API on secure pages (https, or localhost), so on Hearth opened as
 * http://<address>:7400 from a phone it isn't there at all. Then a hidden text box is selected and
 * copied the older way, which every browser still allows from a tap. Resolves whether it copied.
 */
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // No permission: fall through to the older way.
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", ""); // no keyboard popping up on a phone
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length); // iPhone and iPad need the range as well
  let ok: boolean;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

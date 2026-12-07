import { Check } from "lucide-react";
import { LOOKS, setLook, useLabLook } from "../desk/labLooks";
import { Section, cx } from "../ui";

/**
 * Settings > Layout (UI lab): where Ember's chat and the app panels sit. Every panel and action
 * is the same in each; only the arrangement changes. Kept in this browser.
 */
export function LayoutPicker() {
  const look = useLabLook();
  return (
    <Section title="Layout" id="layout">
      <p className="mb-4 max-w-2xl text-[0.86rem] leading-relaxed text-muted">
        How the Lair is arranged. Every app panel and everything you can do in it stays the same.
        Kept on this device.
      </p>
      <div
        role="radiogroup"
        aria-label="Layout"
        className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5"
        data-testid="layout-picker"
      >
        {LOOKS.map((o) => {
          const on = look === o.id;
          return (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setLook(o.id)}
              className={cx(
                "flex min-h-11 flex-col gap-1 rounded-xl border p-3 text-left transition-colors",
                on ? "border-gold bg-gold/10" : "border-line hover:border-line-strong",
              )}
            >
              <span className="flex items-center justify-between gap-2 text-[0.92rem] text-ink">
                {o.name}
                {on && <Check className="h-4 w-4 text-gold" aria-hidden />}
              </span>
              <span className="text-[0.78rem] leading-snug text-faint">{o.blurb}</span>
            </button>
          );
        })}
      </div>
    </Section>
  );
}

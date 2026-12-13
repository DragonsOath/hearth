import { Check } from "lucide-react";
import { LOOKS, setLook, setSideBySide, useLabLook, useSideBySide } from "../desk/labLooks";
import { Section, cx } from "../ui";

/**
 * Settings > Layout: where Ember's chat and the app panels sit. Every panel and action
 * is the same in each; only the arrangement changes. Kept in this browser.
 */
/** `bare`: without its Settings section (the welcome shows it under the theme). */
export function LayoutPicker({ bare = false }: { bare?: boolean } = {}) {
  const look = useLabLook();
  const sideBySide = useSideBySide();
  const content = (
    <>
      <p className="mb-4 max-w-2xl text-[0.86rem] leading-relaxed text-muted">
        How the Lair is arranged. Every app panel and everything you can do in it stays the same.
        Kept on this device.
      </p>
      <div
        role="radiogroup"
        aria-label="Layout"
        className={cx(
          "grid gap-3",
          bare ? "grid-cols-2 sm:grid-cols-3" : "sm:grid-cols-3 lg:grid-cols-5",
        )}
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
      {look === "classic" && (
        <div className="mt-4 flex flex-wrap items-center gap-3" data-testid="classic-panels">
          <span className="text-[0.86rem] text-muted">Classic: panels side by side</span>
          <div
            role="radiogroup"
            aria-label="Panels side by side"
            className="flex rounded-lg border border-line-strong p-0.5"
          >
            {([3, 2] as const).map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={sideBySide === n}
                onClick={() => setSideBySide(n)}
                className={cx(
                  "min-h-10 rounded-md px-4 text-[0.84rem]",
                  sideBySide === n ? "bg-gold/15 text-ink" : "text-muted hover:text-ink",
                )}
              >
                {n}
              </button>
            ))}
          </div>
          <span className="text-[0.78rem] text-faint">More than that wait behind the arrows.</span>
        </div>
      )}
    </>
  );
  return bare ? (
    <div>
      <p className="mb-2 text-[0.86rem] text-ink">Layout</p>
      {content}
    </div>
  ) : (
    <Section title="Layout" id="layout">
      {content}
    </Section>
  );
}

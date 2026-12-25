import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FoldContext, Section } from "./ui";

/** Settings folds its sections behind their titles; what waits on the owner never folds. */
const inSettings = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <FoldContext.Provider value={{ all: { open: false, at: Date.now() + 1000 }, tabs: [] }}>
      {node}
    </FoldContext.Provider>,
  );

describe("a section on a page that folds", () => {
  it("folds behind its title when everything is closed", () => {
    const html = inSettings(
      <Section title="Who can ask" id="people">
        <p>Mary</p>
      </Section>,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Mary");
  });

  it("stays open, with no fold button, when it holds what waits on the owner", () => {
    const html = inSettings(
      <Section title="Waiting for you" id="request-line-waiting" alwaysOpen>
        <p>Mary wants Harbor Lights</p>
      </Section>,
    );
    expect(html).toContain("Mary wants Harbor Lights");
    expect(html).not.toContain("aria-expanded");
    expect(html).toContain('id="request-line-waiting"');
  });
});

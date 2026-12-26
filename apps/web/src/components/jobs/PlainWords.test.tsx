import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlainApproval } from "@dragon-control/core";
import { PermPlain } from "../ember/parts";
import { EffectLine, PlainWords } from "./PlainWords";

// Approvals in plain words (12-25): the words lead, and the code is not on the page until it is
// asked for (or the developer setting has it open already).

const change: PlainApproval = {
  what: ["Restart the FlareSolverr container"],
  by: "ember",
  effect: "changes",
  effectLine: "Changes: restarts flaresolverr (offline for a moment while it restarts).",
  why: "Why does FlareSolverr keep failing?",
};

describe("an approval's plain words", () => {
  it("lead with what, why and Hearth's effect line; the code stays behind its link", () => {
    const html = renderToStaticMarkup(
      <PlainWords plain={change} code="docker restart flaresolverr" showCode={false} />,
    );
    expect(html).toContain("Restart the FlareSolverr container.");
    expect(html).toContain("Why does FlareSolverr keep failing?");
    expect(html).toContain("Changes: restarts flaresolverr");
    expect(html).toContain("Show the command");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("docker restart");
  });

  it("the developer setting opens the code under the words", () => {
    const html = renderToStaticMarkup(
      <PlainWords plain={change} code="docker restart flaresolverr" showCode />,
    );
    expect(html).toContain("Hide the command");
    expect(html).toContain("docker restart flaresolverr");
    // The words still come first.
    expect(html.indexOf("Restart the FlareSolverr container")).toBeLessThan(
      html.indexOf("docker restart flaresolverr"),
    );
  });

  it("several things are a list, and a warning is shown with Hearth named as the author", () => {
    const html = renderToStaticMarkup(
      <PlainWords
        plain={{
          what: ["Stop sonarr", "Remove the container sonarr"],
          by: "hearth",
          effect: "destructive",
          effectLine: "Can't be undone: removes the container sonarr.",
          warning: 'Ember described this as "Check Sonarr". These are Hearth\'s own words.',
        }}
        showCode={false}
      />,
    );
    expect(html).toContain("<li");
    expect(html).toContain('data-effect="destructive"');
    expect(html).toContain("Ember described this as");
    expect(html).toContain("Hearth&#x27;s own reading of the command.");
    // No code was given, so there is no link for it.
    expect(html).not.toContain("Show the command");
  });

  it("the effect line's colour follows how serious it is", () => {
    const tone = (effect: PlainApproval["effect"]) =>
      renderToStaticMarkup(<EffectLine effect={effect}>x</EffectLine>);
    expect(tone("looks")).toContain("text-live");
    expect(tone("changes")).toContain("text-amber");
    expect(tone("unsure")).toContain("text-amber");
    expect(tone("destructive")).toContain("text-bad");
  });
});

describe("Claude Code's own question in the War Room (Remote Control)", () => {
  const plain = { ...change, command: "docker restart flaresolverr" };
  it("leads with the plain words and keeps what Claude Code printed behind the link", () => {
    const html = renderToStaticMarkup(<PermPlain plain={plain} showCode={false} />);
    expect(html).toContain("Restart the FlareSolverr container.");
    expect(html).toContain("Changes: restarts flaresolverr");
    expect(html).toContain("Show the command");
    expect(html).not.toContain("docker restart");
  });
  it("shows it at once for developers", () => {
    const html = renderToStaticMarkup(<PermPlain plain={plain} showCode />);
    expect(html).toContain("Hide the command");
    expect(html).toContain("docker restart flaresolverr");
  });
});

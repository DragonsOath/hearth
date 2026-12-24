import { describe, expect, it } from "vitest";
import * as cave from "./cave";

/**
 * The answer being written is shown as it streams (12-19). Blank lines in it, from tool steps or
 * anything else, never open tall gaps between Ember's lines (12-23).
 */
describe("the answer being written has no tall gaps (12-23)", () => {
  const shown = (cave as unknown as { liveAnswerShown?: (t: string) => string }).liveAnswerShown;

  it("keeps one blank line between paragraphs, however many came", () => {
    expect(shown, "liveAnswerShown").toBeTypeOf("function");
    expect(
      shown!(
        "...and what Sonarr knows about the rest.\n\n\n\n\n\n\n\n\n\nThe screen demo timed out.\n\n \n\n\t\n\nFamily Matters isn't in Sonarr at all.\n\n\n\n",
      ),
    ).toBe(
      "...and what Sonarr knows about the rest.\n\nThe screen demo timed out.\n\nFamily Matters isn't in Sonarr at all.",
    );
  });

  it("drops citation marks and keeps single line breaks", () => {
    expect(shown!("  One [E1]\nTwo [C12]\n\nThree  ")).toBe("One\nTwo\n\nThree");
  });
});

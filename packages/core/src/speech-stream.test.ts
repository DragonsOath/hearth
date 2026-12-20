import { describe, expect, it } from "vitest";
import { SentenceStream } from "./speech-stream";

const feed = (pieces: string[]) => {
  const s = new SentenceStream();
  const got = pieces.map((p) => s.push(p));
  return { got, rest: s.end() };
};

describe("speaking a reply as it arrives", () => {
  it("gives each sentence as soon as the next one starts", () => {
    const { got, rest } = feed([
      "Chrome is using the ",
      "most memory. It has ",
      "3.8 GB. ",
      "Want me to look?",
    ]);
    expect(got).toEqual([[], ["Chrome is using the most memory."], [], ["It has 3.8 GB."]]);
    expect(rest).toEqual(["Want me to look?"]);
  });

  it("never cuts numbers, versions or abbreviations", () => {
    const { got, rest } = feed(["Version 5.2.4 is fine, e.g. on Zorin", " too."]);
    expect(got.flat()).toEqual([]);
    expect(rest).toEqual(["Version 5.2.4 is fine, e.g. on Zorin too."]);
  });

  it("waits for the next word before deciding a sentence ended", () => {
    const s = new SentenceStream();
    expect(s.push("Done.")).toEqual([]);
    expect(s.push(" ")).toEqual([]);
    expect(s.push("Next")).toEqual(["Done."]);
  });

  it("ends a paragraph or a list item at its line break", () => {
    const { got, rest } = feed(["Here is the plan\n\n", "- add Jellyfin\n- point it at Movies"]);
    expect(got.flat()).toEqual(["Here is the plan", "- add Jellyfin"]);
    expect(rest).toEqual(["- point it at Movies"]);
  });

  it("gives nothing for an empty reply", () => {
    expect(feed(["", "  "]).rest).toEqual([]);
  });
});

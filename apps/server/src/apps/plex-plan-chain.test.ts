import { describe, expect, it } from "vitest";
import { sameRowSteps } from "./plex-plan-chain";

// 12-30: one row per merge. Planning moved a row asked for in a merged library to the library it
// is merged into; same-name rows there become one step with the titles of both.

const apply = (libraryId: string, titles: string[] | undefined, extra: Record<string, string>) => ({
  kind: "app-plex-control",
  serviceId: "plex",
  params: {
    op: "home-row-apply",
    libraryId,
    title: "Family Movie Night",
    row: JSON.stringify({
      name: "Family Movie Night",
      libraryId,
      rules: titles ? { titles } : { genres: ["Family"] },
    }),
    ...extra,
  },
});

describe("one row for merged libraries", () => {
  it("combines same-name rows a merge brought into one library, titles in order, each once", () => {
    const out = sameRowSteps([
      apply("3", ["11", "12"], {}),
      { kind: "app-plex-control", serviceId: "plex", params: { op: "set-rows", libraryId: "2" } },
      apply("3", ["12", "13"], { mergedFrom: "1" }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ keep: 0, drop: [2], params: { mergedFrom: "1" } });
    expect(JSON.parse(String(out[0]!.params.row)).rules.titles).toEqual(["11", "12", "13"]);
  });

  it("leaves rows alone that no merge brought together, or that differ in kind", () => {
    expect(sameRowSteps([apply("3", ["11"], {}), apply("3", ["12"], {})])).toEqual([]);
    expect(
      sameRowSteps([apply("3", ["11"], {}), apply("3", undefined, { mergedFrom: "1" })]),
    ).toEqual([]);
    expect(sameRowSteps([apply("1", ["11"], {}), apply("3", ["12"], { mergedFrom: "4" })])).toEqual(
      [],
    );
  });

  it("combines two filter rows by keeping the first", () => {
    const out = sameRowSteps([
      apply("3", undefined, {}),
      apply("3", undefined, { mergedFrom: "1" }),
    ]);
    expect(JSON.parse(String(out[0]!.params.row)).rules).toEqual({ genres: ["Family"] });
  });
});

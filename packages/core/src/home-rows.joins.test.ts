import { describe, expect, it } from "vitest";
import { homeLibraryOf, libraryJoins } from "./home-rows";

// Merged libraries (Home rows' Merge rows): one library's folders added to another, and the first
// in the sidebar only. A row for it belongs in the other, once (12-30).

const libs = [
  { id: "1", type: "movie", folders: ["/m"], visibility: "0" },
  { id: "3", type: "movie", folders: ["/n"], visibility: "2" },
  { id: "4", type: "movie", folders: ["/m", "/n"], visibility: "0" },
  { id: "2", type: "show", folders: ["/n"], visibility: "2" },
];

describe("merged libraries", () => {
  it("finds a merge only within one kind, and only when the other library is sidebar only", () => {
    expect(libraryJoins(libs)).toEqual([{ into: "4", from: "3" }]);
    // Half done: folders added, the other still on Home.
    expect(libraryJoins(libs, false)).toEqual([{ into: "4", from: "1" }]);
  });

  it("sends a merged library's rows to the library whose rows show", () => {
    const joins = libraryJoins(libs);
    expect(homeLibraryOf(joins, "3")).toBe("4");
    expect(homeLibraryOf(joins, "4")).toBe("4");
    expect(homeLibraryOf(joins, "2")).toBe("2");
    // A chain ends on the one on Home, and a loop never hangs.
    expect(
      homeLibraryOf(
        [
          { into: "b", from: "a" },
          { into: "c", from: "b" },
        ],
        "a",
      ),
    ).toBe("c");
    expect(
      homeLibraryOf(
        [
          { into: "b", from: "a" },
          { into: "a", from: "b" },
        ],
        "a",
      ),
    ).toBe("b");
  });
});

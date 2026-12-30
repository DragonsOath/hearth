import { describe, expect, it } from "vitest";
import { groupColumn, inPlaceOrder, type WorkspaceSpec } from "./workspaces";

// 12-29: Plex shows each library's rows together on Home, so a Forge sheet of Home rows with a
// Library column lists each library as its own ordered list.
describe("a pick sheet's order", () => {
  const spec: Pick<WorkspaceSpec, "columns" | "items"> = {
    columns: [
      { key: "row", label: "Row" },
      { key: "lib", label: "Library" },
      { key: "place", label: "Place", kind: "number" },
    ],
    items: [
      { id: "t2", values: { row: "Binge Worthy", lib: "TV Shows", place: 2 } },
      { id: "m2", values: { row: "Date Night", lib: "Movies", place: 2 } },
      { id: "m1", values: { row: "Continue Watching", lib: "Movies", place: 1 } },
      { id: "t1", values: { row: "On Deck", lib: "TV Shows", place: 1 } },
    ],
  };

  it("groups by library in the order the sheet lists them, then by place", () => {
    expect(groupColumn(spec)).toBe("lib");
    expect(inPlaceOrder(spec, spec.items).map((i) => i.id)).toEqual(["t1", "t2", "m1", "m2"]);
  });

  it("orders by place alone without a Library column", () => {
    const plain = { ...spec, columns: spec.columns.filter((c) => c.key !== "lib") };
    expect(groupColumn(plain)).toBeUndefined();
    expect(inPlaceOrder(plain, plain.items).map((i) => i.id)).toEqual(["m1", "t1", "t2", "m2"]);
  });
});

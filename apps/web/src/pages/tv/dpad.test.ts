import { describe, expect, it } from "vitest";
import { directionOf, nextIndex } from "./dpad";

// A 3 x 2 grid of posters, 100 wide and 150 tall, 20 apart.
const box = (col: number, row: number) => ({
  left: col * 120,
  right: col * 120 + 100,
  top: row * 170,
  bottom: row * 170 + 150,
});
const grid = [box(0, 0), box(1, 0), box(2, 0), box(0, 1), box(1, 1), box(2, 1)];
const others = (i: number) => grid.filter((_, j) => j !== i);
const pick = (i: number, dir: Parameters<typeof nextIndex>[2]) => {
  const rest = others(i);
  const n = nextIndex(grid[i]!, rest, dir);
  return n < 0 ? -1 : grid.indexOf(rest[n]!);
};

describe("moving with the remote's arrows", () => {
  it("goes to the neighbour in that direction, never diagonally", () => {
    expect(pick(1, "down")).toBe(4);
    expect(pick(4, "up")).toBe(1);
    expect(pick(0, "right")).toBe(1);
    expect(pick(2, "left")).toBe(1);
    expect(pick(3, "right")).toBe(4);
  });

  it("stays put at an edge", () => {
    expect(pick(0, "up")).toBe(-1);
    expect(pick(0, "left")).toBe(-1);
    expect(pick(5, "right")).toBe(-1);
    expect(pick(5, "down")).toBe(-1);
  });

  it("from a wide button, down lands on the poster beneath its middle", () => {
    const button = { left: 100, right: 260, top: -80, bottom: -20 };
    const n = nextIndex(button, grid, "down");
    expect(n).toBe(1);
  });

  it("from any idea, down lands on the wide search bar beneath, not the posters further down", () => {
    // The TV home: a row of ideas, the full-width search bar, then Ember's posters.
    const ideas = [48, 200, 347, 468, 575, 708].map((left) => ({
      left,
      right: left + 110,
      top: 131,
      bottom: 159,
    }));
    const searchBar = { left: 32, right: 846, top: 168, bottom: 196 };
    const ask = { left: 854, right: 912, top: 168, bottom: 195 };
    const posters = [0, 1, 2].map((c) => ({
      left: 40 + c * 125,
      right: 150 + c * 125,
      top: 290,
      bottom: 500,
    }));
    const below = [searchBar, ask, ...posters];
    for (const idea of ideas) expect(nextIndex(idea, below, "down")).toBe(0);
  });

  it("reads the remote's arrow keys and nothing else", () => {
    expect(directionOf("ArrowDown")).toBe("down");
    expect(directionOf("Enter")).toBeUndefined();
  });
});

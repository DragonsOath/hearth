import { describe, expect, it } from "vitest";
import { vaultLength, vaultReadableName, vaultWhatItIs } from "./shared-vault";

describe("Shared Vault's readable names", () => {
  it("reads like the spec's example", () => {
    expect(
      vaultReadableName(
        {
          takenAt: "2026-12-15T16:53:00Z",
          by: "Jon",
          what: "Cutting the cake",
          file: "IMG_2041.JPG",
        },
        "UTC",
      ),
    ).toBe("2026-12-15 Tue 4.53pm · Jon · Cutting the cake.jpg");
  });

  it("gives videos their length, mornings am, and midnight 12", () => {
    expect(
      vaultReadableName(
        {
          takenAt: "2026-12-15T09:05:00Z",
          by: "Mindy",
          what: "Lakeside",
          file: "v.mp4",
          length: "0:42",
        },
        "UTC",
      ),
    ).toBe("2026-12-15 Tue 9.05am · Mindy · Lakeside (0:42).mp4");
    expect(vaultReadableName({ takenAt: "2026-12-15T00:10:00Z", what: "Photo" }, "UTC")).toBe(
      "2026-12-15 Tue 12.10am · Photo",
    );
  });

  it("uses Hearth's time zone, and leaves out what it doesn't know", () => {
    expect(
      vaultReadableName(
        { takenAt: "2026-12-15T02:00:00Z", what: "Photo", file: "a.heic" },
        "America/New_York",
      ),
    ).toBe("2026-12-14 Mon 9.00pm · Photo.heic");
    expect(vaultReadableName({ what: "Photo", file: "noext" })).toBe("Photo");
  });

  it("says who is in it, else where, else what it is", () => {
    expect(vaultWhatItIs({ people: ["Mindy"], place: "Lakeside", type: "photo" })).toBe("Mindy");
    expect(vaultWhatItIs({ people: ["Mindy", "Sam"], type: "photo" })).toBe("Mindy and Sam");
    expect(vaultWhatItIs({ people: ["Mindy", "Sam", "Jo", "Al"], type: "photo" })).toBe(
      "Mindy, Sam and 2 more",
    );
    expect(vaultWhatItIs({ people: [" "], place: "Lakeside", type: "video" })).toBe("Lakeside");
    expect(vaultWhatItIs({ type: "video" })).toBe("Video");
  });

  it("reads Immich's video lengths", () => {
    expect(vaultLength("00:00:42.123")).toBe("0:42");
    expect(vaultLength("01:05:10.000")).toBe("1:05:10");
    expect(vaultLength("00:00:00.000")).toBeUndefined();
    expect(vaultLength(undefined)).toBeUndefined();
  });
});

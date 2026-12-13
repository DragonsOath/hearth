import { describe, expect, it } from "vitest";
import { pickMoments, sceneTimes, trailerShape, planVoice, wavSeconds } from "./premieres";

// Trailers (12-08): the liveliest moments, in order, never overlapping; Ember's lines spread out.

describe("a trailer's moments", () => {
  it("reads where the picture changes from ffmpeg's log", () => {
    const log =
      "[Parsed_showinfo_2] n:   0 pts:  12800 pts_time:12.8 duration:..\n[Parsed_showinfo_2] n:   1 pts: 4500 pts_time:4.5\n";
    expect(sceneTimes(log)).toEqual([4.5, 12.8]);
  });

  it("a short video gives fewer moments, a long one the full count", () => {
    expect(trailerShape(30, 600)).toEqual({ clipSec: 2.8, count: 8 });
    expect(trailerShape(60, 600).count).toBe(15);
    // A 10-second teaser: three quick moments, then the poster.
    expect(trailerShape(10, 600)).toEqual({ clipSec: 2, count: 3 });
    expect(trailerShape(30, 20).count).toBe(3);
    expect(trailerShape(30, 3).count).toBe(1);
  });

  it("opens each clip just after a cut near the middle of its stretch, in order", () => {
    const cuts = [10, 40, 41, 70, 95, 130, 160];
    const at = pickMoments(200, cuts, 6, 2.8);
    expect(at.length).toBe(6);
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(2.8);
    expect(at.every((t) => t >= 8 && t <= 200 * 0.94)).toBe(true);
    expect(at.some((t) => Math.abs(t - 40.3) < 0.01 || Math.abs(t - 41.3) < 0.01)).toBe(true);
    // No cuts at all: evenly through the video.
    const even = pickMoments(100, [], 4, 3);
    expect(even.length).toBe(4);
    expect(even[0]).toBeGreaterThan(4);
  });
});

describe("the voiceover", () => {
  it("lines don't overlap, start on a cut, and the last is over the poster at the end", () => {
    const secs = [2.5, 3, 2.2, 2];
    const { starts, endCardSec } = planVoice(22.4, 2.8, secs);
    for (let i = 1; i < starts.length; i++)
      expect(starts[i]!).toBeGreaterThanOrEqual(starts[i - 1]! + secs[i - 1]!);
    for (const at of starts.slice(0, -1)) {
      const cuts = (at - 0.3) / 2.8;
      expect(Math.abs(cuts - Math.round(cuts))).toBeLessThan(0.01);
    }
    expect(starts[3]!).toBeGreaterThanOrEqual(22.4);
    expect(endCardSec).toBe(4.5);
    expect(planVoice(22.4, 2.8, [])).toEqual({ starts: [], endCardSec: 4.5 });
  });

  it("keeps the poster up until a long last line has finished (it used to be cut off)", () => {
    const { starts, endCardSec } = planVoice(22.4, 2.8, [3, 3, 5.6]);
    expect(22.4 + endCardSec).toBeGreaterThanOrEqual(starts[2]! + 5.6 + 1);
  });

  it("lines that run long push the poster later instead of being cut", () => {
    const secs = [6, 6, 6, 6, 3];
    const { starts, endCardSec } = planVoice(22.4, 2.8, secs);
    expect(22.4 + endCardSec).toBeGreaterThanOrEqual(starts[4]! + 3 + 1);
  });

  it("knows a WAV's length from its header", () => {
    const rate = 16000,
      samples = rate * 2;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write("RIFF", 0, "ascii");
    wav.writeUInt32LE(36 + samples * 2, 4);
    wav.write("WAVEfmt ", 8, "ascii");
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36, "ascii");
    wav.writeUInt32LE(samples * 2, 40);
    expect(wavSeconds(wav)).toBeCloseTo(2, 5);
    expect(wavSeconds(Buffer.from("nope"))).toBe(0);
  });
});

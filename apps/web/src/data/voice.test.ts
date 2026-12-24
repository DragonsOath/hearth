import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/** A fake audio element: "plays" for a set time, then ends; pausing stops it mid-line. */
const log: string[] = [];
class FakeAudio {
  onended: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly src: string) {}
  play() {
    log.push(`start ${this.src}`);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      log.push(`end ${this.src}`);
      this.onended?.();
    }, 200);
    return Promise.resolve();
  }
  pause() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      log.push(`cut ${this.src}`);
    }
  }
}

beforeAll(() => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const text = (JSON.parse(init.body) as { text: string }).text;
      return { ok: true, blob: async () => text } as unknown as Response;
    }),
  );
  URL.createObjectURL = (b: Blob | MediaSource) => String(b);
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  log.length = 0;
});

describe("Show & Tell's voice never cuts itself off (11-13)", () => {
  it("reads a queued line only after the one being read has finished", async () => {
    const { speaker } = await import("./voice");
    const first = speaker.queue("one");
    const second = speaker.queue("two");
    await first;
    await second;
    expect(log).toEqual(["start one", "end one", "start two", "end two"]);
  });

  it("a queued line waits for a line already playing", async () => {
    const { speaker } = await import("./voice");
    await speaker.say("answer");
    await speaker.queue("caption");
    expect(log).toEqual(["start answer", "end answer", "start caption", "end caption"]);
  });

  it("Stop clears what was waiting", async () => {
    const { speaker } = await import("./voice");
    const a = speaker.queue("a");
    const b = speaker.queue("b");
    await new Promise((r) => setTimeout(r, 50));
    speaker.stop();
    await a;
    await b;
    expect(log).toEqual(["start a", "cut a"]);
  });
});

describe("when Hearth's voice can't speak, this device's voice stands in (12-23)", () => {
  const spoken: string[] = [];
  beforeAll(() => {
    // A browser with voices of its own; Hearth's voice answers with an error.
    class Utterance {
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      rate = 1;
      constructor(readonly text: string) {}
    }
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ voiceURI: "x", name: "x", lang: "en-US", localService: true }],
      speak: (u: Utterance) => {
        spoken.push(u.text);
        setTimeout(() => u.onend?.(), 10);
      },
      cancel: () => undefined,
    });
  });
  afterEach(() => {
    spoken.length = 0;
  });
  const down = () =>
    vi.mocked(fetch).mockImplementation(
      async () =>
        ({
          ok: false,
          status: 503,
          json: async () => ({ message: "The speech machine is not answering." }),
        }) as unknown as Response,
    );

  it("reads the reply on this device and says why", async () => {
    down();
    const { speaker } = await import("./voice");
    await speaker.say("First line. Second line.");
    expect(spoken).toEqual(["First line.", "Second line."]);
    expect(speaker.state.error).toBeUndefined();
    expect(speaker.state.note).toMatch(/Hearth's voice couldn't speak/);
  });

  it("never stands in for a test of Hearth's own voice", async () => {
    down();
    const { speaker } = await import("./voice");
    await speaker.say("Hi.", undefined, undefined, { hearthOnly: true });
    expect(spoken).toEqual([]);
    expect(speaker.state.error).toBe("The speech machine is not answering.");
  });
});

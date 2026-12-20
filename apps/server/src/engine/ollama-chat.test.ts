import { describe, expect, it } from "vitest";
import { asksLiveState, ollamaChat } from "./ollama-chat";

type Round = { text?: string[]; lookup?: string };

/** A stand-in Ollama: each request is one round (a lookup, or text in pieces). */
function fakeOllama(rounds: Round[]) {
  const sent: Record<string, unknown>[] = [];
  const f = (async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const r = rounds[sent.length - 1] ?? { text: [""] };
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        if (r.lookup)
          c.enqueue(
            enc.encode(
              JSON.stringify({
                message: {
                  content: "",
                  tool_calls: [
                    { function: { name: "hearth_read", arguments: { path: r.lookup } } },
                  ],
                },
              }) + "\n",
            ),
          );
        for (const p of r.text ?? [])
          c.enqueue(enc.encode(JSON.stringify({ message: { content: p } }) + "\n"));
        c.enqueue(enc.encode(JSON.stringify({ done: true }) + "\n"));
        c.close();
      },
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  return { f, sent };
}

const reader = (reads: string[]) => ({
  read: async (path: string) => {
    reads.push(path);
    return '{"top":[{"name":"llama-server","gb":13.8},{"name":"chrome","gb":7.7}]}';
  },
});

describe("Ollama answered directly", () => {
  it("looks live state up, then streams an answer from what it read", async () => {
    const { f, sent } = fakeOllama([
      { lookup: "/api/machine/memory" },
      { text: ["Llama-server is using ", "the most. ", "About 13.8 GB."] },
    ]);
    const got: string[] = [];
    const reads: string[] = [];
    const r = await ollamaChat({
      url: "http://ollama:11434/",
      model: "qwen3:8b",
      system: "You are Ember.",
      history: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "Hello." },
      ],
      prompt: "What's using the most memory?",
      reader: reader(reads),
      onText: (p) => got.push(p),
      fetchFn: f,
    });
    expect(r).toMatchObject({ needsFull: false, lookups: 1 });
    expect(r.text).toBe("Llama-server is using the most. About 13.8 GB.");
    expect(got.join("")).toBe(r.text);
    expect(reads).toEqual(["/api/machine/memory"]);
    expect(sent[0]).toMatchObject({ model: "qwen3:8b", stream: true, think: false });
    expect(JSON.stringify(sent[0]!.tools)).toContain("hearth_read");
    const second = sent[1]!.messages as { role: string; content: string }[];
    expect(second.at(-1)).toMatchObject({ role: "tool" });
    expect(second.at(-1)!.content).toContain("llama-server");
  });

  it("never trusts a live-state answer given without looking, and shows none of it", async () => {
    // Told once to look it up, it guesses again: the full way.
    const { f, sent } = fakeOllama([
      { text: ["Memory is at 78%, mostly the web server VM."] },
      { text: ["Still the web server VM."] },
    ]);
    const got: string[] = [];
    const r = await ollamaChat({
      url: "http://ollama:11434",
      model: "qwen3:8b",
      system: "s",
      prompt: "What's using the most memory?",
      reader: reader([]),
      onText: (p) => got.push(p),
      fetchFn: f,
    });
    expect(r).toMatchObject({ needsFull: true, why: "unchecked" });
    expect(got).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it("told to look it up, it does, and answers from what it read", async () => {
    const reads: string[] = [];
    const { f } = fakeOllama([
      { text: ["Still Chrome, like before."] },
      { lookup: "/api/machine/memory" },
      { text: ["Llama-server is using the most."] },
    ]);
    const r = await ollamaChat({
      url: "http://ollama:11434",
      model: "qwen3:8b",
      system: "s",
      prompt: "What's using the most memory now?",
      reader: reader(reads),
      fetchFn: f,
    });
    expect(r).toMatchObject({
      needsFull: false,
      lookups: 1,
      text: "Llama-server is using the most.",
    });
    expect(reads).toEqual(["/api/machine/memory"]);
  });

  it("goes the full way for a live-state question when it can't look anything up", async () => {
    const { f, sent } = fakeOllama([{ text: ["a guess"] }]);
    const r = await ollamaChat({
      url: "http://ollama:11434",
      model: "m",
      system: "s",
      prompt: "Is Plex running?",
      fetchFn: f,
    });
    expect(r).toMatchObject({ needsFull: true, why: "unchecked" });
    expect(sent).toHaveLength(0);
  });

  it("answers a general question at once, without a lookup", async () => {
    const { f } = fakeOllama([{ text: ["Jellyfin is ", "a media server."] }]);
    const got: string[] = [];
    const r = await ollamaChat({
      url: "http://ollama:11434",
      model: "m",
      system: "s",
      prompt: "What is Jellyfin?",
      onText: (p) => got.push(p),
      fetchFn: f,
    });
    expect(r).toMatchObject({ needsFull: false, text: "Jellyfin is a media server." });
    expect(got).toEqual(["Jellyfin is ", "a media server."]);
  });

  it("hands real work to the full way, without showing the hand-over word", async () => {
    const { f } = fakeOllama([{ text: ["NEEDS_", "FULL_MODE"] }]);
    const got: string[] = [];
    const r = await ollamaChat({
      url: "http://ollama:11434",
      model: "qwen3:8b",
      system: "s",
      prompt: "Add Jellyfin to my homelab",
      onText: (p) => got.push(p),
      fetchFn: f,
    });
    expect(r).toMatchObject({ needsFull: true, why: "work" });
    expect(got).toEqual([]);
  });

  it("goes the full way when Ollama can't be reached", async () => {
    const r = await ollamaChat({
      url: "http://ollama:11434",
      model: "m",
      system: "s",
      prompt: "hi",
      fetchFn: (async () => {
        throw new Error("connect ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ needsFull: true, why: "error", error: "connect ECONNREFUSED" });
  });

  it("knows which questions are about live state", () => {
    expect(asksLiveState("What's using the most memory?")).toBe(true);
    expect(asksLiveState("Is Plex running?")).toBe(true);
    expect(asksLiveState("Hi! In one sentence, what can you help me with?")).toBe(false);
    expect(asksLiveState("What is Jellyfin?")).toBe(false);
  });
});

describe("lookups a model writes as text", () => {
  it("reads Qwen3-Coder's own format as a lookup", async () => {
    const { textToolCalls } = await import("./ollama-chat");
    expect(
      textToolCalls(
        ":\n<tool_call>\n<function=hearth_read>\n<parameter=path>\n/api/machine/memory\n</parameter>\n</function>\n</tool_call>",
      ),
    ).toEqual([{ function: { name: "hearth_read", arguments: { path: "/api/machine/memory" } } }]);
    expect(textToolCalls("Plex is fine.")).toEqual([]);
  });

  it("never passes on a stray mark as an answer", async () => {
    const { f } = fakeOllama([{ text: [":"] }]);
    const got: string[] = [];
    const r = await ollamaChat({
      url: "http://ollama:11434",
      model: "m",
      system: "s",
      prompt: "Hi! What can you help me with?",
      onText: (p) => got.push(p),
      fetchFn: f,
    });
    expect(r.needsFull).toBe(true);
    expect(got).toEqual([]);
  });
});

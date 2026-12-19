/**
 * Ollama answered directly (12-19, the owner: "Ember must be as fast as the same AI used
 * directly"). Running Ollama through Claude Code gives it Claude Code's whole set of instructions
 * and tools, which a local model reads before every answer: on Dragons-Forge the first word took
 * 11 to 15 s that way, and 0.45 s asking Ollama itself.
 *
 * For a question, Hearth asks Ollama itself and streams the answer, with one read-only lookup
 * tool (hearth_read: Hearth's own API, GET only, through the same tools connection and
 * permissions the full way uses). It never acts and never sees a secret.
 *
 * Never a guess at live state (the owner, 12-19: "Never let the fast path guess at live state"):
 * a question about how things are right now that the model answered without looking anything up
 * is thrown away and run the full way. A small model also answers NEEDS_FULL_MODE when it needs
 * real work; that is handed over too.
 */
import { NEEDS_FULL_MODE } from "@dragon-control/core";

export interface OllamaReader {
  /** A GET on Hearth's own API (the hearth_api tool, read only); the text of the answer. */
  read(path: string): Promise<string>;
}

export interface OllamaChatRequest {
  url: string;
  model: string;
  system: string;
  /** Earlier messages, oldest first (the conversation so far). */
  history?: { role: "user" | "assistant"; content: string }[];
  prompt: string;
  /** The owner's own words (the prompt may carry Hearth's context too): what decides "live". */
  question?: string;
  /** Read-only lookups; without them a live-state question always goes the full way. */
  reader?: OllamaReader | null;
  onText?: (piece: string) => void;
  /** A lookup being made (shown as a step). */
  onLookup?: (path: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface OllamaChatResult {
  text: string;
  /** Not answered here: real work, a live-state answer with no lookup, or Ollama failed. */
  needsFull: boolean;
  why?: "work" | "unchecked" | "error";
  error?: string;
  lookups: number;
  durationMs: number;
}

/** Questions about how things are right now: answered only from a lookup, never from memory. */
export function asksLiveState(text: string): boolean {
  return /\b(using|uses|used|running|runs|up|down|status|state|memory|ram|cpu|disk|disks|space|storage|full|download\w*|playing|streaming|watching|online|offline|working|broken|slow|now|current\w*|today|errors?|fail\w*|health\w*|temperature|load|usage|stuck|queue\w*|left|free)\b/i.test(
    text,
  );
}

/** What the direct answer is told, on top of the caller's own instructions. */
export const OLLAMA_DIRECT_RULE = `You can read Hearth's live state with the hearth_read tool (read only). For anything about how the homelab is right now (memory, disks, apps, downloads, what is playing, errors), call hearth_read first and answer only from what it returns; never guess or invent numbers, names or causes. If answering needs a change, a command, or more than reading, reply with only ${NEEDS_FULL_MODE} and nothing else.`;

const TOOL = {
  type: "function",
  function: {
    name: "hearth_read",
    description:
      "Read Hearth's live state (GET only, read only). Useful paths: /api/machine/memory (what is using memory on this computer, by program), /api/machine (this computer: processor, memory, disks), /api/workspace (the apps Hearth looks after and their health), /api/findings (problems and warnings Hearth found).",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "A Hearth API path, starting /api/" } },
      required: ["path"],
    },
  },
};

const MAX_ROUNDS = 3;

export async function ollamaChat(req: OllamaChatRequest): Promise<OllamaChatResult> {
  const started = Date.now();
  const f = req.fetchFn ?? fetch;
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  req.signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, req.timeoutMs ?? 120_000);
  const live = asksLiveState(req.question ?? req.prompt);
  const done = (r: Omit<OllamaChatResult, "durationMs" | "lookups">, lookups: number) => ({
    ...r,
    lookups,
    durationMs: Date.now() - started,
  });
  // A live-state question with no way to look it up: the full way, straight away.
  if (live && !req.reader) return done({ text: "", needsFull: true, why: "unchecked" }, 0);
  const messages: Record<string, unknown>[] = [
    { role: "system", content: `${req.system}\n\n${OLLAMA_DIRECT_RULE}` },
    ...(req.history ?? []),
    { role: "user", content: req.prompt },
  ];
  let lookups = 0;
  let nudged = false;
  try {
    for (let round = 0; ; round++) {
      // The words are held until it is clear this round answers (no lookup, no hand-over word),
      // and, for a live-state question, until something was looked up.
      const canStream = !live || lookups > 0;
      let text = "";
      let held = "";
      let passed = false;
      const calls: { function?: { name?: string; arguments?: Record<string, unknown> } }[] = [];
      const res = await f(`${req.url.replace(/\/+$/, "")}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: ctl.signal,
        body: JSON.stringify({
          model: req.model,
          stream: true,
          // A thinking model would think before every answer: not for a quick one.
          think: false,
          messages,
          // The lookup is offered for live-state questions only (others need none).
          ...(live && req.reader && round < MAX_ROUNDS ? { tools: [TOOL] } : {}),
        }),
      });
      if (!res.ok || !res.body)
        return done(
          { text: "", needsFull: true, why: "error", error: `Ollama answered ${res.status}` },
          lookups,
        );
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let m: { message?: { content?: string; tool_calls?: typeof calls } };
          try {
            m = JSON.parse(line) as typeof m;
          } catch {
            continue;
          }
          if (m.message?.tool_calls?.length) calls.push(...m.message.tool_calls);
          let piece = m.message?.content ?? "";
          if (!piece) continue;
          text += piece;
          if (!canStream || calls.length) continue;
          if (!passed) {
            held += piece;
            const t = held.trimStart();
            if (NEEDS_FULL_MODE.startsWith(t) || t.startsWith(NEEDS_FULL_MODE)) continue;
            // Not words yet (a stray ":" or the start of lookup markup): wait for real ones.
            if (t.replace(/[^\p{L}\p{N}]/gu, "").length < 2 || t.startsWith("<")) continue;
            passed = true;
            piece = held;
          }
          req.onText?.(piece);
        }
      }
      // Some models (Qwen3-Coder) write their lookup as text in their own format instead of a
      // tool call when their template doesn't turn it into one: read it from the text.
      if (!calls.length) calls.push(...textToolCalls(text));
      if (calls.length && req.reader && round < MAX_ROUNDS) {
        messages.push({ role: "assistant", content: calls.length ? "" : text, tool_calls: calls });
        for (const c of calls) {
          const path = String(c.function?.arguments?.path ?? "");
          let out: string;
          if (c.function?.name !== "hearth_read" || !/^\/api\/[\w\-/?=&.%]*$/.test(path))
            out = "Only hearth_read with a Hearth /api/ path is available.";
          else {
            req.onLookup?.(path);
            lookups += 1;
            out = await req.reader
              .read(path)
              .catch((e: Error) => `The lookup failed: ${e.message}`);
          }
          messages.push({ role: "tool", tool_name: "hearth_read", content: out.slice(0, 8000) });
        }
        continue;
      }
      const answer = text.trim();
      if (!answer || answer.startsWith(NEEDS_FULL_MODE))
        return done({ text: "", needsFull: true, why: "work" }, lookups);
      // Not an answer (a stray mark, or lookup markup the model left in its words).
      if (
        answer.replace(/[^\p{L}\p{N}]/gu, "").length < 2 ||
        /<\/?(?:tool_call|function|parameter)\b/.test(answer)
      )
        return done(
          { text: "", needsFull: true, why: "error", error: "no usable answer" },
          lookups,
        );
      // About how things are now, answered without looking: never trusted. A small model often
      // answers from the conversation instead ("still Chrome"): told once to look, it does.
      if (live && lookups === 0) {
        if (!nudged && req.reader && round < MAX_ROUNDS) {
          nudged = true;
          messages.push({
            role: "user",
            content:
              "Look it up with hearth_read first: answer only from what it returns now, not from earlier in the conversation.",
          });
          continue;
        }
        return done({ text: "", needsFull: true, why: "unchecked" }, 0);
      }
      // Held back while it might have been a guess: given now, whole.
      if (!passed) req.onText?.(answer);
      return done({ text: answer, needsFull: false }, lookups);
    }
  } catch (e) {
    return done(
      {
        text: "",
        needsFull: true,
        why: "error",
        error: ctl.signal.aborted && req.signal?.aborted ? "stopped" : (e as Error).message,
      },
      lookups,
    );
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", stop);
  }
}

/** Hearth's read-only lookups for Ollama, through its tools connection (the hearth_api tool). */
export async function hearthReader(
  url: string,
  key: string,
): Promise<OllamaReader & { close(): Promise<void> }> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } =
    await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "hearth-ollama-direct", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    }),
  );
  return {
    async read(path: string) {
      const r = await client.callTool({ name: "hearth_api", arguments: { method: "GET", path } });
      return ((r.content as { text?: string }[] | undefined) ?? [])
        .map((c) => c.text ?? "")
        .join("\n");
    },
    close: () => client.close(),
  };
}

/**
 * Lookups a model wrote as text in Qwen3-Coder's format
 * (<function=hearth_read><parameter=path>/api/...</parameter></function>).
 */
export function textToolCalls(
  text: string,
): { function: { name: string; arguments: Record<string, unknown> } }[] {
  const out: { function: { name: string; arguments: Record<string, unknown> } }[] = [];
  for (const m of text.matchAll(/<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/g)) {
    const args: Record<string, unknown> = {};
    for (const p of m[2]!.matchAll(/<parameter=([\w.-]+)>\s*([\s\S]*?)\s*<\/parameter>/g))
      args[p[1]!] = p[2]!;
    out.push({ function: { name: m[1]!, arguments: args } });
  }
  return out;
}

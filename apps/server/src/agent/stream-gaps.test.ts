/**
 * A working answer in the Lair showed gaps half the chat tall between Ember's short lines
 * (12-23). Claude Code's stream ends every content block, tool calls and thinking included, and
 * each end was passed on as a paragraph break: ten tool calls between two sentences were twenty
 * blank lines in the answer being written. Only a text block's end is a paragraph break now, in
 * the Lair (agent/providers.ts) and in the War Room (engine/runners.ts).
 */
import { describe, expect, it } from "vitest";
import * as providers from "./providers";
import { ClaudeCode, type ExecResult, type RunOptions } from "../engine/runners";

const ev = (event: Record<string, unknown>) => ({ type: "stream_event", event });
const text = (t: string) => [
  ev({ type: "content_block_start", content_block: { type: "text" } }),
  ev({ type: "content_block_delta", delta: { type: "text_delta", text: t } }),
  ev({ type: "content_block_stop" }),
];
const tool = () => [
  ev({ type: "content_block_start", content_block: { type: "tool_use", name: "Bash" } }),
  ev({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{}" } }),
  ev({ type: "content_block_stop" }),
];
const thinking = () => [
  ev({ type: "content_block_start", content_block: { type: "thinking" } }),
  ev({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hmm" } }),
  ev({ type: "content_block_stop" }),
];
/** Ember says a line, works through six tool calls and some thinking, then says the next. */
const working = [
  ...text("I'll check what Sonarr knows about the rest."),
  ...thinking(),
  ...tool(),
  ...tool(),
  ...tool(),
  ...text("The screen demo timed out, so I'll carry on."),
  ...tool(),
  ...tool(),
  ...tool(),
  ...text("Family Matters isn't in Sonarr at all."),
];
const WANT =
  "I'll check what Sonarr knows about the rest.\n\n" +
  "The screen demo timed out, so I'll carry on.\n\n" +
  "Family Matters isn't in Sonarr at all.\n\n";

describe("a working answer has no blank paragraphs for tool steps (12-23)", () => {
  it("the Lair: one paragraph break between lines, none for tools or thinking", () => {
    let out = "";
    const streamer = (
      providers as unknown as {
        textStreamer?: (on: (p: string) => void) => (e: Record<string, unknown>) => void;
      }
    ).textStreamer;
    expect(streamer, "textStreamer").toBeTypeOf("function");
    const feed = streamer!((p) => (out += p));
    for (const e of working) feed(e);
    expect(out).toBe(WANT);
  });

  it("the War Room: the same", () => {
    let out = "";
    const runner = new ClaudeCode("claude") as unknown as {
      handle(ev: Record<string, unknown>, res: ExecResult, o: RunOptions): void;
    };
    const res = {} as ExecResult;
    const o = {
      onDelta: (p: string) => (out += p),
      onLine: () => undefined,
    } as unknown as RunOptions;
    for (const e of working) runner.handle(e, res, o);
    expect(out).toBe(WANT);
  });
});

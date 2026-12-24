import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_CHATS, seedFakeStores } from "../council/fake-stores";
import {
  findPastChat,
  listPastChats,
  missingSession,
  ownWords,
  requirePastChat,
  SessionError,
  storeNote,
} from "./session-picker";

/**
 * "Resume a past chat": the picker reads Claude Code's and Codex's own stores. The stand-in
 * stores are written the way the real programs write theirs (council/fake-stores.ts).
 */

const dirs: string[] = [];
const home = () => {
  const d = mkdtempSync(path.join(tmpdir(), "hearth-chats-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("the past chats picker", () => {
  it("lists Claude Code's chats newest first, with title, first words, folder and date", () => {
    const stores = seedFakeStores(home());
    const chats = listPastChats("claude", { stores });
    expect(chats.map((c) => c.id)).toEqual(FAKE_CHATS.claude.map((c) => c.id));
    expect(chats[0]).toMatchObject({
      cli: "claude",
      // Claude Code's own title for the chat.
      title: "Plan a vegetable garden",
      firstMessage: "Help me plan a small vegetable garden for the back yard.",
      folder: "/home/owner/garden",
      updatedAt: "2026-12-20T10:00:00.000Z",
    });
    // No title: the first thing the owner said, not the wrapper Claude Code put before it.
    expect(chats[1]!.title).toBe("What should a bake sale flyer say?");
  });

  it("lists Codex's chats from its dated folders, named from its index", () => {
    const stores = seedFakeStores(home());
    const chats = listPastChats("codex", { stores });
    expect(chats.map((c) => c.id)).toEqual(FAKE_CHATS.codex.map((c) => c.id));
    expect(chats[0]).toMatchObject({
      cli: "codex",
      title: "Bake sale price list",
      firstMessage: "Make a price list for the bake sale as a table.",
      folder: "/home/owner/bake-sale",
    });
    // Unnamed: its first message, past the environment block Codex adds as a user turn.
    expect(chats[1]!.title).toBe("Sort my seed packets by planting month.");
  });

  it("searches by title, first words and folder", () => {
    const stores = seedFakeStores(home());
    expect(listPastChats("claude", { stores, query: "garden" }).map((c) => c.title)).toEqual([
      "Plan a vegetable garden",
    ]);
    expect(listPastChats("codex", { stores, query: "BAKE-SALE" })).toHaveLength(1);
    expect(listPastChats("codex", { stores, query: "nothing like this" })).toEqual([]);
  });

  it("leaves out helper agents' own transcripts and files with nothing the owner said", () => {
    const h = home();
    const stores = seedFakeStores(h);
    const dir = path.join(stores.claudeHome, "projects", "-home-owner-garden");
    writeFileSync(
      path.join(dir, "0a1b2c3d-1111-4aaa-8aaa-00000000000f.jsonl"),
      `${JSON.stringify({
        type: "user",
        isSidechain: true,
        message: { role: "user", content: "Search the folder for seed lists." },
        cwd: "/home/owner/garden",
      })}\n`,
    );
    writeFileSync(path.join(dir, "0a1b2c3d-1111-4aaa-8aaa-00000000000e.jsonl"), "not json\n");
    writeFileSync(path.join(dir, "notes.txt"), "not a chat");
    const codexDay = path.join(stores.codexHome, "sessions", "2026", "12", "22");
    mkdirSync(codexDay, { recursive: true });
    writeFileSync(
      path.join(codexDay, "rollout-2026-12-22T01-00-00-01a2b3c4-2222-7bbb-9bbb-00000000000f.jsonl"),
      `${JSON.stringify({
        type: "session_meta",
        payload: {
          id: "01a2b3c4-2222-7bbb-9bbb-00000000000f",
          cwd: "/home/owner/garden",
          source: { subagent: "review" },
        },
      })}\n`,
    );
    expect(listPastChats("claude", { stores })).toHaveLength(2);
    expect(listPastChats("codex", { stores })).toHaveLength(2);
  });

  it("reads only the start and end of a very large chat", () => {
    const stores = seedFakeStores(home());
    const big = FAKE_CHATS.claude[0];
    const file = path.join(
      stores.claudeHome,
      "projects",
      big.folder.replace(/[^A-Za-z0-9]/g, "-"),
      `${big.id}.jsonl`,
    );
    // Forty megabytes of assistant turns in the middle, then a title the owner gave it.
    const filler = `${JSON.stringify({ type: "assistant", message: { content: "x".repeat(1_000_000) } })}\n`;
    for (let i = 0; i < 40; i++) appendFileSync(file, filler);
    appendFileSync(
      file,
      `${JSON.stringify({ type: "custom-title", customTitle: "My garden", sessionId: big.id })}\n`,
    );
    const t0 = performance.now();
    const chat = findPastChat("claude", big.id, stores);
    expect(performance.now() - t0).toBeLessThan(1500);
    // The owner's own title wins, and the first words still come from the start of the file.
    expect(chat).toMatchObject({
      title: "My garden",
      firstMessage: expect.stringContaining("garden"),
    });
  });

  it("finds a Codex chat's first words past the long tool list Codex writes before them", () => {
    const stores = seedFakeStores(home());
    const id = "01a2b3c4-2222-7bbb-9bbb-00000000000a";
    const day = path.join(stores.codexHome, "sessions", "2026", "12", "22");
    mkdirSync(day, { recursive: true });
    const line = (o: unknown) => `${JSON.stringify(o)}\n`;
    writeFileSync(
      path.join(day, `rollout-2026-12-22T09-00-00-${id}.jsonl`),
      line({ type: "session_meta", payload: { id, cwd: "/home/owner/garden", source: "exec" } }) +
        // As the real program writes it: its tools, 700 KB of them, before anything was said.
        line({
          type: "response_item",
          payload: { type: "additional_tools", role: "developer", tools: "t".repeat(700_000) },
        }) +
        line({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Which beans climb best?" }],
          },
        }),
    );
    expect(findPastChat("codex", id, stores)).toMatchObject({
      title: "Which beans climb best?",
      folder: "/home/owner/garden",
    });
  });

  it("says plainly when a chat is not on this PC, or a program has no chats", () => {
    const h = home();
    const stores = seedFakeStores(h);
    expect(findPastChat("claude", "0a1b2c3d-1111-4aaa-8aaa-0000000000ff", stores)).toBeUndefined();
    // An id is an id: nothing else is ever looked up as a file name.
    expect(findPastChat("claude", "../../etc/passwd", stores)).toBeUndefined();
    expect(() => requirePastChat("codex", "01a2b3c4-2222-7bbb-9bbb-0000000000ff", stores)).toThrow(
      SessionError,
    );
    expect(() => requirePastChat("codex", "01a2b3c4-2222-7bbb-9bbb-0000000000ff", stores)).toThrow(
      /not on this PC any more/,
    );
    const empty = { claudeHome: path.join(h, "none"), codexHome: path.join(h, "none") };
    expect(listPastChats("claude", { stores: empty })).toEqual([]);
    expect(storeNote("codex", empty)).toBe("Codex has no past chats on this PC yet.");
    expect(storeNote("claude", stores)).toBeUndefined();
  });

  it("recognises the programs' own words for a chat that is gone", () => {
    // Claude Code 2.1.330 and Codex 0.177.3, word for word.
    expect(
      missingSession("No conversation found with session ID: 11111111-2222-4333-8444-555555555555"),
    ).toBe(true);
    expect(
      missingSession(
        "Error: thread/read: thread/read failed: thread not loaded: 01a2a4f6-0000-7a91-b40d-000000000000 (code -32600)",
      ),
    ).toBe(true);
    expect(missingSession("usage limit reached")).toBe(false);
  });

  it("keeps only what the owner typed from a turn", () => {
    expect(ownWords("<system-reminder>be brief</system-reminder>\nPlan a garden")).toBe(
      "Plan a garden",
    );
    expect(ownWords("<command-name>/clear</command-name>")).toBe("");
    // A War Room message to Codex: Hearth's note and guide come first, then the owner's words.
    expect(
      ownWords(
        "You are Claude Code running inside Hearth.\n\n<hearth-guide>\n# Hearth\n</hearth-guide>\n\nPlan a garden",
      ),
    ).toBe("Plan a garden");
  });
});

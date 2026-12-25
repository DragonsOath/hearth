import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CouncilMessage, CouncilSeats } from "@dragon-control/core";
import { Message, isLong } from "./Message";
import { SeatsProvider } from "./parts";

// Who is talking has to be obvious on every message: the seat's picture, its name, a badge in
// words for what it runs on, and a marker on the seat that knows the owner.

const seats: CouncilSeats = {
  "claude-code": { mode: "new", name: "Ash", image: "forge" },
  claude: {
    mode: "resume",
    source: { id: "s-1", title: "A sample chat", folder: "/home/owner/sample" },
    name: "Rowan",
    image: "todo",
    knowsMe: true,
  },
  codex: { mode: "new", name: "Cinder", image: "studio" },
  chatgpt: { mode: "new", name: "Kindle", image: "curator" },
};

const message = (o: Partial<CouncilMessage>): CouncilMessage => ({
  id: 1,
  at: "2026-12-24T10:00:00.000Z",
  author: "claude-code",
  kind: "proposal",
  round: 1,
  body: "Start with a short list.",
  devil: false,
  ...o,
});

/** What the page knows: whether voice is set up, and the owner's picture. */
const client = (o: { voice?: boolean; avatar?: boolean } = {}) => {
  const qc = new QueryClient();
  if (o.voice) qc.setQueryData(["voice"], { configured: true });
  qc.setQueryData(
    ["workspace", false],
    o.avatar
      ? { actions: [], ownerAvatarAt: "2026-12-24T09:00:00.000Z", ownerName: "Sam" }
      : { actions: [] },
  );
  return qc;
};

const html = (
  m: CouncilMessage,
  room: CouncilSeats = seats,
  o: { voice?: boolean; avatar?: boolean } = {},
) =>
  renderToStaticMarkup(
    <QueryClientProvider client={client(o)}>
      <SeatsProvider seats={room}>
        <Message m={m} />
      </SeatsProvider>
    </QueryClientProvider>,
  );

/** The words of a message's heading, without its markup. */
const head = (markup: string) =>
  (/data-testid="council-message-head"[^>]*>(.*?)<\/p>/.exec(markup)?.[1] ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

describe("a message in the Council", () => {
  it("shows each seat's picture, its name, and a badge for what it runs on", () => {
    const programs = [
      ["claude-code", "Ash", "Claude Code", "ember-forge.webp"],
      ["claude", "Rowan", "Claude", "ember-todo.webp"],
      ["codex", "Cinder", "Codex", "ember-studio.webp"],
      ["chatgpt", "Kindle", "ChatGPT", "ember-curator.webp"],
    ] as const;
    for (const [author, name, runsOn, file] of programs) {
      const markup = html(message({ author }));
      expect(markup).toContain(`data-author="${author}"`);
      expect(markup).toContain(`src="/brand/${file}"`);
      expect(markup).toContain(`data-program="${author}"`);
      // The badge is words (with "Runs on" for a screen reader), not a color alone.
      expect(head(markup)).toContain(`${name} Runs on ${runsOn}`);
    }
    // Four seats, four different pictures.
    const pictures = programs.map(
      ([author]) => /src="([^"]+)"/.exec(html(message({ author })))![1],
    );
    expect(new Set(pictures).size).toBe(4);
  });

  it("marks the seat that knows the owner, and only that one", () => {
    expect(head(html(message({ author: "claude", kind: "briefing", round: 0 })))).toBe(
      "Rowan Runs on Claude Knows you About you",
    );
    expect(html(message({ author: "codex" }))).not.toContain("Knows you");
  });

  it("says what kind of message it is, in words", () => {
    expect(head(html(message({ author: "codex", kind: "critique", round: 2, devil: true })))).toBe(
      "Cinder Runs on Codex Devil's advocate",
    );
    expect(head(html(message({ author: "chatgpt", kind: "review", step: 2 })))).toBe(
      "Kindle Runs on ChatGPT Review of step 2",
    );
  });

  it("the owner's own messages are theirs: no badge, no picture of Ember, their own side", () => {
    const markup = html(message({ author: "owner", kind: "owner", body: "Keep it short." }));
    expect(head(markup)).toBe("You");
    expect(markup).not.toContain("agent-badge");
    expect(markup).not.toContain("/brand/ember-");
    expect(markup).toContain("flex-row-reverse");
    expect(markup).toContain("Keep it short.");
  });

  it("the owner's messages carry his own picture, and the person icon only without one", () => {
    const mine = message({ author: "owner", kind: "owner", body: "Go on." });
    const pictured = html(mine, seats, { avatar: true });
    expect(pictured).toContain('data-testid="council-owner-picture"');
    expect(pictured).toContain("/api/owner/avatar?v=");
    const plain = html(mine);
    expect(plain).not.toContain("council-owner-picture");
    expect(plain).toContain("council-avatar");
  });

  it("Hearth's own notes are a plain line, with nobody's name on them", () => {
    const markup = html(message({ author: "system", kind: "note", body: "Round 2 is next." }));
    expect(markup).toContain('data-testid="council-note"');
    expect(markup).not.toContain("council-message-head");
  });

  it("a long message folds to its first lines with Show more; the owner's never fold", () => {
    const long = Array.from({ length: 14 }, (_, i) => `${i + 1}. A step of the plan.`).join(
      String.fromCharCode(10),
    );
    expect(isLong(long)).toBe(true);
    expect(isLong("A short answer.")).toBe(false);
    expect(isLong("x".repeat(601))).toBe(true);
    const folded = html(message({ author: "codex", body: long }));
    expect(folded).toContain("line-clamp-8");
    expect(folded).toContain('data-testid="council-show-more"');
    expect(folded).toContain("Show more");
    // The whole text is still there for a screen reader and for copying.
    expect(folded).toContain("14. A step of the plan.");
    const short = html(message({ author: "codex", body: "Fine by me." }));
    expect(short).not.toContain("council-show-more");
    const mine = html(message({ author: "owner", kind: "owner", body: long }));
    expect(mine).not.toContain("council-show-more");
  });

  it("an agent's message can be read aloud, with the same button as Ember's messages", () => {
    const markup = html(message({ author: "codex", body: "Fine by me." }), seats, { voice: true });
    expect(markup).toContain('data-testid="play-message"');
    expect(markup).toContain('aria-label="Read aloud"');
    // Not the owner's own words, and nothing when voice is not set up at all.
    expect(
      html(message({ author: "owner", kind: "owner", body: "Go on." }), seats, { voice: true }),
    ).not.toContain("play-message");
    expect(html(message({ author: "codex" }))).not.toContain("play-message");
  });

  it("a Council kept before names existed still says who is talking", () => {
    const old: CouncilSeats = { "claude-code": { mode: "new" }, codex: { mode: "new" } };
    const a = html(message({ author: "claude-code" }), old);
    const b = html(message({ author: "codex" }), old);
    expect(head(a)).toBe("Claude Code Runs on Claude Code");
    expect(head(b)).toBe("Codex Runs on Codex");
    expect(/src="([^"]+)"/.exec(a)![1]).not.toBe(/src="([^"]+)"/.exec(b)![1]);
  });
});

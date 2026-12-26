import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CouncilMessage, CouncilSeats } from "@dragon-control/core";
import { Message, isLong } from "./Message";
import { SeatsProvider } from "./parts";
import { RoomActionsProvider, type RoomActions } from "./room";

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

/** The words of a message's heading, without its markup (and without the clock time). */
const head = (markup: string) =>
  (/data-testid="council-message-head"[^>]*>(.*?)<\/p>/.exec(markup)?.[1] ?? "")
    .replace(/<time[^>]*>.*?<\/time>/g, " ")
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

  it("in the room, a message can be replied to and copied, and each question answered", () => {
    const asked = message({
      id: 7,
      author: "codex",
      body: "Two things. How big is the garden? Do you want raised beds?",
    });
    const reply = message({
      id: 8,
      author: "owner",
      kind: "owner",
      body: "Raised.",
      replyTo: { id: 7, quote: "Do you want raised beds?" },
    });
    const actions: RoomActions = {
      reply: () => undefined,
      answered: (id, q) => id === 7 && q === "Do you want raised beds?",
      jump: () => undefined,
      messages: [asked, reply],
    };
    const inRoom = (m: CouncilMessage) =>
      renderToStaticMarkup(
        <QueryClientProvider client={client()}>
          <SeatsProvider seats={seats}>
            <RoomActionsProvider value={actions}>
              <Message m={m} />
            </RoomActionsProvider>
          </SeatsProvider>
        </QueryClientProvider>,
      );
    const markup = inRoom(asked);
    expect(markup).toContain('aria-label="Reply to Cinder"');
    expect(markup).toContain('data-testid="council-copy"');
    // Each question by itself, the answered one marked.
    expect(markup.match(/data-testid="council-question"/g)).toHaveLength(2);
    expect(markup).toContain("Answer Cinder&#x27;s question: How big is the garden?");
    expect(markup).toMatch(/data-answered="true"[^]*Do you want raised beds\?/);
    // His reply carries the quote, which leads back to the original.
    const mine = inRoom(reply);
    expect(mine).toContain('data-testid="council-reply-quote"');
    expect(mine).toContain("Cinder");
    expect(mine).toContain("Do you want raised beds?");
    // Outside the room (no actions), nothing to reply with.
    expect(html(asked)).not.toContain("council-reply");
    // More than three questions fold behind one line, to keep the message calm.
    const many = message({
      id: 9,
      author: "codex",
      body: "Is it sunny? Is it big? Is it wet? Is it flat?",
    });
    const folded = inRoom(many);
    expect(folded).toContain('data-testid="council-questions-fold"');
    expect(folded).toContain("4 questions for you");
    expect(inRoom(asked)).not.toContain("council-questions-fold");
  });

  it("every seat has a color of its own, on its name and its badge", () => {
    // The seat's place in the team picks its color: first seat, first color.
    const tints = (["claude-code", "claude", "codex", "chatgpt"] as const).map(
      (author) => /--color-seat-(\d)/.exec(html(message({ author })))?.[1],
    );
    expect(tints).toEqual(["1", "2", "3", "4"]);
    // Two seats of one kind are two colors: the color is the seat's, not the program's.
    const twins: CouncilSeats = { codex: { mode: "new" }, "codex-2": { mode: "new" } };
    expect(/--color-seat-(\d)/.exec(html(message({ author: "codex" }), twins))?.[1]).toBe("1");
    expect(/--color-seat-(\d)/.exec(html(message({ author: "codex-2" }), twins))?.[1]).toBe("2");
    // His own messages keep the theme's accent, not a seat's color.
    expect(html(message({ author: "owner", kind: "owner" }))).not.toContain("--color-seat-");
  });

  it("an agent's name inside what another agent said wears that agent's color", () => {
    const markup = html(message({ author: "codex", body: "I agree with Ash, not with Kindle." }));
    expect(markup.match(/data-testid="council-mention"/g)).toHaveLength(2);
    expect(markup).toMatch(/data-seat="claude-code"[^>]*>Ash</);
    expect(markup).toMatch(/var\(--color-seat-4\)[^>]*data-testid="council-mention"[^>]*>Kindle</);
    // The words themselves are all still there, in order.
    const text = markup
      .split("<")
      .map((part, i) => (i === 0 ? part : part.slice(part.indexOf(">") + 1)))
      .join("");
    expect(text).toContain("I agree with Ash, not with Kindle.");
  });

  it("on top of a round his message is one strip, kept short, with Show more when it is long", () => {
    const lead = (m: CouncilMessage) =>
      renderToStaticMarkup(
        <QueryClientProvider client={client()}>
          <SeatsProvider seats={seats}>
            <Message m={m} variant="lead" />
          </SeatsProvider>
        </QueryClientProvider>,
      );
    const short = lead(message({ author: "owner", kind: "owner", body: "Keep it cheap." }));
    expect(short).toContain('data-author="owner"');
    expect(short).toContain("Keep it cheap.");
    expect(head(short)).toBe("You");
    // Not a bubble on his side of a chat: a strip the width of the page.
    expect(short).not.toContain("flex-row-reverse");
    expect(short).not.toContain("council-show-more");
    const long = lead(
      message({
        author: "owner",
        kind: "owner",
        body: ["One.", "Two.", "Three.", "Four."].join("\n"),
      }),
    );
    expect(long).toContain("line-clamp-2");
    expect(long).toContain('data-testid="council-show-more"');
    expect(long).toContain("Four.");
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

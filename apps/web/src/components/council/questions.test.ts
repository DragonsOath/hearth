import { describe, expect, it } from "vitest";
import type { CouncilMessage } from "@dragon-control/core";
import { answeredQuestions, isAnswered, oneLine, openQuestions, questionsIn } from "./questions";

// The agents' questions for the owner, found in their messages, and which ones he has answered.

const msg = (o: Partial<CouncilMessage>): CouncilMessage => ({
  id: 1,
  at: "2026-12-24T10:00:00.000Z",
  author: "codex",
  kind: "answer",
  round: 0,
  body: "",
  ...o,
});

describe("questions in an agent's message", () => {
  it("finds each sentence that ends in a question mark, numbered or not", () => {
    const body = [
      "Two things first. How big is the garden? It matters.",
      "1. Do you want raised beds?",
      "- Is there a tap nearby?",
      "Ok?",
    ].join("\n");
    expect(questionsIn(body)).toEqual([
      "How big is the garden?",
      "Do you want raised beds?",
      "Is there a tap nearby?",
    ]);
    // Every quote is words from the message, which is what the server checks.
    for (const q of questionsIn(body)) expect(body).toContain(q);
    expect(questionsIn("No questions here.")).toEqual([]);
  });

  it("knows which ones the owner answered, and lists the rest oldest first", () => {
    const a = msg({ id: 1, author: "codex", body: "How big is it? Is it sunny?" });
    const b = msg({ id: 2, author: "claude", body: "What is the budget?" });
    const reply = msg({
      id: 3,
      author: "owner",
      kind: "owner",
      body: "Very sunny.",
      replyTo: { id: 1, quote: "Is it sunny?" },
    });
    const done = answeredQuestions([a, b, reply]);
    expect(isAnswered(done, 1, "Is it sunny?")).toBe(true);
    expect(isAnswered(done, 1, "How big is it?")).toBe(false);
    expect(openQuestions([a, b, reply]).map((q) => [q.author, q.quote])).toEqual([
      ["codex", "How big is it?"],
      ["claude", "What is the budget?"],
    ]);
    // His own questions and Hearth's notes are not questions for him.
    expect(openQuestions([msg({ author: "owner", kind: "owner", body: "Why not?" })])).toEqual([]);
  });

  it("a quote chip shows one line", () => {
    expect(oneLine("First line.\nSecond.")).toBe("First line.");
    expect(oneLine("x".repeat(200), 10)).toBe("xxxxxxxxx…");
  });
});

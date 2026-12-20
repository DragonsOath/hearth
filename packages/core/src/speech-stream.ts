/**
 * A reply arriving piece by piece, cut into sentences as soon as each one is complete, so Ember
 * speaks the first sentence while the AI is still writing the rest (12-19, the owner: "speak each
 * sentence as soon as it's complete; don't wait for the whole reply").
 *
 * A sentence is complete when its ending (. ! ? or a line break) is followed by the start of the
 * next one, so "Version 5.2.4" and "e.g. this" are never cut early: the stream waits for the next
 * word before deciding. end() gives whatever is left.
 */
export class SentenceStream {
  private buf = "";

  /** More of the reply. Returns the sentences it completed (often none). */
  push(piece: string): string[] {
    this.buf += piece;
    const out: string[] = [];
    for (;;) {
      const cut = boundary(this.buf);
      if (cut < 0) break;
      const s = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut).replace(/^\s+/, "");
      if (s) out.push(s);
    }
    return out;
  }

  /** The reply is complete: what is left, as one last sentence (or nothing). */
  end(): string[] {
    const s = this.buf.trim();
    this.buf = "";
    return s ? [s] : [];
  }
}

/** Where the first complete sentence ends, or -1 while it may still be going. */
function boundary(text: string): number {
  // A blank line (a paragraph or a list item) always ends what came before it.
  const para = /\n\s*\n|\n\s*(?:[-*•]|\d+[.)])\s/.exec(text);
  // Sentence ending, spaces, then the start of the next sentence.
  const end = /[.!?]["')\]]*\s+(?=["'([]?[A-Z0-9])/.exec(text);
  const cuts = [para?.index ?? -1, end ? end.index + end[0].length : -1].filter((i) => i > 0);
  return cuts.length ? Math.min(...cuts) : -1;
}

/**
 * The Lair's replies as they are written (12-19, the owner: "stream text to the screen and to
 * voice as it arrives"). Each conversation's answer in progress is kept here in memory only, and
 * the owner's page follows it (GET /api/agent/conversations/:id/live). The finished answer is
 * saved in the conversation as before; nothing here is stored.
 *
 * A light run that hands over to the full one starts with NEEDS_FULL_MODE: those words are never
 * shown, and the full run's words follow.
 */
export type LiveEvent = { type: "text"; text: string } | { type: "reset" } | { type: "done" };

interface Live {
  text: string;
  /** Held back while it might still be the hand-over word. */
  held: string;
  subs: Set<(ev: LiveEvent) => void>;
}

export class LiveText {
  private live = new Map<string, Live>();

  constructor(private readonly handOver = "NEEDS_FULL_MODE") {}

  private of(id: string): Live {
    let l = this.live.get(id);
    if (!l) {
      l = { text: "", held: "", subs: new Set() };
      this.live.set(id, l);
    }
    return l;
  }

  /** A new run of the answer starts (a second run replaces the first one's words). */
  start(id: string) {
    const l = this.of(id);
    // Words already shown are taken back; held ones (the hand-over word) were never shown.
    if (l.text) this.emit(l, { type: "reset" });
    l.text = "";
    l.held = "";
  }

  push(id: string, piece: string) {
    const l = this.of(id);
    if (!l.text) {
      // The start of a reply: wait until it can't be the hand-over word.
      l.held += piece;
      const t = l.held.trimStart();
      if (this.handOver.startsWith(t) || t.startsWith(this.handOver)) return;
      piece = l.held;
      l.held = "";
    }
    l.text += piece;
    this.emit(l, { type: "text", text: piece });
  }

  done(id: string) {
    const l = this.live.get(id);
    if (!l) return;
    this.emit(l, { type: "done" });
    this.live.delete(id);
  }

  /** Follow a conversation's answer: what is written so far first, then each new piece. */
  follow(id: string, send: (ev: LiveEvent) => void): () => void {
    const l = this.of(id);
    if (l.text) send({ type: "text", text: l.text });
    l.subs.add(send);
    return () => {
      l.subs.delete(send);
      if (!l.subs.size && !l.text && !l.held) this.live.delete(id);
    };
  }

  private emit(l: Live, ev: LiveEvent) {
    for (const s of l.subs) s(ev);
  }
}

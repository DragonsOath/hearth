import type { CouncilSeatId } from "@dragon-control/core";

/**
 * The agents' names inside what was said (borrowed from the owner's older Crew app, where a
 * teammate's name in a message wore that teammate's color): "I disagree with Cinder" shows Cinder
 * in Cinder's own color, so who is being talked about is plain at a glance. Nothing here touches
 * the screen.
 */

export type MentionPart = string | { seat: CouncilSeatId; text: string };

const escape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A message's words in pieces: plain text, and each agent's name (with its "@" when it has one).
 * A name counts only as a whole word, spelled as the agent is called, so "Ash" is found and
 * "ashes" or "ash" is not. The longest name wins ("Claude Code" before "Claude").
 */
export function mentionParts(
  body: string,
  seats: readonly { id: CouncilSeatId; name: string }[],
): MentionPart[] {
  const named = seats.filter((s) => s.name.trim().length > 1);
  if (!named.length || !body) return body ? [body] : [];
  const byLength = [...named].sort((a, b) => b.name.length - a.name.length);
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}@])@?(${byLength.map((s) => escape(s.name)).join("|")})(?![\\p{L}\\p{N}])`,
    "gu",
  );
  const parts: MentionPart[] = [];
  let from = 0;
  for (const m of body.matchAll(re)) {
    const seat = byLength.find((s) => s.name === m[1]);
    if (!seat) continue;
    if (m.index > from) parts.push(body.slice(from, m.index));
    parts.push({ seat: seat.id, text: m[0] });
    from = m.index + m[0].length;
  }
  if (from < body.length) parts.push(body.slice(from));
  return parts;
}

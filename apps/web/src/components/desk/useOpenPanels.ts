import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { CaveMessage } from "@dragon-control/core";
import { deskSearch, keyOf, panelsFrom, withPanel, type Panel } from "./layout";

/**
 * "open:service:<id>@<tab>", the step Ember's open_panel tool leaves in the conversation, or
 * "open:tool:shared-vault@invite:..." from draft_vault_invite (a tool panel Ember may open).
 */
export function openedPanel(ref: string | undefined): Panel | undefined {
  const m = /^open:(service|tool):([^@]+)(?:@(.+))?$/.exec(ref ?? "");
  if (!m) return undefined;
  if (m[1] === "tool" && m[2] !== "shared-vault") return undefined;
  return { kind: m[1] as "service" | "tool", id: m[2]!, ...(m[3] ? { tab: m[3] } : {}) };
}

/**
 * Opens the panels Ember asks for while you watch (11-15, the owner: "it should be able to open a
 * panel on request regardless of Show & Tell"). Only steps that appear after the chat is shown
 * count, so reopening an old conversation never rearranges the screen. On a phone the panel comes
 * to the front, as when you pick it from Panels.
 */
/** Older than this before the chat was opened: from before, never reopened (allows for clocks). */
const OLD_MS = 30_000;

export function useOpenPanels(conversationId: string | undefined, messages?: CaveMessage[]) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  // Per conversation: what was already there when it was first shown here.
  const seen = useRef(new Map<string, Set<string>>());
  // When this chat was opened. A conversation started here (its first answer arrives after the
  // first look) still opens what Ember asks for: only older messages count as already there
  // (12-21: "Set it up with Ember" starts a new chat, and its first answer opens Shared Vault).
  const [opened] = useState(() => Date.now());
  useEffect(() => {
    if (!conversationId || !messages) return;
    const steps = messages.flatMap((m, i) =>
      (m.activity ?? []).map((a) => ({
        key: `${i}:${m.at}:${a.id}`,
        panel: openedPanel(a.ref),
        old: Date.parse(m.at) < opened - OLD_MS,
      })),
    );
    let known = seen.current.get(conversationId);
    if (!known) {
      known = new Set(steps.filter((s) => s.old).map((s) => s.key));
      seen.current.set(conversationId, known);
    }
    const fresh = steps.filter((s) => s.panel && !known.has(s.key));
    for (const s of steps) known.add(s.key);
    if (!fresh.length) return;
    const base = pathname === "/" ? new URLSearchParams(params) : new URLSearchParams();
    base.delete("view");
    let next = pathname === "/" ? panelsFrom(params) : [];
    for (const s of fresh) next = withPanel(next, s.panel!);
    navigate(`/${deskSearch(base, next, keyOf(fresh.at(-1)!.panel!))}`);
  }, [conversationId, messages, navigate, pathname, params, opened]);
}

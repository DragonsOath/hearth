import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  AiBudget,
  AiUsageReport,
  CaveAnswerMeta,
  CaveFocus,
  CaveMessage,
  CavePersonality,
  JurisdictionEntry,
  JurisdictionKind,
} from "@dragon-control/core";
import { api } from "./api";

/** Ember: conversations, its jurisdiction, and what the AI costs. */

export interface CaveConversationSummary {
  id: string;
  source: "app" | "voice" | "api";
  title: string;
  status: "idle" | "working";
  updatedAt: string;
  projectId?: string;
  /** Its Thread Look (THREAD_LOOKS): the small Ember picture on the thread. */
  look?: string;
  /** The main conversation the hub on Home continues. */
  main?: boolean;
  /** Remote Control (/rc) is on: the conversation is live in the Claude app too. */
  remote?: { title: string; url?: string; connecting: boolean };
}

export interface CaveConversation extends CaveConversationSummary {
  messages: CaveMessage[];
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return (...keys: string[]) => {
    for (const key of keys) void queryClient.invalidateQueries({ queryKey: [key] });
  };
}

export function useCaveConversations(projectId?: string) {
  return useQuery({
    queryKey: ["conversations", "list", projectId ?? "all"],
    queryFn: () =>
      api<CaveConversationSummary[]>(
        "GET",
        `/api/agent/conversations${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
      ),
  });
}

/** The main conversation (made on first use), so the hub always continues the same one. */
export function useMainConversation() {
  return useQuery({
    queryKey: ["conversations", "main"],
    queryFn: () => api<CaveConversation>("GET", "/api/agent/conversations/main"),
    staleTime: 60_000,
  });
}

export function useCaveConversation(id: string | undefined) {
  return useQuery({
    queryKey: ["conversations", id],
    queryFn: () =>
      api<CaveConversation>("GET", `/api/agent/conversations/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
    // The answer keeps coming on the server even if this page was closed; check back for it.
    // While it works, steps appear as they happen.
    // Remote Control on: what is said in the Claude app shows up here as it happens.
    refetchInterval: (q) =>
      q.state.data?.status === "working" ? 1200 : q.state.data?.remote ? 1500 : false,
  });
}

/**
 * The answer being written, as it is shown: no citation marks, and at most one blank line between
 * paragraphs (12-23, the owner: a working answer showed gaps half the chat tall between Ember's
 * lines, one blank paragraph for each tool step). Its box keeps line breaks (pre-wrap), so blank
 * lines would otherwise show as they came.
 */
export function liveAnswerShown(text: string): string {
  return text
    .replace(/\s*\[(?:E|C)\d+\]/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The answer being written (12-19, the owner: "stream text to the screen and to voice as it
 * arrives"): its words while Ember works, "" otherwise. `onPiece` gets each new piece (to speak
 * it), `onReset` when a second run replaces the first one's words. When the answer is done the
 * saved one is read at once, not at the next check.
 */
export function useLiveAnswer(
  conversationId: string | undefined,
  working: boolean,
  onPiece?: (piece: string) => void,
  onReset?: () => void,
): string {
  // The words belong to one answer: another conversation, or the next answer, starts empty.
  const key = conversationId && working ? conversationId : "";
  const [live, setLive] = useState({ key: "", text: "" });
  const qc = useQueryClient();
  const piece = useRef(onPiece);
  const reset = useRef(onReset);
  useLayoutEffect(() => {
    piece.current = onPiece;
    reset.current = onReset;
  });
  useEffect(() => {
    if (!key || typeof EventSource === "undefined") return;
    // Each connection starts with everything written so far, so its first words replace what was
    // shown: a reconnect mid-answer never shows the same lines twice (12-29).
    let fresh = true;
    const es = new EventSource(`/api/agent/conversations/${encodeURIComponent(key)}/live`);
    es.onmessage = (m: MessageEvent<string>) => {
      let ev: { type?: string; text?: string };
      try {
        ev = JSON.parse(m.data) as typeof ev;
      } catch {
        return;
      }
      if (ev.type === "text" && ev.text) {
        const add = ev.text;
        const first = fresh;
        fresh = false;
        setLive((l) => ({ key, text: (l.key === key && !first ? l.text : "") + add }));
        piece.current?.(add);
      } else if (ev.type === "reset") {
        setLive({ key, text: "" });
        reset.current?.();
      } else if (ev.type === "done") {
        es.close();
        void qc.invalidateQueries({ queryKey: ["conversations", key] });
      }
    };
    // A dropped connection: the page's regular check still brings the answer.
    es.onerror = () => es.close();
    return () => es.close();
  }, [key, qc]);
  return live.key === key ? live.text : "";
}

/** A project's ongoing conversation (made on first use), separate from the main one. */
export function useProjectConversation(projectId: string | undefined) {
  return useQuery({
    queryKey: ["conversations", "project", projectId],
    queryFn: () =>
      api<CaveConversation>("GET", `/api/projects/${encodeURIComponent(projectId!)}/conversation`),
    enabled: Boolean(projectId),
    staleTime: 60_000,
  });
}

export function useAsk() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: {
      text: string;
      conversationId?: string;
      lastVisit?: string;
      projectId?: string;
      focus?: CaveFocus;
      attachments?: string[];
      /** Spoken (from the microphone): the answer is read aloud. */
      spoken?: boolean;
      /** Sent while the previous answer was under way: more to the same request. */
      followUp?: boolean;
      /** A new conversation's Thread Look. */
      look?: string;
      /** A new conversation's name, given when it was started. */
      title?: string;
    }) =>
      api<{
        conversationId: string;
        status: "answered" | "working";
        reply?: string;
        meta?: CaveAnswerMeta;
        /** The "About:" chip wasn't what the message was about: the page drops it. */
        focusDropped?: boolean;
      }>(
        "POST",
        "/api/agent/conversations",
        // Short wait: the page shows "looking into it" and polls, so a slow
        // answer never holds the request open on a phone connection.
        { ...body, wait: 3 },
      ),
    onSettled: () => invalidate("conversations", "workspace", "ai-usage"),
  });
}

export function useJurisdiction() {
  return useQuery({
    queryKey: ["jurisdiction"],
    queryFn: () => api<JurisdictionEntry[]>("GET", "/api/jurisdiction"),
  });
}

export function useAddJurisdiction() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: {
      kind: JurisdictionKind;
      name: string;
      value?: string;
      access: "in" | "out";
      note?: string;
    }) => api<JurisdictionEntry>("POST", "/api/jurisdiction", body),
    onSettled: () => invalidate("jurisdiction", "audit"),
  });
}

export function useRemoveJurisdiction() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api("DELETE", `/api/jurisdiction/${encodeURIComponent(id)}`),
    onSettled: () => invalidate("jurisdiction", "audit"),
  });
}

export function useAiUsage() {
  return useQuery({
    queryKey: ["ai-usage"],
    queryFn: () => api<AiUsageReport>("GET", "/api/ai/usage"),
  });
}

export function useSetBudget() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (
      patch: Partial<Omit<AiBudget, "dailyUsd" | "dailyTokens" | "dailyRuns">> & {
        dailyRuns?: number | null;
      },
    ) => api<AiBudget>("PATCH", "/api/ai/budget", patch),
    onSettled: () => invalidate("ai-usage", "audit"),
  });
}

/** How Ember talks. The rules it follows never depend on this. */
export function usePersonality() {
  return useQuery({
    queryKey: ["cave-personality"],
    queryFn: () => api<CavePersonality>("GET", "/api/agent/personality"),
  });
}

export function useSetPersonality() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (p: CavePersonality) => api<CavePersonality>("PUT", "/api/agent/personality", p),
    onSettled: () => invalidate("cave-personality", "audit"),
  });
}

/** Your name for a conversation. */
export function useRenameConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api("PATCH", `/api/agent/conversations/${encodeURIComponent(id)}`, { title }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["conversations"] }),
  });
}

/** A thread's picture (Thread Looks): another look, or null for none. */
export function useSetConversationLook() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, look }: { id: string; look: string | null }) =>
      api("PATCH", `/api/agent/conversations/${encodeURIComponent(id)}`, { look }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["conversations"] }),
  });
}

/** A conversation the search found, with the line that matched and its place in the thread. */
export interface ConversationHit {
  id: string;
  title: string;
  look?: string;
  updatedAt: string;
  projectId?: string;
  match?: { text: string; role: string; at: string; index: number };
}

/** "Where did we talk about this?": every conversation's words, searched on this Hearth. */
export function useConversationSearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: ["conversations", "search", term],
    queryFn: () =>
      api<ConversationHit[]>(
        "GET",
        `/api/agent/conversations/search?q=${encodeURIComponent(term)}`,
      ),
    enabled: term.length >= 2,
    staleTime: 15_000,
  });
}

/** Deletes a conversation and its messages for good. */
export function useDeleteConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api("DELETE", `/api/agent/conversations/${encodeURIComponent(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["conversations"] }),
  });
}

/** Ember continues this conversation from now on (the Lair's current one). */
export async function continueConversation(id: string) {
  await api("PUT", "/api/agent/conversations/main", { conversationId: id });
}

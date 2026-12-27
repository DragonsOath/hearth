import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  RequestLineSettings,
  RequestLineView,
  TextRequest,
  TextRequestWording,
} from "@dragon-control/core";
import { api } from "./api";

/**
 * The Request line (Settings > Request line, and its approvals on Home): friends and family text
 * what they want, and each ask waits here for the owner's Approve or Decline.
 */

const KEY = ["text-requests"];
const WAITING = ["text-requests", "waiting"];

export function useRequestLine() {
  return useQuery({
    queryKey: KEY,
    queryFn: () => api<RequestLineView>("GET", "/api/text-requests"),
    // A phone coming online, a text arriving, an approval's text leaving: kept fresh while open.
    refetchInterval: 10_000,
  });
}

/** What waits on the owner. Asked only when the workspace says something does. */
export function useTextRequestsWaiting(enabled: boolean) {
  return useQuery({
    queryKey: WAITING,
    queryFn: () => api<{ requests: TextRequest[] }>("GET", "/api/text-requests/waiting"),
    enabled,
    refetchInterval: 15_000,
    select: (d) => d.requests,
  });
}

/**
 * Brings the list, the count in the top bar and the Jobs page up to date. The card calls it
 * itself after an answer, a moment late, so "Approved" can be read before the card goes.
 */
export function useRefreshTextRequests() {
  return useRefresh();
}

function useRefresh() {
  const queryClient = useQueryClient();
  // The same function every render, so an effect can depend on it.
  return useCallback(
    (view?: RequestLineView) => {
      if (view && "settings" in view) queryClient.setQueryData(KEY, view);
      else void queryClient.invalidateQueries({ queryKey: KEY });
      void queryClient.invalidateQueries({ queryKey: WAITING });
      // The count in the top bar, and the plans on the Jobs page, follow.
      void queryClient.invalidateQueries({ queryKey: ["workspace"] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
    [queryClient],
  );
}

export type SettingsPatch = Partial<Omit<RequestLineSettings, "wording">> & {
  wording?: Partial<TextRequestWording>;
};

export function useSaveRequestLine() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (patch: SettingsPatch) =>
      api<RequestLineView>("PUT", "/api/text-requests/settings", patch),
    onSuccess: refresh,
  });
}

export function useAddTextPerson() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (person: { name: string; phone: string; vaultPersonId?: string }) =>
      api<RequestLineView>("POST", "/api/text-requests/people", person),
    onSuccess: refresh,
  });
}

export function useRemoveTextPerson() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) =>
      api<RequestLineView>("DELETE", `/api/text-requests/people/${encodeURIComponent(id)}`),
    onSuccess: refresh,
  });
}

/** What someone watches on (a media server or an added player); "" for every link. */
export function useTextPersonWatch() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ id, watchOn }: { id: string; watchOn: string }) =>
      api<RequestLineView>("PUT", `/api/text-requests/people/${encodeURIComponent(id)}/watch`, {
        watchOn,
      }),
    onSuccess: refresh,
  });
}

/** Test mode: a text as if it had just arrived. Nothing is sent for it. */
export function useTestText() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (text: { from: string; body: string }) =>
      api<{ result: { outcome: string; requestId?: string }; view: RequestLineView }>(
        "POST",
        "/api/text-requests/test",
        text,
      ),
    onSuccess: (r) => refresh(r.view),
  });
}

export function useDecideTextRequest() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; decision: "approve" | "decline"; fingerprint?: string }) =>
      api<TextRequest>("POST", `/api/text-requests/${encodeURIComponent(v.id)}/decision`, {
        decision: v.decision,
        ...(v.fingerprint ? { fingerprint: v.fingerprint } : {}),
      }),
    onError: () => refresh(),
  });
}

export function useAllowNumber() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; name: string }) =>
      api<TextRequest>("POST", `/api/text-requests/${encodeURIComponent(v.id)}/allow`, {
        name: v.name,
      }),
    onError: () => refresh(),
  });
}

export function useBlockNumber() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>("POST", `/api/text-requests/${encodeURIComponent(id)}/block`),
    onError: () => refresh(),
  });
}

/** "Already in your library": send the answer, or just clear it. */
export function useTellRequester() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; send: boolean }) =>
      api<void>("POST", `/api/text-requests/${encodeURIComponent(v.id)}/tell`, { send: v.send }),
    onError: () => refresh(),
  });
}

/** A request that did not work, once more. It still ends in an approval, never a request. */
export function useRetryTextRequest() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) =>
      api<TextRequest>("POST", `/api/text-requests/${encodeURIComponent(id)}/retry`),
    onError: () => refresh(),
  });
}

/** "Check now": looks for requested titles that have arrived, without waiting for the next look. */
export function useCheckArrivals() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: () => api<RequestLineView>("POST", "/api/text-requests/check", {}),
    onSuccess: refresh,
  });
}

/** The picture a text carried (the arrival banner), from the owner's own log. */
export const textPicture = (messageId: number) =>
  `/api/text-requests/messages/${messageId}/picture`;

/**
 * What a picture will look like with what is being typed: the name for the media server (empty:
 * the server's own name) and the two lines of words on it. `kind`: the arrival picture, or the
 * one for a title that was already in the library.
 */
export const arrivalPreview = (typed: {
  name: string;
  top: string;
  label: string;
  kind?: "ready" | "available";
}) =>
  `/api/text-requests/preview/arrival?${new URLSearchParams({
    name: typed.name.trim(),
    top: typed.top.trim(),
    label: typed.label.trim(),
    ...(typed.kind === "available" ? { kind: "available" } : {}),
  }).toString()}`;

/** Makes this phone the Request line: its key, shown to the app once and never kept by the page. */
export function useConnectPhone() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (name: string) =>
      api<{ key: string }>("POST", "/api/text-requests/phone", { name }),
    onSuccess: () => refresh(),
  });
}

export function useDisconnectPhone() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: () => api<RequestLineView>("DELETE", "/api/text-requests/phone"),
    onSuccess: refresh,
  });
}

export function useDiscordLink() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { step: "send" } | { step: "confirm"; userId: string } | { step: "unlink" }) =>
      v.step === "send"
        ? api<RequestLineView>("POST", "/api/text-requests/discord/link")
        : v.step === "confirm"
          ? api<RequestLineView>("POST", "/api/text-requests/discord/confirm", { userId: v.userId })
          : api<RequestLineView>("DELETE", "/api/text-requests/discord"),
    onSuccess: refresh,
  });
}

/** A poster through Hearth (the browser never loads TMDB itself). */
export function textRequestPoster(request: Pick<TextRequest, "serviceId" | "title">) {
  const p = request.title?.poster;
  return p && request.serviceId
    ? `/api/services/${encodeURIComponent(request.serviceId)}/dashboard/poster?path=${encodeURIComponent(p)}`
    : undefined;
}

/* ---------- the Hearth app on this phone ---------- */

/** What the Hearth app for Android offers a page it shows (apps/android, RequestLineBridge). */
export interface HearthAppRequestLine {
  /** JSON: { supported, on, permission, phone }. */
  requestLineStatus(): string;
  /** Asks for the text permissions with its own explanation, then starts with this key. */
  requestLineStart(key: string): void;
  requestLineStop(): void;
  /** Explains chat messages and opens Android's notification access page (newer apps only). */
  requestLineChat?(): void;
  /** Asks Android to let Hearth match a contact's name to their number (newer apps only). */
  requestLineContacts?(): void;
}

export interface AppLineStatus {
  /** This phone can send and receive texts. */
  supported: boolean;
  /** The Request line is running on this phone. */
  on: boolean;
  /** The text permissions are granted. */
  permission: boolean;
  /** The phone's own name ("Pixel 7"). */
  phone: string;
  /**
   * How this phone reads messages: `chat` is its messaging app's notifications (chat messages,
   * picture messages and group chats too), `sms` plain texts. Undefined in an app from before
   * chat messages.
   */
  chat?: boolean;
  sms?: boolean;
  /** Contacts may be read, to put a number to the name a notification shows. */
  contacts?: boolean;
  /** Android has the notification reader running (allowed is not always running). */
  listening?: boolean;
}

/** The app's Request line, when this page is open inside a version of the app that has it. */
export function hearthAppLine(win: unknown = window): HearthAppRequestLine | undefined {
  const app = (win as { HearthApp?: Partial<HearthAppRequestLine> }).HearthApp;
  return app && typeof app.requestLineStatus === "function" && typeof app.requestLineStart === "function"
    ? (app as HearthAppRequestLine)
    : undefined;
}

/** Inside a Hearth app from before the Request line: it has to be updated first. */
export function inOlderHearthApp(win: unknown = window): boolean {
  return Boolean((win as { HearthApp?: unknown }).HearthApp) && !hearthAppLine(win);
}

export function appLineStatus(app: HearthAppRequestLine | undefined): AppLineStatus | undefined {
  if (!app) return undefined;
  try {
    const s = JSON.parse(app.requestLineStatus()) as Partial<AppLineStatus>;
    return {
      supported: s.supported === true,
      on: s.on === true,
      permission: s.permission === true,
      phone: typeof s.phone === "string" && s.phone ? s.phone.slice(0, 60) : "Android phone",
      ...(typeof s.chat === "boolean" ? { chat: s.chat } : {}),
      ...(typeof s.sms === "boolean" ? { sms: s.sms } : {}),
      ...(typeof s.contacts === "boolean" ? { contacts: s.contacts } : {}),
      ...(typeof s.listening === "boolean" ? { listening: s.listening } : {}),
    };
  } catch {
    return undefined;
  }
}

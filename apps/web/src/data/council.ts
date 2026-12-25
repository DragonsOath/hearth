import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CouncilCli,
  CouncilSeatHealth,
  CouncilSeatId,
  CouncilStepOwner,
  CouncilSummary,
  CouncilTeam,
  CouncilView,
  EmberPictureId,
  PastChatList,
  ProjectColor,
} from "@dragon-control/core";
import { api } from "./api";

/** The Council (docs/design/COUNCIL.md): the owner and a team of AI agents on one task. */

export interface CouncilHome {
  /** The PC the Council's agents run on. */
  pc: string;
  councils: CouncilSummary[];
  /** Which kinds of agent can take part on that PC (installed and signed in). */
  seats: CouncilSeatHealth[];
}

export type CouncilRoom = CouncilView & { health: CouncilSeatHealth[] };

export function useCouncils(enabled = true) {
  return useQuery({
    queryKey: ["council", "list"],
    queryFn: () => api<CouncilHome>("GET", "/api/council"),
    enabled,
    refetchInterval: (q) => (q.state.data?.councils.some((c) => c.running) ? 3000 : 20_000),
  });
}

/**
 * The Councils alone, for the places that only link to them (Home's project cards, the War Room's
 * Open menu). It asks nothing of the programs, so it is cheap to keep current. A session that may
 * not see Councils (a home tablet, an access key) simply gets none.
 */
export function useCouncilLinks(enabled = true) {
  return useQuery({
    queryKey: ["council", "links"],
    queryFn: () => api<CouncilHome>("GET", "/api/council?brief=1").then((d) => d.councils),
    enabled,
    retry: false,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}

/** One Council, kept current: quickly while agents are working, slowly while it waits. */
export function useCouncil(id: string | undefined) {
  return useQuery({
    queryKey: ["council", "room", id],
    queryFn: () => api<CouncilRoom>("GET", `/api/council/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data?.running ? 1200 : 5000),
  });
}

export interface SeatChoice {
  mode: "new" | "resume";
  session?: string;
  /** The name the seat goes by, and which of Ember's pictures it wears. */
  name?: string;
  image?: EmberPictureId;
  /** The one seat that knows the owner (only a seat that joins from a past chat). */
  knowsMe?: boolean;
}

export interface NewCouncilInput {
  title: string;
  task: string;
  background: string;
  maxRounds?: number;
  /** How many of each kind of agent. Left out, the team is one of each. */
  team?: CouncilTeam;
  /** Per seat of that team: a new chat, or a copy of a past one. */
  seats: Partial<Record<CouncilSeatId, SeatChoice>>;
  /** The color of its project on Home. */
  color?: ProjectColor;
  start: boolean;
}

export function useCreateCouncil() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: NewCouncilInput) => api<CouncilView>("POST", "/api/council", input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["council"] });
      // A Council's work happens in a War Room project of its own: Home lists it.
      void qc.invalidateQueries({ queryKey: ["war-room-projects"] });
    },
  });
}

export interface PlanStepInput {
  owner: CouncilStepOwner;
  text: string;
  outside: boolean;
  /** Left out when approving (12-24): it keeps its number and is never run. */
  skip?: boolean;
}

export type CouncilMove =
  | { do: "start" }
  | { do: "stop" }
  | { do: "message"; text: string; replyTo?: { id: number; quote?: string } }
  | { do: "approve"; steps?: PlanStepInput[] }
  | { do: "edit"; steps: PlanStepInput[] }
  | { do: "send-back"; note: string }
  | { do: "step"; n: number; how: "done" | "skipped" }
  | { do: "action"; action: string; how: "done" | "declined" }
  | {
      do: "seat";
      seat: CouncilSeatId;
      /** Left out, the seat joins as it did: only what is sent changes. */
      mode?: "new" | "resume";
      session?: string;
      name?: string;
      image?: EmberPictureId;
      knowsMe?: boolean;
    };

/** One of the owner's moves in a Council; the room is refreshed with the answer. */
export function useCouncilMove(id: string) {
  const qc = useQueryClient();
  const at = `/api/council/${encodeURIComponent(id)}`;
  return useMutation({
    mutationFn: (m: CouncilMove) => {
      switch (m.do) {
        case "start":
          return api<CouncilView>("POST", `${at}/start`, {});
        case "stop":
          return api<CouncilView>("POST", `${at}/stop`, {});
        case "message":
          return api<CouncilView>("POST", `${at}/message`, {
            text: m.text,
            ...(m.replyTo ? { replyTo: m.replyTo } : {}),
          });
        case "approve":
          return api<CouncilView>("POST", `${at}/plan/approve`, m.steps ? { steps: m.steps } : {});
        case "edit":
          return api<CouncilView>("PUT", `${at}/plan`, { steps: m.steps });
        case "send-back":
          return api<CouncilView>("POST", `${at}/plan/send-back`, { note: m.note });
        case "step":
          return api<CouncilView>("POST", `${at}/step`, { n: m.n, how: m.how });
        case "action":
          return api<CouncilView>("POST", `${at}/action`, { action: m.action, how: m.how });
        case "seat":
          return api<CouncilView>("PUT", `${at}/seat`, {
            seat: m.seat,
            ...(m.mode ? { mode: m.mode } : {}),
            ...(m.session ? { session: m.session } : {}),
            ...(m.name !== undefined ? { name: m.name } : {}),
            ...(m.image ? { image: m.image } : {}),
            ...(m.knowsMe !== undefined ? { knowsMe: m.knowsMe } : {}),
          });
      }
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["council"] }),
  });
}

export function useRemoveCouncil() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>("DELETE", `/api/council/${encodeURIComponent(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["council"] }),
  });
}

/** The past chats of one program on the PC the Council runs on (the picker). */
export const loadPastChats = (cli: CouncilCli) => (query: string) =>
  api<PastChatList>(
    "GET",
    `/api/engine/sessions?engine=${cli}${query ? `&q=${encodeURIComponent(query)}` : ""}`,
  );

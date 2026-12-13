import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ElevenLabsStatus,
  ElevenLabsVoice,
  PremiereDetails,
  PremiereFolder,
  PremiereFrames,
  PremierePerson,
  PremiereVideo,
  PremieresView,
  PremiereSuggestions,
  PremiereTrailer,
  PremiereWatched,
  TrailerLength,
  TrailerNarrator,
} from "@dragon-control/core";
import type { FileRootInfo } from "../components/storage/FileManager";
import { api } from "./api";

/** How Ember writes a story: Short and simple, Movie trailer, Personal, or Funny. */
export type StoryVoice = "short" | "trailer" | "personal" | "funny";

/** Premieres (12-07): your video folders, the videos in them, and the people you've named. */
export function usePremieres() {
  return useQuery({
    queryKey: ["premieres"],
    queryFn: () => api<PremieresView>("GET", "/api/premieres"),
  });
}

export function useFileRoots() {
  return useQuery({
    queryKey: ["file-roots"],
    queryFn: () => api<FileRootInfo[]>("GET", "/api/files/roots"),
    staleTime: 60_000,
  });
}

export function usePremiereVideo(id: string) {
  return useQuery({
    queryKey: ["premieres", "video", id],
    queryFn: () =>
      api<PremiereVideo & { details: PremiereDetails }>(
        "GET",
        `/api/premieres/videos/${encodeURIComponent(id)}`,
      ),
  });
}

/** The stills (pulled the first time, which takes a moment). */
export function usePremiereFrames(id: string) {
  return useQuery({
    queryKey: ["premieres", "frames", id],
    queryFn: () =>
      api<PremiereFrames>("GET", `/api/premieres/videos/${encodeURIComponent(id)}/frames`),
    staleTime: Infinity,
    retry: false,
  });
}

/** The stills for finding people in it (pulled the first time it's asked for). */
export function usePremiereScan(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["premieres", "scan", id],
    queryFn: () =>
      api<PremiereFrames>("GET", `/api/premieres/videos/${encodeURIComponent(id)}/scan`),
    enabled,
    staleTime: Infinity,
    retry: false,
  });
}

/** A video's trailer: asked again every couple of seconds while it's being made. */
/** What Ember noted when she last watched this video (12-10), or null. */
export function usePremiereWatched(id: string) {
  return useQuery({
    queryKey: ["premieres", "watched", id],
    queryFn: () =>
      api<{ watched: PremiereWatched | null }>(
        "GET",
        `/api/premieres/videos/${encodeURIComponent(id)}/watched`,
      ),
  });
}

export function usePremiereTrailer(id: string) {
  return useQuery({
    queryKey: ["premieres", "trailer", id],
    queryFn: () =>
      api<PremiereTrailer>("GET", `/api/premieres/videos/${encodeURIComponent(id)}/trailer`),
    refetchInterval: (q) => (q.state.data?.state === "making" ? 1500 : false),
  });
}

export const trailerSrc = (id: string, t: Pick<PremiereTrailer, "madeAt">, download = false) =>
  `/api/premieres/videos/${encodeURIComponent(id)}/trailer.mp4?v=${encodeURIComponent(t.madeAt ?? "")}${download ? "&download" : ""}`;

export const frameSrc = (id: string, n: number) =>
  `/api/premieres/videos/${encodeURIComponent(id)}/frames/${n}`;
export const personSrc = (p: Pick<PremierePerson, "id" | "photo" | "photoAt">) =>
  p.photo
    ? `/api/premieres/people/${encodeURIComponent(p.id)}/photo${p.photoAt ? `?v=${encodeURIComponent(p.photoAt)}` : ""}`
    : undefined;

export function usePremiereActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ["premieres"] });
  const addFolder = useMutation({
    mutationFn: (b: { rootId: string; path: string; name: string }) =>
      api<PremiereFolder>("POST", "/api/premieres/folders", b),
    onSuccess: done,
  });
  const removeFolder = useMutation({
    mutationFn: (id: string) =>
      api<void>("DELETE", `/api/premieres/folders/${encodeURIComponent(id)}`),
    onSuccess: done,
  });
  const saveDetails = useMutation({
    mutationFn: (b: { id: string; details: PremiereDetails }) => {
      const { updatedAt: _u, ...details } = b.details;
      return api<PremiereDetails>("PUT", `/api/premieres/videos/${encodeURIComponent(b.id)}`, details);
    },
    onSuccess: (details, b) => {
      qc.setQueryData<PremiereVideo & { details: PremiereDetails }>(
        ["premieres", "video", b.id],
        (v) => (v ? { ...v, details } : v),
      );
      qc.setQueryData<PremieresView>(["premieres"], (v) =>
        v ? { ...v, videos: v.videos.map((x) => (x.id === b.id ? { ...x, details } : x)) } : v,
      );
    },
  });
  type From = {
    videoId: string;
    frame: number;
    box: { x: number; y: number; w: number; h: number };
    scan?: boolean;
  };
  const addPerson = useMutation({
    mutationFn: (b: { name: string; from?: From; face?: number[] }) =>
      api<PremierePerson>("POST", "/api/premieres/people", b),
    onSuccess: done,
  });
  const updatePerson = useMutation({
    mutationFn: (b: { id: string; name?: string; from?: From; face?: number[] }) => {
      const { id, ...rest } = b;
      return api<PremierePerson>("PATCH", `/api/premieres/people/${encodeURIComponent(id)}`, rest);
    },
    onSuccess: done,
  });
  const removePerson = useMutation({
    mutationFn: (id: string) =>
      api<void>("DELETE", `/api/premieres/people/${encodeURIComponent(id)}`),
    onSuccess: done,
  });
  /** A photo from this device: cropped square and sized in the browser, sent as a JPEG. */
  const setPhoto = useMutation({
    mutationFn: (b: { id: string; jpeg: string }) =>
      api<PremierePerson>("PUT", `/api/premieres/people/${encodeURIComponent(b.id)}/photo`, {
        jpeg: b.jpeg,
      }),
    onSuccess: done,
  });
  /** Two drafts of the story from Ember. */
  const story = useMutation({
    mutationFn: (b: { id: string; voice: StoryVoice; details: PremiereDetails }) => {
      const { updatedAt: _u, ...details } = b.details;
      return api<{ drafts: string[] }>(
        "POST",
        `/api/premieres/videos/${encodeURIComponent(b.id)}/story`,
        { voice: b.voice, details },
      );
    },
  });
  /** Ember watches the video, then suggests titles, taglines and the story (12-10). */
  const watch = useMutation({
    mutationFn: (b: { id: string; voice: StoryVoice; details: PremiereDetails }) => {
      const { updatedAt: _u, ...details } = b.details;
      return api<PremiereSuggestions>(
        "POST",
        `/api/premieres/videos/${encodeURIComponent(b.id)}/watch`,
        { voice: b.voice, details },
      );
    },
    onSuccess: (_r, b) => qc.invalidateQueries({ queryKey: ["premieres", "watched", b.id] }),
  });
  /** Sends the premiere (details, cast, the poster drawn here, the trailer if asked) to Plex or Jellyfin. */
  const publish = useMutation({
    mutationFn: (b: { id: string; poster: string; trailer?: boolean; serviceId?: string }) =>
      api<{ server: string; sent: string[]; missed: string[] }>(
        "POST",
        `/api/premieres/videos/${encodeURIComponent(b.id)}/publish`,
        {
          poster: b.poster,
          ...(b.trailer ? { trailer: true } : {}),
          ...(b.serviceId ? { serviceId: b.serviceId } : {}),
        },
      ),
    onSuccess: done,
  });
  /** The lines Ember reads over the trailer. */
  const trailerScript = useMutation({
    mutationFn: (b: { id: string; details: PremiereDetails; lengthSec: TrailerLength }) => {
      const { updatedAt: _u, ...details } = b.details;
      return api<{ lines: string[] }>(
        "POST",
        `/api/premieres/videos/${encodeURIComponent(b.id)}/trailer/script`,
        { details, lengthSec: b.lengthSec },
      );
    },
  });
  /** Starts making the trailer; its progress is read with usePremiereTrailer. */
  const makeTrailer = useMutation({
    mutationFn: (b: {
      id: string;
      poster: string;
      lengthSec: TrailerLength;
      voice: boolean;
      lines: string[];
      narrator?: TrailerNarrator | `el:${string}`;
      narratorName?: string;
    }) =>
      api<PremiereTrailer>("POST", `/api/premieres/videos/${encodeURIComponent(b.id)}/trailer`, {
        poster: b.poster,
        lengthSec: b.lengthSec,
        voice: b.voice,
        lines: b.lines,
        ...(b.voice && b.narrator ? { narrator: b.narrator } : {}),
        ...(b.voice && b.narratorName ? { narratorName: b.narratorName } : {}),
      }),
    onSuccess: (t, b) => qc.setQueryData(["premieres", "trailer", b.id], t),
  });
  return {
    publish,
    trailerScript,
    makeTrailer,
    addFolder,
    removeFolder,
    saveDetails,
    addPerson,
    updatePerson,
    removePerson,
    setPhoto,
    story,
    watch,
  };
}

/** ElevenLabs as a trailer narrator: whether it's connected and how many characters are left. */
/** The Plex, Jellyfin and Emby servers a premiere can be sent to. */
export function usePremiereTargets() {
  return useQuery({
    queryKey: ["premieres", "targets"],
    queryFn: () =>
      api<{ targets: { serviceId: string; name: string; server: "plex" | "jellyfin" }[] }>(
        "GET",
        "/api/premieres/targets",
      ),
    staleTime: 60_000,
  });
}

export function useElevenLabs() {
  return useQuery({
    queryKey: ["premieres", "elevenlabs"],
    queryFn: () => api<ElevenLabsStatus>("GET", "/api/premieres/elevenlabs"),
    staleTime: 60_000,
  });
}

/** The ElevenLabs voices this account can use (only asked for once it's connected). */
export function useElevenVoices(enabled: boolean) {
  return useQuery({
    queryKey: ["premieres", "elevenlabs", "voices"],
    queryFn: () =>
      api<{ voices: ElevenLabsVoice[] }>("GET", "/api/premieres/elevenlabs/voices").then(
        (r) => r.voices,
      ),
    enabled,
    staleTime: 10 * 60_000,
  });
}

export function useElevenLabsActions() {
  const qc = useQueryClient();
  const done = (s: ElevenLabsStatus) => {
    qc.setQueryData(["premieres", "elevenlabs"], s);
    void qc.invalidateQueries({ queryKey: ["premieres", "elevenlabs", "voices"] });
  };
  return {
    connect: useMutation({
      mutationFn: (key: string) => api<ElevenLabsStatus>("PUT", "/api/premieres/elevenlabs", { key }),
      onSuccess: done,
    }),
    disconnect: useMutation({
      mutationFn: () => api<ElevenLabsStatus>("DELETE", "/api/premieres/elevenlabs"),
      onSuccess: done,
    }),
  };
}

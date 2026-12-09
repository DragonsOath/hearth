import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  PremiereDetails,
  PremiereFolder,
  PremiereFrames,
  PremierePerson,
  PremiereVideo,
  PremieresView,
} from "@dragon-control/core";
import type { FileRootInfo } from "../components/storage/FileManager";
import { api } from "./api";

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
    mutationFn: (b: { id: string; voice: "short" | "trailer" | "personal"; details: PremiereDetails }) => {
      const { updatedAt: _u, ...details } = b.details;
      return api<{ drafts: string[] }>(
        "POST",
        `/api/premieres/videos/${encodeURIComponent(b.id)}/story`,
        { voice: b.voice, details },
      );
    },
  });
  /** Sends the premiere (details, cast, the poster drawn here) to Jellyfin. */
  const publish = useMutation({
    mutationFn: (b: { id: string; poster: string }) =>
      api<{ server: string; sent: string[]; missed: string[] }>(
        "POST",
        `/api/premieres/videos/${encodeURIComponent(b.id)}/publish`,
        { poster: b.poster },
      ),
    onSuccess: done,
  });
  return {
    publish,
    addFolder,
    removeFolder,
    saveDetails,
    addPerson,
    updatePerson,
    removePerson,
    setPhoto,
    story,
  };
}

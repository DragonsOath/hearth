import { useCallback, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RoomDocument, RoomDocumentList, RoomRef } from "@dragon-control/core";
import { ApiError, UNAUTHORIZED_EVENT, api } from "./api";
import {
  refusalLines,
  sortPicked,
  type Gathered,
  type PickedDocument,
  type RefusedDocument,
} from "../components/documents/collect";

/**
 * A room's Documents section (the Council and the War Room): files the owner adds so every agent
 * there can read them. Hearth keeps its own copy; removing one deletes that copy only.
 */

const urlOf = (room: RoomRef) =>
  `/api/documents/${encodeURIComponent(room.kind)}/${encodeURIComponent(room.id)}`;

export const roomDocumentsKey = (room: RoomRef) => ["documents", room.kind, room.id] as const;

/** The room's documents, kept current (another device may add one). */
export function useRoomDocuments(room: RoomRef, enabled = true) {
  return useQuery({
    queryKey: roomDocumentsKey(room),
    queryFn: () => api<RoomDocumentList>("GET", urlOf(room)),
    enabled,
    refetchInterval: 30_000,
  });
}

/**
 * Sends one document: its bytes as they are, its place in the room in the `x-filename` header
 * (the same way the War Room sends a project file). The server checks the name and the limits
 * again, whatever was checked here.
 */
export async function uploadRoomDocument(
  room: RoomRef,
  doc: PickedDocument,
): Promise<RoomDocumentList & { document: RoomDocument }> {
  let res: Response;
  try {
    res = await fetch(urlOf(room), {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-filename": encodeURIComponent(doc.path),
      },
      body: doc.file,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("Hearth did not respond. It may be restarting or offline.", 0);
  }
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new ApiError(payload?.message ?? `The server responded ${res.status}.`, res.status);
  }
  return (await res.json()) as RoomDocumentList & { document: RoomDocument };
}

export function useRemoveRoomDocument(room: RoomRef) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (path: string) =>
      api<RoomDocumentList>("DELETE", `${urlOf(room)}?path=${encodeURIComponent(path)}`),
    onSuccess: (list) => qc.setQueryData(roomDocumentsKey(room), list),
    onSettled: () => void qc.invalidateQueries({ queryKey: roomDocumentsKey(room) }),
  });
}

export interface AddingDocuments {
  /** Sends what was gathered, one file at a time. Resolves when all were sent or refused. */
  add: (gathered: Gathered) => Promise<void>;
  /** While files are being sent: how many are done, of how many. */
  progress: { done: number; total: number } | null;
  /** What was refused the last time, as lines to show (empty when everything went in). */
  problems: string[];
  /** Worth saying about the last time, though nothing went wrong (hidden files were left out). */
  notes: string[];
  /** Counts up each time something was refused, so the page can draw the eye to it once. */
  refusals: number;
  dismiss: () => void;
}

/**
 * Adding documents to a room: checks each file here first (the same rules as the server), sends
 * the ones that fit one at a time, and keeps what was refused, by the server too, as plain lines.
 */
export function useAddRoomDocuments(room: RoomRef): AddingDocuments {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<AddingDocuments["progress"]>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [refusals, setRefusals] = useState(0);
  const busy = useRef(false);
  const { kind, id } = room;

  const add = useCallback(
    async (gathered: Gathered) => {
      if (busy.current) return;
      const here: RoomRef = { kind, id };
      const key = roomDocumentsKey(here);
      // The newest list, so a room that filled up elsewhere is refused here, not half way.
      const now =
        qc.getQueryData<RoomDocumentList>(key) ??
        (await qc
          .fetchQuery({ queryKey: key, queryFn: () => api<RoomDocumentList>("GET", urlOf(here)) })
          .catch(() => undefined));
      const sorted = sortPicked(gathered, now?.documents ?? []);
      const { ready, refused } = sorted;
      const failed: RefusedDocument[] = [...refused];
      let stopped: string | null = null;
      if (ready.length) {
        busy.current = true;
        setProgress({ done: 0, total: ready.length });
        try {
          for (const [i, doc] of ready.entries()) {
            try {
              const list = await uploadRoomDocument(here, doc);
              qc.setQueryData(key, {
                documents: list.documents,
                totalBytes: list.totalBytes,
                limits: list.limits,
              } satisfies RoomDocumentList);
            } catch (e) {
              const status = e instanceof ApiError ? e.status : 0;
              const why = e instanceof Error ? e.message : "It could not be added.";
              // Hearth is not answering, or the session ended: the rest would fail the same way.
              if (status === 0 || status === 401 || status === 403 || status === 404) {
                const left = ready.length - i;
                stopped = `${why} ${left === 1 ? "1 file was" : `${left} files were`} not added.`;
                break;
              }
              failed.push({ name: doc.path.slice(doc.path.lastIndexOf("/") + 1), why });
            }
            setProgress({ done: i + 1, total: ready.length });
          }
        } finally {
          busy.current = false;
          setProgress(null);
          void qc.invalidateQueries({ queryKey: key });
        }
      }
      const lines = [...(stopped ? [stopped] : []), ...refusalLines(failed), ...sorted.warnings];
      setProblems(lines);
      setNotes(sorted.notes);
      if (lines.length) setRefusals((n) => n + 1);
    },
    [qc, kind, id],
  );

  const dismiss = useCallback(() => {
    setProblems([]);
    setNotes([]);
  }, []);
  return { add, progress, problems, notes, refusals, dismiss };
}

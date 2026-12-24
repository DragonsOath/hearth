import { useMemo, useState } from "react";
import type { RoomRef } from "@dragon-control/core";
import { DocumentsSection } from "../documents/DocumentsSection";
import { useRoomDocuments } from "../../data/documents";

/**
 * A War Room project's Documents, folded into one line of the right column until they are wanted
 * (that column also holds the project's files and the task queue). Dragging files over the line
 * opens it, so they can be dropped straight in.
 */
export function RoomDocumentsFold({ project }: { project: string }) {
  const room = useMemo<RoomRef>(() => ({ kind: "war-room", id: project }), [project]);
  const list = useRoomDocuments(room);
  const count = list.data?.documents.length ?? 0;
  const [open, setOpen] = useState(false);
  return (
    <details
      className="panel docs-fold"
      data-m="queue"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      onDragEnter={(e) => {
        if (Array.from(e.dataTransfer.types).includes("Files")) setOpen(true);
      }}
      data-testid="documents-fold"
    >
      <summary>
        <span>Documents</span>
        <span className="hint" data-testid="documents-fold-count">
          {count
            ? `${count} for every agent here`
            : open
              ? "none yet"
              : "none yet: add files or a folder"}
        </span>
      </summary>
      <DocumentsSection room={room} className="docs-panel" />
    </details>
  );
}

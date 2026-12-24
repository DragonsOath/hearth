import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import {
  File as FileIcon,
  FileText,
  FolderPlus,
  Image as ImageIcon,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import {
  ROOM_DOCUMENT_LIMITS,
  documentExtension,
  documentFolder,
  documentReadability,
  documentSize,
  type RoomDocument,
  type RoomRef,
} from "@dragon-control/core";
import { useAddRoomDocuments, useRemoveRoomDocument, useRoomDocuments } from "../../data/documents";
import { dateTime } from "../../lib/format";
import { SwapText, shake } from "../council/parts";
import { Button, cx } from "../ui";
import { carriesFiles, countLine, fromDrop, fromPicker } from "./collect";
import "./documents.css";

/**
 * A room's Documents section (the Council and the War Room): the owner drops in files or whole
 * folders, or picks them with a button, and every agent in the room can read them from then on.
 * The agents that work with files get the files; the ones that only talk are given the text, and
 * a file they cannot read says so on its row.
 *
 * Removing a document deletes Hearth's copy only: the owner's original is never touched.
 */

/** A drop this section took. A page with its own drop handling asks, and leaves such a drop alone. */
export const takenByDocuments = (e: Event): boolean =>
  (e as Event & { hearthDocuments?: boolean }).hearthDocuments === true;

const PICTURES = new Set(
  ".png .jpg .jpeg .gif .webp .bmp .svg .heic .heif .avif .tif .tiff".split(" "),
);

function KindIcon({ name }: { name: string }) {
  const ext = documentExtension(name);
  const Icon = PICTURES.has(ext)
    ? ImageIcon
    : documentReadability(name).chatReadable
      ? FileText
      : FileIcon;
  return (
    <Icon aria-hidden strokeWidth={1.5} className="mt-0.5 h-[18px] w-[18px] shrink-0 text-muted" />
  );
}

/** Whether this browser can pick a whole folder (most phones cannot). */
const canPickFolder = () =>
  typeof document !== "undefined" && "webkitdirectory" in document.createElement("input");

function Row({
  doc,
  index,
  hasChatSeats,
  removing,
  onRemove,
}: {
  doc: RoomDocument;
  index: number;
  hasChatSeats: boolean;
  removing: boolean;
  onRemove: () => void;
}) {
  const folder = documentFolder(doc.path);
  return (
    <li
      className={cx(
        "council-reveal flex items-start gap-3 rounded-lg border border-line bg-raised/50 py-1.5 pr-1.5 pl-3 transition-opacity duration-150",
        removing && "opacity-50",
      )}
      style={{ ["--i" as string]: Math.min(index, 8) }}
      data-testid="documents-row"
      data-path={doc.path}
      data-chat-readable={doc.chatReadable}
    >
      <span className="flex min-h-11 items-center">
        <KindIcon name={doc.name} />
      </span>
      <div className="min-w-0 flex-1 py-1.5">
        <p className="text-[0.9rem] leading-snug break-words text-ink">
          {folder && <span className="text-muted">{folder}</span>}
          {doc.name}
        </p>
        <p className="mt-0.5 text-[0.78rem] leading-snug text-muted">
          {documentSize(doc.size)} · Added {dateTime(doc.addedAt)}
        </p>
        {hasChatSeats && !doc.chatReadable && (
          <p
            className="mt-1 text-[0.78rem] leading-snug text-warn"
            data-testid="documents-chat-note"
          >
            {doc.chatNote ?? "An agent that only talks cannot read this file."} The agents that work
            with files can still open it.
          </p>
        )}
      </div>
      <button
        type="button"
        disabled={removing}
        onClick={onRemove}
        aria-label={`Remove ${doc.path}`}
        title="Remove Hearth's copy"
        className="documents-remove flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 transition-colors duration-150 focus-visible:outline-none disabled:cursor-not-allowed"
        data-testid="documents-remove"
      >
        <Trash2 aria-hidden strokeWidth={1.5} className="h-4 w-4" />
        <span className="text-[0.8rem]">
          <SwapText>{removing ? "Removing" : "Remove"}</SwapText>
        </span>
      </button>
    </li>
  );
}

export function DocumentsSection({
  room,
  hasChatSeats = false,
  className,
}: {
  /** Which room's documents: a Council (its id) or a War Room project (its slug). */
  room: RoomRef;
  /**
   * Whether the room has agents that only talk (a Council's Claude and ChatGPT seats). When it
   * does, a document they cannot read says so on its row.
   */
  hasChatSeats?: boolean;
  className?: string;
}) {
  const list = useRoomDocuments(room);
  const adding = useAddRoomDocuments(room);
  const remove = useRemoveRoomDocument(room);
  const [over, setOver] = useState(false);
  // Asked once: most phones cannot pick a whole folder, and then the button is not shown.
  const [folders] = useState(canPickFolder);
  const depth = useRef(0);
  const zone = useRef<HTMLDivElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const helpId = useId();
  const documents = list.data?.documents ?? [];
  const busy = adding.progress !== null;

  // A refusal draws the eye once; the lines beside it do the telling.
  useEffect(() => {
    if (adding.refusals) shake(zone.current);
  }, [adding.refusals]);

  const dragging = (e: DragEvent) => carriesFiles(e.dataTransfer?.types);
  const onDrop = (e: DragEvent) => {
    if (!dragging(e)) return;
    e.preventDefault();
    // Marked, so a page that takes drops of its own (the War Room) leaves this one alone.
    (e.nativeEvent as Event & { hearthDocuments?: boolean }).hearthDocuments = true;
    depth.current = 0;
    setOver(false);
    // The dropped items are read now: the browser lets go of them once this returns.
    const gathering = fromDrop(e.dataTransfer);
    void gathering.then((gathered) => adding.add(gathered));
  };

  return (
    <section
      aria-labelledby={titleId}
      className={cx("rounded-xl border border-line bg-panel p-4 text-ink sm:p-5", className)}
      data-testid="documents-section"
      data-documents-drop=""
      data-count={documents.length}
      onDragEnter={(e) => {
        if (!dragging(e)) return;
        depth.current++;
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!dragging(e)) return;
        if (--depth.current <= 0) {
          depth.current = 0;
          setOver(false);
        }
      }}
      onDragOver={(e) => {
        if (!dragging(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={onDrop}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h2 id={titleId} className="font-display text-[1.25rem] leading-tight text-ink">
          Documents
        </h2>
        <span className="text-[0.8rem] text-muted" data-testid="documents-count">
          {list.isLoading
            ? "Loading"
            : `${countLine(documents)}${
                documents.length ? `, ${documentSize(list.data?.totalBytes ?? 0)}` : ""
              }`}
        </span>
      </div>
      <p id={helpId} className="mt-1 text-[0.85rem] leading-relaxed text-muted">
        Every agent in this room can read these at any time. Removing a document deletes
        Hearth&apos;s copy only. Your original file is not touched.
      </p>

      <div
        ref={zone}
        className="documents-zone mt-3 rounded-lg border border-dashed p-3 text-[0.85rem]"
        data-over={over ? "true" : undefined}
        data-testid="documents-drop"
      >
        <p className="flex items-center gap-2 leading-snug text-muted">
          <Upload aria-hidden strokeWidth={1.5} className="h-4 w-4 shrink-0" />
          <span>
            <SwapText>
              {over ? "Let go to add them" : "Drop files or whole folders here, or pick them:"}
            </SwapText>
          </span>
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button
            disabled={busy}
            onClick={() => filePicker.current?.click()}
            aria-describedby={helpId}
            data-testid="documents-add-files"
          >
            <Plus aria-hidden strokeWidth={1.75} className="h-4 w-4" />
            <span>
              <SwapText>{busy ? "Adding" : "Add files"}</SwapText>
            </span>
          </Button>
          {folders && (
            <Button
              disabled={busy}
              onClick={() => folderPicker.current?.click()}
              data-testid="documents-add-folder"
            >
              <FolderPlus aria-hidden strokeWidth={1.75} className="h-4 w-4" />
              <span>Add a folder</span>
            </Button>
          )}
        </div>
        <p className="mt-2 text-[0.78rem] leading-snug text-faint">
          Up to {documentSize(ROOM_DOCUMENT_LIMITS.fileBytes)} a file, and{" "}
          {documentSize(ROOM_DOCUMENT_LIMITS.totalBytes)} or {ROOM_DOCUMENT_LIMITS.files} files in
          all.
        </p>
        {/* The pickers themselves stay out of sight: the buttons above open them. */}
        <input
          ref={filePicker}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          aria-hidden
          data-testid="documents-file-input"
          onChange={(e) => {
            const gathered = fromPicker(e.currentTarget.files);
            e.currentTarget.value = "";
            void adding.add(gathered);
          }}
        />
        <input
          ref={(el) => {
            folderPicker.current = el;
            // React has no name for this attribute; the browser does.
            el?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          aria-hidden
          data-testid="documents-folder-input"
          onChange={(e) => {
            const gathered = fromPicker(e.currentTarget.files);
            e.currentTarget.value = "";
            void adding.add(gathered);
          }}
        />
      </div>

      <p
        role="status"
        aria-live="polite"
        className={cx(
          "text-[0.85rem]",
          adding.progress || adding.notes.length ? "mt-3" : "sr-only",
        )}
        data-testid="documents-progress"
      >
        {adding.progress ? (
          <span className="council-shimmer">
            Adding {Math.min(adding.progress.done + 1, adding.progress.total)} of{" "}
            {adding.progress.total}
          </span>
        ) : (
          <span className="text-muted">{adding.notes.join(" ")}</span>
        )}
      </p>

      {(adding.problems.length > 0 || remove.isError || list.isError) && (
        <div
          role="alert"
          className="council-reveal mt-3 rounded-lg border border-bad/40 p-3 text-[0.85rem] leading-relaxed text-bad"
          data-testid="documents-error"
        >
          {list.isError && <p>The documents could not be loaded. {list.error.message}</p>}
          {remove.isError && <p>That document could not be removed. {remove.error.message}</p>}
          {adding.problems.length > 0 && (
            <>
              <p className="font-medium">Not added:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {adding.problems.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <button
                type="button"
                onClick={adding.dismiss}
                className="documents-dismiss mt-1 inline-flex min-h-11 items-center rounded-md underline underline-offset-4 focus-visible:outline-none"
              >
                <span className="text-[0.82rem]">Dismiss</span>
              </button>
            </>
          )}
        </div>
      )}

      {documents.length > 0 ? (
        <ul
          className="mt-3 space-y-1.5"
          aria-label="Documents in this room"
          data-testid="documents-list"
        >
          {documents.map((doc, i) => (
            <Row
              key={doc.path}
              doc={doc}
              index={i}
              hasChatSeats={hasChatSeats}
              removing={remove.isPending && remove.variables === doc.path}
              onRemove={() => remove.mutate(doc.path)}
            />
          ))}
        </ul>
      ) : (
        !list.isLoading &&
        !list.isError && (
          <p
            className="mt-3 text-[0.85rem] leading-relaxed text-muted"
            data-testid="documents-empty"
          >
            Nothing here yet. Add what the agents should know: a brief, a resume, notes, a folder of
            reference files.
          </p>
        )
      )}
    </section>
  );
}

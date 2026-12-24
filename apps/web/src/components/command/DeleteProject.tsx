import { useEffect, useReducer, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { api } from "../../data/api";
import { ember } from "../ember/engine";
import { Modal } from "../workspace/dialogs";
import { Button, cx } from "../ui";
import { SwapText, useShake } from "../council/parts";
import type { EditTarget } from "./EditProject";
import { deleteCopy, deleteFailure, deleteFlow, deleteRequest } from "./projectDelete";

/**
 * The destructive button: the app's Button shape in status red, outlined, never a filled red
 * block (destructive, not alarming). Its own element, since Button's own colors would win.
 */
function DangerButton({
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cx(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-bad/50 px-5 text-[0.85rem] font-medium tracking-wide text-bad transition-colors duration-200 hover:border-bad hover:bg-bad/10 focus-visible:border-bad disabled:cursor-not-allowed disabled:opacity-60",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * Delete project, at the bottom of a project's edit window (12-24, the owner). The first press
 * only opens the confirm; inside it Cancel has focus and Delete is a separate press. If the
 * delete fails, the confirm stays open with the reason and the project is kept.
 */
export function DeleteProjectSection({
  target,
  onDeleted,
}: {
  target: EditTarget;
  /** After the project is gone: the edit window closes. */
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const [state, send] = useReducer(deleteFlow, { step: "closed" });
  const boxRef = useRef<HTMLDivElement>(null);
  const errorRef = useShake<HTMLParagraphElement>(
    state.step === "asking" && state.error ? state.tries : 0,
  );
  const open = state.step !== "closed";
  const busy = state.step === "deleting";

  // Cancel takes focus once the confirm is showing (the dialog focuses its first control when it
  // opens, which runs after this component's own effects, so this waits a frame).
  useEffect(() => {
    if (!open) return;
    const f = requestAnimationFrame(() =>
      boxRef.current?.querySelector<HTMLButtonElement>("[data-cancel]")?.focus(),
    );
    return () => cancelAnimationFrame(f);
  }, [open]);

  // The confirm takes the edit window's place while it is open: both windows are see-through in
  // the glass themes, so the edit window steps out of sight and comes back on Cancel.
  useEffect(() => {
    if (!open) return;
    const confirm = boxRef.current?.closest("dialog");
    const edit = confirm?.parentElement?.closest("dialog");
    if (!confirm || !edit) return;
    edit.style.visibility = "hidden";
    confirm.style.visibility = "visible";
    return () => {
      edit.style.visibility = "";
    };
  }, [open]);

  // While the delete is on its way the confirm stays: Escape does nothing, and a close (the X)
  // opens it again, so the answer (gone, or why not) is always seen.
  useEffect(() => {
    const confirm = boxRef.current?.closest("dialog");
    if (!busy || !confirm) return;
    const hold = (e: Event) => e.preventDefault();
    const reopen = () => {
      if (!confirm.open && confirm.isConnected) confirm.showModal();
    };
    confirm.addEventListener("cancel", hold);
    confirm.addEventListener("close", reopen);
    return () => {
      confirm.removeEventListener("cancel", hold);
      confirm.removeEventListener("close", reopen);
    };
  }, [busy]);

  const remove = async () => {
    send({ type: "confirm" });
    const req = deleteRequest(target);
    try {
      if (req.via === "api") await api("DELETE", req.path);
      else await ember(req.path, { method: "DELETE", ...(req.on ? { on: req.on } : {}) });
    } catch (e) {
      send({ type: "failed", error: deleteFailure(target, e) });
      return;
    }
    send({ type: "done" });
    // Only now, with the server's word that it is gone, does Home stop showing it.
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["projects"] }),
      qc.invalidateQueries({ queryKey: ["war-room-projects"] }),
      qc.invalidateQueries({ queryKey: ["council"] }),
    ]);
    onDeleted();
  };

  const copy = deleteCopy(target);
  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-4">
      <p className="min-w-0 flex-1 basis-48 text-[0.78rem] leading-snug text-muted">
        Removes it from Hearth. Your files stay where they are.
      </p>
      <DangerButton
        className="ml-auto"
        onClick={() => send({ type: "open" })}
        data-testid="delete-project-open"
      >
        <Trash2 aria-hidden strokeWidth={1.6} className="h-4 w-4" />
        Delete project
      </DangerButton>
      {open && (
        <Modal
          title={`Delete ${target.name}?`}
          role="alertdialog"
          describedBy="delete-project-what"
          solid
          onCancel={() => {
            // Escape or the X while deleting: the request is already on its way, so the window
            // stays until it answers.
            if (!busy) send({ type: "cancel" });
          }}
        >
          <div ref={boxRef} className="council-reveal" data-testid="delete-project-confirm">
            <p id="delete-project-what" className="mt-2 text-[0.88rem] leading-relaxed text-ink">
              This removes <b className="font-medium">{target.name}</b> from Hearth. Any work
              running for it is stopped first. It can&apos;t be undone.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <WhatList title="Removed from Hearth" items={copy.goes} tone="goes" />
              <WhatList title="Not touched" items={copy.stays} tone="stays" />
            </div>
            {state.step === "asking" && state.error && (
              <p
                ref={errorRef}
                role="alert"
                className="mt-4 rounded-lg border border-bad/40 bg-bad/5 px-3 py-2 text-[0.82rem] leading-snug text-bad"
                data-testid="delete-project-error"
              >
                {state.error}
              </p>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button
                data-cancel=""
                className="flex-1 sm:flex-none"
                disabled={busy}
                onClick={() => send({ type: "cancel" })}
                data-testid="delete-project-cancel"
              >
                Cancel
              </Button>
              <DangerButton
                className="flex-1 sm:flex-none"
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => void remove()}
                data-testid="delete-project-confirm-button"
              >
                <SwapText>{busy ? "Deleting" : "Delete project"}</SwapText>
              </DangerButton>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function WhatList({
  title,
  items,
  tone,
}: {
  title: string;
  items: string[];
  tone: "goes" | "stays";
}) {
  return (
    <section className="rounded-xl border border-line bg-bg/40 px-3.5 py-3">
      <h3
        className={cx(
          "text-[0.74rem] font-medium tracking-wide uppercase",
          tone === "goes" ? "text-bad" : "text-muted",
        )}
      >
        {title}
      </h3>
      <ul className="mt-1.5 space-y-1 text-[0.82rem] leading-snug text-ink">
        {items.map((i) => (
          <li key={i} className="flex gap-2">
            <span
              aria-hidden
              className={cx(
                "mt-[0.45em] h-1.5 w-1.5 shrink-0 rounded-full",
                tone === "goes" ? "bg-bad/70" : "bg-line-strong",
              )}
            />
            {i}
          </li>
        ))}
      </ul>
    </section>
  );
}

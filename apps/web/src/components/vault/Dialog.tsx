import { createPortal } from "react-dom";
import { X } from "lucide-react";

/** Shared Vault's dialogs: a sheet from the bottom on a phone, centred on a computer. */
export function Dialog({
  title,
  onClose,
  children,
  testId,
  above = false,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  testId: string;
  /** Over the full-screen viewer (renaming the photo being looked at). */
  above?: boolean;
}) {
  return createPortal(
    <div
      className={`fixed inset-0 ${above ? "z-[80]" : "z-[75]"} flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4`}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="max-h-[92vh] w-full max-w-lg overflow-auto rounded-t-2xl border border-line-strong bg-panel p-4 shadow-2xl backdrop-blur-2xl backdrop-saturate-150 sm:rounded-2xl"
        data-testid={testId}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-[1.05rem] text-ink">{title}</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded-md p-1 text-muted hover:text-ink"
          >
            <X strokeWidth={1.5} className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-3">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

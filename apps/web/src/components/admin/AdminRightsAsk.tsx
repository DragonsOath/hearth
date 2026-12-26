import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { ShieldQuestion } from "lucide-react";
import {
  ADMIN_RIGHTS_PASSWORD_NOTE,
  adminRightsHref,
  adminRightsQuestion,
  type RightsRequest,
} from "@dragon-control/core";
import {
  CARRY_ON,
  claimContinue,
  useAdminRights,
  useDeclineRights,
  useRightsRefresh,
  useRightsWaiting,
} from "../../data/adminRights";
import { Button, cx } from "../ui";

/**
 * Ember's question, where she asked it: "I need admin rights for this: ... Give me admin rights?"
 * with Yes and No. Yes only opens the switch (Settings, Security): turning it on is the owner's,
 * with their passkey and their computer's password. Once it is on, the conversation is told to
 * carry on (once, from whichever page sees it first); No leaves the work stopped with a plain note.
 */

/** A decided question stays in view this long, so the owner sees what became of it. */
const RECENT_MS = 10 * 60_000;

export function AdminRightsAsk({
  request,
  onContinue,
  className,
  said,
}: {
  request: RightsRequest;
  /** Ember said the whole question just above (a conversation): the card only asks for the answer. */
  said?: boolean;
  /** Tells this conversation to carry on (sends a message as the owner). Absent: nothing is sent. */
  onContinue?: (request: RightsRequest) => void;
  className?: string;
}) {
  const decline = useDeclineRights();
  const refresh = useRightsRefresh();
  const { pathname, search } = useLocation();
  const [resumed, setResumed] = useState(false);
  const claimed = useRef(false);
  const granted = request.status === "granted";
  const carryOn = (pressed: boolean) => {
    if (claimed.current || !onContinue) return;
    claimed.current = true;
    void claimContinue(request.id, pressed).then((mine) => {
      if (!mine) {
        claimed.current = false;
        refresh();
        return;
      }
      setResumed(true);
      onContinue(request);
      refresh();
    });
  };
  // Yes was given to this very question (in Settings): carry on here, unless another tab already
  // did. Asked once per card (the ref), and the server lets only one page win. A question the
  // owner's Yes was not about waits for their Continue instead: nothing is said in their name in
  // a conversation they weren't answering.
  const answered = request.answered === true;
  useEffect(() => {
    if (!granted || !answered || request.continued || claimed.current || !onContinue) return;
    claimed.current = true;
    void claimContinue(request.id).then((mine) => {
      if (!mine) return;
      setResumed(true);
      onContinue(request);
      refresh();
    });
  }, [granted, answered, request, onContinue, refresh]);

  const until = request.until
    ? new Date(request.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : undefined;
  return (
    <div
      className={cx(
        "ar-rise rounded-xl border p-4 text-[0.88rem]",
        request.status === "waiting"
          ? "border-gold/50 bg-gold/5"
          : granted
            ? "border-live/40"
            : "border-line",
        className,
      )}
      data-testid="admin-rights-ask"
      data-status={request.status}
    >
      {request.status === "waiting" ? (
        <>
          <p className="flex items-start gap-2 leading-relaxed text-ink">
            <ShieldQuestion
              className="mt-0.5 h-5 w-5 shrink-0 text-gold"
              strokeWidth={1.6}
              aria-hidden
            />
            <span>
              {said
                ? `Give Ember admin rights? ${ADMIN_RIGHTS_PASSWORD_NOTE}`
                : adminRightsQuestion(request.reason)}
            </span>
          </p>
          {until && (
            <p className="mt-1 pl-7 text-[0.8rem] text-muted">
              The step waits until {until}, then stops without changing anything.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2 pl-7">
            <Link
              to={adminRightsHref(request, `${pathname}${search}`)}
              className="dc-primary inline-flex min-h-11 min-w-20 items-center justify-center rounded-lg px-5 text-[0.85rem] font-medium tracking-wide transition-colors duration-200"
              data-testid="admin-rights-yes"
            >
              Yes
            </Link>
            <Button
              className="min-w-20"
              disabled={decline.isPending}
              onClick={() => decline.mutate(request.id)}
              data-testid="admin-rights-no"
            >
              No
            </Button>
          </div>
          {decline.isError && (
            <p role="alert" className="mt-2 pl-7 text-[0.82rem] text-bad">
              Couldn&apos;t save that. Try again.
            </p>
          )}
        </>
      ) : granted ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p role="status" className="text-live" data-testid="admin-rights-granted">
            <span key={String(resumed || request.continued)} className="tr-swap">
              {request.surface === "plan"
                ? "Admin rights are on. The step is carrying on."
                : resumed || request.continued
                  ? "Admin rights are on. Ember is carrying on."
                  : "Admin rights are on."}
            </span>
          </p>
          {request.surface !== "plan" &&
            !answered &&
            !resumed &&
            !request.continued &&
            onContinue && (
              <Button onClick={() => carryOn(true)} data-testid="admin-rights-continue">
                Continue this
              </Button>
            )}
        </div>
      ) : (
        <p role="status" className="leading-relaxed text-muted" data-testid="admin-rights-declined">
          No admin rights, so this stopped here: {request.reason}. Nothing was changed. Ask again
          any time.
        </p>
      )}
    </div>
  );
}

/** The questions that belong to one conversation (or all that wait, for Home's list). */
export function useRightsAsks(match?: (r: RightsRequest) => boolean): RightsRequest[] {
  const waiting = useRightsWaiting();
  // Read once when the conversation opens, and again whenever the number waiting changes.
  const q = useAdminRights();
  const { refetch } = q;
  const seen = useRef(waiting);
  useEffect(() => {
    if (seen.current === waiting) return;
    seen.current = waiting;
    void refetch();
  }, [waiting, refetch]);
  const mine = (q.data?.requests ?? []).filter((r) => (match ? match(r) : true));
  // "Recent" is measured from when the list was read, so a render changes nothing by itself.
  const now = q.dataUpdatedAt;
  return mine.filter(
    (r) =>
      r.status === "waiting" ||
      (r.status === "granted" && !r.continued && r.surface !== "plan") ||
      (r.decidedAt !== undefined && now - Date.parse(r.decidedAt) < RECENT_MS),
  );
}

/** In a conversation: its own questions, under the messages, oldest first. */
export function AdminRightsAsks({
  surface,
  conversationId,
  roomId,
  onContinue,
  carryOn = CARRY_ON,
  className,
  as: Tag = "div",
}: {
  surface: RightsRequest["surface"];
  conversationId?: string;
  roomId?: string;
  /** Sends a message in this conversation as the owner. */
  onContinue?: (text: string) => void;
  carryOn?: string;
  className?: string;
  /** "li" where the conversation is a list (the Lair's messages are list items). */
  as?: "div" | "li";
}) {
  const asks = useRightsAsks(
    (r) =>
      r.surface === surface &&
      (conversationId === undefined || r.conversationId === conversationId) &&
      (roomId === undefined || r.roomId === roomId),
  );
  if (!asks.length) return null;
  return (
    <Tag className={cx("space-y-2", className)} data-testid="admin-rights-asks">
      {[...asks].reverse().map((r) => (
        <AdminRightsAsk
          key={r.id}
          request={r}
          // Ember (in the Lair and the War Room) has just said the question in her own message.
          said={surface === "lair" || surface === "war-room"}
          {...(onContinue ? { onContinue: () => onContinue(carryOn) } : {})}
        />
      ))}
    </Tag>
  );
}

/**
 * A step of an approved plan that needs admin rights waits here, on every page, the way a step
 * waits for the passkey (RootApprovalPrompt): the question, how long it waits, Yes and No.
 */
export function AdminRightsStepPrompt() {
  const asks = useRightsAsks((r) => r.surface === "plan" && r.status === "waiting");
  const { pathname } = useLocation();
  const first = asks[0];
  // On the switch itself the question is already at the top of the page.
  if (!first || pathname === "/settings") return null;
  return (
    <div
      role="alertdialog"
      aria-label="A step of your plan needs admin rights"
      className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-lg rounded-2xl bg-raised shadow-2xl md:bottom-6"
      data-testid="admin-rights-step"
    >
      <AdminRightsAsk request={first} />
    </div>
  );
}

/** Home's "needs you" list: every question of Ember's that still waits, wherever it was asked. */
export function WaitingAdminRights() {
  const asks = useRightsAsks((r) => r.status === "waiting");
  return (
    <>
      {asks.map((r) => (
        <li key={r.id}>
          <AdminRightsAsk request={r} className="bg-panel" />
        </li>
      ))}
    </>
  );
}

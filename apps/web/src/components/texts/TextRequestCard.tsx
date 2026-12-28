import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { MessageSquareText } from "lucide-react";
import { showPhone, textRequestTitle, type TextRequest } from "@dragon-control/core";
import {
  textRequestPoster,
  useAllowNumber,
  useBlockNumber,
  useDecideTextRequest,
  useRefreshTextRequests,
  useRetryTextRequest,
  useTellRequester,
} from "../../data/textRequests";
import { shortAgo } from "../../lib/format";
import { Button, Tag, cx } from "../ui";

/**
 * One text request that waits on the owner (docs/design/TEXT_REQUESTS.md): what was asked in
 * plain words, the poster, and the answer right there. Used on Home's "needs you" list and on
 * Settings > Request line, so it reads and behaves the same in both.
 *
 * - a plan to approve: Approve and Decline. Approving sends back the fingerprint of the plan this
 *   card showed, like every approval in Hearth.
 * - an unknown number: a name to give it and Allow, or Block.
 * - a title already in the library (when automatic answers are off): Tell them, or Clear.
 * - a request that did not work, with the reason: Try again, or Clear.
 */

/** What the card says, as one sentence: "Mary wants Tracker (2024), season 3". */
export function requestHeadline(r: TextRequest): string {
  const what = r.title ? textRequestTitle(r.title, r.seasons) : "something";
  if (r.state === "unknown") return `Unknown number asked for ${what}`;
  if (r.state === "have" || r.state === "failed") return `${r.from} asked for ${what}`;
  return `${r.from} ${r.from === "You" ? "want" : "wants"} ${what}`;
}

/** The line under it: what kind of title, and what Hearth already knows about it. */
export function requestDetail(r: TextRequest): string {
  const kind = r.title ? (r.title.mediaType === "tv" ? "TV show" : "Movie") : "";
  const through = r.serviceName ? `Through ${r.serviceName}` : "";
  if (r.state === "have")
    return [
      kind,
      r.have === "available" ? "Already in your library" : "Already requested, on its way",
    ]
      .filter(Boolean)
      .join(" · ");
  if (r.state === "failed") return [kind, "It didn't work"].filter(Boolean).join(" · ");
  if (r.state === "unknown") return [kind, showPhone(r.phone)].filter(Boolean).join(" · ");
  return [kind, r.title?.mediaType === "tv" && r.seasons === "all" ? "All seasons" : "", through]
    .filter(Boolean)
    .join(" · ");
}

/** A label that changes with what is happening: the new words rise in, and are announced. */
function Swap({ children, at }: { children: ReactNode; at: string }) {
  return (
    <span key={at} className="tr-swap">
      {children}
    </span>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 20 20" className="tr-check h-4 w-4" aria-hidden="true">
      <path
        d="M4 10.5l4 4 8-9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Poster({ request }: { request: TextRequest }) {
  const src = textRequestPoster(request);
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  return (
    <div
      className={cx(
        "relative h-[5.6rem] w-[3.75rem] shrink-0 overflow-hidden rounded-md border border-line bg-raised",
        src && !loaded && !broken && "shimmer",
      )}
      data-testid="text-request-poster"
    >
      {src && !broken ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          data-loaded={loaded}
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
          className="tr-poster h-full w-full object-cover"
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-faint">
          <MessageSquareText strokeWidth={1.5} className="h-5 w-5" aria-hidden="true" />
        </span>
      )}
    </div>
  );
}

export function TextRequestCard({
  request,
  /** Home links the headline to the Request line; the Request line itself does not. */
  linked = false,
}: {
  request: TextRequest;
  linked?: boolean;
}) {
  const decide = useDecideTextRequest();
  const allow = useAllowNumber();
  const block = useBlockNumber();
  const tell = useTellRequester();
  const retry = useRetryTextRequest();
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState(false);
  const [shake, setShake] = useState(0);
  const nameRef = useRef<HTMLInputElement>(null);
  // Once decided, the card says what happened for a moment, then settles out as the list
  // refreshes without it.
  const [done, setDone] = useState<
    "approve" | "decline" | "allow" | "block" | "tell" | "clear" | "retry"
  >();
  const [leaving, setLeaving] = useState(false);
  const refresh = useRefreshTextRequests();
  useEffect(() => {
    if (!done) return;
    const leave = window.setTimeout(() => setLeaving(true), 900);
    const gone = window.setTimeout(refresh, 1100);
    return () => {
      window.clearTimeout(leave);
      window.clearTimeout(gone);
      // Unmounted early (the page changed): the lists still catch up.
      refresh();
    };
  }, [done, refresh]);

  const busy =
    decide.isPending || allow.isPending || block.isPending || tell.isPending || retry.isPending;
  const error = decide.error ?? allow.error ?? block.error ?? tell.error ?? retry.error;
  const headline = requestHeadline(request);
  const detail = requestDetail(request);

  const onDecide = (decision: "approve" | "decline") =>
    decide.mutate(
      {
        id: request.id,
        decision,
        ...(request.approval ? { fingerprint: request.approval.fingerprint } : {}),
      },
      { onSuccess: () => setDone(decision) },
    );
  const onAllow = () => {
    const clean = name.trim();
    if (!clean) {
      // Said in words under the field; the shake only points at it.
      setNameError(true);
      setShake((n) => n + 1);
      nameRef.current?.focus();
      return;
    }
    allow.mutate({ id: request.id, name: clean }, { onSuccess: () => setDone("allow") });
  };

  const doneWords: Record<NonNullable<typeof done>, string> = {
    approve: "Approved",
    decline: "Declined",
    allow: "Allowed",
    block: "Blocked",
    tell: "Sent",
    clear: "Cleared",
    retry: "Tried again",
  };

  return (
    <li
      className={cx(
        "tr-card fade-in rounded-xl border border-gold/25 bg-panel px-4 py-3",
        leaving && "tr-card-leaving",
      )}
      data-testid="text-request-card"
      data-state={request.state}
    >
      <div className="flex gap-3.5">
        <Poster request={request} />
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <Tag tone="gold">
              {request.state === "unknown"
                ? "Unknown number"
                : request.state === "pending"
                  ? "Text request awaiting your approval"
                  : "Text request"}
            </Tag>
            {request.test && <Tag>Test</Tag>}
            <span className="text-[0.76rem] text-faint">{shortAgo(request.at)} ago</span>
          </div>
          {linked ? (
            <Link
              to="/settings#request-line"
              className="block text-[0.98rem] font-medium text-ink hover:text-gold focus-visible:text-gold"
            >
              {headline}
            </Link>
          ) : (
            <p className="text-[0.98rem] font-medium text-ink">{headline}</p>
          )}
          {detail && <p className="mt-0.5 text-[0.82rem] text-muted">{detail}</p>}
          <p className="mt-1 line-clamp-2 text-[0.82rem] text-faint">
            <span className="sr-only">They texted: </span>“{request.text}”
          </p>
          {request.group && (
            <p className="mt-1 text-[0.8rem] text-muted" data-testid="text-request-group">
              Asked in the group chat “{request.group}”. Ember answers there.
            </p>
          )}
          {request.note && <p className="mt-1 text-[0.8rem] text-warn">{request.note}</p>}
          {request.test && request.state === "pending" && (
            <p className="mt-1 text-[0.78rem] text-faint">
              A test text. Approving it really requests the title; no text is sent.
            </p>
          )}
        </div>
      </div>

      {request.state === "unknown" && !done && (
        <div className="mt-3">
          <label
            htmlFor={`allow-name-${request.id}`}
            className="mb-1 block text-[0.78rem] text-muted"
          >
            Who is this?
          </label>
          <input
            key={shake}
            ref={nameRef}
            id={`allow-name-${request.id}`}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameError(false);
            }}
            onKeyDown={(e) => e.key === "Enter" && onAllow()}
            maxLength={60}
            placeholder="Their name"
            aria-invalid={nameError}
            aria-describedby={nameError ? `allow-name-error-${request.id}` : undefined}
            className={cx(
              "min-h-11 w-full rounded-lg border bg-raised px-3 text-[0.9rem] text-ink placeholder:text-faint sm:max-w-xs",
              nameError ? "border-bad" : "border-line-strong",
              shake > 0 && nameError && "tr-shake",
            )}
          />
          <p
            id={`allow-name-error-${request.id}`}
            role="alert"
            className="mt-1 min-h-4 text-[0.78rem] text-bad"
          >
            {nameError ? "Give them a name first, so you know who asked." : ""}
          </p>
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-end gap-2" aria-live="polite">
        {error && !done && (
          <p role="alert" className="mr-auto text-[0.8rem] text-bad">
            {error.message}
          </p>
        )}
        {done ? (
          <p
            className={cx(
              "inline-flex min-h-11 items-center gap-2 text-[0.88rem] font-medium",
              done === "decline" || done === "block" || done === "clear" ? "text-muted" : "text-ok",
            )}
            data-testid="text-request-done"
          >
            <Swap at={done}>
              {done !== "decline" && done !== "block" && done !== "clear" && <Check />}
              {doneWords[done]}
            </Swap>
          </p>
        ) : request.state === "pending" ? (
          <>
            <Button
              tone="outline"
              disabled={busy}
              onClick={() => onDecide("decline")}
              data-testid="text-request-decline"
            >
              <Swap at={decide.isPending && decide.variables?.decision === "decline" ? "b" : "a"}>
                {decide.isPending && decide.variables?.decision === "decline"
                  ? "Declining"
                  : "Decline"}
              </Swap>
            </Button>
            <Button
              tone="primary"
              disabled={busy || !request.approval}
              onClick={() => onDecide("approve")}
              data-testid="text-request-approve"
            >
              <Swap at={decide.isPending && decide.variables?.decision === "approve" ? "b" : "a"}>
                {decide.isPending && decide.variables?.decision === "approve"
                  ? "Approving"
                  : "Approve"}
              </Swap>
            </Button>
          </>
        ) : request.state === "unknown" ? (
          <>
            <Button
              tone="outline"
              disabled={busy}
              onClick={() => block.mutate(request.id, { onSuccess: () => setDone("block") })}
              data-testid="text-request-block"
            >
              <Swap at={block.isPending ? "b" : "a"}>
                {block.isPending ? "Blocking" : "Block this number"}
              </Swap>
            </Button>
            <Button
              tone="primary"
              disabled={busy}
              onClick={onAllow}
              data-testid="text-request-allow"
            >
              <Swap at={allow.isPending ? "b" : "a"}>{allow.isPending ? "Allowing" : "Allow"}</Swap>
            </Button>
          </>
        ) : request.state === "failed" ? (
          <>
            <Button
              tone="outline"
              disabled={busy}
              onClick={() =>
                tell.mutate({ id: request.id, send: false }, { onSuccess: () => setDone("clear") })
              }
              data-testid="text-request-clear"
            >
              Clear
            </Button>
            <Button
              tone="primary"
              disabled={busy}
              onClick={() => retry.mutate(request.id, { onSuccess: () => setDone("retry") })}
              data-testid="text-request-retry"
            >
              <Swap at={retry.isPending ? "b" : "a"}>
                {retry.isPending ? "Trying" : "Try again"}
              </Swap>
            </Button>
          </>
        ) : request.state === "have" ? (
          <>
            <Button
              tone="outline"
              disabled={busy}
              onClick={() =>
                tell.mutate({ id: request.id, send: false }, { onSuccess: () => setDone("clear") })
              }
              data-testid="text-request-clear"
            >
              Clear
            </Button>
            <Button
              tone="primary"
              disabled={busy}
              onClick={() =>
                tell.mutate({ id: request.id, send: true }, { onSuccess: () => setDone("tell") })
              }
              data-testid="text-request-tell"
            >
              <Swap at={tell.isPending ? "b" : "a"}>
                {tell.isPending ? "Sending" : `Tell ${request.from}`}
              </Swap>
            </Button>
          </>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Requests waiting on the owner, with one "Approve all" above the ones a single text asked for
 * together (owner 12-28: "can you get x and y maybe even z"). Each is still approved with the
 * fingerprint of the plan its own card shows; one that fails says so and the rest go on.
 */
export function TextRequestList({
  requests,
  linked = false,
}: {
  requests: TextRequest[];
  linked?: boolean;
}) {
  const together = (r: TextRequest) => `${r.phone}|${r.at}`;
  const groups = new Map<string, TextRequest[]>();
  for (const r of requests)
    if (r.state === "pending" && r.approval)
      groups.set(together(r), [...(groups.get(together(r)) ?? []), r]);
  const shown = new Set<string>();
  return (
    <>
      {requests.map((r) => {
        const key = together(r);
        const group = groups.get(key) ?? [];
        const lead = group.length > 1 && !shown.has(key) && group[0]!.id === r.id;
        if (lead) shown.add(key);
        return (
          <TextRequestGroupItem key={r.id} lead={lead ? group : undefined}>
            <TextRequestCard request={r} linked={linked} />
          </TextRequestGroupItem>
        );
      })}
    </>
  );
}

function TextRequestGroupItem({ lead, children }: { lead?: TextRequest[]; children: ReactNode }) {
  return (
    <>
      {lead && <ApproveAll group={lead} />}
      {children}
    </>
  );
}

function ApproveAll({ group }: { group: TextRequest[] }) {
  const decide = useDecideTextRequest();
  const refresh = useRefreshTextRequests();
  const [step, setStep] = useState(0);
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [failed, setFailed] = useState<string>();
  const who = group[0]!.from;
  const run = async () => {
    setState("busy");
    setFailed(undefined);
    let bad = 0;
    for (const [i, r] of group.entries()) {
      setStep(i + 1);
      try {
        await decide.mutateAsync({
          id: r.id,
          decision: "approve",
          ...(r.approval ? { fingerprint: r.approval.fingerprint } : {}),
        });
      } catch {
        bad++;
      }
    }
    if (bad)
      setFailed(
        `${bad} of ${group.length} could not be approved. Check ${bad > 1 ? "them" : "it"} below.`,
      );
    setState("done");
    window.setTimeout(refresh, 900);
  };
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gold/15 bg-panel/60 px-4 py-2.5"
      data-testid="text-request-group-bar"
      aria-live="polite"
    >
      <p className="text-[0.86rem] text-muted">
        {who === "You" ? "You" : who} asked for {group.length} titles in one text.
      </p>
      {failed ? (
        <p role="alert" className="text-[0.8rem] text-bad">
          {failed}
        </p>
      ) : state === "done" ? (
        <p className="inline-flex min-h-11 items-center gap-2 text-[0.88rem] font-medium text-ok">
          <Swap at="done">
            <Check />
            Approved all {group.length}
          </Swap>
        </p>
      ) : (
        <Button
          tone="primary"
          disabled={state === "busy"}
          onClick={() => void run()}
          data-testid="text-request-approve-all"
        >
          <Swap at={state === "busy" ? `b${step}` : "a"}>
            {state === "busy"
              ? `Approving ${step} of ${group.length}`
              : `Approve all ${group.length}`}
          </Swap>
        </Button>
      )}
    </li>
  );
}

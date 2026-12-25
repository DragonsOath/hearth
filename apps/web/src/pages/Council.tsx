import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ChevronLeft, ExternalLink, Play, Plus, Trash2 } from "lucide-react";
import {
  COUNCIL_DEFAULT_ROUNDS,
  COUNCIL_MAX_ROUNDS,
  COUNCIL_MAX_STEPS,
  COUNCIL_MIN_ROUNDS,
  COUNCIL_PHASE_NAMES,
  COUNCIL_TEXT_MAX,
  cleanAgentName,
  councilLineup,
  councilProfiles,
  councilSeat,
  seatAgent,
  type CouncilMessage,
  type CouncilOutsideAction,
  type CouncilSeatHealth,
  type CouncilSeatId,
  type CouncilSeatProfile,
  type CouncilStep,
  type EmberPictureId,
} from "@dragon-control/core";
import { Button, EmptyState, ErrorState, PageHeader, cx } from "../components/ui";
import { Message } from "../components/council/Message";
import { DocumentsSection } from "../components/documents/DocumentsSection";
import { PastChatPicker } from "../components/council/PastChatPicker";
import { TeamSeats } from "../components/council/TeamPicker";
import { draftProblem, newTeamDraft, seatChoices } from "../components/council/team";
import { councilHref } from "../components/council/links";
import { stepsUsed } from "../components/council/plan";
import { Composer, type Replying, type RoundPlayer } from "../components/council/Composer";
import { RoundBlock } from "../components/council/RoundBlock";
import { blocksOf, isCurrentRound, roundTitle, type Block } from "../components/council/rounds";
import { answeredQuestions, isAnswered, openQuestions } from "../components/council/questions";
import { RoomActionsProvider, messageAnchor, type RoomActions } from "../components/council/room";
import { speaker, useVoice } from "../data/voice";
import {
  AgentBadge,
  AgentNameField,
  KnowsMeSwitch,
  KnowsYouMark,
  PicturePicker,
} from "../components/agents/AgentLook";
import {
  Card,
  OwnerChip,
  ownerChoices,
  SeatAvatar,
  SeatsProvider,
  SuccessCheck,
  SwapText,
  Thinking,
  useSeatProfiles,
  useShake,
  useSpeakerName,
} from "../components/council/parts";
import {
  loadPastChats,
  useCouncil,
  useCouncilMove,
  useCouncils,
  useCreateCouncil,
  useRemoveCouncil,
  type CouncilRoom,
  type PlanStepInput,
} from "../data/council";
import { CARRY_ON_COUNCIL } from "../data/adminRights";
import { AdminRightsAsks } from "../components/admin/AdminRightsAsk";
import { ago } from "../lib/format";

/**
 * The Council (docs/design/COUNCIL.md): you and a team of AI agents on one task. Built for a phone
 * first: one column, each agent's messages under its own picture, its name and a badge for what
 * it runs on, and the message box always within reach at the bottom.
 */

const field =
  "w-full rounded-lg border border-line-strong bg-bg px-3 py-2.5 text-[0.95rem] leading-relaxed text-ink placeholder:text-faint focus:border-gold focus:outline-none";

/** How a seat's program is doing: every seat of a kind shares its kind's program. */
const healthOf = (health: CouncilSeatHealth[] | undefined, seat: CouncilSeatId) =>
  health?.find((h) => h.agent === seatAgent(seat));

/* ---------- The list, and a new Council ---------- */

export function CouncilPage() {
  const q = useCouncils();
  const [making, setMaking] = useState(false);
  useEffect(() => {
    document.title = "Council · Hearth";
  }, []);
  if (q.isError) return <ErrorState message={q.error.message} onRetry={() => void q.refetch()} />;
  const councils = q.data?.councils ?? [];
  return (
    <div data-testid="council-page">
      <PageHeader
        eyebrow="Ember"
        title="Council"
        subtitle="You and a team of two to four AI agents on one task. Each proposes a plan, they argue it out with one of them playing devil's advocate, agree on one plan, and then do the work together once you approve it."
        actions={
          !making && (
            <Button tone="primary" onClick={() => setMaking(true)} data-testid="council-new">
              <Plus aria-hidden strokeWidth={1.75} className="h-4 w-4" />
              New Council
            </Button>
          )
        }
      />
      {making && (
        <NewCouncil health={q.data?.seats} pc={q.data?.pc} onCancel={() => setMaking(false)} />
      )}
      {!q.data ? (
        <div className="space-y-3" aria-busy="true">
          {[0, 1].map((i) => (
            <div key={i} className="shimmer h-20 rounded-xl" />
          ))}
        </div>
      ) : councils.length === 0 ? (
        !making && (
          <EmptyState title="No Councils yet">
            Start one for anything you would rather think through with more than one mind: plan a
            garden, launch a bake sale, choose between two options.
          </EmptyState>
        )
      ) : (
        <ul className="space-y-3" data-testid="council-list">
          {councils.map((c, i) => (
            <li key={c.id} className="council-reveal" style={{ ["--i" as string]: Math.min(i, 8) }}>
              <Link
                to={councilHref(c.id)}
                className="block rounded-xl border border-line bg-panel p-4 transition-colors duration-150 hover:border-gold focus-visible:border-gold focus-visible:outline-none"
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0 text-[1.05rem] leading-snug break-words text-ink">
                    {c.title}
                  </span>
                  {c.running && (
                    <span className="council-shimmer shrink-0 text-[0.8rem]">Working</span>
                  )}
                </span>
                <span className="mt-1 block text-[0.82rem] text-muted">
                  {COUNCIL_PHASE_NAMES[c.phase]}
                  {c.phase === "rounds" && ` · Round ${c.round} of ${c.maxRounds}`}
                  {" · "}
                  {ago(c.updatedAt)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewCouncil({
  health,
  pc,
  onCancel,
}: {
  health: CouncilSeatHealth[] | undefined;
  pc: string | undefined;
  onCancel: () => void;
}) {
  const navigate = useNavigate();
  const create = useCreateCouncil();
  const [title, setTitle] = useState("");
  const [task, setTask] = useState("");
  const [background, setBackground] = useState("");
  const [rounds, setRounds] = useState(COUNCIL_DEFAULT_ROUNDS);
  const [draft, setDraft] = useState(newTeamDraft);
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState(0);
  const form = useShake<HTMLFormElement>(refused);
  const titleRef = useRef<HTMLInputElement>(null);
  const taskRef = useRef<HTMLTextAreaElement>(null);

  const refuse = (why: string, focus?: HTMLElement | null) => {
    setProblem(why);
    setRefused((n) => n + 1);
    focus?.focus();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return refuse("Give the Council a title.", titleRef.current);
    if (!task.trim()) return refuse("Say what the task is.", taskRef.current);
    const unfit = draftProblem(draft);
    if (unfit) return refuse(unfit);
    setProblem(null);
    create.mutate(
      {
        title,
        task,
        background,
        maxRounds: rounds,
        team: draft.team,
        seats: seatChoices(draft),
        start: true,
      },
      {
        onSuccess: (c) => void navigate(councilHref(c.id)),
        onError: (err) => refuse(err.message),
      },
    );
  };

  return (
    <form
      ref={form}
      onSubmit={submit}
      noValidate
      className="mb-8 rounded-xl border border-gold/30 bg-panel p-4 sm:p-6"
      data-testid="council-form"
    >
      <h2 className="font-display text-[1.4rem] text-ink">New Council</h2>
      <label className="mt-4 block">
        <span className="mb-1.5 block text-[0.85rem] text-muted">Title</span>
        <input
          ref={titleRef}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setProblem(null);
          }}
          maxLength={COUNCIL_TEXT_MAX.title}
          placeholder="Plan a garden"
          className={cx(field, "min-h-11")}
          data-testid="council-title"
        />
      </label>
      <label className="mt-4 block">
        <span className="mb-1.5 block text-[0.85rem] text-muted">The task</span>
        <textarea
          ref={taskRef}
          value={task}
          onChange={(e) => {
            setTask(e.target.value);
            setProblem(null);
          }}
          maxLength={COUNCIL_TEXT_MAX.task}
          rows={3}
          placeholder="What should the Council work out, and then do?"
          className={field}
          data-testid="council-task"
        />
      </label>
      <label className="mt-4 block">
        <span className="mb-1.5 block text-[0.85rem] text-muted">Background</span>
        <textarea
          value={background}
          onChange={(e) => setBackground(e.target.value)}
          maxLength={COUNCIL_TEXT_MAX.background}
          rows={5}
          placeholder="What the agents should know about you and your situation: skills, limits, what you have tried."
          className={field}
          data-testid="council-background"
        />
        <span className="mt-1.5 block text-[0.8rem] leading-relaxed text-faint">
          Written once. Every agent reads it on every turn. It stays in Hearth and is never written
          into the project folder.
        </span>
      </label>

      <div className="mt-5">
        <TeamSeats
          draft={draft}
          onChange={(next) => {
            setDraft(next);
            setProblem(null);
          }}
          health={health}
          pc={pc}
        />
      </div>

      <label className="mt-5 block">
        <span className="mb-1.5 block text-[0.85rem] text-muted">Rounds of discussion</span>
        <select
          value={rounds}
          onChange={(e) => setRounds(Number(e.target.value))}
          className={cx(field, "min-h-11")}
          data-testid="council-rounds"
        >
          {Array.from(
            { length: COUNCIL_MAX_ROUNDS - COUNCIL_MIN_ROUNDS + 1 },
            (_, i) => i + COUNCIL_MIN_ROUNDS,
          ).map((n) => (
            <option key={n} value={n}>
              {n} rounds at most
            </option>
          ))}
        </select>
        <span className="mt-1.5 block text-[0.8rem] leading-relaxed text-faint">
          Round 1 is each agent&apos;s own plan. The rest are debate. They stop early when everyone
          agrees, and never go past this number without you.
        </span>
      </label>

      {problem && (
        <p role="alert" className="mt-4 text-[0.9rem] text-bad" data-testid="council-form-error">
          {problem}
        </p>
      )}
      <div className="mt-5 flex flex-wrap gap-3">
        <Button
          type="submit"
          tone="primary"
          disabled={create.isPending}
          data-testid="council-start"
        >
          <SwapText>{create.isPending ? "Starting" : "Start the Council"}</SwapText>
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/* ---------- The room ---------- */

const STEP_STATUS: Record<CouncilStep["status"], string> = {
  waiting: "Waiting",
  working: "Working",
  "needs-approval": "Needs your approval",
  yours: "Yours to do",
  done: "Done",
  skipped: "Skipped",
  failed: "Did not work",
};

function PlanCard({ room }: { room: CouncilRoom }) {
  const move = useCouncilMove(room.id);
  const [editing, setEditing] = useState<PlanStepInput[] | null>(null);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState("");
  const review = room.phase === "review";
  const busy = move.isPending;
  const did = move.variables?.do;
  // A step belongs to one of this Council's own seats, or to the owner.
  const lineup = councilLineup(room.seats);
  const owners = ownerChoices(useSeatProfiles());
  const name = useSpeakerName();
  // Approving step by step (12-24): each step is kept (the default), skipped, or reworded here.
  const [skipped, setSkipped] = useState<Set<number>>(() => new Set());
  const [changed, setChanged] = useState<Record<number, string>>({});
  const [changing, setChanging] = useState<number | null>(null);
  const kept = room.steps.length - room.steps.filter((x) => skipped.has(x.n)).length;
  const choose = (n: number, how: "keep" | "skip" | "change") => {
    const next = new Set(skipped);
    if (how === "skip") next.add(n);
    else next.delete(n);
    setSkipped(next);
    setChanging(how === "change" ? n : changing === n ? null : changing);
  };
  const approve = () => {
    const touched = skipped.size > 0 || Object.keys(changed).length > 0;
    move.mutate(
      touched
        ? {
            do: "approve",
            steps: room.steps.map((x) => ({
              owner: x.owner,
              text: (changed[x.n] ?? x.text).trim() || x.text,
              outside: x.outside,
              ...(skipped.has(x.n) ? { skip: true } : {}),
            })),
          }
        : { do: "approve" },
    );
  };

  if (editing)
    return (
      <Card testId="council-plan-edit" className="border-gold/40">
        <h2 className="font-display text-[1.25rem] text-ink">Edit the plan</h2>
        <ol className="mt-3 space-y-3">
          {editing.map((s, i) => (
            <li key={i} className="rounded-lg border border-line bg-raised/50 p-3">
              <div className="flex items-center gap-2">
                <span className="text-[0.85rem] text-faint">{i + 1}.</span>
                <select
                  aria-label={`Who does step ${i + 1}`}
                  value={s.owner}
                  onChange={(e) =>
                    setEditing(
                      editing.map((x, j) =>
                        j === i ? { ...x, owner: e.target.value as PlanStepInput["owner"] } : x,
                      ),
                    )
                  }
                  className="min-h-10 flex-1 rounded-lg border border-line-strong bg-bg px-2 text-[0.88rem] text-ink"
                >
                  {owners.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label={`Remove step ${i + 1}`}
                  onClick={() => setEditing(editing.filter((_, j) => j !== i))}
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-muted hover:text-bad"
                >
                  <Trash2 aria-hidden strokeWidth={1.5} className="h-4 w-4" />
                </button>
              </div>
              <textarea
                aria-label={`Step ${i + 1}`}
                value={s.text}
                rows={2}
                maxLength={500}
                onChange={(e) =>
                  setEditing(editing.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))
                }
                className={cx(field, "mt-2")}
                data-testid="council-step-text"
              />
              <label className="mt-2 flex min-h-10 items-center gap-2 text-[0.85rem] text-muted">
                <input
                  type="checkbox"
                  checked={s.outside}
                  onChange={(e) =>
                    setEditing(
                      editing.map((x, j) => (j === i ? { ...x, outside: e.target.checked } : x)),
                    )
                  }
                  className="h-4 w-4 accent-[var(--color-action)]"
                />
                Sends, submits, posts or spends (asks you first)
              </label>
            </li>
          ))}
        </ol>
        {move.isError && (
          <p role="alert" className="mt-3 text-[0.88rem] text-bad">
            {move.error.message}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-3">
          <Button
            tone="primary"
            disabled={busy || editing.length === 0}
            onClick={() =>
              move.mutate({ do: "edit", steps: editing }, { onSuccess: () => setEditing(null) })
            }
            data-testid="council-plan-save"
          >
            <SwapText>{busy ? "Saving" : "Save changes"}</SwapText>
          </Button>
          {editing.length < COUNCIL_MAX_STEPS && (
            <Button
              onClick={() =>
                setEditing([...editing, { owner: lineup[0] ?? "you", text: "", outside: false }])
              }
            >
              Add a step
            </Button>
          )}
          <Button tone="quiet" onClick={() => setEditing(null)}>
            Cancel
          </Button>
        </div>
      </Card>
    );

  return (
    <Card testId="council-plan" className={review ? "border-gold/50" : undefined}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-[1.25rem] text-ink">The plan</h2>
        {room.phase === "done" ? (
          <SuccessCheck label="Finished" />
        ) : (
          room.phase === "doing" && <SuccessCheck label="Approved" />
        )}
      </div>
      {room.draftedBy && (
        <p className="mt-0.5 text-[0.8rem] text-muted">
          Drafted by {name(room.draftedBy)}
          {review && ". Nothing is done until you approve it."}
        </p>
      )}
      <ol className="mt-3 space-y-2.5">
        {room.steps.map((s) => (
          <li
            key={s.n}
            className="rounded-lg border border-line bg-raised/50 p-3"
            data-testid="council-step"
            data-status={s.status}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[0.85rem] text-faint">{s.n}.</span>
              <OwnerChip owner={s.owner} />
              {s.outside && (
                <span className="rounded-full border border-amber/50 px-2 py-0.5 text-[0.7rem] leading-none text-amber">
                  Asks you first
                </span>
              )}
              {!review && (
                <span
                  className={cx(
                    "ml-auto text-[0.78rem]",
                    s.status === "done"
                      ? "text-live"
                      : s.status === "failed"
                        ? "text-bad"
                        : s.status === "needs-approval" || s.status === "yours"
                          ? "text-amber"
                          : s.status === "working"
                            ? "council-shimmer"
                            : "text-muted",
                  )}
                >
                  {STEP_STATUS[s.status]}
                </span>
              )}
            </div>
            {review && changing === s.n ? (
              <label className="mt-2 block">
                <span className="sr-only">New words for step {s.n}</span>
                <textarea
                  value={changed[s.n] ?? s.text}
                  rows={2}
                  maxLength={500}
                  onChange={(e) => setChanged({ ...changed, [s.n]: e.target.value })}
                  className={field}
                  data-testid="council-step-change-text"
                />
              </label>
            ) : (
              <p
                className={cx(
                  "mt-1.5 text-[0.93rem] leading-relaxed break-words",
                  (review && skipped.has(s.n)) || s.status === "skipped"
                    ? "text-faint line-through decoration-faint/70"
                    : "text-ink",
                )}
                data-testid="council-step-words"
              >
                {review ? (changed[s.n] ?? s.text) : s.text}
              </p>
            )}
            {((review && skipped.has(s.n)) ||
              (s.status === "skipped" && s.result === "You skipped this.")) && (
              <p className="mt-1 text-[0.8rem] text-muted" data-testid="council-step-skipped">
                Skipped by you. It will not be done.
              </p>
            )}
            {review && !skipped.has(s.n) && <StepUses step={s} skipped={skipped} />}
            {review && (
              <StepChoice
                n={s.n}
                value={skipped.has(s.n) ? "skip" : changing === s.n ? "change" : "keep"}
                onChange={(how) => choose(s.n, how)}
                busy={busy}
              />
            )}
            {s.status === "yours" && (
              <div className="mt-2.5 flex flex-wrap gap-2">
                <Button
                  tone="primary"
                  disabled={busy}
                  onClick={() => move.mutate({ do: "step", n: s.n, how: "done" })}
                  data-testid="council-step-done"
                >
                  I did this
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => move.mutate({ do: "step", n: s.n, how: "skipped" })}
                >
                  Skip it
                </Button>
              </div>
            )}
            {room.actions
              .filter((a) => a.step === s.n)
              .map((a) => (
                <OutsideAction key={a.id} a={a} roomId={room.id} />
              ))}
          </li>
        ))}
      </ol>
      {review && (
        <>
          {sending ? (
            <div className="mt-4">
              <label className="block">
                <span className="mb-1.5 block text-[0.85rem] text-muted">
                  What should change? The agents get one more round with your note.
                </span>
                <textarea
                  placeholder="What should change? For example: drop step 10, no applications yet."
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={3}
                  maxLength={COUNCIL_TEXT_MAX.message}
                  className={field}
                  data-testid="council-send-back-note"
                />
              </label>
              <div className="mt-3 flex flex-wrap gap-3">
                <Button
                  tone="primary"
                  disabled={busy}
                  onClick={() => move.mutate({ do: "send-back", note })}
                  data-testid="council-send-back-go"
                >
                  <SwapText>
                    {busy && did === "send-back" ? "Sending back" : "Send it back"}
                  </SwapText>
                </Button>
                <Button tone="quiet" onClick={() => setSending(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap gap-3">
              <Button
                tone="primary"
                disabled={busy || kept === 0}
                onClick={approve}
                data-testid="council-approve"
              >
                <SwapText>
                  {busy && did === "approve"
                    ? "Approving"
                    : kept === room.steps.length
                      ? kept === 1
                        ? "Approve the step"
                        : `Approve all ${kept} steps`
                      : `Approve ${kept} ${kept === 1 ? "step" : "steps"}`}
                </SwapText>
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  setEditing(
                    room.steps.map((s) => ({ owner: s.owner, text: s.text, outside: s.outside })),
                  )
                }
                data-testid="council-edit"
              >
                Edit
              </Button>
              <Button
                disabled={busy}
                onClick={() => setSending(true)}
                data-testid="council-send-back"
              >
                Send back
              </Button>
            </div>
          )}
          {/* What each button does, in plain words, readable on a phone too. */}
          {!sending && (
            <dl
              className="mt-3 space-y-1.5 text-[0.8rem] leading-snug text-muted"
              data-testid="council-plan-help"
            >
              {[
                [
                  "Approve",
                  "Start the work on the steps you kept, one at a time. Steps marked “Asks you first” still ask before acting.",
                ],
                ["Change", "Fix a step’s wording yourself."],
                ["Edit", "Add, remove or reassign steps."],
                ["Send back", "The agents discuss once more with your note and bring a new plan."],
              ].map(([term, what]) => (
                <div key={term} className="flex gap-2">
                  <dt className="w-20 shrink-0 font-medium text-ink">{term}</dt>
                  <dd className="min-w-0">{what}</dd>
                </div>
              ))}
            </dl>
          )}
          {move.isError && (
            <p role="alert" className="mt-3 text-[0.88rem] text-bad">
              {move.error.message}
            </p>
          )}
        </>
      )}
    </Card>
  );
}

const ACTION_STATUS: Record<CouncilOutsideAction["status"], string> = {
  pending: "Waiting for your approval",
  running: "Approved: being done now",
  done: "Done",
  failed: "Did not work",
  declined: "Not done",
  yours: "Yours to do",
};

/** Something an agent wants to do outside this computer: always a Hearth plan you approve. */
function OutsideAction({ a, roomId }: { a: CouncilOutsideAction; roomId: string }) {
  const move = useCouncilMove(roomId);
  return (
    <div
      className="mt-3 rounded-lg border border-amber/40 bg-bg/60 p-3"
      data-testid="council-outside"
      data-status={a.status}
    >
      <p className="text-[0.75rem] tracking-wide text-amber uppercase">Outside this computer</p>
      <p className="mt-1 text-[0.92rem] leading-snug break-words text-ink">{a.what}</p>
      <pre className="mt-2 max-h-48 overflow-y-auto rounded-md border border-line bg-bg p-2.5 font-sans text-[0.85rem] leading-relaxed break-words whitespace-pre-wrap text-muted">
        {a.content}
      </pre>
      <p className="mt-2 text-[0.82rem] text-muted" role="status">
        {ACTION_STATUS[a.status]}
        {a.result && a.status !== "pending" ? `: ${a.result}` : ""}
      </p>
      {a.status === "pending" && a.jobId && (
        <Link
          to={`/jobs/${a.jobId}`}
          className="dc-primary mt-2.5 inline-flex min-h-11 items-center gap-2 rounded-lg px-4 text-[0.85rem] font-medium"
          data-testid="council-outside-review"
        >
          Review and approve
          <ExternalLink aria-hidden strokeWidth={1.75} className="h-4 w-4" />
        </Link>
      )}
      {a.status === "yours" && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button
            tone="primary"
            disabled={move.isPending}
            onClick={() => move.mutate({ do: "action", action: a.id, how: "done" })}
          >
            I did it myself
          </Button>
          <Button
            disabled={move.isPending}
            onClick={() => move.mutate({ do: "action", action: a.id, how: "declined" })}
          >
            Drop it
          </Button>
        </div>
      )}
    </div>
  );
}

/** Approve, Skip or Change for one step of a plan waiting for the owner. */
function StepChoice({
  n,
  value,
  onChange,
  busy,
}: {
  n: number;
  value: "keep" | "skip" | "change";
  onChange: (v: "keep" | "skip" | "change") => void;
  busy: boolean;
}) {
  const options = [
    { v: "keep" as const, label: "Approve", hint: "Do this step." },
    { v: "skip" as const, label: "Skip", hint: "Leave this step out. It is never run." },
    { v: "change" as const, label: "Change", hint: "Fix a step's wording yourself." },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={`Step ${n}`}
      className="mt-2 inline-flex rounded-lg border border-line-strong p-0.5"
      data-testid="council-step-choice"
    >
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          role="radio"
          aria-checked={value === o.v}
          disabled={busy}
          title={o.hint}
          onClick={() => onChange(o.v)}
          className={cx(
            "min-h-9 rounded-md px-3 text-[0.8rem] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-gold",
            value === o.v
              ? o.v === "skip"
                ? "bg-raised text-ink"
                : "bg-gold/15 text-gold"
              : "text-muted hover:text-ink",
          )}
          data-testid={`council-step-${o.v}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A quiet note on a step that uses one he skipped: it does not stop him. */
function StepUses({ step, skipped }: { step: CouncilStep; skipped: Set<number> }) {
  const gone = stepsUsed(step.text).filter((n) => n !== step.n && skipped.has(n));
  if (!gone.length) return null;
  return (
    <p className="mt-1 text-[0.8rem] text-amber" data-testid="council-step-uses">
      Uses step {gone.join(" and ")}, which you skipped.
    </p>
  );
}

/** A heading between parts of the transcript: each round, the plan, each step. */
function dividerFor(m: CouncilMessage, prev: CouncilMessage | undefined): string | null {
  if (m.kind === "briefing") return "Before the plans: what the team should know about you";
  if (m.kind === "proposal" && prev?.kind !== "proposal") return "Round 1: each agent's own plan";
  if (m.kind === "critique" && (prev?.kind !== "critique" || prev.round !== m.round))
    return `Round ${m.round}: debate`;
  if (m.kind === "synthesis") return "One plan, written down";
  if (m.kind === "work" && !(prev?.kind === "work" && prev.step === m.step))
    return `Step ${m.step ?? ""}`;
  return null;
}

/**
 * The element the room scrolls in: its own column in the War Room's look, the window or the app's
 * main column elsewhere. Found each time, since the page can be shown in either.
 */
function scrollBoxOf(el: HTMLElement | null): HTMLElement {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}
const fromBottom = (el: HTMLElement | null) => {
  const box = scrollBoxOf(el);
  return box.scrollHeight - box.scrollTop - box.clientHeight;
};
/** "Reading the newest": this close to the bottom (pixels). Further up, nothing moves under you. */
const PINNED_PX = 120;

export function CouncilRoomPage() {
  const { id = "" } = useParams();
  const q = useCouncil(id);
  const move = useCouncilMove(id);
  const remove = useRemoveCouncil();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [picking, setPicking] = useState<CouncilSeatId | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const room = q.data;
  const count = (room?.messages.length ?? 0) + (room?.thinking.length ?? 0);
  const said = room?.messages.length ?? 0;
  const seen = useRef(0);
  const heard = useRef(0);
  // Whether the owner is reading the newest messages (12-24: messages arrived while he was still
  // reading further up, and the page moved under him). Kept from his own scrolling.
  const pinned = useRef(true);
  const [unread, setUnread] = useState(0);
  const [replying, setReplying] = useState<Replying | null>(null);
  const [player, setPlayer] = useState<(RoundPlayer & { key: string; reading: number }) | null>(
    null,
  );
  const playRun = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const voiceReady = Boolean(useVoice().data?.configured);
  // Leaving the room stops a round being read.
  useEffect(
    () => () => {
      if (playRun.current) speaker.stop();
    },
    [],
  );
  const loaders = useMemo(
    () => ({ claude: loadPastChats("claude"), codex: loadPastChats("codex") }),
    [],
  );

  useEffect(() => {
    document.title = room ? `${room.title} · Council · Hearth` : "Council · Hearth";
  }, [room]);
  useEffect(() => {
    const scrolled = () => {
      pinned.current = fromBottom(end.current) < PINNED_PX;
      if (pinned.current) setUnread(0);
    };
    window.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", scrolled, { capture: true });
  }, []);
  // New messages come into view only when he was already reading the latest ones. Further up, the
  // page stays still and a "New messages" chip offers the way down.
  useEffect(() => {
    if (count > seen.current && seen.current > 0 && pinned.current) toBottom();
    seen.current = count;
  }, [count]);
  useEffect(() => {
    if (said > heard.current && heard.current > 0 && !pinned.current)
      setUnread((u) => u + (said - heard.current));
    heard.current = said;
  }, [said]);

  /** To the newest message, past the message box (which sits over the end of the page). */
  function toBottom(smooth = false) {
    const box = scrollBoxOf(end.current);
    const top = box.scrollHeight;
    if (box === document.scrollingElement || box === document.documentElement)
      window.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
    else box.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
    pinned.current = true;
    setUnread(0);
  }

  function stopPlayer() {
    playRun.current++;
    speaker.stop();
    setPlayer(null);
  }
  /** Reply to a message, or to one question in it: the quote goes above the box. */
  function reply(m: CouncilMessage, quote?: string) {
    setReplying({ message: m, ...(quote ? { quote } : {}) });
    requestAnimationFrame(() => input.current?.focus());
  }
  /** To the message a reply quotes, opening its round if it is folded, and marking it a moment. */
  function jump(mid: number) {
    const el = document.getElementById(messageAnchor(mid));
    if (!el) return;
    el.closest("details")?.setAttribute("open", "");
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("council-flash");
    void el.offsetWidth;
    el.classList.add("council-flash");
  }

  if (q.isError)
    return (
      <>
        <BackToList />
        <ErrorState message={q.error.message} onRetry={() => void q.refetch()} />
      </>
    );
  if (!room)
    return (
      <div aria-busy="true" data-testid="council-loading">
        <BackToList />
        <div className="shimmer h-10 w-2/3 rounded-lg" />
        <div className="mt-6 space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex gap-3">
              <div className="shimmer h-9 w-9 rounded-full" />
              <div className="shimmer h-20 flex-1 rounded-xl" />
            </div>
          ))}
        </div>
      </div>
    );

  // Before it starts, Start sits with the team (below), where the seats can still be changed.
  const canRun = ["rounds", "synthesis", "doing"].includes(room.phase);
  const send = () => {
    const body = text.trim();
    if (!body || move.isPending) return;
    const replyTo = replying
      ? { id: replying.message.id, ...(replying.quote ? { quote: replying.quote } : {}) }
      : undefined;
    move.mutate(
      { do: "message", text: body, ...(replyTo ? { replyTo } : {}) },
      {
        onSuccess: () => {
          setText("");
          setReplying(null);
          // His own message: he wants to see it, and the answers.
          requestAnimationFrame(() => toBottom());
        },
      },
    );
  };
  const lineup = councilProfiles(room.seats);
  const sittingOut = lineup.filter(
    (s) => room.seats[s.id]?.problem || healthOf(room.health, s.id)?.ready === false,
  );
  const draft = room.phase === "draft" && !room.running;

  const pickingSeat = lineup.find((s) => s.id === picking);
  const blocks = blocksOf(room.messages);
  const rounds = blocks.filter((b) => b.type === "round");
  const lastRound = rounds.at(-1);
  // The newest round is open; a round just starting (nobody done yet) is shown on its own.
  const startingRound =
    room.phase === "rounds" &&
    room.round > 0 &&
    !rounds.some((b) => isCurrentRound(b, room)) &&
    room.thinking.length > 0;
  const newestRound = startingRound ? undefined : lastRound?.key;
  const inRound = room.phase === "rounds";
  const roundThinking = inRound
    ? room.thinking.filter(
        (t) => t.what !== "answering you" && t.what !== "telling the others about you",
      )
    : [];
  const otherThinking = room.thinking.filter((t) => !roundThinking.includes(t));
  const questions = openQuestions(room.messages);
  const answered = answeredQuestions(room.messages);
  const actions: RoomActions = {
    reply,
    answered: (mid, quote) => isAnswered(answered, mid, quote),
    jump,
    messages: room.messages,
    reading: player?.reading,
  };
  async function playRound(b: Extract<Block, { type: "round" }>) {
    const mine = ++playRun.current;
    for (const [i, m] of b.messages.entries()) {
      if (playRun.current !== mine) return;
      const who = lineup.find((p) => p.id === m.author)?.name ?? "An agent";
      setPlayer({
        key: b.key,
        title: roundTitle(b),
        who,
        at: i + 1,
        of: b.messages.length,
        reading: m.id,
      });
      document.getElementById(messageAnchor(m.id))?.scrollIntoView({ block: "nearest" });
      await speaker.say(`${who} says. ${m.body}`, undefined, `council:${m.id}`);
    }
    if (playRun.current === mine) setPlayer(null);
  }
  return (
    <SeatsProvider seats={room.seats}>
      <RoomActionsProvider value={actions}>
        <div data-testid="council-room" data-phase={room.phase} data-running={room.running}>
          <BackToList />
          <header className="mb-5">
            <h1 className="font-display text-[1.9rem] leading-tight break-words text-ink sm:text-[2.4rem]">
              {room.title}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <span
                className="rounded-full border border-gold/40 px-3 py-1 text-[0.8rem] text-gold"
                data-testid="council-phase"
              >
                {COUNCIL_PHASE_NAMES[room.phase]}
              </span>
              {room.round > 0 && room.phase !== "doing" && room.phase !== "done" && (
                <span className="text-[0.82rem] text-muted" data-testid="council-round">
                  Round {room.round} of {room.maxRounds}
                </span>
              )}
            </div>
            <ul
              className="mt-4 flex flex-wrap gap-x-4 gap-y-2"
              aria-label="The seats"
              data-testid="council-seats"
            >
              {lineup.map((s) => {
                const thinking = room.thinking.some((t) => t.seat === s.id);
                const off = sittingOut.includes(s);
                return (
                  <li
                    key={s.id}
                    className="flex items-center gap-2 text-[0.82rem]"
                    data-testid="council-seat"
                    data-seat={s.id}
                  >
                    <SeatAvatar who={s.id} size="sm" thinking={thinking} off={off} />
                    <span className={off ? "text-faint line-through" : "text-ink"}>{s.name}</span>
                    <AgentBadge program={s.agent} />
                    {s.knowsMe && <KnowsYouMark />}
                  </li>
                );
              })}
            </ul>
            {sittingOut.map((s) => (
              <div
                key={s.id}
                className="mt-3 rounded-lg border border-warn/40 bg-panel p-3 text-[0.85rem] leading-relaxed text-ink"
                data-testid="council-sitting-out"
              >
                <p>
                  <span className="font-medium">{s.name}</span> is sitting out:{" "}
                  {room.seats[s.id]?.problem ?? healthOf(room.health, s.id)?.reason}
                </p>
                {room.seats[s.id]?.problem && !room.running && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button onClick={() => setPicking(s.id)}>Pick another chat</Button>
                    <Button onClick={() => move.mutate({ do: "seat", seat: s.id, mode: "new" })}>
                      Start it new
                    </Button>
                  </div>
                )}
              </div>
            ))}
            <details className="mt-4 rounded-lg border border-line bg-panel">
              <summary className="flex min-h-11 cursor-pointer items-center px-3.5 text-[0.88rem] text-muted">
                Task and background
              </summary>
              <div className="space-y-3 px-3.5 pb-3.5 text-[0.9rem] leading-relaxed text-ink">
                <p className="break-words whitespace-pre-wrap" data-testid="council-task-text">
                  {room.task}
                </p>
                {room.background && (
                  <p className="break-words whitespace-pre-wrap text-muted">{room.background}</p>
                )}
                {room.folder && (
                  <p className="text-[0.8rem] break-all text-faint">
                    The work happens in {room.folder}
                  </p>
                )}
                <Button
                  tone="quiet"
                  className="px-0"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Remove this Council from Hearth? Its project folder and files stay.",
                      )
                    )
                      remove.mutate(room.id, { onSuccess: () => void navigate(councilHref()) });
                  }}
                >
                  <Trash2 aria-hidden strokeWidth={1.5} className="h-4 w-4" />
                  Remove this Council
                </Button>
              </div>
            </details>
            {/* The owner's files, for every seat: dropped in here, or picked. */}
            <DocumentsSection
              room={{ kind: "council", id: room.id }}
              hasChatSeats={lineup.some((s) => s.kind === "chat")}
              className="mt-3"
            />
          </header>

          <div className="space-y-5" data-testid="council-transcript">
            {room.messages.length === 0 && !room.running && !draft && (
              <p className="py-6 text-center text-[0.9rem] text-muted">
                Nothing has been said yet. Press Continue and the agents each write their own plan.
              </p>
            )}
            {draft && (
              <Card testId="council-draft" className="border-gold/40">
                <h2 className="font-display text-[1.25rem] text-ink">The team</h2>
                <p className="mt-0.5 text-[0.85rem] leading-relaxed text-muted">
                  Nothing has been said yet. Press Start and the agents each write their own plan.
                  Give each a name and a picture, and let any of them join from a chat you already
                  had.
                </p>
                <ul className="mt-3 space-y-2">
                  {lineup.map((seat, i) => (
                    <DraftSeat
                      key={seat.id}
                      seat={seat}
                      index={i}
                      off={sittingOut.includes(seat)}
                      source={room.seats[seat.id]?.source?.title}
                      others={lineup.filter((x) => x.id !== seat.id)}
                      busy={move.isPending}
                      onChange={(change) => move.mutate({ do: "seat", seat: seat.id, ...change })}
                      onResume={() => setPicking(seat.id)}
                    />
                  ))}
                </ul>
                <div className="mt-4">
                  <Button
                    tone="primary"
                    disabled={move.isPending}
                    onClick={() => move.mutate({ do: "start" })}
                    data-testid="council-begin"
                  >
                    <Play aria-hidden strokeWidth={1.75} className="h-4 w-4" />
                    <SwapText>
                      {move.isPending && move.variables?.do === "start"
                        ? "Starting"
                        : "Start the discussion"}
                    </SwapText>
                  </Button>
                </div>
                {move.isError &&
                  (move.variables?.do === "seat" || move.variables?.do === "start") && (
                    <p role="alert" className="mt-3 text-[0.88rem] text-bad">
                      {move.error.message}
                    </p>
                  )}
              </Card>
            )}
            {blocks.map((b) => {
              if (b.type === "message") {
                const divider = dividerFor(b.message, undefined);
                return (
                  <div key={b.key} className="space-y-5">
                    {divider && (
                      <h2
                        className="flex items-center gap-3 pt-2 text-[0.75rem] tracking-[0.12em] text-faint uppercase"
                        data-testid="council-divider"
                      >
                        <span className="h-px flex-1 bg-line" />
                        {divider}
                        <span className="h-px flex-1 bg-line" />
                      </h2>
                    )}
                    <Message m={b.message} />
                  </div>
                );
              }
              const current = isCurrentRound(b, room);
              return (
                <RoundBlock
                  key={b.key}
                  block={b}
                  open={b.key === newestRound}
                  thinking={
                    current
                      ? roundThinking.filter((t) => !b.messages.some((m) => m.author === t.seat))
                      : []
                  }
                  canPlay={voiceReady}
                  playing={player?.key === b.key}
                  onPlay={() => void playRound(b)}
                  onStop={stopPlayer}
                />
              );
            })}
            {/* A round just starting, before anyone has finished: its columns, each at work. */}
            {startingRound && (
              <RoundBlock
                key={`starting-${room.round}`}
                block={{
                  type: "round",
                  key: `starting-${room.round}`,
                  round: room.round,
                  kind: room.round === 1 ? "proposal" : "critique",
                  messages: [],
                }}
                open
                thinking={roundThinking}
                canPlay={false}
                playing={false}
                onPlay={() => undefined}
                onStop={() => undefined}
              />
            )}
            {room.steps.length > 0 && <PlanCard room={room} />}
            {otherThinking.map((t) => (
              <Thinking key={t.seat} who={t.seat} what={t.what} />
            ))}
            {/* An agent here needs administrator rights: the owner answers Yes or No. */}
            <AdminRightsAsks
              surface="council"
              roomId={room.id}
              carryOn={CARRY_ON_COUNCIL}
              onContinue={(t) => move.mutate({ do: "message", text: t })}
            />
            {room.stopped && (
              <p
                className="rounded-lg border border-amber/40 bg-panel p-3 text-[0.88rem] leading-relaxed text-ink"
                role="status"
                data-testid="council-stopped"
              >
                {room.stopped}
              </p>
            )}
            <div ref={end} />
          </div>

          <Composer
            room={room}
            lineup={lineup}
            text={text}
            setText={setText}
            replying={replying}
            setReplying={setReplying}
            questions={questions}
            onAnswer={(oq) => reply(oq.message, oq.quote)}
            sending={move.isPending}
            error={move.isError && move.variables?.do === "message" ? move.error.message : null}
            onSend={send}
            onRun={() => move.mutate({ do: room.running ? "stop" : "start" })}
            running={room.running}
            canRun={canRun}
            unread={unread}
            onJump={() => toBottom(true)}
            player={player}
            onStopPlayer={stopPlayer}
            inputRef={input}
          />

          {picking && (
            <PastChatPicker
              who={pickingSeat?.name ?? councilSeat(picking).name}
              program={councilSeat(picking).cli === "codex" ? "Codex" : "Claude Code"}
              load={loaders[councilSeat(picking).cli]}
              onClose={() => setPicking(null)}
              onPick={(chat) => {
                move.mutate({ do: "seat", seat: picking, mode: "resume", session: chat.id });
                setPicking(null);
              }}
            />
          )}
        </div>
      </RoomActionsProvider>
    </SeatsProvider>
  );
}

/**
 * One seat before the Council starts: its picture and name can still be changed, it can join from
 * a past chat, and a seat that does can be marked as the one that knows the owner.
 */
function DraftSeat({
  seat,
  index,
  off,
  source,
  others,
  busy,
  onChange,
  onResume,
}: {
  seat: CouncilSeatProfile;
  index: number;
  off: boolean;
  /** The title of the past chat it joins from, when it does. */
  source: string | undefined;
  others: readonly CouncilSeatProfile[];
  busy: boolean;
  onChange: (change: {
    mode?: "new";
    name?: string;
    image?: EmberPictureId;
    knowsMe?: boolean;
  }) => void;
  onResume: () => void;
}) {
  // The name is typed here and kept when the owner leaves the field.
  const [name, setName] = useState(seat.name);
  const [held, setHeld] = useState(seat.name);
  if (held !== seat.name) {
    setHeld(seat.name);
    setName(seat.name);
  }
  const taken: Partial<Record<EmberPictureId, string>> = {};
  for (const o of others) taken[o.image] = o.name;
  return (
    <li
      className={cx(
        "council-reveal rounded-lg border border-line bg-raised/50 p-2.5",
        off && "opacity-70",
      )}
      style={{ ["--i" as string]: index }}
      data-testid={`draft-seat-${seat.id}`}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <PicturePicker
          value={seat.image}
          onChange={(image) => onChange({ image })}
          taken={taken}
          program={seat.agent}
          who={seat.name}
          testId={`draft-picture-${seat.id}`}
        />
        <AgentNameField
          value={name}
          onChange={setName}
          onCommit={() => {
            const next = cleanAgentName(name);
            if (next && next !== seat.name) onChange({ name: next });
            else setName(seat.name);
          }}
          label={`Name of the ${councilSeat(seat.id).name} seat`}
          testId={`draft-name-${seat.id}`}
        />
        <AgentBadge program={seat.agent} />
      </div>
      <p className="mt-1.5 text-[0.8rem] leading-snug break-words text-muted">
        {source
          ? `Resumes “${source}”. Joins as a copy; your original chat stays as it is.`
          : councilSeat(seat.id).about}
      </p>
      {source ? (
        <>
          <KnowsMeSwitch
            checked={seat.knowsMe}
            disabled={busy}
            onChange={(knowsMe) => onChange({ knowsMe })}
            who={seat.name}
            testId={`draft-knows-${seat.id}`}
          />
          <Button disabled={busy} onClick={() => onChange({ mode: "new" })}>
            Start it new instead
          </Button>
        </>
      ) : (
        <div className="mt-2">
          <Button disabled={busy} onClick={onResume} data-testid={`draft-resume-${seat.id}`}>
            Resume a past chat
          </Button>
        </div>
      )}
    </li>
  );
}

function BackToList() {
  return (
    <Link
      to={councilHref()}
      className="mb-4 inline-flex min-h-11 items-center gap-1 text-[0.85rem] text-muted hover:text-gold"
    >
      <ChevronLeft aria-hidden strokeWidth={1.5} className="h-4 w-4" />
      Council
    </Link>
  );
}

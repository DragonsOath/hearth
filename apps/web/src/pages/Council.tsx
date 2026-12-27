import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  Check,
  ChevronLeft,
  ClipboardList,
  ExternalLink,
  FolderOpen,
  MessageCircleQuestion,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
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
import { Button, EmptyState, ErrorState, PageHeader, Sheet, cx } from "../components/ui";
import { CopyButton } from "../components/council/Message";
import { DocumentsSection } from "../components/documents/DocumentsSection";
import { PastChatPicker } from "../components/council/PastChatPicker";
import { TeamSeats } from "../components/council/TeamPicker";
import { draftProblem, newTeamDraft, seatChoices } from "../components/council/team";
import { councilHref } from "../components/council/links";
import { planLine, stepsUsed } from "../components/council/plan";
import { Composer, type Replying, type RoundPlayer } from "../components/council/Composer";
import { Pager, PageView, Transcript } from "../components/council/Rounds";
import { pageLabel, pagesOf, transcriptText, type Page } from "../components/council/pages";
import {
  answeredQuestions,
  isAnswered,
  openQuestions,
  questionsIn,
} from "../components/council/questions";
import { RoomActionsProvider, messageAnchor, type RoomActions } from "../components/council/room";
import { speaker, useVoice } from "../data/voice";
import { useMedia, usePhone } from "../lib/media";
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
  PopNumber,
  SeatAvatar,
  SeatsProvider,
  SuccessCheck,
  SwapText,
  calm,
  seatTint,
  tintInk,
  useSeatProfiles,
  useShake,
  useSpeakerColor,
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
 * The Council (docs/design/COUNCIL.md): you and a team of AI agents on one task. Its room reads one
 * round at a time (12-25, the owner: "easy reading, I would rather click than scroll"): a card for
 * each agent in its own color, Previous, Next and Latest to move between rounds, the plan and the
 * questions for him behind a button each, and the message box always within reach at the bottom.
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
        subtitle="You and a team of two to six AI agents on one task. Each proposes a plan, they argue it out with one of them playing devil's advocate, agree on one plan, and then do the work together once you approve it."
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

/**
 * The plan, in the sheet the Plan button opens (12-25: never spread out in the reading area).
 * `onDecided` is called once he has approved it or sent it back: the work or the debate starts
 * then, so the room puts the plan away again and shows what happens next.
 */
function PlanCard({ room, onDecided }: { room: CouncilRoom; onDecided: () => void }) {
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
      { onSuccess: onDecided },
    );
  };

  if (editing)
    return (
      <section data-testid="council-plan-edit">
        <h3 className="font-display text-[1.15rem] text-ink">Edit the plan</h3>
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
      </section>
    );

  return (
    <section data-testid="council-plan" data-review={review ? "true" : undefined}>
      {(room.phase === "done" || room.phase === "doing") && (
        <p
          className="flex items-center gap-2 text-[0.88rem] text-ink"
          data-testid="council-plan-state"
        >
          <SuccessCheck label={room.phase === "done" ? "Finished" : "Approved"} />
          {room.phase === "done" ? "Every step is finished." : "Approved. The work is under way."}
        </p>
      )}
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
                  onClick={() => move.mutate({ do: "send-back", note }, { onSuccess: onDecided })}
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
    </section>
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

/** How the conversation is read: one round at a time (the default), or all of it to scroll. */
type View = "rounds" | "all";
const VIEW_KEY = "hearth.council.view";
/** The way of reading this device used last: someone who prefers to scroll keeps scrolling. */
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "all" ? "all" : "rounds";
  } catch {
    return "rounds";
  }
}

const tool =
  "council-tool inline-flex min-h-11 max-w-full min-w-0 items-center gap-2 rounded-lg border border-line-strong px-3 text-[0.85rem] text-ink transition-colors duration-150 hover:border-gold hover:text-gold focus-visible:outline-2 focus-visible:outline-gold";

export function CouncilRoomPage() {
  const { id = "" } = useParams();
  const q = useCouncil(id);
  const move = useCouncilMove(id);
  const remove = useRemoveCouncil();
  const navigate = useNavigate();
  const phone = usePhone();
  // Room for four cards side by side; narrower (a tablet held upright), three at most.
  const wide = useMedia("(min-width: 61.25rem)", true);
  const [text, setText] = useState("");
  const [picking, setPicking] = useState<CouncilSeatId | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const room = q.data;
  const said = room?.messages.length ?? 0;
  const [view, setView] = useState<View>(savedView);
  // The page he is on, by its key: a new page arriving never moves him off the one he is reading.
  const [at, setAt] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"plan" | "questions" | "details" | null>(null);
  const [pick, setPick] = useState<{ seat: CouncilSeatId; n: number } | null>(null);
  // After something he did himself that brings a new page (he sent a message, started the
  // discussion, decided on the plan): go to that page once it shows. Held as the newest page's
  // key when he did it; going anywhere himself lets go of it.
  const [follow, setFollow] = useState<{ key: string | undefined } | null>(null);
  // The room as it was when he last stood on the newest page: anything since is "new".
  const [mark, setMark] = useState<{ said: number; key: string | undefined } | null>(null);
  // The whole conversation: whether he is reading the newest messages (12-24: messages arrived
  // while he was still reading further up, and the page moved under him). Kept from his scrolling.
  const pinned = useRef(true);
  /** When Latest last started gliding down (the page scrolls smoothly to the newest message). */
  const gliding = useRef(0);
  const heard = useRef(0);
  const [away, setAway] = useState(false);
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
  const pages = useMemo(() => (room ? pagesOf(room.messages, room) : []), [room]);
  const found = pages.findIndex((p) => p.key === at);
  const last = pages.length - 1;
  const cur = found >= 0 ? found : last;
  const lastKey = pages[last]?.key;
  const loaded = Boolean(room);
  const all = view === "all";

  useEffect(() => {
    document.title = room ? `${room.title} · Council · Hearth` : "Council · Hearth";
  }, [room]);

  // One round at a time. He stays on the page he is reading: a new page never moves him, it
  // lights up Latest. (State set while rendering, each behind a check that then stops holding.)
  if (loaded && follow && follow.key !== lastKey) {
    setFollow(null);
    setAt(lastKey ?? null);
  } else if (loaded && found < 0 && lastKey && at !== lastKey) setAt(lastKey);
  if (loaded && cur === last && (!mark || mark.said !== said || mark.key !== lastKey))
    setMark({ said, key: lastKey });
  const fresh = cur !== last && mark !== null && (mark.key !== lastKey || said > mark.said);

  // The whole conversation opens at its newest message, and stays there while more arrive,
  // unless he has scrolled up to read: then nothing moves, and Latest is the way down.
  useEffect(() => {
    if (!all) return;
    const scrolled = () => {
      const near = fromBottom(end.current) < PINNED_PX;
      // On the way down after Latest, he is going to the newest message, wherever the glide is
      // just now: an answer that lands meanwhile must not leave him short of it.
      if (!near && performance.now() - gliding.current < 1500) return;
      pinned.current = near;
      setAway(!pinned.current);
      if (pinned.current) setUnread(0);
    };
    window.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", scrolled, { capture: true });
  }, [all]);
  useLayoutEffect(() => {
    if (!all || !loaded) return;
    pinned.current = true;
    toBottom();
    // Pictures, the message box and late text change the page's height after the first paint, and
    // so does anything the app puts above the room (a notice arriving on a phone): while he is at
    // the newest message, it stays in view. Watched: the room, and what the scroller holds.
    const within = end.current?.closest(".council-room");
    if (!within || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => {
      if (pinned.current) toBottom();
    });
    watch.observe(within);
    const scroller = scrollBoxOf(end.current);
    const held =
      scroller === document.scrollingElement || scroller === document.documentElement
        ? document.body
        : scroller.firstElementChild;
    if (held) watch.observe(held);
    return () => watch.disconnect();
  }, [all, loaded, id]);
  useEffect(() => {
    // Counted before it is remembered: the count is added later, when this has already moved on.
    const more = said - heard.current;
    if (all && more > 0 && heard.current > 0 && !pinned.current) setUnread((u) => u + more);
    heard.current = said;
  }, [said, all]);

  /** To the newest message, past the message box (which sits over the end of the page). */
  function toBottom(smooth = false) {
    const box = scrollBoxOf(end.current);
    const top = box.scrollHeight;
    const behavior = smooth && !calm() ? "smooth" : "auto";
    if (behavior === "smooth") gliding.current = performance.now();
    if (box === document.scrollingElement || box === document.documentElement)
      window.scrollTo({ top, behavior });
    else box.scrollTo({ top, behavior });
    pinned.current = true;
    setAway(false);
    setUnread(0);
  }

  function stopPlayer() {
    playRun.current++;
    speaker.stop();
    setPlayer(null);
  }
  /** Reply to a message, or to one question in it: the quote goes above the box. */
  function reply(m: CouncilMessage, quote?: string) {
    setSheet(null);
    setReplying({ message: m, ...(quote ? { quote } : {}) });
    requestAnimationFrame(() => input.current?.focus());
  }
  /** Marks a message for a moment, so the eye finds it. */
  function flash(mid: number, how: ScrollLogicalPosition = "center") {
    const el = document.getElementById(messageAnchor(mid));
    if (!el) return;
    el.scrollIntoView({ block: how, behavior: calm() ? "auto" : "smooth" });
    el.classList.remove("council-flash");
    void el.offsetWidth;
    el.classList.add("council-flash");
  }
  /** To the message a reply quotes: its page and its agent's card, or its place in the scroll. */
  function jump(mid: number) {
    const page = pages.find((p) => [...p.lead, ...p.answers, ...p.notes].some((m) => m.id === mid));
    const m = room?.messages.find((x) => x.id === mid);
    if (!all && page && m) {
      setAt(page.key);
      if (m.author !== "owner" && m.author !== "system") setPick({ seat: m.author, n: mid });
      window.setTimeout(() => flash(mid, "nearest"), 120);
    } else flash(mid);
  }
  function setReading(next: View) {
    // Found now, while the conversation is still on the page to find it from.
    const box = all ? scrollBoxOf(end.current) : null;
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* private mode: it is still how the room reads until he leaves */
    }
    if (next === "rounds") {
      setAway(false);
      setUnread(0);
      // The round's cards start at the top of the room, not where the scroll happened to be.
      requestAnimationFrame(() => box?.scrollTo({ top: 0 }));
    }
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
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="shimmer h-40 rounded-xl" />
          ))}
        </div>
      </div>
    );

  // Before it starts, Start sits with the team (below), where the seats can still be changed.
  const canRun = ["rounds", "synthesis", "doing"].includes(room.phase);
  /** What he just did will bring something new: show it when it comes. */
  const followNext = () => setFollow({ key: lastKey });
  const send = () => {
    const body = text.trim();
    if (!body || move.isPending) return;
    const replyTo = replying
      ? { id: replying.message.id, ...(replying.quote ? { quote: replying.quote } : {}) }
      : undefined;
    followNext();
    move.mutate(
      { do: "message", text: body, ...(replyTo ? { replyTo } : {}) },
      {
        onSuccess: () => {
          setText("");
          setReplying(null);
          // His own message: he wants to see it, and the answers.
          if (all) requestAnimationFrame(() => toBottom());
        },
        onError: () => setFollow(null),
      },
    );
  };
  const lineup = councilProfiles(room.seats);
  const sittingOut = lineup.filter(
    (s) => room.seats[s.id]?.problem || healthOf(room.health, s.id)?.ready === false,
  );
  const draft = room.phase === "draft" && !room.running;

  const pickingSeat = lineup.find((s) => s.id === picking);
  const page = pages[cur];
  const questions = openQuestions(room.messages);
  const answered = answeredQuestions(room.messages);
  const asked = room.messages.some(
    (m) => m.author !== "owner" && m.author !== "system" && questionsIn(m.body).length > 0,
  );
  const plan = planLine(room);
  const actions: RoomActions = {
    reply,
    answered: (mid, quote) => isAnswered(answered, mid, quote),
    jump,
    messages: room.messages,
    reading: player?.reading,
  };
  const go = (index: number) => {
    const next = pages[Math.min(Math.max(index, 0), last)];
    if (!next) return;
    setAt(next.key);
    // Going somewhere himself lets go of whatever the room had been showing him.
    setPick(null);
    setFollow(null);
  };
  /** Reads a page aloud, one answer after another, each agent's name first. */
  async function playPage(p: Page) {
    const mine = ++playRun.current;
    for (const [i, m] of p.answers.entries()) {
      if (playRun.current !== mine) return;
      const who = lineup.find((s) => s.id === m.author)?.name ?? "An agent";
      setPlayer({
        key: p.key,
        title: pageLabel(p, room!),
        who,
        at: i + 1,
        of: p.answers.length,
        reading: m.id,
      });
      // On a phone the card being read is the card shown.
      if (m.author !== "owner" && m.author !== "system") setPick({ seat: m.author, n: m.id });
      document.getElementById(messageAnchor(m.id))?.scrollIntoView({ block: "nearest" });
      await speaker.say(`${who} says. ${m.body}`, undefined, `council:${m.id}`);
    }
    if (playRun.current === mine) setPlayer(null);
  }
  return (
    <SeatsProvider seats={room.seats}>
      <RoomActionsProvider value={actions}>
        <div
          className="council-room"
          data-testid="council-room"
          data-phase={room.phase}
          data-running={room.running}
          data-view={view}
        >
          <header className="mb-3">
            {/* The way back and the title share a line: every line saved is a line of answers. */}
            <div className="flex items-start gap-1">
              <BackToList inline />
              <h1 className="min-w-0 flex-1 pt-1.5 font-display text-[1.35rem] leading-tight break-words text-ink sm:text-[1.6rem]">
                {room.title}
              </h1>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2">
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
              {/* Who is here: each seat's picture in its own color, with its name beside it
                  where there is room (a phone shows the pictures; the names are on the cards). */}
              <ul
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5"
                aria-label="The seats"
                data-testid="council-seats"
              >
                {lineup.map((s, i) => {
                  const thinking = room.thinking.some((t) => t.seat === s.id);
                  const off = sittingOut.includes(s);
                  return (
                    <li
                      key={s.id}
                      className="flex items-center gap-1.5 text-[0.82rem]"
                      data-testid="council-seat"
                      data-seat={s.id}
                      title={`${s.name}, runs on ${s.runsOn}${off ? ", sitting out" : ""}`}
                    >
                      <SeatAvatar who={s.id} size="sm" thinking={thinking} off={off} />
                      <span
                        className={cx("max-md:sr-only", off && "line-through opacity-60")}
                        style={{ color: tintInk(seatTint(i)) }}
                      >
                        {s.name}
                      </span>
                      <span className="sr-only">, runs on {s.runsOn}</span>
                      {s.knowsMe && <KnowsYouMark className="max-md:hidden" />}
                    </li>
                  );
                })}
              </ul>
            </div>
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
          </header>

          {/* The plan, the questions waiting for him and the task with its files: one line and a
              button each (12-25: "out of sight" until asked for). A small count is the only
              thing that asks for attention. Then how to read: a round at a time, or all of it. */}
          <div className="council-toolbar" data-testid="council-toolbar">
            {plan && (
              <button
                type="button"
                className={tool}
                onClick={() => setSheet("plan")}
                aria-label={`${plan.text}. Open the plan.`}
                data-testid="council-plan-open"
                data-needs={plan.needs}
              >
                <ClipboardList aria-hidden strokeWidth={1.75} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate" data-testid="council-plan-line">
                  {plan.text}
                </span>
                {plan.needs > 0 && (
                  <span className="council-count" data-testid="council-plan-count">
                    <PopNumber value={plan.needs} />
                  </span>
                )}
              </button>
            )}
            {asked && (
              <button
                type="button"
                className={tool}
                onClick={() => setSheet("questions")}
                aria-label={
                  questions.length
                    ? `Questions for you: ${questions.length} waiting. Open them.`
                    : "Questions for you: all answered. Open them."
                }
                data-testid="council-questions-open"
              >
                <MessageCircleQuestion
                  aria-hidden
                  strokeWidth={1.75}
                  className="h-4 w-4 shrink-0"
                />
                Questions
                {questions.length > 0 && (
                  <span className="council-count" data-testid="council-questions-count">
                    <PopNumber value={questions.length} />
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              className={tool}
              onClick={() => setSheet("details")}
              data-testid="council-details-open"
            >
              <FolderOpen aria-hidden strokeWidth={1.75} className="h-4 w-4 shrink-0" />
              {/* Short words on a phone, so the three sit on one line. */}
              <span className="max-md:hidden">Task and files</span>
              <span className="md:hidden" aria-hidden>
                Files
              </span>
              <span className="sr-only md:hidden">Task and files</span>
            </button>
            <div
              role="radiogroup"
              aria-label="How to read the conversation"
              className="council-views"
              data-testid="council-views"
            >
              {(
                [
                  ["rounds", "One round at a time", "Rounds"],
                  ["all", "Whole conversation", "All"],
                ] as const
              ).map(([v, label, short]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={view === v}
                  onClick={() => setReading(v)}
                  className={cx(
                    "min-h-10 rounded-md px-3 text-[0.82rem] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-gold",
                    view === v ? "bg-gold/15 text-gold" : "text-muted hover:text-ink",
                  )}
                  aria-label={label}
                  data-testid={`council-view-${v}`}
                >
                  <span className="max-md:hidden">{label}</span>
                  <span className="md:hidden">{short}</span>
                </button>
              ))}
            </div>
            {all && pages.length > 0 && (
              <CopyButton
                text={transcriptText(
                  pages,
                  (who) =>
                    who === "owner"
                      ? "You"
                      : who === "system"
                        ? "Hearth"
                        : (lineup.find((s) => s.id === who)?.name ?? councilSeat(who).name),
                  room,
                )}
                label="Copy the whole conversation"
                words="Copy all"
                testId="council-copy-all"
              />
            )}
          </div>

          <div className="council-reading-area" data-testid="council-reading">
            {draft && (
              <Card testId="council-draft" className="mb-4 border-gold/40">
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
                    onClick={() => {
                      followNext();
                      move.mutate({ do: "start" });
                    }}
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
            {pages.length === 0 && !room.running && !draft && (
              <p className="py-6 text-center text-[0.9rem] text-muted">
                Nothing has been said yet. Press Continue and the agents each write their own plan.
              </p>
            )}
            {all ? (
              <>
                {pages.length > 0 && (
                  <p className="mx-auto mb-1 max-w-[62rem] text-[0.8rem] text-faint">
                    Everything said, oldest first. The newest is at the bottom.
                  </p>
                )}
                <Transcript pages={pages} room={room} />
                <div ref={end} />
              </>
            ) : (
              page && (
                <>
                  <Pager pages={pages} at={cur} onGo={go} room={room} fresh={fresh} />
                  <div className="mt-3">
                    <PageView
                      key={page.key}
                      page={page}
                      room={room}
                      lineup={lineup.map((s) => s.id)}
                      latest={cur === last}
                      single={phone}
                      wide={wide}
                      off={sittingOut.map((s) => s.id)}
                      pick={pick}
                      canPlay={voiceReady}
                      playing={player?.key === page.key}
                      onPlay={() => void playPage(page)}
                      onStop={stopPlayer}
                      onPrevPage={() => go(cur - 1)}
                      onNextPage={() => go(cur + 1)}
                    />
                  </div>
                </>
              )
            )}
            {/* An agent here needs administrator rights: the owner answers Yes or No. */}
            <AdminRightsAsks
              surface="council"
              roomId={room.id}
              carryOn={CARRY_ON_COUNCIL}
              onContinue={(t) => move.mutate({ do: "message", text: t })}
            />
            {room.stopped && (
              <p
                className="mt-4 rounded-lg border border-amber/40 bg-panel p-3 text-[0.88rem] leading-relaxed text-ink"
                role="status"
                data-testid="council-stopped"
              >
                {room.stopped}
              </p>
            )}
          </div>

          <Composer
            room={room}
            lineup={lineup}
            text={text}
            setText={setText}
            replying={replying}
            setReplying={setReplying}
            sending={move.isPending}
            error={move.isError && move.variables?.do === "message" ? move.error.message : null}
            onSend={send}
            onRun={() => move.mutate({ do: room.running ? "stop" : "start" })}
            running={room.running}
            canRun={canRun}
            latest={all && away ? { unread, onJump: () => toBottom(true) } : null}
            player={player}
            onStopPlayer={stopPlayer}
            inputRef={input}
          />

          {sheet === "plan" && (
            <Sheet
              label="The plan"
              eyebrow={room.title}
              title="The plan"
              onClose={() => setSheet(null)}
              wide
            >
              <div className="council-solid council-sheet" data-testid="council-plan-sheet">
                <PlanCard
                  room={room}
                  onDecided={() => {
                    followNext();
                    setSheet(null);
                  }}
                />
              </div>
            </Sheet>
          )}
          {sheet === "questions" && (
            <Sheet
              label="Questions for you"
              eyebrow={room.title}
              title="Questions for you"
              onClose={() => setSheet(null)}
              wide
            >
              <div className="council-solid council-sheet" data-testid="council-questions-sheet">
                <QuestionsList
                  messages={room.messages}
                  answered={(mid, quote) => isAnswered(answered, mid, quote)}
                  onAnswer={reply}
                />
              </div>
            </Sheet>
          )}
          {sheet === "details" && (
            <Sheet
              label="Task and files"
              eyebrow={room.title}
              title="Task and files"
              onClose={() => setSheet(null)}
              wide
            >
              <div
                className="council-solid council-sheet space-y-3 text-[0.9rem] leading-relaxed text-ink"
                data-testid="council-details-sheet"
              >
                <h3 className="text-[0.85rem] text-muted">The task</h3>
                <p className="break-words whitespace-pre-wrap" data-testid="council-task-text">
                  {room.task}
                </p>
                {room.background && (
                  <>
                    <h3 className="pt-1 text-[0.85rem] text-muted">Background</h3>
                    <p className="break-words whitespace-pre-wrap text-muted">{room.background}</p>
                  </>
                )}
                {room.folder && (
                  <p className="text-[0.8rem] break-all text-faint">
                    The work happens in {room.folder}
                  </p>
                )}
                {/* The owner's files, for every seat: dropped in here, or picked. */}
                <DocumentsSection
                  room={{ kind: "council", id: room.id }}
                  hasChatSeats={lineup.some((s) => s.kind === "chat")}
                />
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
            </Sheet>
          )}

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
 * Every question the agents asked him, each answerable by itself: the ones still waiting first,
 * then the ones he has answered. Answer closes the sheet and puts the question above the message
 * box, so his next message is the answer to it.
 */
function QuestionsList({
  messages,
  answered,
  onAnswer,
}: {
  messages: readonly CouncilMessage[];
  answered: (id: number, quote: string) => boolean;
  onAnswer: (m: CouncilMessage, quote: string) => void;
}) {
  const name = useSpeakerName();
  const color = useSpeakerColor();
  const every = messages
    .filter((m) => m.author !== "owner" && m.author !== "system")
    .flatMap((m) =>
      questionsIn(m.body).map((quote) => ({ m, quote, done: answered(m.id, quote) })),
    );
  const waiting = every.filter((x) => !x.done);
  const done = every.filter((x) => x.done);
  const row = (x: (typeof every)[number]) => (
    <li
      key={`${x.m.id}|${x.quote}`}
      className="flex items-start gap-2.5 rounded-lg border border-line bg-raised/40 p-2.5"
      data-testid="council-question"
      data-answered={x.done ? "true" : "false"}
    >
      <SeatAvatar who={x.m.author} size="sm" />
      <p className="min-w-0 flex-1 text-[0.9rem] leading-snug break-words text-ink">
        <span
          className="block text-[0.8rem] font-semibold"
          style={{ color: tintInk(color(x.m.author)) }}
        >
          {name(x.m.author)} asks
        </span>
        {x.quote}
      </p>
      {x.done ? (
        <span className="inline-flex min-h-9 shrink-0 items-center gap-1 text-[0.8rem] text-muted">
          <Check aria-hidden strokeWidth={2} className="h-3.5 w-3.5 text-ok" />
          Answered
        </span>
      ) : (
        <button
          type="button"
          onClick={() => onAnswer(x.m, x.quote)}
          aria-label={`Answer ${name(x.m.author)}'s question: ${x.quote}`}
          className="inline-flex min-h-10 shrink-0 items-center rounded-md border border-gold/50 px-3 text-[0.82rem] text-gold transition-colors duration-150 hover:bg-gold/10 focus-visible:outline-2 focus-visible:outline-gold"
          data-testid="council-answer"
        >
          Answer
        </button>
      )}
    </li>
  );
  return (
    <div>
      <p className="text-[0.85rem] leading-relaxed text-muted">
        {waiting.length === 0
          ? "Nothing is waiting for you."
          : waiting.length === 1
            ? "1 question is waiting for you. Answer puts it above the message box."
            : `${waiting.length} questions are waiting for you. Answer puts one above the message box.`}
      </p>
      {waiting.length > 0 && (
        <ul
          className="mt-3 space-y-2"
          aria-label="Waiting for you"
          data-testid="council-questions-waiting"
        >
          {waiting.map(row)}
        </ul>
      )}
      {done.length > 0 && (
        <>
          <h3 className="mt-5 text-[0.8rem] text-muted">Answered</h3>
          <ul className="mt-2 space-y-2 opacity-80" aria-label="Answered">
            {done.map(row)}
          </ul>
        </>
      )}
    </div>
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
          tint={seatTint(index)}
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
        <AgentBadge program={seat.agent} tint={seatTint(index)} />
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

/** Back to the list of Councils. In a room it sits beside the title (`inline`). */
function BackToList({ inline = false }: { inline?: boolean }) {
  return (
    <Link
      to={councilHref()}
      aria-label={inline ? "Back to the Councils" : undefined}
      className={cx(
        "inline-flex min-h-11 shrink-0 items-center gap-1 text-[0.85rem] text-muted hover:text-gold focus-visible:outline-2 focus-visible:outline-gold",
        inline ? "-ml-1.5 rounded-md pr-2" : "mb-4",
      )}
    >
      <ChevronLeft aria-hidden strokeWidth={1.5} className="h-4 w-4" />
      <span className={inline ? "max-md:sr-only" : undefined}>Council</span>
    </Link>
  );
}

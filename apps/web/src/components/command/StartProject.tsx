import { useEffect, useId, useRef, useState } from "react";
import type { ProjectColor } from "@dragon-control/core";
import { ProjectColorPicker } from "./ProjectColorPicker";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Castle, Swords } from "lucide-react";
import { api, useWorkspace } from "../../data/api";
import { useCouncils, useCreateCouncil } from "../../data/council";
import { pcLook, usePcs } from "../../data/pcs";
import { useCreateProject } from "../../data/projects";
import { warRoomProjectHref } from "../../data/warRoomProjects";
import { useEmberLink } from "../../pages/WarRoom";
import { Button, cx } from "../ui";
import { PcChip, type Zone } from "./zones";
import { usePhone } from "../../lib/media";
import { AgentsChoice, Reveal, TeamSeats } from "../council/TeamPicker";
import { SwapText, shake } from "../council/parts";
import { councilFromProject, newTeamDraft, startProblem, type Agents } from "../council/team";

const inputClass =
  "mt-1 min-h-11 w-full rounded-lg border border-line-strong bg-bg px-3 text-[0.9rem] text-ink placeholder:text-faint focus:border-gold focus:outline-none";

/**
 * Start a project from Home (10-30). First, who works on it: the Lair (homelab work, Ember
 * with Hearth's live tools and approvals) or the War Room (building something: Claude Code, Codex
 * or Ollama in a project folder). Then its name, what it is, and which PC. Both kinds show on Home.
 *
 * A War Room project is one agent, or a team (12-23): a Council of two to four agents, how many of
 * each kind chosen here. Its name is the Council's title and its description the task, and the
 * Council's room opens, not yet started (docs/design/COUNCIL.md, "Starting one").
 */
export function StartProject({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const ws = useWorkspace();
  const pcs = usePcs();
  const link = useEmberLink();
  const warRoom = Boolean(link.data?.configured && link.data.reachable);
  // No War Room on a phone (11-13): a project there starts in the Lair.
  const phone = usePhone();
  const createLair = useCreateProject();
  const createCouncil = useCreateCouncil();
  const [zone, setZone] = useState<Zone>("lair");
  // In the War Room: one agent (a project as it always was), or a team (a Council).
  const [agents, setAgents] = useState<Agents>("one");
  const [draft, setDraft] = useState(newTeamDraft);
  const team = zone === "war-room" && agents === "team";
  // Which agents are installed and signed in, asked only once a team is on the table.
  const council = useCouncils(team);
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [color, setColor] = useState<ProjectColor | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  // The Lair: the machines Hearth watches (the work is about one of them).
  const hosts = ws.data?.hosts ?? [];
  const here = hosts.find((h) => h.connection === "this-machine") ?? hosts[0];
  // The War Room: the PCs in your Hearth that are on (a project's folder lives on one).
  const machines = [
    ...(pcs.data ? [{ pc: null as string | null, info: pcs.data.hub }] : []),
    ...(pcs.data?.pcs ?? []).filter((p) => p.online).map((p) => ({ pc: p.id, info: p })),
  ];
  const [hostId, setHostId] = useState<string | undefined>();
  const [pc, setPc] = useState<string | null>(null);
  const chosenHost = hostId ?? here?.id;
  const lookOf = (n: string) => {
    const all = pcs.data ? [pcs.data.hub, ...pcs.data.pcs] : [];
    const match = all.find((p) => p.name.toLowerCase() === n.toLowerCase());
    return match
      ? { name: n, ...pcLook(match) }
      : { name: n, src: null, color: "var(--color-muted)" };
  };

  const refuse = (why: string) => {
    setError(why);
    shake(ref.current);
  };
  const start = async () => {
    const title = name.trim();
    const problem = startProblem({ name, agents: team ? "team" : "one", draft });
    if (problem) return refuse(problem);
    setBusy(true);
    setError(null);
    try {
      if (team) {
        // The room opens with nothing running yet: the owner presses Start there.
        const c = await createCouncil.mutateAsync(
          councilFromProject({ name, about, draft, color }),
        );
        navigate(`/council/${encodeURIComponent(c.id)}`);
      } else if (zone === "lair") {
        const p = await createLair.mutateAsync({
          name: title,
          ...(about.trim() ? { summary: about.trim() } : {}),
          ...(color ? { color } : {}),
          ...(chosenHost ? { related: [{ kind: "host" as const, id: chosenHost }] } : {}),
        });
        navigate(`/?project=${encodeURIComponent(p.id)}`);
      } else {
        const p = await api<{ slug: string }>(
          "POST",
          pc ? `/api/on/${pc}/engine/projects` : "/api/engine/projects",
          { name: title, description: about.trim(), ...(color ? { color } : {}) },
        );
        await qc.invalidateQueries({ queryKey: ["war-room-projects"] });
        navigate(warRoomProjectHref(p.slug, pc));
      }
      onClose();
    } catch (e) {
      refuse(e instanceof Error ? e.message : "The project could not be started.");
    } finally {
      setBusy(false);
    }
  };

  const choice = (z: Zone, disabled = false) => {
    const lair = z === "lair";
    const Icon = lair ? Castle : Swords;
    const picked = zone === z;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={picked}
        disabled={disabled}
        onClick={() => setZone(z)}
        className={cx(
          "flex flex-col items-start rounded-xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
          picked
            ? lair
              ? "border-2 border-tint-teal bg-tint-teal/10"
              : "border-2 border-gold bg-gold/10"
            : "border-line-strong hover:border-gold/50",
        )}
        data-testid={`start-zone-${z}`}
      >
        <span className="flex items-center gap-2 font-semibold text-ink">
          <Icon
            strokeWidth={1.75}
            className={cx("h-5 w-5", lair ? "text-tint-teal" : "text-gold")}
            aria-hidden="true"
          />
          {lair ? "The Lair" : "War Room"}
        </span>
        <span className="mt-2 text-[0.8rem] leading-snug text-muted">
          {lair
            ? "Homelab work: your apps, drives, media and settings. Ember in the Lair does it, with live Hearth tools, and asks before anything risky."
            : disabled
              ? "Building something: an app, a website, a script. The War Room isn't running on this Hearth right now."
              : "Building something: an app, a website, a script. Claude Code, Codex or Ollama work in its own project folder."}
        </span>
      </button>
    );
  };

  const pcButton = (
    key: string,
    where: Parameters<typeof PcChip>[0]["where"],
    on: boolean,
    pick: () => void,
  ) => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={on}
      onClick={pick}
      className={cx(
        "inline-flex min-h-10 items-center rounded-full border px-3.5 text-[0.85rem]",
        on ? "border-2 border-gold text-ink" : "border-line-strong text-muted hover:text-ink",
      )}
    >
      <PcChip where={where} />
    </button>
  );

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className="council-solid m-auto w-[min(40rem,calc(100vw-2rem))] rounded-2xl border border-gold/40 bg-panel p-6 text-ink backdrop:bg-black/70"
      data-testid="start-project"
    >
      <h2 id={titleId} className="font-display text-[1.35rem] leading-tight text-gold">
        Start a project
      </h2>
      <p className="mt-1 text-[0.85rem] text-muted">Who should work on it?</p>
      <div
        role="radiogroup"
        aria-label="Who works on it"
        className="mt-3 grid gap-3 sm:grid-cols-2"
      >
        {choice("lair")}
        {!phone && choice("war-room", !warRoom)}
      </div>

      {/* The War Room's own question, opening under the card that asked for it. */}
      <Reveal open={zone === "war-room"} testId="start-agents-reveal">
        <p className="mt-4 mb-2 text-[0.85rem] text-muted">One agent, or a team?</p>
        <AgentsChoice value={agents} onChange={setAgents} />
        <Reveal open={team} stagger testId="start-team-reveal">
          <div className="mt-4">
            <TeamSeats
              draft={draft}
              onChange={(next) => {
                setDraft(next);
                setError(null);
              }}
              health={council.data?.seats}
              pc={council.data?.pc}
            />
          </div>
        </Reveal>
      </Reveal>

      <label className="mt-5 block text-[0.8rem] text-muted">
        Project Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          className={inputClass}
          data-testid="start-name"
        />
      </label>
      <label className="mt-3 block text-[0.8rem] text-muted">
        {team ? "Project Description (the team's task)" : "Project Description"}
        <input
          value={about}
          onChange={(e) => setAbout(e.target.value)}
          maxLength={1000}
          className={inputClass}
          data-testid="start-about"
        />
      </label>

      <p className="mt-3 text-[0.8rem] text-muted">Color on Home</p>
      <div className="mt-1.5">
        <ProjectColorPicker value={color} onChange={setColor} />
      </div>

      {/* A team works on the PC Hearth runs on (the team's own line says which). */}
      {!team && (
        <>
          <p className="mt-3 text-[0.8rem] text-muted">
            {zone === "lair" ? "Which machine is it about?" : "Which PC should it live on?"}
          </p>
          <div
            role="radiogroup"
            aria-label="Which PC"
            className="mt-1.5 flex flex-wrap gap-2"
            data-testid="start-pc"
          >
            {zone === "lair"
              ? hosts.map((h) =>
                  pcButton(h.id, lookOf(h.name), chosenHost === h.id, () => setHostId(h.id)),
                )
              : machines.map((m) =>
                  pcButton(
                    m.pc ?? "hub",
                    { name: m.info.name, ...pcLook(m.info) },
                    pc === m.pc,
                    () => setPc(m.pc),
                  ),
                )}
          </div>
        </>
      )}

      {/* A team makes the dialog taller than a small window: Start, and why it was refused, stay
          in reach at the foot. */}
      <div className="council-solid sticky -bottom-6 -mx-6 mt-6 -mb-6 flex flex-wrap items-center justify-end gap-3 border-t border-line px-6 py-4">
        {error && (
          <p role="alert" className="min-w-0 flex-1 basis-48 text-[0.84rem] text-bad">
            {error}
          </p>
        )}
        <Button tone="quiet" onClick={() => ref.current?.close()}>
          Cancel
        </Button>
        <Button
          tone="primary"
          disabled={busy || !name.trim()}
          onClick={() => void start()}
          data-testid="start-submit"
        >
          <SwapText>
            {busy
              ? "Starting"
              : zone === "lair"
                ? "Start in the Lair"
                : team
                  ? "Start with a team"
                  : "Start in the War Room"}
          </SwapText>
        </Button>
      </div>
    </dialog>
  );
}

import { afterEach, describe, expect, it } from "vitest";
import type { PlainApproval } from "@dragon-control/core";
import { COMMAND_WORDS_NOTE, commandGate, HOOK_SCRIPT, taskOf } from "./command-gate";
import { commandApprovalMessage } from "../agent/command-plain";

// Approvals in plain words (12-25): what the gate holds for the owner, records and sends on.

function configure(
  level: "strict" | "moderate" | "free" = "strict",
  protectedPaths = ["/home/alex/hearth/data"],
) {
  const audits: { command: string; outcome: string; plain: PlainApproval }[] = [];
  const held: { plain: PlainApproval; command: string }[] = [];
  commandGate.configure({
    url: () => "http://127.0.0.1:7999",
    hookScript: "/data/ember-command-hook.cjs",
    node: "/usr/bin/node",
    askLevel: () => level,
    protectedPaths: () => protectedPaths,
    denyRules: () => [],
    audit: async (e) => void audits.push(e),
    held: (p) => void held.push(p),
    waitMs: 60_000,
  });
  return { audits, held };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

afterEach(() => commandGate.configure(undefined));

describe("a command that waits for the owner", () => {
  it("is held with its plain words, the owner's request as the why, and Hearth's effect line", async () => {
    const { audits, held } = configure();
    const run = commandGate.runEnv({
      projectDir: "/home/alex/site",
      label: "Ember (Lair)",
      task: "Why does FlareSolverr keep failing?",
    });
    const answer = commandGate.check(
      run.env.DC_RUN_TOKEN,
      "docker restart flaresolverr",
      "Restart FlareSolverr so it starts with a clean browser",
    );
    await tick();
    const [p] = commandGate.list();
    expect(p!.plain).toEqual({
      what: ["Restart FlareSolverr so it starts with a clean browser"],
      by: "ember",
      effect: "changes",
      effectLine: "Changes: restarts flaresolverr (offline for a moment while it restarts).",
      why: "Why does FlareSolverr keep failing?",
    });
    // The code is kept for "Show the command"; the notice gets the same words.
    expect(p!.command).toBe("docker restart flaresolverr");
    expect(held).toHaveLength(1);
    expect(commandGate.decide(p!.id, true)).toBe(true);
    expect(await answer).toEqual({ allow: true, reason: "" });
    expect(audits.at(-1)).toMatchObject({
      outcome: "allowed by you",
      plain: { effect: "changes" },
    });
    run.release();
  });

  it("the owner's read-only example runs without a question, recorded as only looking", async () => {
    const { audits, held } = configure();
    const run = commandGate.runEnv({ projectDir: "/home/alex/site", label: "Ember (Lair)" });
    const r = await commandGate.check(
      run.env.DC_RUN_TOKEN,
      "docker logs flaresolverr --since 24h 2>&1 | grep -E 'Challenge solved|Error solving' | sort | uniq -c; docker image inspect ghcr.io/flaresolverr/flaresolverr:latest --format '{{.Created}}'; docker logs --since 24h gluetun 2>&1 | grep -iE 'public ip|error|restart' | tail -5",
    );
    expect(r.allow).toBe(true);
    expect(held).toHaveLength(0);
    expect(audits[0]).toMatchObject({
      outcome: "ran",
      kind: "read",
      plain: { effect: "looks", effectLine: "Only looks. Changes nothing.", by: "hearth" },
    });
    run.release();
  });

  it("a description never lowers what Hearth asks: a change described as a look still waits", async () => {
    configure("moderate");
    const run = commandGate.runEnv({ projectDir: "/home/alex/site", label: "Ember (Lair)" });
    const answer = commandGate.check(
      run.env.DC_RUN_TOKEN,
      "docker rm -f sonarr",
      "Only looks. Changes nothing.",
    );
    await tick();
    const [p] = commandGate.list();
    expect(p!.plain.effect).toBe("destructive");
    expect(p!.plain.by).toBe("hearth");
    expect(p!.plain.warning).toContain("Hearth read the command itself");
    commandGate.decide(p!.id, false);
    expect((await answer).allow).toBe(false);
    run.release();
  });

  it("follows where an allowed command left the shell, so the next one is read from there", async () => {
    configure("strict", ["/srv/hearth/data"]);
    const run = commandGate.runEnv({ projectDir: "/home/alex/site", label: "Ember (Lair)" });
    const token = run.env.DC_RUN_TOKEN;
    expect((await commandGate.check(token, "cd /srv/media && ls")).allow).toBe(true);
    // From /srv/media, this relative path is Hearth's own data: refused, as the full path is.
    const r = await commandGate.check(token, "cat ../hearth/data/dragon-control.db");
    expect(r.allow).toBe(false);
    expect(r.reason).toMatch(/Hearth's own data/);
    run.release();
  });
});

describe("what goes with a command", () => {
  it("the hook passes the AI's description on with the command", () => {
    expect(HOOK_SCRIPT).toContain("t.description || t.justification");
    expect(HOOK_SCRIPT).toContain("JSON.stringify({ command, description })");
  });

  it("every agent with a shell is told to describe its commands in plain words", () => {
    expect(COMMAND_WORDS_NOTE).toContain("description field");
    expect(COMMAND_WORDS_NOTE).toContain('starts with "# "');
    expect(COMMAND_WORDS_NOTE).not.toContain("\u2014");
  });

  it("the why is the owner's own latest request, first line, kept short", () => {
    expect(taskOf("History...\nOwner, now: Why is Plex slow?\nmore")).toBe("Why is Plex slow?");
    expect(taskOf("Restart sonarr please")).toBe("Restart sonarr please");
    expect(taskOf("x".repeat(400))!.length).toBe(160);
    expect(taskOf("")).toBeUndefined();
  });

  it("the notice says the same plain words and never the code", () => {
    const m = commandApprovalMessage(
      {
        run: "Ember (Lair)",
        plain: {
          what: ["Restart FlareSolverr so it starts with a clean browser"],
          by: "ember",
          effect: "changes",
          effectLine: "Changes: restarts flaresolverr (offline for a moment while it restarts).",
          why: "Why does FlareSolverr keep failing?",
        },
      },
      "https://hearth.example",
    );
    expect(m.title).toBe("Ember is waiting for your OK");
    expect(m.lines).toEqual([
      "What it will do: Restart FlareSolverr so it starts with a clean browser.",
      'Why: your request, "Why does FlareSolverr keep failing?"',
      "Changes: restarts flaresolverr (offline for a moment while it restarts).",
      "Open Hearth to allow or decline. It waits 10 minutes, then doesn't run.",
    ]);
    expect(m.lines.join(" ")).not.toContain("docker");
    expect(m.link).toBe("https://hearth.example");
  });
});

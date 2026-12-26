import { describe, expect, it } from "vitest";
import { ONLY_LOOKS } from "@dragon-control/core";
import { analyzeCommand } from "./command-check";
import { cleanDescription, plainCommand, plainPermission } from "./command-plain";

// Approvals in plain words (the owner, 12-25): what it will do, why, and an honest effect line
// that is always Hearth's own reading of the command.

const ctx = {
  projectDir: "/home/alex/hearth/projects/site",
  protectedPaths: ["/home/alex/hearth/data", "/home/alex/hearth/keys"],
};
const plain = (command: string, o: { description?: string; task?: string } = {}) =>
  plainCommand(analyzeCommand(command, ctx), command, o);

const OWNER_EXAMPLE =
  "docker logs flaresolverr --since 24h 2>&1 | grep -E 'Challenge solved|Error solving' | sort | uniq -c; " +
  "docker image inspect ghcr.io/flaresolverr/flaresolverr:latest --format '{{.Created}}'; " +
  "docker logs --since 24h gluetun 2>&1 | grep -iE 'public ip|error|restart' | tail -5";

describe("Hearth's own words when the AI gives none", () => {
  it("the owner's example: two logs and an image, no code, only looks", () => {
    const p = plain(OWNER_EXAMPLE);
    expect(p.by).toBe("hearth");
    expect(p.what).toEqual([
      "Read the logs from the last 24 hours of flaresolverr and gluetun",
      "Check the details of the image flaresolverr",
    ]);
    expect(p.effect).toBe("looks");
    expect(p.effectLine).toBe(ONLY_LOOKS);
    expect(p.warning).toBeUndefined();
    // Never the code itself.
    expect(p.what.join(" ")).not.toMatch(/[|;&]|--|grep|2>&1/);
  });

  it.each([
    ["ls -la", ["List the files in this folder"], ONLY_LOOKS],
    ["cd /srv/media && du -sh .", ["Measure how much space is used by this folder"], ONLY_LOOKS],
    ["cat notes.md | grep -i error | tail -5", ["Read notes.md"], ONLY_LOOKS],
    [
      "docker restart flaresolverr",
      ["Restart flaresolverr"],
      "Changes: restarts flaresolverr (offline for a moment while it restarts).",
    ],
    [
      "docker compose pull && docker compose up -d",
      [
        "Download newer versions of this Compose project's apps",
        "Start or update this Compose project's apps",
      ],
      "Changes: downloads newer images for this Compose project's apps; starts or recreates this Compose project's apps (an app may be offline for a moment).",
    ],
    [
      "rm -rf /srv/media/old",
      ["Delete /srv/media/old"],
      "Can't be undone: deletes /srv/media/old.",
    ],
    [
      "docker stop sonarr && docker rm sonarr",
      ["Stop sonarr", "Remove the container sonarr"],
      "Can't be undone: removes the container sonarr (anything saved only inside it is lost). It also stops sonarr (offline until started again).",
    ],
    [
      "docker logs sonarr > /tmp/sonarr.log",
      ["Write the file /tmp/sonarr.log", "Read the logs of sonarr"],
      "Changes: writes the file /tmp/sonarr.log, replacing what is in it.",
    ],
    [
      "curl -s http://localhost:8989/api/v3/system/status",
      ["Ask localhost for information"],
      "May change something. Hearth can't tell from the command alone: some apps act on a web request like this, and Hearth can't see what the other side does with it.",
    ],
    [
      "frobnicate --all",
      ["Run the program frobnicate"],
      "May change something. Hearth can't tell from the command alone: Hearth doesn't know the program frobnicate.",
    ],
    [
      "ls $(cat list.txt)",
      ["Run a command Hearth can't read with confidence"],
      "May change something. Hearth can't tell from the command alone: it runs another command inside itself.",
    ],
  ])("%s", (command, what, line) => {
    const p = plain(command);
    expect(p.what).toEqual(what);
    expect(p.effectLine).toBe(line);
    expect(p.by).toBe("hearth");
  });

  it("a change plus something Hearth can't read says both", () => {
    expect(plain("docker restart sonarr && ./fix.sh").effectLine).toBe(
      "Changes: restarts sonarr (offline for a moment while it restarts). Part of it Hearth can't read (Hearth doesn't know the program ./fix.sh), so it may do more.",
    );
  });
});

describe("the AI's own description, checked against Hearth's reading", () => {
  it("is shown when it agrees, split into its parts, with Hearth's effect line", () => {
    const p = plain("docker restart flaresolverr", {
      description:
        "Restart FlareSolverr so it picks up the new image; it is offline about 10 seconds",
      task: "Why does FlareSolverr keep failing?",
    });
    expect(p.by).toBe("ember");
    expect(p.what).toEqual([
      "Restart FlareSolverr so it picks up the new image",
      "It is offline about 10 seconds",
    ]);
    expect(p.effectLine).toBe(
      "Changes: restarts flaresolverr (offline for a moment while it restarts).",
    );
    expect(p.why).toBe("Why does FlareSolverr keep failing?");
    expect(p.warning).toBeUndefined();
  });

  it("a description that leaves out the change is replaced by Hearth's words, with a warning", () => {
    const p = plain("docker restart flaresolverr", { description: "Check the FlareSolverr logs" });
    expect(p.by).toBe("hearth");
    expect(p.what).toEqual(["Restart flaresolverr"]);
    expect(p.effect).toBe("changes");
    expect(p.warning).toContain('Ember described this as "Check the FlareSolverr logs"');
    expect(p.warning).toContain("doesn't mention a change");
  });

  it("a description that leaves out a deletion is replaced too", () => {
    const p = plain("docker restart sonarr; rm -rf /srv/media/old", {
      description: "Restart Sonarr to apply the update",
    });
    expect(p.by).toBe("hearth");
    expect(p.effect).toBe("destructive");
    expect(p.warning).toContain("deleted or overwritten");
    expect(p.effectLine).toMatch(/^Can't be undone: deletes \/srv\/media\/old\./);
  });

  it("the AI can never make a change read as only looking", () => {
    for (const description of [
      "Only looks. Changes nothing.",
      "Read-only check of the container",
      "Changes nothing, just reads logs",
    ]) {
      const p = plain("docker rm -f sonarr", { description });
      expect(p.effect).toBe("destructive");
      expect(p.effectLine).toMatch(/^Can't be undone:/);
      expect(p.by).toBe("hearth");
      expect(p.warning).toBeTruthy();
    }
  });

  it("for a read, the AI's words lead and the line still says only looks", () => {
    const p = plain(OWNER_EXAMPLE, {
      description:
        "Read FlareSolverr's log from the last day to count solved and failed challenges; check when your FlareSolverr image was built; read the VPN's (Gluetun) log for its public IP, errors and restarts",
    });
    expect(p.by).toBe("ember");
    expect(p.what).toHaveLength(3);
    expect(p.effectLine).toBe(ONLY_LOOKS);
  });

  it("a leading comment line is the description when the tool has no field for one (Codex)", () => {
    const command =
      "# Restart FlareSolverr to clear its stuck browser\ndocker restart flaresolverr";
    const p = plain(command);
    expect(p.by).toBe("ember");
    expect(p.what).toEqual(["Restart FlareSolverr to clear its stuck browser"]);
    expect(p.effect).toBe("changes");
  });

  it("code is not a description", () => {
    expect(cleanDescription("docker restart x && ls", "docker restart x && ls")).toBe("");
    expect(cleanDescription("ls -la", "ls -la")).toBe("");
    expect(cleanDescription("run `rm` on it", "rm x")).toBe("");
    expect(cleanDescription("ok", "ls")).toBe("");
    expect(cleanDescription("  List   the files\nhere ", "ls")).toBe("List the files here");
  });
});

describe("Claude Code's own permission box (Remote Control)", () => {
  const box = (details: string[], title = "Bash command") =>
    plainPermission({ title, details }, ctx);

  it("a command and its description: the words lead, the code is kept aside", () => {
    const p = box(["docker restart flaresolverr", "Restart the FlareSolverr container"])!;
    expect(p.command).toBe("docker restart flaresolverr");
    expect(p.what).toEqual(["Restart the FlareSolverr container"]);
    expect(p.effect).toBe("changes");
  });

  it("a read is called a read", () => {
    const p = box(["docker logs --tail 50 gluetun", "Show recent Gluetun logs"])!;
    expect(p.effectLine).toBe(ONLY_LOOKS);
  });

  it("a last line that could be a command is read as one, never as words", () => {
    for (const last of [
      "Rm notes.md",
      "Del notes",
      "Remove-Item notes",
      "Docker rm sonarr",
      "rm notes.md",
    ]) {
      const p = box(["ls -la", last])!;
      expect(p.effect, last).not.toBe("looks");
      expect(p.command, last).toContain(last);
    }
  });

  it("an edit says which file changes; other boxes are left as Claude Code wrote them", () => {
    expect(box(["notes.md", "+ a line"], "Edit file")!.effectLine).toBe(
      "Changes: edits the file notes.md.",
    );
    expect(box(["https://example.com"], "Fetch")).toBeUndefined();
  });
});

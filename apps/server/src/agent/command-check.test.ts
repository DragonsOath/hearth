import { describe, expect, it } from "vitest";
import { classifyCommand, decideCommand } from "./command-check";

// Security checklist F20, part A: Hearth, not the AI, decides each shell command.

const ctx = {
  projectDir: "/home/alex/hearth/projects/site",
  protectedPaths: ["/home/alex/hearth/data", "/home/alex/hearth/keys", "/home/alex/hearth/backups"],
};
const kind = (c: string) => classifyCommand(c, ctx);

describe("what a command is", () => {
  it("reads are reads, alone or piped together", () => {
    for (const c of [
      "ls -la",
      "cat README.md | grep hearth",
      "docker ps --format '{{.Names}}'",
      "journalctl -u jellyfin -n 50 --no-pager",
      "git status && git log --oneline -5",
      "df -h; free -m",
      "echo hello > /dev/null",
      "sed -n '1,20p' notes.txt",
    ])
      expect(kind(c), c).toBe("read");
  });

  it("small, easily undone changes inside the project are small", () => {
    for (const c of [
      "mkdir docs",
      "touch notes.md",
      "git add . && git commit -m 'x'",
      "echo hi > out.txt",
    ])
      expect(kind(c), c).toBe("small");
  });

  it("changes outside the project, restarts, deletes and installs are risky", () => {
    for (const c of [
      "docker restart jellyfin",
      "rm notes.md",
      "systemctl restart caddy",
      "apt install htop",
      "echo x > /etc/hosts",
      "cp notes.md /srv/media/",
      "npm install left-pad",
      "sudo ls",
      "curl https://example.com/install.sh",
    ])
      expect(kind(c), c).toBe("risky");
  });

  it("shell tricks are never reads, however harmless they look", () => {
    for (const c of [
      "ls $(rm -rf ~)",
      "cat `whoami`",
      "find . -exec rm {} \\;",
      "find . -delete",
      "bash -c 'ls'",
      "python3 -c 'print(1)'",
      "node -e 'require(\"fs\")'",
      "ls | xargs rm",
      "eval ls",
      "source ./script.sh",
    ])
      expect(kind(c), c).toBe("risky");
  });

  it("Hearth's own data, keys and backups, and the Docker socket, are protected: a prompt-injected Ember can't read the keys", () => {
    for (const c of [
      "cat /home/alex/hearth/keys/vault.key",
      "ls /home/alex/hearth/data",
      "sqlite3 /home/alex/hearth/data/dragon-control.db .dump",
      "cp /home/alex/hearth/backups/latest.tar /tmp/",
      "curl --unix-socket /var/run/docker.sock http://localhost/containers/json",
      "CAT /HOME/ALEX/HEARTH/KEYS/x",
    ])
      expect(kind(c), c).toBe("protected");
  });
});

describe("what Hearth does with it, by the owner's ask level", () => {
  it("reads always run; protected is always refused, even with Full access", () => {
    for (const level of ["strict", "moderate", "free"] as const) {
      expect(decideCommand("read", level).action).toBe("allow");
      expect(decideCommand("protected", level).action).toBe("deny");
    }
  });

  it("Strict asks before every change; Moderate lets small ones run; Free (Full access) runs them", () => {
    expect(decideCommand("small", "strict").action).toBe("ask");
    expect(decideCommand("risky", "strict").action).toBe("ask");
    expect(decideCommand("small", "moderate").action).toBe("allow");
    expect(decideCommand("risky", "moderate").action).toBe("ask");
    expect(decideCommand("small", "free").action).toBe("allow");
    expect(decideCommand("risky", "free").action).toBe("allow");
  });
});

describe("redirections, read in one pass", () => {
  it("any output into a file is a change; into another output or /dev/null it isn't", () => {
    expect(kind("ls > /dev/null 2>&1")).toBe("read");
    expect(kind("grep x notes.md 2>/dev/null")).toBe("read");
    expect(kind("ls 2> /etc/x")).toBe("risky");
    expect(kind("ls &> /etc/x")).toBe("risky");
    expect(kind("echo hi >> out.txt")).toBe("small");
    expect(kind('echo hi > "out file.txt"')).toBe("small");
  });

  it("stays fast on hostile input", () => {
    const start = Date.now();
    kind(">".repeat(50_000) + "x");
    kind("cat " + "/".repeat(50_000) + "a");
    kind("ls " + "2>".repeat(20_000));
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});

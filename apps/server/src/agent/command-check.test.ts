import { describe, expect, it } from "vitest";
import { analyzeCommand, classifyCommand, decideCommand, resolveFrom } from "./command-check";

// Security checklist F20, part A: Hearth, not the AI, decides each shell command.

const ctx = {
  projectDir: "/home/alex/hearth/projects/site",
  protectedPaths: ["/home/alex/hearth/data", "/home/alex/hearth/keys", "/home/alex/hearth/backups"],
};
const kind = (c: string) => classifyCommand(c, ctx);
const effect = (c: string) => analyzeCommand(c, ctx).effect;

/** The command the owner was shown as "changes something" (12-25): it only reads. */
const OWNER_EXAMPLE =
  "docker logs flaresolverr --since 24h 2>&1 | grep -E 'Challenge solved|Error solving' | sort | uniq -c; " +
  "docker image inspect ghcr.io/flaresolverr/flaresolverr:latest --format '{{.Created}}'; " +
  "docker logs --since 24h gluetun 2>&1 | grep -iE 'public ip|error|restart' | tail -5";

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

// 12-25, the owner: a command that only read logs and an image's details was held and labelled
// "It changes something outside the project". The table below is the classifier's contract.
describe("only looks, changes, or can't be undone (the honest effect line)", () => {
  const table: [string, "read" | "small" | "risky" | "protected", string][] = [
    // The owner's own example: reads two logs and an image's details. Nothing else.
    [OWNER_EXAMPLE, "read", "looks"],
    // Reading programs, with pipes, ";" and "&&".
    ["docker logs --tail 200 sonarr", "read", "looks"],
    ["docker inspect radarr --format '{{.State.Status}}'", "read", "looks"],
    ["docker image ls", "read", "looks"],
    ["docker container ls -a", "read", "looks"],
    ["docker compose -f /srv/stack/compose.yml ps", "read", "looks"],
    ["docker compose logs --tail 50 jellyfin", "read", "looks"],
    ["docker system df", "read", "looks"],
    ["docker network inspect bridge", "read", "looks"],
    ["cat notes.md | grep -i error | sort | uniq -c | head -20", "read", "looks"],
    ["ls -la && du -sh . ; df -h", "read", "looks"],
    ["journalctl -u caddy --since '1 hour ago' --no-pager | tail -40", "read", "looks"],
    ["systemctl status caddy; systemctl is-active jellyfin", "read", "looks"],
    ["git -C /srv/site status", "read", "looks"],
    ["git branch -a", "read", "looks"],
    ["git remote -v", "read", "looks"],
    ["grep -rn 'eval' src", "read", "looks"],
    ["grep exec notes.md 2>/dev/null", "risky", "unsure"],
    ["ip -br addr", "read", "looks"],
    ["date +%F; hostname -f", "read", "looks"],
    ["sed -n '/start/,/end/p' notes.txt", "read", "looks"],
    ["timeout 20 docker logs gluetun", "read", "looks"],
    ["find . -name '*.log' -mtime -1", "read", "looks"],
    ["ping -c 2 192.168.1.1", "read", "looks"],
    // Moving to a plain folder first is still only looking; Hearth follows where it went.
    ["cd /srv/media && ls -la", "read", "looks"],
    ["cd docs && cat index.md", "read", "looks"],
    // A web request: usually a read, but some apps act on one, so Hearth won't promise.
    ["curl -s http://localhost:8989/api/v3/system/status", "risky", "unsure"],
    ["curl -X POST http://localhost:8989/api/v3/command -d '{}'", "risky", "changes"],
    ["wget https://example.com/file.zip", "risky", "changes"],
    // Changes.
    ["docker restart flaresolverr", "risky", "changes"],
    ["docker compose up -d", "risky", "changes"],
    ["docker compose down", "risky", "changes"],
    ["docker container restart sonarr", "risky", "changes"],
    ["systemctl restart caddy", "risky", "changes"],
    ["sed -i 's/a/b/' /etc/hosts", "risky", "changes"],
    ["sed -i 's/a/b/' notes.md", "small", "changes"],
    ["apt-get install -y htop", "risky", "changes"],
    ["pip install requests", "risky", "changes"],
    ["docker logs sonarr > /tmp/sonarr.log", "risky", "changes"],
    ["docker logs sonarr > sonarr.log", "small", "changes"],
    ["ls >> listing.txt", "small", "changes"],
    ["echo done &> /var/log/x.log", "risky", "changes"],
    ["cat a | tee b.txt", "small", "changes"],
    ["mkdir /srv/new", "risky", "changes"],
    ["cd /srv/media && touch here.txt", "risky", "changes"],
    ["git push origin main", "risky", "changes"],
    ["git -C /srv/site add .", "risky", "changes"],
    ["hostname newname", "risky", "changes"],
    ["date -s '2026-01-01'", "risky", "changes"],
    ["ip link set eth0 down", "risky", "changes"],
    // Can't be undone.
    ["rm -rf /srv/media/old", "risky", "destructive"],
    ["rm notes.md", "risky", "destructive"],
    ["docker rm -f sonarr", "risky", "destructive"],
    ["docker volume rm sonarr_config", "risky", "destructive"],
    ["docker system prune -af", "risky", "destructive"],
    ["docker compose down -v", "risky", "destructive"],
    ["git reset --hard HEAD~1", "risky", "destructive"],
    ["git clean -fd", "risky", "destructive"],
    ["git checkout -- notes.md", "risky", "destructive"],
    ["git branch -D old", "risky", "destructive"],
    ["git push --force", "risky", "destructive"],
    ["find /srv/media -name '*.tmp' -delete", "risky", "destructive"],
    ["journalctl --vacuum-time=1d", "risky", "destructive"],
    ["dd if=/dev/zero of=/dev/sdb", "risky", "destructive"],
    ["ls && rm notes.md", "risky", "destructive"],
    ["cat notes.md; docker rm sonarr", "risky", "destructive"],
    // Things Hearth can't read with confidence are never "only looks".
    ["(ls)", "risky", "unsure"],
    ["( cd /tmp && rm -rf x )", "risky", "destructive"],
    ["ls $(cat list.txt)", "risky", "unsure"],
    ["echo `date`", "risky", "unsure"],
    ["cat <(ls)", "risky", "unsure"],
    ["cat <<EOF\nhello\nEOF", "risky", "unsure"],
    ["FOO=bar ls", "risky", "unsure"],
    ["$EDITOR notes.md", "risky", "unsure"],
    ["env rm -rf x", "risky", "unsure"],
    ["frobnicate --all", "risky", "unsure"],
    ["docker exec sonarr cat /config/config.xml", "risky", "unsure"],
    ["ssh nas ls", "risky", "unsure"],
    ["cd ~ && ls", "risky", "unsure"],
    ["for f in *; do cat $f; done", "risky", "unsure"],
    ["ls 'unclosed", "risky", "unsure"],
    // A program run from a folder is not the system's reader of the same name.
    ["./cat notes.md", "risky", "unsure"],
    ["/tmp/ls -la", "risky", "unsure"],
    ["/usr/bin/cat notes.md", "read", "looks"],
  ];
  it.each(table)("%s", (command, k, e) => {
    const a = analyzeCommand(command, ctx);
    expect({ kind: a.kind, effect: a.effect }).toEqual({ kind: k, effect: e });
  });

  it("'Only looks' is said of a command exactly when it is a read", () => {
    for (const [command] of table) {
      const a = analyzeCommand(command, ctx);
      expect(a.effect === "looks", command).toBe(a.kind === "read");
    }
  });
});

describe("a reader with a flag that writes, runs or changes is not a read", () => {
  it.each([
    "sort -o out.txt notes.md",
    "sort -no /tmp/out notes.md",
    "sort --compress-program=sh notes.md",
    "uniq notes.md copy.md",
    "tree -o listing.txt",
    "find . -fprint out.txt",
    "find . -ok rm {} \\;",
    "rg --pre ./x.sh pattern",
    "sed 's/a/b/e' notes.md",
    "sed 's/a/b/w out.txt' notes.md",
    "sed -n '1e rm -rf x' notes.md",
    "sed 's/a/b/;1e rm x/g' notes.md",
    "sed -f script.sed notes.md",
    "less -o out.txt notes.md",
    "git log --output=/tmp/x",
    "git -c core.pager='rm -rf x' log",
    "git tag -d v1",
    "git remote add x https://example.com/x.git",
    "docker -H tcp://other:2375 ps",
    "docker compose config -o out.yml",
    // Prints the project's passwords and keys: asked first.
    "docker compose config",
    // Runs a script by name.
    "service nginx status",
    "dmesg -C",
    "ss -K dst 1.2.3.4",
    "env FOO=bar ls",
  ])("%s", (c) => {
    expect(kind(c), c).toBe("risky");
  });

  it("the same readers without those flags stay reads", () => {
    for (const c of [
      "sort -u notes.md",
      "uniq -c notes.md",
      "tree -L 2",
      "rg pattern src",
      "sed 's/a/b/g' notes.md",
      "git log --oneline -5",
      "git tag -l",
      "dmesg -T",
      "ss -tlnp",
      "env",
      "date -Iseconds",
    ])
      expect(kind(c), c).toBe("read");
  });
});

describe("the reader follows the shell's own rules, so nothing hides from it", () => {
  it("a comment's apostrophe does not swallow the lines after it", () => {
    expect(effect("ls # don't look\nrm -rf x")).toBe("destructive");
  });
  it("an escaped quote does not open a quote", () => {
    expect(effect("echo \\' ; rm -rf x ; echo \\'")).toBe("destructive");
    expect(kind("echo $'a\\'' ; rm x")).toBe("risky");
  });
  it("a quote inside double quotes stays inside them", () => {
    expect(kind('echo "a \\" ; rm -rf x ; \\" b"')).toBe("read");
    expect(effect('echo "a\\\\" ; rm x ; echo "b"')).toBe("destructive");
  });
  it("separators in quotes are text; outside quotes they split", () => {
    expect(kind("grep 'a|b;c&&d' notes.md")).toBe("read");
    expect(effect("grep a notes.md;rm notes.md")).toBe("destructive");
    expect(effect("ls&rm notes.md")).toBe("destructive");
    expect(effect("ls||rm notes.md")).toBe("destructive");
  });
  it("2>&1 and >/dev/null write no file; other redirections do", () => {
    expect(kind("docker logs sonarr 2>&1 >/dev/null")).toBe("read");
    expect(kind("docker logs sonarr 2>err.txt")).toBe("small");
    expect(kind("ls >| /etc/x")).toBe("risky");
    expect(kind("ls > $OUT")).toBe("risky");
  });
});

describe("Hearth's own folders, from wherever the shell is", () => {
  it("a relative path that climbs into them is refused, like the full path", () => {
    expect(kind("cat ../../keys/vault.key")).toBe("protected");
    expect(kind("cat ./../../data/./dragon-control.db")).toBe("protected");
    expect(kind("ls --color=auto ../../backups")).toBe("protected");
  });
  it("cd is followed only to folders that neither are nor hold Hearth's data", () => {
    expect(kind("cd /home/alex/hearth && cat keys/vault.key")).toBe("risky");
    expect(kind("cd /home/alex/hearth/keys && ls")).toBe("protected");
    expect(kind("cd /srv && cat ../home/alex/hearth/keys/vault.key")).toBe("protected");
    expect(kind("cd ../.. && ls")).toBe("risky");
    expect(analyzeCommand("cd /srv/media && ls", ctx).cwd).toBe("/srv/media");
    expect(analyzeCommand("cd $HOME && ls", ctx).cwd).toBeNull();
  });
  it("a later command is read from the folder an earlier one moved to, and from the project", () => {
    const moved = { ...ctx, cwd: "/home/alex/hearth/projects" };
    expect(classifyCommand("cat ../keys/vault.key", moved)).toBe("protected");
    // If the shell went back to the project folder without Hearth seeing, it is still caught.
    expect(classifyCommand("cat ../../keys/vault.key", { ...ctx, cwd: "/srv" })).toBe("protected");
  });
  it("a wildcard or a search through a folder that holds them asks first", () => {
    expect(kind("cat ../../k*/vault.key")).toBe("risky");
    expect(kind("grep -r KEY /home/alex/hearth")).toBe("risky");
    expect(kind("rg KEY ../..")).toBe("risky");
    expect(kind("grep -r KEY src")).toBe("read");
  });
  it("on Windows, Git Bash's /c/ form is the same folder", () => {
    const win = {
      projectDir: "C:\\Users\\alex\\site",
      protectedPaths: ["C:\\ProgramData\\Hearth\\data"],
    };
    expect(classifyCommand("cat /c/ProgramData/Hearth/data/x.db", win)).toBe("protected");
    expect(classifyCommand("cat ../../../ProgramData/Hearth/data/x.db", win)).toBe("protected");
    expect(classifyCommand("ls /c/Users/alex/site", win)).toBe("read");
  });
});

describe("what happens to it, by the owner's ask level", () => {
  it("reads always run; protected paths are always refused", () => {
    for (const level of ["strict", "moderate", "free"] as const) {
      expect(decideCommand("read", level).action).toBe("allow");
      expect(decideCommand("protected", level).action).toBe("deny");
    }
  });

  it("strict asks before every change, moderate before risky ones, free asks nothing here", () => {
    expect(decideCommand("small", "strict").action).toBe("ask");
    expect(decideCommand("risky", "strict").action).toBe("ask");
    expect(decideCommand("small", "moderate").action).toBe("allow");
    expect(decideCommand("risky", "moderate").action).toBe("ask");
    expect(decideCommand("small", "free").action).toBe("allow");
    expect(decideCommand("risky", "free").action).toBe("allow");
  });
});

describe("a path with a line break (12-29)", () => {
  it("is read instead of throwing, so the Lair run carries on", () => {
    expect(resolveFrom("/home/me", "notes\nmore.txt")).toBe("/home/me/notes\nmore.txt");
    expect(() => analyzeCommand("cat > 'a\nb.txt' <<'X'\nhi\nX", ctx)).not.toThrow();
  });
});

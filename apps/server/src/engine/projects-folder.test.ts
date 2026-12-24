import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { ProjectError, projectGitEnv, Projects } from "./projects";
import { EngineStore } from "./store";

// The engine's tables, as the homelab test reads them.
const SCHEMA = [
  ...readFileSync(path.join(SERVER_ROOT, "drizzle/0054_engine.sql"), "utf8").split(
    "--> statement-breakpoint",
  ),
  ...readFileSync(path.join(SERVER_ROOT, "drizzle/0062_project_color.sql"), "utf8")
    .split("--> statement-breakpoint")
    .filter((x) => x.includes("`engine_")),
].join("\n");

/** The Projects folder (Settings, PCs and devices; 11-24): changed, and moved with its projects. */
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const store = new EngineStore(db);
  const dir = mkdtempSync(path.join(tmpdir(), "hearth-folder-"));
  const projects = new Projects(store, path.join(dir, "old"));
  return { store, projects, dir };
}

describe("the Projects folder", () => {
  it("new projects go to the new folder; existing ones stay unless moved", () => {
    const { store, projects, dir } = setup();
    const a = projects.create("Garden Planner", "x");
    const out = projects.changeFolder(path.join(dir, "new"), false);
    expect(out.moved).toEqual([]);
    expect(store.setting("projects_folder", "")).toBe(path.join(dir, "new"));
    expect(existsSync(a.path)).toBe(true);
    expect(projects.get(a.slug).path).toBe(a.path);
    const b = projects.create("Recipe Box", "x");
    expect(path.dirname(b.path)).toBe(path.join(dir, "new"));
  });

  it("moves every project with it, each project's path updated", () => {
    const { projects, dir } = setup();
    const a = projects.create("Garden Planner", "x");
    writeFileSync(path.join(a.path, "notes.md"), "kept");
    const out = projects.changeFolder(path.join(dir, "moved"), true);
    expect(out.moved).toEqual(["Garden Planner"]);
    const now = projects.get(a.slug).path;
    expect(now).toBe(path.join(dir, "moved", path.basename(a.path)));
    expect(existsSync(path.join(now, "notes.md"))).toBe(true);
    expect(existsSync(a.path)).toBe(false);
    expect(projects.get("sandbox").path).toBe(path.join(dir, "moved", "sandbox"));
  });

  it("refuses a relative path, a folder inside the current one, and a name clash", () => {
    const { projects, dir } = setup();
    const a = projects.create("Garden Planner", "x");
    expect(() => projects.changeFolder("projects", false)).toThrow(/whole path/);
    expect(() => projects.changeFolder(path.join(dir, "old", "inner"), false)).toThrow(/inside/);
    mkdirSync(path.join(dir, "busy", path.basename(a.path)), { recursive: true });
    expect(() => projects.changeFolder(path.join(dir, "busy"), true)).toThrow(/nothing was moved/);
    expect(existsSync(a.path)).toBe(true);
  });
});

/** A project's git never acts on another repository (12-10: run from a git hook). */
describe("project git under a parent git", () => {
  it("drops git's location settings and keeps the rest", () => {
    const env = projectGitEnv({
      GIT_DIR: "/elsewhere/.git",
      GIT_WORK_TREE: "/elsewhere",
      GIT_INDEX_FILE: "/elsewhere/.git/index",
      GIT_SSH_COMMAND: "ssh",
      PATH: "/usr/bin",
    });
    expect(env).toEqual({ GIT_SSH_COMMAND: "ssh", PATH: "/usr/bin" });
  });

  it("a new project gets its own repository even when GIT_DIR points somewhere else", () => {
    const other = mkdtempSync(path.join(tmpdir(), "hearth-other-git-"));
    const before = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, ".git");
    try {
      const db = new DatabaseSync(":memory:");
      db.exec(SCHEMA);
      const ws = mkdtempSync(path.join(tmpdir(), "hearth-ws-"));
      const projects = new Projects(new EngineStore(db), ws);
      const p = projects.create("Garden", "Plan the beds.");
      expect(existsSync(path.join(p.path, ".git"))).toBe(true);
      expect(existsSync(path.join(other, ".git"))).toBe(false);
    } finally {
      if (before === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = before;
    }
  });
});

describe("a new project's folder", () => {
  it("is always one inside the Projects folder, whatever folder name is asked for", () => {
    const { projects, dir } = setup();
    writeFileSync(path.join(dir, "secret.txt"), "keep out");
    const made = projects.create("Garden Planner", "Plan the beds.", "garden");
    expect(made.path).toBe(path.join(dir, "old", "garden"));
    expect(readFileSync(path.join(made.path, "README.md"), "utf8")).toContain("# Garden Planner");
    for (const bad of [
      "..",
      "../escape",
      "..\\escape",
      "a/../../escape",
      path.join(dir, "escape"),
      "/escape",
      ".",
    ]) {
      // On Linux a backslash is a letter in a name, so that one is a folder inside, not a way out.
      if (bad === "..\\escape" && path.sep === "/") continue;
      expect(() => projects.create("Escape", "x", bad), bad).toThrow(ProjectError);
    }
    expect(existsSync(path.join(dir, "escape"))).toBe(false);
    expect(existsSync(path.join(dir, "old", "escape"))).toBe(false);
    expect(projects.has("../escape")).toBe(false);
    expect(readFileSync(path.join(dir, "secret.txt"), "utf8")).toBe("keep out");
  });
});

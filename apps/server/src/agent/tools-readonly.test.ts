import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CHANGING_TOOLS, READ_ONLY_TOOLS } from "./tools";

const source = readFileSync(path.join(__dirname, "tools.ts"), "utf8");
const registered = [...source.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]!);

describe("every AI tool says whether it can change anything (security checklist F23)", () => {
  it("each registered tool is in exactly one list", () => {
    expect(registered.length).toBeGreaterThan(60);
    for (const name of registered) {
      expect(READ_ONLY_TOOLS.has(name) !== CHANGING_TOOLS.has(name), name).toBe(true);
    }
    for (const name of [...READ_ONLY_TOOLS, ...CHANGING_TOOLS])
      expect(registered, name).toContain(name);
  });

  it("tools that send requests, write, or act on apps are never marked read only", () => {
    for (const name of [
      "hearth_api",
      "app_api",
      "restart_service",
      "propose_job",
      "browser",
      "save_todo",
      "record_finding",
      "run_check",
    ])
      expect(READ_ONLY_TOOLS.has(name), name).toBe(false);
  });
});

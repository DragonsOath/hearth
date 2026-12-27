import { describe, expect, it } from "vitest";
import type { Workspace } from "@dragon-control/core";
import { attentionItems } from "./attention";

// "N things need you" counts a text request once: as its own card, not also as its plan.

const ws = (o: Partial<Workspace>) =>
  ({ incidents: [], pendingJobs: [], services: [], ...o }) as unknown as Workspace;
const job = (id: string) => ({
  id,
  title: `Plan ${id}`,
  requestedBy: "you" as const,
  createdAt: "2026-12-24T10:00:00.000Z",
  steps: 1,
});

describe("what needs you", () => {
  it("counts text requests, and leaves their plans out of the list of jobs", () => {
    const a = attentionItems(
      ws({
        pendingJobs: [job("text-plan"), job("other-plan")],
        textRequests: { waiting: 2, jobIds: ["text-plan"] },
      }),
      undefined,
    );
    // Two text requests (one with a plan, one unknown number) and one ordinary plan.
    expect(a.texts).toBe(2);
    expect(a.jobs.map((j) => j.id)).toEqual(["other-plan"]);
    expect(a.count).toBe(3);
  });

  it("counts Ember's requests for admin rights that still wait", () => {
    const a = attentionItems(
      ws({ pendingJobs: [job("a")], adminRights: { waiting: 2 } }),
      undefined,
    );
    expect(a.adminRights).toBe(2);
    expect(a.count).toBe(3);
  });

  it("is unchanged where there is no Request line", () => {
    const a = attentionItems(ws({ pendingJobs: [job("a")] }), undefined);
    expect(a.texts).toBe(0);
    expect(a.count).toBe(1);
  });
});

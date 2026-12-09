import { describe, expect, it } from "vitest";
import { failedPlanQuestion } from "./PlanNotices";

describe("asking Ember about a plan that did not finish (12-08)", () => {
  it("names the plan, says where it stopped, and asks for the fix as a plan", () => {
    const q = failedPlanQuestion({
      jobId: "job-42",
      title: "Change Dragon's Vault Discord in Sonarr",
      text: "Stopped at step 1 of 1: Sonarr refused the change (400).",
    });
    expect(q).toContain('"Change Dragon\'s Vault Discord in Sonarr" (plan job-42)');
    expect(q).toContain("Sonarr refused the change (400)");
    expect(q).toContain("propose the fix as a plan I approve");
  });
});

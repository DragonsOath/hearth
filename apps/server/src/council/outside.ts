import type { JobStepInput } from "@dragon-control/core";
import type { PlannedStep, StepOutcome, StepRun } from "../jobs/operations";
import type { Council } from "./service";

/**
 * The council-outside-action plan step (jobs/operations.ts): the only way anything a Council's
 * agents ask for leaves this computer. A step is planned only for an action a Council recorded,
 * word for word, always waits for the owner's approval, and runs only as part of the plan they
 * approved.
 */
export interface CouncilOutsideOperations {
  plan(step: JobStepInput): Promise<PlannedStep>;
  run(step: StepRun): Promise<StepOutcome>;
}

export const councilOutside = (council: Council): CouncilOutsideOperations => ({
  plan: (step) => council.planOutside(step),
  run: (step) => council.runOutside(step),
});

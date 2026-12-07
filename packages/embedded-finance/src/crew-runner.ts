import {buildCrewSimulation,interpretCrewResult} from "./crew-bridge.js";
import type {CrewSimulation} from "./crew-bridge.js";
import type {FinanceContext} from "./authorized-tools.js";

export type CrewRuntime = (scenario: CrewSimulation) => Promise<unknown>;
export async function runCrewPreview(context: FinanceContext, runtime: CrewRuntime) {
  const scenario = buildCrewSimulation(context);
  const recommendation = interpretCrewResult(await runtime(scenario));
  return { ...scenario, recommendation, requiresHumanApproval: true as const };
}

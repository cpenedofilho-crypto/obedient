import { previewRondaFinance } from "./ronda.js";
import type { FinanceContext } from "./authorized-tools.js";
import { invokeFinancialTool } from "./authorized-tools.js";

// Boundary for an independent CrewAI process. No credentials or execution tools cross it.
export type CrewSimulation = Readonly<{ currency: "BRL"; gap: number; simulation: true }>;
export function buildCrewSimulation(context: FinanceContext): CrewSimulation {
  invokeFinancialTool("finance.ronda.preview", context);
  const scenario = previewRondaFinance();
  return Object.freeze({ currency: "BRL", gap: scenario.gap, simulation: true });
}
export function interpretCrewResult(value: unknown): "review_cash_flow" | "maintain_reserve" {
  if (value === "review_cash_flow" || value === "maintain_reserve") return value;
  throw new Error("INVALID_CREW_RESULT");
}

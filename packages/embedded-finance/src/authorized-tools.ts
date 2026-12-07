import { assessCashFlow } from "./cash-flow.js";
import { previewRondaFinance } from "./ronda.js";

export type FinancialTool = "finance.cash_flow.preview" | "finance.ronda.preview";
export interface FinanceContext {
  principalId: string;
  scopes: readonly string[];
  approvedByHuman: boolean;
}
const REQUIRED_SCOPE = "finance:simulate";
export function invokeFinancialTool(name: FinancialTool, context: FinanceContext, args?: { cash: number; inflows: number; outflows: number; reserve: number }) {
  if (!context.principalId.trim() || !context.scopes.includes(REQUIRED_SCOPE) || !context.approvedByHuman) {
    throw new Error("FINANCE_SIMULATION_NOT_AUTHORIZED");
  }
  if (name === "finance.ronda.preview") return previewRondaFinance();
  if (name === "finance.cash_flow.preview") {
    if (!args) throw new Error("FINANCE_INPUT_REQUIRED");
    return { currency: "BRL" as const, ...assessCashFlow(args) };
  }
  throw new Error("UNKNOWN_FINANCIAL_TOOL");
}

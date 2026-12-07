import { assessCashFlow } from "./cash-flow.js";

// Static fictional figures: no connection to Ronda production systems.
export const RONDA_DEMO = Object.freeze({
  restaurantId: "ronda-demo-001",
  restaurantName: "Restaurante Exemplo (fictício)",
  cash: 1250000,
  inflows: 840000,
  outflows: 1750000,
  reserve: 500000,
});
export function previewRondaFinance() {
  const { cash, inflows, outflows, reserve } = RONDA_DEMO;
  return {
    restaurantId: RONDA_DEMO.restaurantId,
    restaurantName: RONDA_DEMO.restaurantName,
    currency: "BRL" as const,
    ...assessCashFlow({ cash, inflows, outflows, reserve }),
    source: "fictional-ronda-demo" as const,
  };
}

// Simulation only. All monetary inputs are integer BRL cents.
export function assessCashFlow(input: { cash: number; inflows: number; outflows: number; reserve: number }) {
  for (const value of Object.values(input)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid monetary input");
  }
  const projected = input.cash + input.inflows - input.outflows;
  const gap = Math.max(0, input.reserve - projected);
  if (!Number.isSafeInteger(projected) || !Number.isSafeInteger(gap)) throw new RangeError("Amount overflow");
  return { projected, gap, simulation: true as const, requiresHumanApproval: true as const };
}

// SPDX-License-Identifier: AGPL-3.0-only
import type { Model, Usage } from "../../intelligence-economy/src/index.ts";
import type { EconomyAuthorization, EconomyRequest } from "./economia-authorization.ts";

export interface OfficialProvider<T> {
  // Server-owned adapter for an authorized official API. Must disable implicit retries.
  execute(model: Model, request: EconomyRequest): Promise<{ result: T; usage: Usage }>;
}
export class EconomyReconciliationRequired extends Error {
  constructor(readonly reservation: string, readonly modelId: string, cause: unknown) {
    super("Provider outcome or settlement uncertain; reservation retained", { cause });
  }
}
// Never retry an ambiguous provider outcome. Reserve before dispatch and settle after
// confirmed usage. No network operation occurs inside a database transaction.
export async function executeEconomy<T>(
  authorization: Pick<EconomyAuthorization, "reserve" | "settle">,
  providers: ReadonlyMap<string, OfficialProvider<T>>,
  request: EconomyRequest,
): Promise<T> {
  // Snapshot the request before the asynchronous reservation: callers cannot mutate\n  // the tenant, reservation or usage between authorization and dispatch.\n  const snapshot = Object.freeze({ ...request, usage: Object.freeze({ ...request.usage }) });\n  const model: Model = Object.freeze({ ...await authorization.reserve(snapshot) });
  try {
    const provider = providers.get(model.provider);
    if (!provider) throw new Error("Official provider adapter unavailable");
    const response = await provider.execute(model, snapshot);
    await authorization.settle(snapshot.tenant, snapshot.reservation, model, response.usage);
    return response.result;
  } catch (cause) {
    // Even adapter absence is conservatively retained until reconciled.
    throw new EconomyReconciliationRequired(snapshot.reservation, model.id, cause);
  }
}

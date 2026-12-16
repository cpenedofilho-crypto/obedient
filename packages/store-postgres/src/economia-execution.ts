// SPDX-License-Identifier: AGPL-3.0-only
import type { Model, Usage } from "../../intelligence-economy/src/index.ts";
import type { EconomyAuthorization, EconomyRequest } from "./economia-authorization.ts";

export interface OfficialProvider<T> {
  // Pure local validation only: no provider calls or other external effects.
  validateBeforeDispatch?(model: Model, request: EconomyRequest): void | Promise<void>;
  // Server-owned adapter for an authorized official API. Must disable implicit retries.
  // Enforce request.usage.output as the provider's hard output-token cap and
  // reject inputs exceeding request.usage.input before dispatch.
  execute(model: Model, request: EconomyRequest): Promise<{ result: T; usage: Usage }>;
}
export class EconomyUsageLimitExceeded extends Error {
  constructor(readonly reservation: string, readonly modelId: string) {
    super("Confirmed provider usage exceeded authorized bounds; charge settled");
  }
}
export class EconomyReconciliationRequired extends Error {
  constructor(readonly reservation: string, readonly modelId: string, cause: unknown) {
    super("Provider outcome or settlement uncertain; reservation retained", { cause });
  }
}
// Never retry an ambiguous provider outcome. Reserve before dispatch and settle after
// confirmed usage. No network operation occurs inside a database transaction.
export async function executeEconomy<T>(
  authorization: Pick<EconomyAuthorization, "reserve" | "settle" | "release">,
  providers: ReadonlyMap<string, OfficialProvider<T>>,
  request: EconomyRequest,
): Promise<T> {
  // Fail closed before any reservation or paid provider dispatch. A caller-provided
  // token ceiling must be a finite non-negative integer within safe JS range.
  const { input, output } = request.usage;
  if (!Number.isSafeInteger(input) || input < 0 || !Number.isSafeInteger(output) || output < 0 ||
      !Number.isSafeInteger(input + output) || output === 0) {
    throw new Error("Invalid provider token limits");
  }
  const snapshot = Object.freeze({ ...request, usage: Object.freeze({ ...request.usage }) });
  // Capture the server-owned adapter registry before the asynchronous reservation.
  const registry = new Map([...providers].map(([id, adapter]) => [id, {
    execute: adapter.execute.bind(adapter),
    validate: adapter.validateBeforeDispatch?.bind(adapter),
  }] as const));
  const authorizedModel = await authorization.reserve(snapshot);
  const model: Model = Object.freeze({ ...authorizedModel, capabilities: Object.freeze([...authorizedModel.capabilities]) });
  const provider = registry.get(model.provider);
  async function releaseUnused() {
    try {
      await authorization.release(snapshot.tenant, snapshot.reservation, model.id);
    } catch (cause) {
      throw new EconomyReconciliationRequired(snapshot.reservation, model.id, cause);
    }
  }
  if (!provider) {
    await releaseUnused();
    throw new Error("Official provider adapter unavailable; reservation released");
  }
  try {
    await provider.validate?.(model, snapshot);
  } catch (cause) {
    await releaseUnused();
    throw cause;
  }
  try {
    const response = await provider.execute(model, snapshot);
    const actual = Object.freeze({ ...response.usage });
    if (!Number.isSafeInteger(actual.input) || actual.input < 0 ||
        !Number.isSafeInteger(actual.output) || actual.output < 0 ||
        !Number.isSafeInteger(actual.input + actual.output)) {
      throw new Error("Invalid confirmed provider usage");
    }
    await authorization.settle(snapshot.tenant, snapshot.reservation, model, actual);
    // Record confirmed charges even when an adapter violates its authorized bounds.
    // Do not return an apparently successful result or retry a billed request.
    if (actual.input > snapshot.usage.input || actual.output > snapshot.usage.output) {
      throw new EconomyUsageLimitExceeded(snapshot.reservation, model.id);
    }
    return response.result;
  } catch (cause) {
    if (cause instanceof EconomyUsageLimitExceeded) throw cause;
    // Ambiguous dispatched outcomes remain reserved until reconciled.
    throw new EconomyReconciliationRequired(snapshot.reservation, model.id, cause);
  }
}

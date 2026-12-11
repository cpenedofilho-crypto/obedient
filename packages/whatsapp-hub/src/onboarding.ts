import type { Binding } from "./routing.js";

export interface BindingRegistry {
  /** Atomically claim phoneId; never overwrite an existing owner. */
  claim(binding: Binding): Promise<boolean>;
}

/** Server-side only. Actor identity must come from authenticated session. */
export class NumberOnboarding {
  constructor(
    private readonly authorize: (actorId: string, tenantId: string) => Promise<boolean>,
    private readonly meta: { verifyBinding(binding: Binding): Promise<boolean> },
    private readonly registry: BindingRegistry,
  ) {}

  async register(actorId: string, input: Binding): Promise<"registered" | "denied" | "conflict"> {
    const binding: Binding = { tenantId: input.tenantId, wabaId: input.wabaId, phoneId: input.phoneId };
    if (!actorId || !binding.tenantId || !/^\d+$/.test(binding.wabaId) || !/^\d+$/.test(binding.phoneId)) return "denied";
    if (!await this.authorize(actorId, binding.tenantId)) return "denied";
    if (!await this.meta.verifyBinding(binding)) return "denied";
    return await this.registry.claim(binding) ? "registered" : "conflict";
  }
}

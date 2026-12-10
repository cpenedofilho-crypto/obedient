import { createFinanceGateway, requestDigest } from "./gateway.js";
import { createPreviewGrantStore } from "./grant-store.js";
import { createFinanceHttpPreview } from "./http-preview.js";
import type { FinanceContext } from "./authorized-tools.js";

// Host-only composition. Context must come from authenticated human approval,
// never from browser input. No production routes or external services.
export function createFinancePreviewSession() {
  const store = createPreviewGrantStore();
  const handle = createFinanceHttpPreview(createFinanceGateway(store));
  return {
    handle,
    approveRonda(context: FinanceContext, id: string) {
      if (!context.approvedByHuman || !context.principalId.trim() ||
          !context.scopes.includes("finance:simulate") || !id || id.length > 128)
        throw new Error("FINANCE_SIMULATION_NOT_AUTHORIZED");
      const request = {jsonrpc:"2.0" as const,id,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}};
      const token = store.issue({principalId:context.principalId,scopes:["finance:simulate"],
        expiresAt:Date.now()+60000,approvedRequestDigest:requestDigest(request)});
      return {request,token};
    },
  };
}

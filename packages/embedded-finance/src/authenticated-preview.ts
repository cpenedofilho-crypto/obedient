import { createFinancePreviewSession } from "./preview-session.js";
import type { FinanceContext } from "./authorized-tools.js";

// The host must verify its own session credential, independently of the
// single-use finance grant. Never derive identity from a caller header alone.
export function createAuthenticatedFinancePreview(
  authenticate: (request: Request) => Promise<string | null>,
) {
  const sessions = new Map<string, ReturnType<typeof createFinancePreviewSession>>();
  const deny = () => new Response(JSON.stringify({error:"Not authorized"}), {
    status:401, headers:{"content-type":"application/json","cache-control":"no-store"},
  });
  return {
    async handle(request: Request): Promise<Response> {
      let principal: string | null;
      try { principal = await authenticate(request); } catch { return deny(); }
      if (!principal || !principal.trim()) return deny();
      const session = sessions.get(principal);
      if (!session) return deny();
      return session.handle(request);
    },
    approveRonda(context: FinanceContext, id: string) {
      // Trusted host only: context is produced by authenticated human approval.
      if (!context.approvedByHuman || !context.principalId.trim() ||
          !context.scopes.includes("finance:simulate")) throw new Error("Not authorized");
      let session = sessions.get(context.principalId);
      if (!session) {
        if (sessions.size >= 100) throw new Error("Preview capacity exceeded");
        session = createFinancePreviewSession();
        sessions.set(context.principalId, session);
      }
      return session.approveRonda(context,id);
    },
    revokePrincipal(principal: string) { sessions.delete(principal); },
  };
}

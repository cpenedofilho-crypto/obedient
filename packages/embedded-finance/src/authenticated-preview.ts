import { createFinancePreviewSession } from "./preview-session.js";
import type { FinanceContext } from "./authorized-tools.js";

// The host must verify its own session credential, independently of the
// single-use finance grant. Never derive identity from a caller header alone.
export function createAuthenticatedFinancePreview(
  authenticate: (request: Request) => Promise<string | null>,
) {
  const sessions = new Map<string, { session: ReturnType<typeof createFinancePreviewSession>; expiresAt: number }>();
  // Grants expire after 60 seconds; reclaim idle principals after that window.
  const prune = (now: number) => {
    for (const [principal, entry] of sessions) {
      if (entry.expiresAt <= now) sessions.delete(principal);
    }
  };
  const deny = () => new Response(JSON.stringify({error:"Not authorized"}), {
    status:401, headers:{"content-type":"application/json","cache-control":"no-store"},
  });
  return {
    async handle(request: Request): Promise<Response> {
      let principal: string | null;
      try { principal = await authenticate(request); } catch { return deny(); }
      if (!principal || !principal.trim()) return deny();
      prune(Date.now());
      const entry = sessions.get(principal);
      if (!entry) return deny();
      return entry.session.handle(request);
    },
    approveRonda(context: FinanceContext, id: string) {
      // Trusted host only: context is produced by authenticated human approval.
      if (!context.approvedByHuman || !context.principalId.trim() ||
          !context.scopes.includes("finance:simulate")) throw new Error("Not authorized");
      const now = Date.now();
      prune(now);
      let entry = sessions.get(context.principalId);
      if (!entry) {
        if (sessions.size >= 100) throw new Error("Preview capacity exceeded");
        entry = {session: createFinancePreviewSession(), expiresAt: now};
      }
      const approval = entry.session.approveRonda(context,id);
      entry.expiresAt = Date.now() + 60000;
      sessions.set(context.principalId, entry);
      return approval;
    },
    revokePrincipal(principal: string) { sessions.delete(principal); },
  };
}

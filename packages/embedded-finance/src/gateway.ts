import { createHash, timingSafeEqual } from "node:crypto";
import { handleFinanceMcp } from "./mcp.js";

type Request = Parameters<typeof handleFinanceMcp>[0];
export interface SimulationGrant {
  principalId: string;
  scopes: readonly string[];
  expiresAt: number;
  approvedRequestDigest: string;
}
export function requestDigest(request: Request): string {
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}
// Host-owned grant lookup and atomic consumption are mandatory. No caller-supplied
// identity or approval flags are accepted. This adapter does not expose a socket.
export function createFinanceGateway(deps: {
  consumeGrant: (tokenDigest: string, requestDigest: string, now: number) => Promise<SimulationGrant | null>;
  now?: () => number;
}) {
  return async (token: string, request: Request) => {
    const deny = () => ({jsonrpc:"2.0" as const,id:request.id ?? null,error:{code:-32001,message:"Not authorized"}});
    if (typeof token !== "string" || token.length < 32 || token.length > 512) return deny();
    const now = (deps.now ?? Date.now)();
    const digest = requestDigest(request);
    const grant = await deps.consumeGrant(createHash("sha256").update(token).digest("hex"),digest,now);
    if (!grant || !Number.isFinite(grant.expiresAt) || grant.expiresAt <= now || !grant.principalId.trim() || !grant.scopes.includes("finance:simulate")) return deny();
    const expected = Buffer.from(grant.approvedRequestDigest);
    const actual = Buffer.from(digest);
    if (expected.length !== actual.length || !timingSafeEqual(expected,actual)) return deny();
    return handleFinanceMcp(request,{principalId:grant.principalId,scopes:grant.scopes,approvedByHuman:true});
  };
}

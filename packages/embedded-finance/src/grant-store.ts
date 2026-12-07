import { createHash, randomBytes } from "node:crypto";
import type { SimulationGrant } from "./gateway.js";

// Preview-only store. Use a transactional shared store for multiple replicas.
export function createPreviewGrantStore() {
  const grants = new Map<string, SimulationGrant>();
  return {
    issue(grant: SimulationGrant, now = Date.now()): string {
      if (!grant.principalId.trim() || !grant.scopes.includes("finance:simulate") ||
          !Number.isFinite(grant.expiresAt) || grant.expiresAt <= now ||
          grant.expiresAt - now > 300_000 || !/^[a-f0-9]{64}$/.test(grant.approvedRequestDigest))
        throw new Error("Invalid simulation grant");
      for (const [key, value] of grants) if (value.expiresAt <= now) grants.delete(key);
      if (grants.size >= 1000) throw new Error("Preview grant capacity exceeded");
      const token = randomBytes(32).toString("hex");
      grants.set(createHash("sha256").update(token).digest("hex"), {...grant, scopes:[...grant.scopes]});
      return token;
    },
    async consumeGrant(tokenDigest: string, requestDigest: string, now: number): Promise<SimulationGrant | null> {
      const grant = grants.get(tokenDigest);
      if (!grant) return null;
      if (grant.expiresAt <= now) { grants.delete(tokenDigest); return null; }
      if (grant.approvedRequestDigest !== requestDigest) return null;
      // No await between lookup and deletion: atomic within this process.
      grants.delete(tokenDigest);
      return grant;
    },
  };
}

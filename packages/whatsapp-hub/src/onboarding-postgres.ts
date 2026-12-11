import type { Database } from "../../store-postgres/src/db.js";
import type { Binding } from "./routing.js";
import { NumberOnboarding } from "./onboarding.js";
import { PostgresBindingRegistry } from "./binding-registry.js";
import { MetaCloud } from "./meta.js";

/** Trusted server composition; actor identity must be obtained from the session.
 * Database must use a restricted non-owner role without BYPASSRLS.
 */
export function createPostgresOnboarding(options: {
  db: Database;
  authorize: (actorId: string, tenantId: string) => Promise<boolean>;
  graphVersion: string;
  resolveToken: (binding: Binding) => Promise<string>;
  request?: typeof fetch;
}): NumberOnboarding {
  return new NumberOnboarding(
    options.authorize,
    new MetaCloud(options.graphVersion, options.resolveToken, options.request),
    new PostgresBindingRegistry(options.db),
  );
}

import type { Database } from "../../store-postgres/src/db.js";
import type { Binding } from "./routing.js";
import type { BindingRegistry } from "./onboarding.js";

/** Trusted server only, after authorization and provider verification.
 * Use a non-owner, non-BYPASSRLS role with SELECT and INSERT on bindings.
 */
export class PostgresBindingRegistry implements BindingRegistry {
  constructor(private readonly db: Database) {}
  async claim(b: Binding): Promise<boolean> {
    if (!b.tenantId || !/^\d+$/.test(b.wabaId) || !/^\d+$/.test(b.phoneId)) return false;
    return this.db.transaction(async tx => {
      await tx.query("select set_config('whatsapp_hub.tenant_id', $1, true)", [b.tenantId]);
      const result = await tx.query(
        "insert into whatsapp_hub.bindings (tenant_id,waba_id,phone_id) values ($1,$2,$3) on conflict (phone_id) do nothing returning phone_id",
        [b.tenantId,b.wabaId,b.phoneId],
      );
      return result.rows.length === 1;
    });
  }
}

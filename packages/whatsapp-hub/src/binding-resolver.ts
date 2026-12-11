import type { Database } from "../../store-postgres/src/db.js";
import type { Binding, BindingResolver } from "./routing.js";

/** Dedicated trusted routing connection; never reuse the tenant inbox pool.
 * Its role must have only the lookup policy and SELECT on bindings, not inbox access.
 */
export function postgresBindingResolver(db: Database): BindingResolver {
  return async (wabaId, phoneId) => {
    if (!/^\d+$/.test(wabaId) || !/^\d+$/.test(phoneId)) return [];
    return db.transaction(async tx => {
      await tx.query("select set_config('whatsapp_hub.lookup_waba', $1, true), set_config('whatsapp_hub.lookup_phone', $2, true)", [wabaId, phoneId]);
      const result = await tx.query<Binding>(
        'select tenant_id as "tenantId", waba_id as "wabaId", phone_id as "phoneId" from whatsapp_hub.bindings where waba_id=$1 and phone_id=$2',
        [wabaId, phoneId],
      );
      return result.rows;
    });
  };
}

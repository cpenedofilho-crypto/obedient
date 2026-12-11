import type { Database } from "../../store-postgres/src/db.js";
import type { Binding, BindingResolver, InboxStore, Inbound } from "./routing.js";
import { PostgresInbox } from "./postgres.js";

/** Bindings must come from a trusted server registry, never request input.
 * Database credentials must use a non-owner role without BYPASSRLS.
 */
export class TenantInbox implements InboxStore {
  constructor(private readonly db: Database, private readonly bindings: readonly Binding[] | BindingResolver) {}
  async insertOnce(event: Inbound): Promise<boolean> {
    const candidates = typeof this.bindings === "function" ? await this.bindings(event.wabaId, event.phoneId) : this.bindings;
    const matches = candidates.filter(b => b.phoneId === event.phoneId && b.wabaId === event.wabaId);
    if (matches.length !== 1 || matches[0]?.tenantId !== event.tenantId || !event.tenantId) {
      throw new Error("Unauthorized WhatsApp binding");
    }
    return this.db.transaction(async tx => {
      await tx.query("select set_config('whatsapp_hub.tenant_id', $1, true)", [event.tenantId]);
      const binding = await tx.query("select phone_id from whatsapp_hub.bindings where tenant_id=$1 and waba_id=$2 and phone_id=$3", [event.tenantId,event.wabaId,event.phoneId]);
      if (binding.rows.length !== 1) throw new Error("Inactive WhatsApp binding");
      return new PostgresInbox(tx).insertOnce(event);
    });
  }
}

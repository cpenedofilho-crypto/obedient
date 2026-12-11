import type { InboxStore, Inbound } from "./routing.js";
import type { Executor } from "../../store-postgres/src/db.js";

/** Executor must already be scoped to an authorized tenant in a transaction. */
export class PostgresInbox implements InboxStore {
  constructor(private readonly db: Executor) {}
  async insertOnce(e: Inbound): Promise<boolean> {
    const result = await this.db.query<{ message_id: string }>(
      "insert into whatsapp_hub.inbox (tenant_id,waba_id,phone_id,message_id,sender,event_timestamp,kind,text_body) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (tenant_id,phone_id,message_id) do nothing returning message_id",
      [e.tenantId,e.wabaId,e.phoneId,e.messageId,e.sender,e.timestamp,e.kind,e.textBody ?? null]
    );
    return result.rows.length === 1;
  }
}

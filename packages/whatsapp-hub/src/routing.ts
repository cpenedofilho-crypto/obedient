import { verifyWebhook } from "./webhook.js";

export interface Binding { tenantId: string; wabaId: string; phoneId: string }
export type BindingResolver = (wabaId: string, phoneId: string) => Promise<readonly Binding[]>;
export interface Inbound { tenantId: string; wabaId: string; phoneId: string; messageId: string; sender: string; timestamp: string; kind: string; textBody?: string }
export interface InboxStore {
  /** Must atomically insert using a unique (tenantId, phoneId, messageId) constraint. */
  insertOnce(event: Inbound): Promise<boolean>;
}
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => x !== null && typeof x === "object" && !Array.isArray(x) ? x as Obj : {};
const arr = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
const str = (x: unknown): string => typeof x === "string" ? x : "";

export async function ingest(raw: Uint8Array, signature: string | null, secret: string, bindings: readonly Binding[] | BindingResolver, store: InboxStore) {
  if (!verifyWebhook(raw, signature, secret)) return { status: 401, inserted: 0 };
  let payload: Obj;
  try { payload = obj(JSON.parse(Buffer.from(raw).toString("utf8"))); }
  catch { return { status: 400, inserted: 0 }; }
  if (payload.object !== "whatsapp_business_account") return { status: 400, inserted: 0 };
  const events: Inbound[] = [];
  for (const e of arr(payload.entry)) {
    const entry = obj(e), wabaId = str(entry.id);
    for (const c of arr(entry.changes)) {
      const change = obj(c);
      if (change.field !== "messages") continue;
      const value = obj(change.value), phoneId = str(obj(value.metadata).phone_number_id);
      const candidates = typeof bindings === "function" && wabaId && phoneId ? await bindings(wabaId, phoneId) : typeof bindings === "function" ? [] : bindings;
      const matches = candidates.filter(b => b.wabaId === wabaId && b.phoneId === phoneId && b.tenantId && wabaId && phoneId);
      const binding = matches[0];
      if (matches.length !== 1 || !binding) return { status: 403, inserted: 0 };
      for (const m of arr(value.messages)) {
        const msg = obj(m), messageId = str(msg.id), sender = str(msg.from), timestamp = str(msg.timestamp), kind = str(msg.type);
        if (!messageId || !sender || !timestamp || !kind) return { status: 400, inserted: 0 };
        events.push({ tenantId: binding.tenantId, wabaId, phoneId, messageId, sender, timestamp, kind, ...(kind === "text" && typeof obj(msg.text).body === "string" ? { textBody: str(obj(msg.text).body) } : {}) });
      }
    }
  }
  let inserted = 0;
  for (const event of events) if (await store.insertOnce(event)) inserted++;
  return { status: 200, inserted };
}

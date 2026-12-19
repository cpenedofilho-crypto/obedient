import type { Database } from "../../store-postgres/src/db.js";
import { ingest, type Binding, type BindingResolver, type Inbound } from "./routing.js";
import { TenantInbox } from "./tenant-store.js";
import { verifyChallenge } from "./webhook.js";

export interface ReceiverConfig {
  appSecret: string;
  verifyToken: string;
  bindings: readonly Binding[] | BindingResolver;
  db: Database;
  /** Optional scope for a monitored pilot: ignored signed events are not persisted. */
  shouldPersist?: (event: Inbound) => boolean;
}

/** Fetch-compatible handler; mount only on the dedicated webhook route. */
export function createReceiver(config: ReceiverConfig) {
  if (!config.appSecret || !config.verifyToken) throw new Error("Missing webhook configuration");
  const bindings = typeof config.bindings === "function" ? config.bindings : config.bindings.map(b => ({...b}));
  const inbox = new TenantInbox(config.db, bindings);
  const store = { insertOnce: async (event: Inbound) =>
    !config.shouldPersist || config.shouldPersist(event) ? inbox.insertOnce(event) : false };
  return async (request: Request): Promise<Response> => {
    if (request.method === "GET") {
      const p = new URL(request.url).searchParams;
      const challenge = verifyChallenge(p.get("hub.mode"), p.get("hub.verify_token"), p.get("hub.challenge"), config.verifyToken);
      return new Response(challenge ?? "", {status: challenge === null ? 403 : 200});
    }
    if (request.method !== "POST") return new Response(null, {status: 405, headers: {Allow:"GET, POST"}});
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, {status: 400});
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024 * 1024) {
          await reader.cancel();
          return new Response(null, {status: 413});
        }
        chunks.push(value);
      }
      const result = await ingest(Buffer.concat(chunks), request.headers.get("x-hub-signature-256"), config.appSecret, bindings, store);
      return new Response(null, {status: result.status});
    } catch {
      // Never disclose payloads, secrets or database errors; retry is safe via deduplication.
      return new Response(null, {status: 503});
    } finally { reader.releaseLock(); }
  };
}

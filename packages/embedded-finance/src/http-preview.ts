import { createFinanceGateway } from "./gateway.js";
type Gateway = ReturnType<typeof createFinanceGateway>;
// Mount only in a private preview host; grant issuance is not exposed here.
export function createFinanceHttpPreview(gateway: Gateway, bodyTimeoutMs = 5000) {
  if (!Number.isFinite(bodyTimeoutMs) || bodyTimeoutMs <= 0) throw new Error("Invalid body timeout");
  return async (request: Request): Promise<Response> => {
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {status,headers:{"content-type":"application/json","cache-control":"no-store"}});
    if (request.method !== "POST") return reply(405,{error:"Method not allowed"});
    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token) return reply(401,{error:"Not authorized"});
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return reply(415,{error:"Unsupported content type"});
    const reader = request.body?.getReader();
    if (!reader) return reply(400,{error:"Invalid request"});
    let size = 0;
    const chunks: Uint8Array[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), bodyTimeoutMs); });
    const cancel = () => { void reader.cancel().catch(() => {}); };
    try {
      while (true) {
        const part = await Promise.race([reader.read(), timeout]);
        if (part === null) { cancel(); return reply(408,{error:"Request timeout"}); }
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 16384) { cancel(); return reply(413,{error:"Request too large"}); }
        chunks.push(part.value);
      }
      clearTimeout(timer);
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) return reply(400,{error:"Invalid request"});
      const v = value as Record<string,unknown>;
      if (v.jsonrpc !== "2.0" || typeof v.method !== "string" || (typeof v.id !== "string" && typeof v.id !== "number")) return reply(400,{error:"Invalid request"});
      const result = await gateway(token,{jsonrpc:"2.0",id:v.id,method:v.method,...("params" in v ? {params:v.params} : {})});
      return reply(result?.error?.code === -32001 ? 403 : 200,result);
    } catch { return reply(400,{error:"Invalid or unavailable request"}); }
    finally { clearTimeout(timer); reader.releaseLock(); }
  };
}

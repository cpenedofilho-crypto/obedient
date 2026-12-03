// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Clock } from "@obedient/core";
import { type Database, comoUsuario } from "@obedient/store-postgres";
import type { Pedido, Resposta } from "./api.ts";
import type { WhatsAppPiloto } from "./whatsapp-piloto.ts";

export const WEBHOOK_META_PILOTO = "/api/whatsapp-piloto/meta";
const MIN = 60_000;
const JANELA = 24 * 60 * MIN;
const ID_NUM = /^[1-9][0-9]{5,31}$/;
const E164 = /^[1-9][0-9]{7,14}$/;
const WAMID = /^wamid\.[A-Za-z0-9_.=+-]{1,245}$/;
const OPERACAO = /^[a-f0-9]{64}$/;
type Status = "enviado" | "entregue" | "falhou";
const hmac = (segredo: string, conteudo: string | Uint8Array) => createHmac("sha256", segredo).update(conteudo).digest("hex");
const lista = (a: unknown): unknown[] => Array.isArray(a) ? a : [];
const objeto = (a: unknown): Record<string, unknown> => a !== null && typeof a === "object" && !Array.isArray(a) ? a as Record<string, unknown> : {};
function igual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function texto(status: number, body: string): Resposta {
  return { status, body, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } };
}

async function respostaMeta(r: Response) {
  const leitor = r.body?.getReader();
  if (!leitor) throw new Error("Resposta Meta sem conteúdo");
  const partes: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      total += value.length;
      if (total > 16 * 1024) throw new Error("Resposta Meta acima do limite");
      partes.push(value);
    }
    return objeto(JSON.parse(Buffer.concat(partes, total).toString("utf8")));
  } finally {
    await leitor.cancel().catch(() => {});
    leitor.releaseLock();
  }
}

export interface MetaPiloto {
  appSecret: string;
  verifyToken: string;
  accessToken: string;
  versao: string;
  wabaId: string;
  emissorId: string;
  titular: string;
  contato: string;
  fetch?: typeof fetch;
}

/** Uma linha e um contato de teste. Nunca herda números ou segredos da Bia ou da Loteria. */
export function configMetaPiloto(env: NodeJS.ProcessEnv): MetaPiloto | null {
  if (env.OBEDIENT_WHATSAPP_PILOTO !== "ligado") return null;
  if (env.OBEDIENT_AMBIENTE !== "homologacao" ||
      (env.RAILWAY_ENVIRONMENT_NAME && env.RAILWAY_ENVIRONMENT_NAME !== "homologacao"))
    throw new Error("OBEDIENT_WHATSAPP_PILOTO só pode rodar em homologação");
  const chave = (k: string) => env["OBEDIENT_WHATSAPP_" + k]?.trim() ?? "";
  const c = { appSecret: chave("APP_SECRET"), verifyToken: chave("VERIFY_TOKEN"), accessToken: chave("ACCESS_TOKEN"),
    versao: chave("GRAPH_VERSION"), wabaId: chave("WABA_ID"), emissorId: chave("PHONE_NUMBER_ID"),
    titular: chave("TITULAR"), contato: chave("CONTATO_TESTE") };
  if (!/^[a-f0-9]{32}$/i.test(c.appSecret) || !/^[A-Za-z0-9_-]{24,128}$/.test(c.verifyToken) ||
      !c.accessToken || !c.titular || !/^v[1-9][0-9]?\.0$/.test(c.versao) ||
      !ID_NUM.test(c.wabaId) || !ID_NUM.test(c.emissorId) || !E164.test(c.contato))
    throw new Error("Configuração incompleta ou inválida do WhatsApp de homologação");
  return c;
}

function chaves(c: MetaPiloto) {
  return { contato: hmac(c.appSecret, `contato:${c.wabaId}:${c.emissorId}:${c.contato}`),
    mensagem: (id: string) => hmac(c.appSecret, `mensagem:${c.wabaId}:${c.emissorId}:${id}`) };
}
function dataDoEvento(v: unknown, agora: number) {
  if (typeof v !== "string" || !/^[0-9]{10}$/.test(v)) return null;
  const t = Number(v) * 1000;
  return t > agora || t <= agora - JANELA ? null : new Date(t);
}

export function integrarMetaPiloto(c: MetaPiloto, db: Database, clock: Clock) {
  const k = chaves(c);
  const piloto: WhatsAppPiloto = {
    titular: c.titular, remetente: `${c.wabaId}:${c.emissorId}`,
    destinos: [{ id: "teste", nome: "Contato de teste do fundador", e164: "+" + c.contato }],
    gateway: {
      async enviar(p) {
        if (p.para !== "+" + c.contato || !OPERACAO.test(p.idOperacao)) throw new Error("destinatário fora do piloto");
        // A linha é reservada previamente pelo motor. Registra o destino apenas com opt-in atual
        // e margem de segurança antes de a janela expirar; não repete a chamada ao Graph.
        const r = await comoUsuario(db, c.titular, tx => tx.query(`
          update obedient.whatsapp_pilot_dispatches d set contact_key = $3
          where d.user_id = $1 and d.operation_key = $2 and d.contact_key is null and d.state = 'reservado'
            and exists (select 1 from obedient.whatsapp_pilot_opt_in o
              where o.user_id = $1 and o.contact_key = $3 and o.allowed and o.last_inbound > $4)
          returning d.mission_id`, [c.titular, p.idOperacao, k.contato, new Date(clock.now().getTime() - JANELA + MIN)]));
        if (!r.rows.length) throw new Error("WhatsApp de teste sem autorização, janela ou reserva válida");
        const resp = await (c.fetch ?? fetch)(`https://graph.facebook.com/${c.versao}/${c.emissorId}/messages`, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(9000),
          headers: { authorization: `Bearer ${c.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual",
            to: c.contato, type: "text", text: { body: p.texto, preview_url: false }, biz_opaque_callback_data: p.idOperacao }),
        });
        if (!resp.ok) { await resp.body?.cancel(); throw new Error("Meta não confirmou aceite"); }
        const a = await respostaMeta(resp);
        const mensagem = objeto(lista(a.messages)[0]).id;
        const alvo = objeto(lista(a.contacts)[0]).wa_id;
        if (typeof mensagem !== "string" || !WAMID.test(mensagem) || alvo !== c.contato) throw new Error("Aceite Meta sem identificação correspondente");
        const salvo = await comoUsuario(db, c.titular, tx => tx.query(`update obedient.whatsapp_pilot_dispatches set message_key = $3
          where user_id = $1 and operation_key = $2 and contact_key = $4 returning mission_id`,
          [c.titular, p.idOperacao, k.mensagem(mensagem), k.contato]));
        if (!salvo.rows.length) throw new Error("Aceite não registrado no piloto");
        return { idOperacao: p.idOperacao, idMensagem: mensagem };
      },
      async recibo(idOperacao, idMensagem) {
        if (!OPERACAO.test(idOperacao) || !WAMID.test(idMensagem)) return null;
        const { rows: [r] } = await comoUsuario(db, c.titular, tx => tx.query<{ webhook_status: Status }>(`
          select webhook_status from obedient.whatsapp_pilot_dispatches
          where user_id = $1 and operation_key = $2 and message_key = $3 and webhook_key = $3 and webhook_status is not null`,
          [c.titular, idOperacao, k.mensagem(idMensagem)]));
        return r ? { idOperacao, idMensagem, estado: r.webhook_status } : null;
      },
    },
  };

  async function webhook(p: Pedido) {
    if (p.method === "GET") {
      const q = new URLSearchParams(p.path.split("?")[1] ?? "");
      const desafio = q.get("hub.challenge") ?? "";
      return q.get("hub.mode") === "subscribe" && igual(q.get("hub.verify_token") ?? "", c.verifyToken) && /^[0-9]{1,32}$/.test(desafio)
        ? texto(200, desafio) : texto(403, "verificação inválida");
    }
    if (p.method !== "POST") return texto(405, "método não aceito");
    const ass = p.headers["x-hub-signature-256"] ?? "";
    if (!p.rawBody || !/^sha256=[a-f0-9]{64}$/.test(ass) || !igual(ass, "sha256=" + hmac(c.appSecret, p.rawBody)))
      return texto(403, "assinatura inválida");
    let body: Record<string, unknown>;
    try { body = objeto(JSON.parse(Buffer.from(p.rawBody).toString("utf8"))); } catch { return texto(400, "evento inválido"); }
    if (body.object !== "whatsapp_business_account") return texto(200, "ignorado");

    const agora = clock.now().getTime();
    await comoUsuario(db, c.titular, async tx => {
      for (const d of lista(body.entry)) {
        const e = objeto(d);
        if (e.id !== c.wabaId) continue;
        for (const troca of lista(e.changes)) {
          const change = objeto(troca), v = objeto(change.value);
          if (change.field !== "messages" || v.messaging_product !== "whatsapp" || objeto(v.metadata).phone_number_id !== c.emissorId) continue;
          for (const m of lista(v.messages)) {
            const msg = objeto(m), data = dataDoEvento(msg.timestamp, agora);
            if (msg.from !== c.contato || !data || typeof msg.id !== "string" || !WAMID.test(msg.id)) continue;
            const comando = msg.type === "text" ? objeto(msg.text).body : null;
            const allowed = comando === "ATIVAR PILOTO" ? true : comando === "PARAR PILOTO" ? false : null;
            // Não lê conversa histórica nem guarda corpo. Replays não estendem a janela;
            // em eventos no mesmo segundo, desativação vence.
            await tx.query(`insert into obedient.whatsapp_pilot_opt_in (user_id, contact_key, last_inbound, allowed)
              values ($1, $2, $3, coalesce($4::boolean, false))
              on conflict (user_id, contact_key) do update set
                last_inbound = excluded.last_inbound, allowed = coalesce($4::boolean, whatsapp_pilot_opt_in.allowed)
              where whatsapp_pilot_opt_in.last_inbound < excluded.last_inbound
                 or (whatsapp_pilot_opt_in.last_inbound = excluded.last_inbound and $4::boolean is false)`,
              [c.titular, k.contato, data, allowed]);
          }
          for (const item of lista(v.statuses)) {
            const s = objeto(item);
            const estado = s.status === "sent" ? "enviado" : s.status === "delivered" || s.status === "read" ? "entregue" : s.status === "failed" ? "falhou" : null;
            if (!estado || s.recipient_id !== c.contato || !dataDoEvento(s.timestamp, agora) ||
                typeof s.id !== "string" || !WAMID.test(s.id)) continue;
            const dados = s.biz_opaque_callback_data;
            // Sem campo opaco só aceitamos se já registramos o ID exato na resposta da Meta.
            if (dados !== undefined && (typeof dados !== "string" || !OPERACAO.test(dados))) continue;
            const msgKey = k.mensagem(s.id);
            await tx.query(`update obedient.whatsapp_pilot_dispatches set webhook_key = $4,
                webhook_status = case
                  when webhook_key is distinct from $4 then $5
                  when webhook_status = 'entregue' or $5 = 'entregue' then 'entregue'
                  when webhook_status = 'falhou' or $5 = 'falhou' then 'falhou'
                  else 'enviado' end
              where user_id = $1 and contact_key = $3
                and (($2::text is not null and operation_key = $2 and (message_key = $4 or message_key is null))
                  or ($2::text is null and message_key = $4))
                and (webhook_key = $4 or webhook_key is null or message_key = $4)`,
              [c.titular, dados ?? null, k.contato, msgKey, estado]);
          }
        }
      }
    });
    return texto(200, "ok");
  }
  return { piloto, webhook };
}

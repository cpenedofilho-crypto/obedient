// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { ManualClock } from "@obedient/core";
import { comoUsuario, missoesNaTransacao, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { type MetaPiloto, WEBHOOK_META_PILOTO, configMetaPiloto, integrarMetaPiloto } from "./whatsapp-meta.ts";
import { estadoWhatsApp, recibosWhatsApp } from "./whatsapp-piloto.ts";

let banco: BancoDeTeste;
before(async () => { banco = await bancoDeTeste(); });
after(() => banco?.fechar());
const clock = new ManualClock(new Date("2026-12-03T17:00:00Z"));
const config = {
  titular: "fundador-ficticio", contato: "15550100000", wabaId: "1111111", emissorId: "2222222", versao: "v27.0",
  appSecret: randomBytes(16).toString("hex"), verifyToken: randomBytes(24).toString("base64url"), accessToken: randomBytes(24).toString("base64url"),
} satisfies MetaPiloto;
const ts = (offset = 0) => String(clock.now().getTime() / 1000 + offset);
const evento = (value: Record<string, unknown>, meta: { waba?: string; emissor?: string } = {}) => ({
  object: "whatsapp_business_account", entry: [{ id: meta.waba ?? config.wabaId, changes: [{
    field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: meta.emissor ?? config.emissorId }, ...value },
  }] }],
});
const mensagem = (body: string, t = ts()) => ({ messages: [{ from: config.contato, id: "wamid.entrada", timestamp: t, type: "text", text: { body } }] });
function post(body: unknown, segredo = config.appSecret) {
  const rawBody = Buffer.from(JSON.stringify(body));
  return { method: "POST", path: WEBHOOK_META_PILOTO, body: rawBody.toString(), rawBody,
    headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", segredo).update(rawBody).digest("hex") } };
}
async function reservar(id: string) {
  return comoUsuario(banco.db, config.titular, async tx => {
    const m = await missoesNaTransacao(tx, motorNaTransacao(tx, { clock }), clock).criar(config.titular, "obedient", "Teste isolado.");
    await tx.query(`insert into obedient.whatsapp_pilot_dispatches (user_id, mission_id, approval_id, state, operation_key)
      values ($1,$2,'teste','reservado',$3)`, [config.titular, m.id, id]);
    return m.id;
  });
}

test("piloto é opt-in e a configuração recusa produção", () => {
  assert.equal(configMetaPiloto({}), null);
  assert.throws(() => configMetaPiloto({ OBEDIENT_WHATSAPP_PILOTO: "ligado", OBEDIENT_AMBIENTE: "homologacao", RAILWAY_ENVIRONMENT_NAME: "production" }), /só pode rodar em homologação/);
  assert.throws(() => configMetaPiloto({ OBEDIENT_WHATSAPP_PILOTO: "ligado", OBEDIENT_AMBIENTE: "homologacao" }), /incompleta/);
});

test("só envia após opt-in assinado na linha de teste e reconcilia recibos tardios sem reenvio", async () => {
  let chamadas = 0;
  const idOperacao = "a".repeat(64), idMensagem = "wamid.teste1";
  const id = await reservar(idOperacao);
  const a = integrarMetaPiloto({ ...config, fetch: async (url, req) => {
    chamadas++;
    assert.equal(String(url), "https://graph.facebook.com/v27.0/2222222/messages");
    assert.equal(req?.redirect, "error");
    const body = JSON.parse(String(req?.body));
    assert.equal(body.biz_opaque_callback_data, idOperacao);
    assert.equal(body.to, config.contato);
    assert.equal(body.text.body, "Uma mensagem fictícia.");
    return Response.json({ contacts: [{ wa_id: config.contato }], messages: [{ id: idMensagem }] });
  } }, banco.db, clock);
  const req = { idOperacao, para: "+" + config.contato, texto: "Uma mensagem fictícia." };
  const challenge = (token: string) => a.webhook({ method: "GET", path: WEBHOOK_META_PILOTO + "?hub.mode=subscribe&hub.challenge=1234&hub.verify_token=" + token, body: "", headers: {} });
  assert.equal((await challenge("errado")).status, 403);
  assert.equal((await challenge(config.verifyToken)).body, "1234");
  await assert.rejects(a.piloto.gateway.enviar(req), /sem autorização/);
  assert.equal((await a.webhook(post(evento(mensagem("ATIVAR PILOTO")), "falso"))).status, 403);
  await a.webhook(post(evento(mensagem("ATIVAR PILOTO"), { waba: "3333333" })));
  await a.webhook(post(evento(mensagem("ATIVAR PILOTO"), { emissor: "3333333" })));
  await a.webhook(post(evento(mensagem("ATIVAR PILOTO", ts(-86400)))));
  await assert.rejects(a.piloto.gateway.enviar(req), /sem autorização/);
  assert.equal(chamadas, 0);
  assert.equal((await a.webhook(post(evento(mensagem("ATIVAR PILOTO"))))).status, 200);
  assert.equal((await a.piloto.gateway.enviar(req)).idMensagem, idMensagem);
  await assert.rejects(a.piloto.gateway.enviar(req), /sem autorização/);
  assert.equal(chamadas, 1);
  assert.equal(await a.piloto.gateway.recibo(idOperacao, idMensagem), null);
  const status = (name: string, outro: Record<string, string | undefined> = {}) => ({ statuses: [{
    id: idMensagem, recipient_id: config.contato, timestamp: ts(), status: name,
    biz_opaque_callback_data: idOperacao, ...outro,
  }] });
  await a.webhook(post(evento(status("delivered", { id: "wamid.outro" }))));
  await a.webhook(post(evento(status("delivered", { recipient_id: "15550111111" }))));
  assert.equal(await a.piloto.gateway.recibo(idOperacao, idMensagem), null);
  await a.webhook(post(evento(status("sent", { biz_opaque_callback_data: undefined }))));
  assert.equal((await a.piloto.gateway.recibo(idOperacao, idMensagem))?.estado, "enviado");
  await a.webhook(post(evento(status("delivered"))));
  await a.webhook(post(evento(status("sent"))));
  assert.equal((await a.piloto.gateway.recibo(idOperacao, idMensagem))?.estado, "entregue");
  assert.equal(await estadoWhatsApp(banco.db, config.titular, id), "entregue");
  const painel = await comoUsuario(banco.db, config.titular, tx => recibosWhatsApp(tx, config.titular, [id]));
  assert.match(painel[id] ?? "", /confirmou a entrega/);
  assert.equal(await estadoWhatsApp(banco.db, "outro-usuario", id), null);
  await a.webhook(post(evento(mensagem("PARAR PILOTO"))));
  await a.webhook(post(evento(mensagem("ATIVAR PILOTO")))); // mesmo segundo: não reativa
  const outra = "b".repeat(64);
  await reservar(outra);
  await assert.rejects(a.piloto.gateway.enviar({ ...req, idOperacao: outra }), /sem autorização/);
  assert.equal(chamadas, 1);
});

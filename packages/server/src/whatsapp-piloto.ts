// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import type { Executor, ItemGovernado } from "@obedient/agent-orchestrator";
import type { EthicsEngine } from "@obedient/ethics-engine";
import { AGENTE } from "@obedient/integrations";
import { type Database, comoUsuario } from "@obedient/store-postgres";

export const SISTEMA_WHATSAPP = "whatsapp_piloto";
export const ENVIAR_WHATSAPP = "whatsapp_piloto.enviar";
export const CHAVE_WHATSAPP = `${SISTEMA_WHATSAPP}/${ENVIAR_WHATSAPP}`;
export const FINALIDADE_WHATSAPP = "integracao:whatsapp_piloto";
export const AVISO_IA = "Mensagem enviada pelo assistente de IA OBEDIENT.";
const DADOS = ["contacts", "comunicacoes"] as const;
const CODIGO = /^[a-z][a-z0-9_-]{1,31}$/;
const TELEFONE = /^\+[1-9][0-9]{7,14}$/;
const TEXTO = /^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u;

interface Destino { id: string; nome: string; e164: string }
type Estado = "reservado" | "aceito" | "enviado" | "entregue" | "falhou" | "incerto";
type Recibo = { idOperacao: string; idMensagem: string; estado: "enviado" | "entregue" | "falhou" };

/** Contrato para a infraestrutura de Coexistência: a janela/opt-in devem ser conferidos no gateway antes do efeito. */
export interface GatewayWhatsAppPiloto {
  enviar(p: { idOperacao: string; para: string; texto: string }): Promise<{ idOperacao: string; idMensagem: string }>;
  /** Só devolve evento autenticado e correlacionado pelo gateway; sem evento retorna null. */
  recibo(idOperacao: string, idMensagem: string): Promise<Recibo | null>;
}
export interface WhatsAppPiloto {
  titular: string;
  /** Identifica a credencial/número emissor no gateway; trocar invalida propostas pendentes. */
  remetente: string;
  destinos: readonly Destino[];
  gateway: GatewayWhatsAppPiloto;
}

export async function temWhatsApp(motor: EthicsEngine, piloto: WhatsAppPiloto, userId: string, agora: Date, agente: string) {
  return userId === piloto.titular && agente === AGENTE && piloto.destinos.some(destinoValido) &&
    (await motor.grants.list(userId)).some(g => g.agentId === agente && g.systemId === SISTEMA_WHATSAPP &&
      g.capability === ENVIAR_WHATSAPP && !g.revokedAt && g.expiresAt > agora) &&
    (await motor.consent.check(userId, FINALIDADE_WHATSAPP, DADOS)).ok;
}

const destinoValido = (d: Destino) => CODIGO.test(d.id) && TEXTO.test(d.nome) && d.nome.length <= 60 && TELEFONE.test(d.e164);

export async function configurarAutoridadeWhatsApp(motor: EthicsEngine, userId: string, ligar: boolean, agora: Date) {
  for (const g of await motor.grants.list(userId)) {
    if (g.systemId === SISTEMA_WHATSAPP && g.agentId === AGENTE && !g.revokedAt) await motor.grants.revoke(g.id, userId);
  }
  await motor.consent.revokePurpose(userId, FINALIDADE_WHATSAPP);
  if (!ligar) return;
  const expiresAt = new Date(agora.getTime() + 24 * 3600_000);
  await motor.grants.grant({ userId, agentId: AGENTE, systemId: SISTEMA_WHATSAPP, capability: ENVIAR_WHATSAPP,
    purpose: "Responder somente ao contato aprovado do WhatsApp de teste, com confirmação de cada mensagem.",
    limits: { maxRisk: "HIGH", autonomousUpTo: "LOW", maxAmount: null, amountField: null }, expiresAt }, userId);
  for (const categoria of DADOS) await motor.consent.give(userId, FINALIDADE_WHATSAPP, categoria, { expiresAt });
}

export function ferramentaWhatsApp(p: WhatsAppPiloto): ItemGovernado {
  const destinos = p.destinos.filter(destinoValido);
  return {
    chave: CHAVE_WHATSAPP, sistema: SISTEMA_WHATSAPP, ferramenta: ENVIAR_WHATSAPP,
    risco: "HIGH", categoria: "COMMUNICATION", dadosPessoais: DADOS, finalidade: FINALIDADE_WHATSAPP,
    definicao: {
      name: "whatsapp_piloto_enviar",
      description: "Propõe uma mensagem de WhatsApp de homologação a um contato autorizado. Não invente destinatário e não use o número como código. Uma ação por missão. Envio só confirma com recibo do gateway; aceito não significa enviado ou entregue.",
      input_schema: {
        type: "object", additionalProperties: false, required: ["destinatario", "texto"],
        properties: {
          destinatario: { type: "string", enum: destinos.map(d => d.id), description: "Código autorizado do destinatário, indicado pela pessoa." },
          texto: { type: "string", minLength: 1, maxLength: 500, description: "Corpo em uma linha; o servidor adiciona a identificação e o aviso de IA." },
        },
      },
    },
  };
}

function localizar(p: WhatsAppPiloto, id: unknown) {
  if (typeof id !== "string" || !CODIGO.test(id)) return null;
  const lista = p.destinos.filter(d => d.id === id);
  const d = lista[0];
  return lista.length === 1 && d && destinoValido(d) ? d : null;
}

function derivar(p: WhatsAppPiloto, d: Destino) {
  return createHash("sha256").update(JSON.stringify([p.titular, p.remetente, d.id, d.nome, d.e164])).digest("hex");
}

export function prepararWhatsApp(p: WhatsAppPiloto, args: Record<string, unknown>, identificacao: string | null) {
  const d = localizar(p, args.destinatario);
  const texto = typeof args.texto === "string" ? args.texto.trim() : "";
  if (!d || !identificacao || !TEXTO.test(identificacao) || identificacao.length > 200 ||
      !texto || texto.length > 500 || !TEXTO.test(texto) ||
      Object.keys(args).some(k => k !== "destinatario" && k !== "texto")) return null;
  return { destinatario: d.id, destino_confirmado: `${d.nome} · final ${d.e164.slice(-4)}`, vinculo: derivar(p, d), texto, identificacao, aviso_ia: AVISO_IA };
}

const ESTADO_COM_RECIBO = "case when message_key = webhook_key and webhook_status is not null then webhook_status else state end";

export async function recibosWhatsApp(tx: import("@obedient/store-postgres").Executor, userId: string, ids: readonly string[]) {
  if (!ids.length) return {};
  const { rows } = await tx.query<{ mission_id: string; state: Estado }>(`select mission_id, ${ESTADO_COM_RECIBO} as state
    from obedient.whatsapp_pilot_dispatches where user_id = $1 and mission_id = any($2::text[])`, [userId, ids]);
  return Object.fromEntries(rows.map(r => [r.mission_id, desfechoWhatsApp(r.state).explicacao]));
}

export async function estadoWhatsApp(db: Database, userId: string, missionId: string): Promise<Estado | null> {
  return comoUsuario(db, userId, async tx => {
    const r = await tx.query<{ state: Estado }>(`select ${ESTADO_COM_RECIBO} as state from obedient.whatsapp_pilot_dispatches where user_id = $1 and mission_id = $2`, [userId, missionId]);
    return r.rows[0]?.state ?? null;
  });
}

export function executorWhatsApp(p: WhatsAppPiloto, db: Database, userId: string, antesDoEfeito: () => Promise<boolean>): Executor {
  return async (sistema, ferramenta, args, execucao) => {
    const d = localizar(p, args.destinatario);
    const { approvalId, correlationId: missionId } = execucao ?? {};
    const ident = typeof args.identificacao === "string" ? args.identificacao : null;
    const normal = prepararWhatsApp(p, { destinatario: args.destinatario, texto: args.texto }, ident);
    if (sistema !== SISTEMA_WHATSAPP || ferramenta !== ENVIAR_WHATSAPP || p.titular !== userId || !d || !approvalId || !missionId ||
        !normal || Object.keys(args).length !== Object.keys(normal).length ||
        Object.entries(normal).some(([k, v]) => args[k] !== v)) throw new Error("WhatsApp: autorização ou destinatário mudou");
    const idOperacao = createHash("sha256").update(`whatsapp-piloto:${userId}:${missionId}:${approvalId}`).digest("hex");
    const reserva = await comoUsuario(db, userId, tx => tx.query(
      "insert into obedient.whatsapp_pilot_dispatches (user_id, mission_id, approval_id, state, operation_key) values ($1,$2,$3,'reservado',$4) on conflict do nothing returning mission_id",
      [userId, missionId, approvalId, idOperacao],
    ));
    if (!reserva.rows.length) throw new Error("WhatsApp: já existe uma tentativa nesta missão; não reenviar");
    const estado = async (e: Estado) => comoUsuario(db, userId, tx => tx.query(
      "update obedient.whatsapp_pilot_dispatches set state = $4 where user_id = $1 and mission_id = $2 and approval_id = $3 returning mission_id",
      [userId, missionId, approvalId, e],
    ));
    if (!(await antesDoEfeito())) { await estado("falhou"); throw new Error("WhatsApp: missão ou autorização não está mais ativa"); }
    let idMensagem: string;
    try {
      const r = await p.gateway.enviar({ idOperacao, para: d.e164, texto: `${normal.texto}\n\n${normal.identificacao}\n${AVISO_IA}` });
      if (r.idOperacao !== idOperacao || !/^[A-Za-z0-9._=:-]{1,250}$/.test(r.idMensagem)) throw new Error();
      idMensagem = r.idMensagem;
    } catch {
      await estado("incerto");
      throw new Error("WhatsApp: gateway não confirmou o aceite; confira sem reenviar");
    }
    const recibo = await p.gateway.recibo(idOperacao, idMensagem).catch(() => null);
    const confirmacao = recibo?.idOperacao === idOperacao && recibo.idMensagem === idMensagem &&
      (recibo.estado === "enviado" || recibo.estado === "entregue" || recibo.estado === "falhou") ? recibo.estado : "aceito";
    if (!(await estado(confirmacao)).rows.length) throw new Error("WhatsApp: não foi possível registrar o recibo");
    return { estado: confirmacao, aviso: confirmacao === "aceito" ? "Aceito pelo gateway; envio e entrega não confirmados." : null };
  };
}

export function desfechoWhatsApp(e: Estado | null) {
  if (e === "entregue") return { tipo: "feito" as const, explicacao: "O WhatsApp confirmou a entrega da mensagem." };
  if (e === "enviado") return { tipo: "feito" as const, explicacao: "O WhatsApp confirmou o envio; a entrega ainda não foi confirmada." };
  if (e === "aceito") return { tipo: "nao_sei" as const, explicacao: "O gateway aceitou a mensagem, mas o WhatsApp ainda não confirmou o envio. Não reenvie sem conferir." };
  if (e === "incerto" || e === "reservado") return { tipo: "nao_sei" as const, explicacao: "Não foi possível confirmar o envio. Confira antes de tentar novamente." };
  return { tipo: "nao_consegui" as const, explicacao: "Não houve confirmação de envio pelo WhatsApp." };
}

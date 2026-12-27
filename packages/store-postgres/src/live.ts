// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// As chamadas do OBEDIENT Live no banco (0027), sempre na transação da pessoa (comoUsuario). O dinheiro
// é do Intelligence Economy (economia.ts): aqui a chamada e a reserva entram e saem juntas, no mesmo commit.

import type { Executor } from "./db.ts";
import { PgEconomyBudget } from "./economia.ts";

export type EstadoLive = "despachada" | "ativa" | "encerrada" | "recusada" | "incerta";

export interface ChamadaLive {
  id: string;
  tenant: string;
  grantId: string;
  proposalId: string;
  modelo: string;
  estado: EstadoLive;
  motivo: string | null;
  providerSessionId: string | null;
  /** Até quando o provedor manteria a sessão aberta, se ele disse. */
  providerExpiraEm: Date | null;
  despachadaEm: Date;
  terminadaEm: Date | null;
  cameraUsada: boolean;
  reservadoMicros: number;
  estimadoMicros: number | null;
  confirmadoMicros: number | null;
  faturadoMicros: number | null;
  uso: Record<string, number> | null;
  medidas: Record<string, unknown> | null;
  conciliadaEm: Date | null;
}

interface Linha {
  id: string;
  tenant_id: string;
  grant_id: string;
  proposal_id: string;
  modelo: string;
  estado: EstadoLive;
  motivo: string | null;
  provider_session_id: string | null;
  provider_expira_em: string | Date | null;
  despachada_em: string | Date;
  terminada_em: string | Date | null;
  camera_usada: boolean;
  reservado_micros: string | number;
  estimado_micros: string | number | null;
  confirmado_micros: string | number | null;
  faturado_micros: string | number | null;
  uso: Record<string, number> | null;
  medidas: Record<string, unknown> | null;
  conciliada_em: string | Date | null;
}

const num = (v: string | number | null) => (v === null ? null : Number(v));
const data = (v: string | Date | null) => (v === null ? null : new Date(v));
const paraChamada = (r: Linha): ChamadaLive => ({
  id: r.id,
  tenant: r.tenant_id,
  grantId: r.grant_id,
  proposalId: r.proposal_id,
  modelo: r.modelo,
  estado: r.estado,
  motivo: r.motivo,
  providerSessionId: r.provider_session_id,
  providerExpiraEm: data(r.provider_expira_em),
  despachadaEm: new Date(r.despachada_em),
  terminadaEm: data(r.terminada_em),
  cameraUsada: r.camera_usada,
  reservadoMicros: Number(r.reservado_micros),
  estimadoMicros: num(r.estimado_micros),
  confirmadoMicros: num(r.confirmado_micros),
  faturadoMicros: num(r.faturado_micros),
  uso: r.uso,
  medidas: r.medidas,
  conciliadaEm: data(r.conciliada_em),
});

export interface OrcamentoLive {
  limiteMicros: number;
  gastoMicros: number;
  disponivelMicros: number;
}

export class PgLive {
  private readonly orcamento: PgEconomyBudget;
  constructor(
    private readonly tx: Executor,
    private readonly userId: string,
  ) {
    this.orcamento = new PgEconomyBudget(tx);
  }

  async listar(): Promise<ChamadaLive[]> {
    const { rows } = await this.tx.query<Linha>("select * from obedient.live_sessions where user_id = $1 order by despachada_em desc, id", [this.userId]);
    return rows.map(paraChamada);
  }

  async obter(id: string): Promise<ChamadaLive | null> {
    const { rows } = await this.tx.query<Linha>("select * from obedient.live_sessions where user_id = $1 and id = $2", [this.userId, id]);
    return rows[0] ? paraChamada(rows[0]) : null;
  }

  /** A chamada que impede outra: em andamento, ou com o consumo ainda por conciliar. */
  async emAberto(): Promise<ChamadaLive | null> {
    const { rows } = await this.tx.query<Linha>("select * from obedient.live_sessions where user_id = $1 and estado in ('despachada', 'ativa', 'incerta')", [this.userId]);
    return rows[0] ? paraChamada(rows[0]) : null;
  }

  /** Trava a linha do orçamento (serializa as chamadas entre processos). Null: o operador não abriu o orçamento. */
  async lerOrcamento(tenant: string): Promise<OrcamentoLive | null> {
    const { rows } = await this.tx.query<{ limit_micros: string; spent_micros: string }>("select limit_micros, spent_micros from obedient.economy_budgets where user_id = $1 and tenant_id = $2", [this.userId, tenant]);
    if (!rows[0]) return null;
    return { limiteMicros: Number(rows[0].limit_micros), gastoMicros: Number(rows[0].spent_micros), disponivelMicros: await this.orcamento.remaining(tenant) };
  }

  abrirOrcamento(tenant: string, limiteMicros: number): Promise<void> {
    return this.orcamento.configure(tenant, limiteMicros);
  }

  /** Abre o orçamento se ainda não existir. O que já existe fica como está: o teto não muda nem volta a encher. */
  async garantirOrcamento(tenant: string, limiteMicros: number): Promise<void> {
    await this.tx.query("insert into obedient.economy_budgets (user_id, tenant_id, limit_micros) values ($1, $2, $3) on conflict do nothing", [this.userId, tenant, limiteMicros]);
  }

  /** Reserva e registro da chamada, antes de qualquer pedido ao provedor. */
  async despachar(c: { id: string; tenant: string; grantId: string; proposalId: string; modelo: string; reservaMicros: number; em: Date }): Promise<void> {
    await this.orcamento.reserve(c.tenant, c.id, c.reservaMicros);
    await this.tx.query(
      `insert into obedient.live_sessions (id, user_id, tenant_id, grant_id, proposal_id, modelo, estado, despachada_em, reservado_micros)
       values ($1, $2, $3, $4, $5, $6, 'despachada', $7, $8)`,
      [c.id, this.userId, c.tenant, c.grantId, c.proposalId, c.modelo, c.em, c.reservaMicros],
    );
  }

  /** Guarda o id do provedor assim que ele chega: sem ele, um reinício não teria como encerrar. */
  async identificar(id: string, providerSessionId: string): Promise<void> {
    await this.uma("update obedient.live_sessions set provider_session_id = $3 where user_id = $1 and id = $2 and estado = 'despachada' returning id", [this.userId, id, providerSessionId]);
  }

  async ativar(id: string, em: Date): Promise<void> {
    await this.uma("update obedient.live_sessions set estado = 'ativa', ativa_em = $3 where user_id = $1 and id = $2 and estado = 'despachada' returning id", [this.userId, id, em]);
  }

  async anotarValidade(id: string, expiraEm: Date): Promise<void> {
    await this.tx.query("update obedient.live_sessions set provider_expira_em = $3 where user_id = $1 and id = $2", [this.userId, id, expiraEm]);
  }

  async marcarCamera(id: string): Promise<void> {
    await this.tx.query("update obedient.live_sessions set camera_usada = true where user_id = $1 and id = $2", [this.userId, id]);
  }

  /** O provedor disse não antes de criar a sessão: nada foi consumido, a reserva volta. */
  async recusar(id: string, motivo: string, em: Date): Promise<void> {
    const c = await this.uma("update obedient.live_sessions set estado = 'recusada', motivo = $3, terminada_em = $4, estimado_micros = 0, provider_session_id = null where user_id = $1 and id = $2 and estado = 'despachada' returning tenant_id", [this.userId, id, motivo, em]);
    await this.orcamento.release(c.tenant_id, id);
  }

  /** Fechamento com o uso confirmado pelo provedor: a reserva vira gasto. */
  async encerrar(id: string, f: { motivo: string; em: Date; estimadoMicros: number; confirmadoMicros: number; uso: Record<string, number> }): Promise<void> {
    const c = await this.uma(
      `update obedient.live_sessions set estado = 'encerrada', motivo = $3, terminada_em = $4, estimado_micros = $5, confirmado_micros = $6, uso = $7::jsonb, provider_session_id = null
        where user_id = $1 and id = $2 and estado in ('despachada', 'ativa') returning tenant_id`,
      [this.userId, id, f.motivo, f.em, f.estimadoMicros, f.confirmadoMicros, JSON.stringify(f.uso)],
    );
    await this.orcamento.settle(c.tenant_id, id, f.confirmadoMicros);
  }

  /** Não dá para saber quanto custou: a reserva inteira fica presa e nada novo começa até conciliar. */
  async deixarIncerta(id: string, motivo: string, em: Date, estimadoMicros: number): Promise<void> {
    await this.uma("update obedient.live_sessions set estado = 'incerta', motivo = $3, terminada_em = $4, estimado_micros = $5 where user_id = $1 and id = $2 and estado in ('despachada', 'ativa') returning id", [this.userId, id, motivo, em, estimadoMicros]);
  }

  /** O provedor confirmou o uso DEPOIS de a chamada ficar incerta: a reserva vira gasto e outra pode começar. */
  async confirmarDepois(id: string, f: { em: Date; confirmadoMicros: number; uso: Record<string, number> }): Promise<void> {
    const c = await this.uma(
      `update obedient.live_sessions set estado = 'encerrada', terminada_em = $3, confirmado_micros = $4, uso = $5::jsonb, provider_session_id = null
        where user_id = $1 and id = $2 and estado = 'incerta' returning tenant_id`,
      [this.userId, id, f.em, f.confirmadoMicros, JSON.stringify(f.uso)],
    );
    await this.orcamento.settle(c.tenant_id, id, f.confirmadoMicros);
  }

  /**
   * O operador digita o que a fatura do provedor mostra. Numa chamada incerta, é isso que solta a
   * reserva. Numa já confirmada, só a diferença para MAIS entra no gasto: o teto nunca afrouxa.
   */
  async conciliar(id: string, faturadoMicros: number, por: string, em: Date): Promise<ChamadaLive> {
    if (!Number.isSafeInteger(faturadoMicros) || faturadoMicros < 0) throw new Error("valor faturado inválido");
    const c = await this.obter(id);
    if (!c || (c.estado !== "incerta" && c.estado !== "encerrada")) throw new Error("chamada inexistente ou ainda em andamento");
    if (c.conciliadaEm) throw new Error("chamada já conciliada");
    await this.uma(
      `update obedient.live_sessions set estado = 'encerrada', faturado_micros = $3, conciliada_em = $4, conciliada_por = $5, provider_session_id = null
        where user_id = $1 and id = $2 and conciliada_em is null returning id`,
      [this.userId, id, faturadoMicros, em, por],
    );
    if (c.estado === "incerta") await this.orcamento.settle(c.tenant, id, faturadoMicros);
    else if (faturadoMicros > (c.confirmadoMicros ?? 0)) {
      await this.orcamento.reserve(c.tenant, `${id}:ajuste`, 0);
      await this.orcamento.settle(c.tenant, `${id}:ajuste`, faturadoMicros - (c.confirmadoMicros ?? 0));
    }
    return (await this.obter(id))!;
  }

  async medir(id: string, medidas: Record<string, unknown>): Promise<boolean> {
    const { rows } = await this.tx.query("update obedient.live_sessions set medidas = $3::jsonb where user_id = $1 and id = $2 and medidas is null returning id", [this.userId, id, JSON.stringify(medidas)]);
    return rows.length > 0;
  }

  private async uma(sql: string, params: unknown[]): Promise<{ tenant_id: string }> {
    const { rows } = await this.tx.query<{ tenant_id: string }>(sql, params);
    if (!rows[0]) throw new Error("a chamada mudou de estado");
    return rows[0];
  }
}

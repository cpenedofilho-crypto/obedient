// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { apiCatalog, triarApiCandidata, type ContextoTriagemApi, type RevisaoApi } from "./index.ts";

const t = 1_800_000_000_000;
const pedido = { apiId: "viacep", capacidade: "address", missaoId: "m-1" };
const revisao: RevisaoApi = {
  apiId: pedido.apiId, capacidade: pedido.capacidade, responsavel: "revisor-teste",
  revisadoEmMs: t - 1, expiraEmMs: t + 1, usoComercial: "permitido",
  termosUrl: "https://exemplo.invalid/termos", limitesUrl: "https://exemplo.invalid/limites",
  disponivelEmHomologacao: true, dados: "somente-publicos", metodo: "GET", risco: "LOW",
  maxChamadasPorMinuto: 3, custoMaximoPorChamadaCentavos: 2, orcamentoMissaoCentavos: 10,
};
const ctx: ContextoTriagemApi = {
  ambiente: "homologacao", agoraMs: t,
  principal: { organizationId: "org-a", id: "p-1", tipo: "user", permissoes: ["api-hub:viacep:address:read"], riscoMaximo: "LOW" },
  uso: { organizationId: "org-a", principalId: "p-1", ...pedido, minuto: t / 60_000,
    chamadasNoMinuto: 2, gastoMissaoCentavos: 8 },
};
const bloqueada = (motivo: string) => ({ estado: "bloqueada", motivo, executavel: false });

test("catálogo não libera candidatas e resultado elegível não é executável", () => {
  assert.ok(apiCatalog.every(x => x.status === "pending-review"));
  assert.deepEqual(triarApiCandidata(pedido, null, ctx), bloqueada("revisao_pendente"));
  assert.deepEqual(triarApiCandidata(pedido, revisao, ctx), {
    estado: "elegivel_homologacao", executavel: false, permissao: "api-hub:viacep:address:read", risco: "LOW",
  });
  assert.deepEqual(triarApiCandidata(pedido, revisao, { ...ctx, ambiente: "production" }), bloqueada("somente_homologacao"));
  assert.deepEqual(triarApiCandidata({ ...pedido, capacidade: "company" }, revisao, ctx), bloqueada("candidata_desconhecida"));
});

test("revisão humana é específica, verificável e vence mesmo no limite exato", () => {
  for (const patch of [
    { expiraEmMs: t }, { revisadoEmMs: t + 1 }, { responsavel: " " }, { apiId: "brasilapi" },
    { termosUrl: "http://exemplo.invalid" }, { limitesUrl: "https://user:pass@exemplo.invalid" },
  ]) assert.deepEqual(triarApiCandidata(pedido, { ...revisao, ...patch }, ctx), bloqueada("revisao_invalida"));
  assert.deepEqual(triarApiCandidata(pedido, { ...revisao, usoComercial: "nao-verificado" }, ctx), bloqueada("uso_comercial_nao_confirmado"));
  assert.deepEqual(triarApiCandidata(pedido, { ...revisao, disponivelEmHomologacao: false }, ctx), bloqueada("disponibilidade_nao_confirmada"));
  assert.deepEqual(triarApiCandidata(pedido, { ...revisao, dados: "pessoais" }, ctx), bloqueada("dados_ou_metodo_nao_permitidos"));
});

test("não aceita curingas, outra capacidade nem risco acima do principal", () => {
  for (const permissao of ["*", "api-hub:viacep:*:read", "api-hub:brasilapi:address:read"]) {
    assert.deepEqual(triarApiCandidata(pedido, revisao, { ...ctx, principal: { ...ctx.principal, permissoes: [permissao] } }), bloqueada("sem_permissao_especifica"));
  }
  assert.deepEqual(triarApiCandidata(pedido, { ...revisao, risco: "MEDIUM" }, ctx), bloqueada("risco_acima_do_limite"));
});

test("cotas exigem escopo e minuto exatos e recusam saldo ou contagem inválida", () => {
  for (const patch of [
    { organizationId: "org-b" }, { principalId: "p-2" }, { apiId: "brasilapi" },
    { capacidade: "company" }, { missaoId: "m-2" }, { minuto: ctx.uso.minuto - 1 },
    { chamadasNoMinuto: -1 }, { gastoMissaoCentavos: Infinity }, { gastoMissaoCentavos: 0.5 },
  ]) assert.deepEqual(triarApiCandidata(pedido, revisao, { ...ctx, uso: { ...ctx.uso, ...patch } }), bloqueada("cotas_invalidas"));
  assert.deepEqual(triarApiCandidata(pedido, revisao, { ...ctx, uso: { ...ctx.uso, chamadasNoMinuto: 3 } }), bloqueada("limite_de_chamadas"));
  assert.deepEqual(triarApiCandidata(pedido, revisao, { ...ctx, uso: { ...ctx.uso, gastoMissaoCentavos: 9 } }), bloqueada("limite_de_custo"));
  assert.deepEqual(triarApiCandidata(pedido, { ...revisao, custoMaximoPorChamadaCentavos: 0 }, { ...ctx, uso: { ...ctx.uso, gastoMissaoCentavos: 11 } }), bloqueada("limite_de_custo"));
});

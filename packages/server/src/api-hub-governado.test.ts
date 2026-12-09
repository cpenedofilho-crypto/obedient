// SPDX-License-Identifier: AGPL-3.0-only
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { comoUsuario, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { criarChamadaApiHubPiloto, itensApiHubPiloto, SISTEMA_API_HUB, type ConfigApiHubPiloto } from "./api-hub-governado.ts";

const clock = new ManualClock(new Date("2026-12-03T15:00:00Z"));
const ms = clock.now().getTime();
let banco: BancoDeTeste;
before(async () => { banco = await bancoDeTeste(); });
after(async () => banco?.fechar());

const cfg: ConfigApiHubPiloto = {
  ambiente: "homologacao", usuarios: new Set(["teste-api"]),
  revisoes: [{ apiId: "bcb", capacidade: "economics", responsavel: "revisor-teste",
    revisadoEmMs: ms - 1, expiraEmMs: ms + 120_000, usoComercial: "permitido",
    termosUrl: "https://exemplo.invalid/termos", limitesUrl: "https://exemplo.invalid/limites",
    disponivelEmHomologacao: true, dados: "somente-publicos", metodo: "GET", risco: "LOW",
    maxChamadasPorMinuto: 1, custoMaximoPorChamadaCentavos: 0, orcamentoMissaoCentavos: 0 }],
};
const usuario = "teste-api", agente = "obedient";
const motor = <T>(f: (m: ReturnType<typeof motorNaTransacao>) => Promise<T>) =>
  comoUsuario(banco.db, usuario, tx => f(motorNaTransacao(tx, { clock })));

test("sem opt-in ou revisão, a ferramenta correspondente nem entra no catálogo", () => {
  assert.deepEqual(itensApiHubPiloto(undefined, usuario), []);
  assert.deepEqual(itensApiHubPiloto(cfg, "outro"), []);
  assert.deepEqual(itensApiHubPiloto(cfg, usuario).map(x => x.ferramenta), ["meta_selic"]);
});

test("Ethics, grant exato, revisão e cota persistente são exigidos antes da rede", async () => {
  let chamadas = 0;
  const nova = (missaoId = "mis-1") => criarChamadaApiHubPiloto({
    cfg, db: banco.db, clock, userId: usuario, agentId: agente, missaoId,
    http: async () => {
      chamadas++;
      return new Response(JSON.stringify([{ data: "01/12/2026", valor: "10.25" }]), { headers: { "content-type": "application/json" } });
    },
  });
  const dar = (capability: string) => motor(m => m.grants.grant({
    userId: usuario, agentId: agente, systemId: SISTEMA_API_HUB, capability, purpose: "Dados públicos",
    limits: { maxRisk: "LOW", autonomousUpTo: "LOW", maxAmount: null, amountField: null },
    expiresAt: new Date(ms + 240_000),
  }, usuario));

  assert.equal((await nova()("meta_selic", {})).status, "denied");
  assert.equal(chamadas, 0);
  const g = await dar("meta_*");
  assert.equal((await nova()("meta_selic", {})).motivo, "api_hub_sem_grant_exato");
  assert.equal(chamadas, 0);
  await motor(m => m.grants.revoke(g.id, usuario));
  const exato = await dar("meta_selic");
  assert.equal((await nova()("meta_selic", { url: "https://exemplo.invalid" })).motivo, "api_hub_argumentos_invalidos");
  assert.equal(chamadas, 0);
  const primeiro = await nova()("meta_selic", {});
  assert.equal(primeiro.status, "succeeded", primeiro.motivo ?? "");
  assert.equal((primeiro.resultado as { conteudo_externo?: { percentualAoAno?: number } }).conteudo_externo?.percentualAoAno, 10.25);
  assert.equal((await nova("outra-missao")("meta_selic", {})).motivo, "api_hub_limite_de_chamadas");
  assert.equal(chamadas, 1);
  const trilha = await motor(m => m.audit.forUser(usuario));
  assert.equal(trilha.filter(x => x.event === "api_hub.consulta_reservada" && x.grantId === exato.id).length, 1);
  await motor(m => m.grants.revoke(exato.id, usuario));
  assert.equal((await nova()("meta_selic", {})).status, "denied");
  assert.equal(chamadas, 1);
});

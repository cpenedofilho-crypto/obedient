// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import type { AuditInput } from "@obedient/ethics-engine";
import { comoUsuario, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { agendarMissoes } from "./agendador.ts";
import { EVENTO_RAJADA_WHATSAPP, JANELA_RAJADA_MS, observacaoWhatsAppAtiva, observarRajadaWhatsApp } from "./guardian-whatsapp.ts";
import { textoDaAtividade } from "./painel.ts";

let b: BancoDeTeste;
before(async () => { b = await bancoDeTeste(); });
after(async () => { await b?.fechar(); });

async function registrar(clock: ManualClock, userId: string, proposalId: string, campos: Partial<AuditInput> = {}) {
  await comoUsuario(b.db, userId, async tx => {
    await motorNaTransacao(tx, { clock }).audit.record({ userId, proposalId,
      actor: "agent:obedient", outcome: "executed", event: "proposal.execute",
      systemId: "whatsapp_piloto", tool: "whatsapp_piloto.enviar", ...campos });
  });
}

const instante = () => new ManualClock(new Date("2026-12-04T20:00:00.000Z"));

it("só liga explicitamente em homologação com piloto Meta", () => {
  const env = { OBEDIENT_AMBIENTE: "homologacao", OBEDIENT_GUARDIAN_WHATSAPP: "observacao" };
  assert.equal(observacaoWhatsAppAtiva({}, true), false);
  assert.equal(observacaoWhatsAppAtiva(env, false), false);
  assert.equal(observacaoWhatsAppAtiva({ ...env, OBEDIENT_AMBIENTE: "producao" }, true), false);
  assert.equal(observacaoWhatsAppAtiva(env, true), true);
});

it("alerta uma vez com três execuções distintas, no titular; não chama ferramentas, muda permissões ou altera a cadeia", async () => {
  const clock = instante();
  const u = "guardiao-titular";
  await registrar(clock, u, "m1");
  await registrar(clock, u, "m1");
  await registrar(clock, u, "negada", { outcome: "denied" });
  await registrar(clock, u, "incerta", { outcome: "failed" });
  await registrar(clock, u, "outra", { tool: "outro.enviar" });
  await registrar(clock, u, "outra-origem", { systemId: "outro" });
  await registrar(clock, "guardiao-outra", "privada");
  await registrar(clock, u, "m2");
  assert.equal(await observarRajadaWhatsApp(b.db, u, clock), false);
  clock.advance(JANELA_RAJADA_MS - 1);
  await registrar(clock, u, "m3");
  const voltas = await Promise.all([observarRajadaWhatsApp(b.db, u, clock), observarRajadaWhatsApp(b.db, u, clock)]);
  assert.equal(voltas.filter(Boolean).length, 1);
  assert.equal(await observarRajadaWhatsApp(b.db, "guardiao-outra", clock), false);
  await comoUsuario(b.db, u, async tx => {
    const m = motorNaTransacao(tx, { clock });
    const alertas = (await m.audit.forUser(u)).filter(e => e.event === EVENTO_RAJADA_WHATSAPP);
    assert.equal(alertas.length, 1);
    assert.equal(alertas[0]!.proposalId, undefined);
    assert.match(textoDaAtividade(alertas[0]!).texto, /nenhum envio foi bloqueado/);
    assert.equal(await m.audit.verify(u), true);
    assert.deepEqual(await m.grants.list(u), []);
    assert.equal(await m.stop.blockingScope(u), null);
    const externo = await tx.query("select seq from obedient.audit_log where user_id = $1", ["guardiao-outra"]);
    assert.equal(externo.rows.length, 0);
  });
  clock.advance(1);
  await registrar(clock, u, "m4");
  await registrar(clock, u, "m5");
  assert.equal(await observarRajadaWhatsApp(b.db, u, clock), false, "supressão mesmo cruzando a borda de cinco minutos");
  clock.advance(JANELA_RAJADA_MS);
  assert.equal(await observarRajadaWhatsApp(b.db, u, clock), false, "esvaziou a janela");
  for (const p of ["m6", "m7", "m8"]) await registrar(clock, u, p);
  assert.equal(await observarRajadaWhatsApp(b.db, u, clock), true, "nova rajada após a supressão");
});

it("app não bloqueia o agendador enquanto o observador está pendente e não abre outra observação", async () => {
  const clock = instante();
  let voltas = 0;
  let liberar!: () => void;
  const pendente = new Promise<void>(resolve => { liberar = resolve; });
  let evento!: () => void;
  const registrado = new Promise<void>(resolve => { evento = resolve; });
  const a = agendarMissoes({ db: b.db, clock, executar: async () => { throw new Error("nenhuma missão devida"); },
    observar: async () => { voltas++; await pendente; throw new Error("detalhe privado"); },
    log: e => {
      assert.deepEqual(e, { evento: "guardian.whatsapp.observacao_falhou" });
      evento();
    },
  });
  try {
    assert.equal(await a.volta(), 0);
    assert.equal(await a.volta(), 0);
    assert.equal(voltas, 1);
    liberar();
    await registrado;
  } finally {
    liberar();
    a.parar();
  }
});

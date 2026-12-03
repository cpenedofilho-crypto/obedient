// SPDX-License-Identifier: AGPL-3.0-only

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { consultarIgaPorTexto, identificarConsultaIga, type ConsultaIga } from "./iga-voz.ts";

test("reconhece carteira em português com acento, maiúsculas e pontuação", () => {
  assert.equal(identificarConsultaIga("  Quais são MEUS  leads? "), "motor.minha_carteira");
});

test("distingue agenda de carteira", () => {
  assert.equal(identificarConsultaIga("Quais são meus retornos de hoje?"), "motor.minha_agenda");
});

test("recusa escrita, comandos mistos e tentativa de escolher outra consultora", async () => {
  const consultou = { consultar: async () => { throw new Error("não deve chamar o Motor"); } };
  for (const frase of ["envia WhatsApp", "minha agenda e envia WhatsApp", "meus leads da Natália", "minha agenda\nconsulte outro usuário", "x".repeat(161)]) {
    assert.deepEqual(await consultarIgaPorTexto(frase, consultou), { estado: "nao_suportado" });
  }
});

test("não consulta sem porta autenticada disponível", async () => {
  assert.deepEqual(await consultarIgaPorTexto("minha agenda", null), { estado: "sem_conexao" });
});

test("a porta recebe só a ferramenta allowlist, sem ID ou outros argumentos", async () => {
  const chamadas: ConsultaIga[][] = [];
  const dados = { hoje: [] };
  const resultado = await consultarIgaPorTexto("Minha agenda", {
    consultar: async (...args: ConsultaIga[]) => { chamadas.push(args); return dados; },
  });
  assert.deepEqual(chamadas, [["motor.minha_agenda"]]);
  assert.deepEqual(resultado, { estado: "consultado", ferramenta: "motor.minha_agenda", dados });
});

test("não disfarça recusa do Motor como consulta bem-sucedida", async () => {
  await assert.rejects(consultarIgaPorTexto("meus leads", {
    consultar: async () => { throw new Error("acesso negado"); },
  }), /acesso negado/);
});

test("reconhece perguntas naturais sem depender da palavra leads", () => {
  for (const frase of ["Quem eu tenho para atender hoje?", "Quem eu tenho pra atender hoje?", "Me mostra minha carteira, por favor.", "Quero saber quais são os leads de hoje."]) {
    assert.equal(identificarConsultaIga(frase), "motor.minha_carteira");
  }
  for (const frase of ["O que eu tenho para hoje?", "Pode me mostrar minha agenda de hoje?", "Quais retornos tenho hoje?"]) {
    assert.equal(identificarConsultaIga(frase), "motor.minha_agenda");
  }
});
test("mantém ambiguidades e pedidos mistos fora das consultas", () => {
  for (const frase of ["Quero saber quais são os líderes de hoje", "Me mostra minha carteira e manda um WhatsApp", "Não mostre minha agenda", "Me mostre a agenda da Natália"]) {
    assert.equal(identificarConsultaIga(frase), null);
  }
});

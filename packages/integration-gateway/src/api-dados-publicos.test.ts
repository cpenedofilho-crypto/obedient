// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { consultarDadosPublicos, ErroDadosPublicos, type ConsultaDadosPublicos } from "./index.ts";

const bcb = { tipo: "meta_selic" } as const;
const ibge = { tipo: "municipios_por_uf", uf: "RJ" } as const;
const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { "content-type": "application/json; charset=UTF-8" } });
const http = (r: Response): typeof fetch => async () => r;
const motivo = (m: ErroDadosPublicos["motivo"]) => (e: unknown) => e instanceof ErroDadosPublicos && e.motivo === m;

test("BCB: a série oficial é fixa e a resposta sai estruturada e atribuída", async () => {
  const x = await consultarDadosPublicos(bcb, async (url, req) => {
    assert.equal(String(url), "https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1?formato=json");
    assert.equal(req?.method, "GET");
    assert.equal(req?.redirect, "error");
    assert.ok(req?.signal);
    assert.deepEqual(req?.headers, { accept: "application/json" });
    assert.equal(req?.body, undefined);
    return json([{ data: "29/02/2024", valor: "10.25", ignorar: "não retorna" }]);
  });
  assert.deepEqual(x, {
    tipo: "meta_selic", fonte: "https://dadosabertos.bcb.gov.br/dataset/432-taxa-de-juros---meta-selic-definida-pelo-copom",
    data: "2024-02-29", percentualAoAno: 10.25,
  });
});

test("IBGE: apenas uma UF autorizada e uma projeção dos campos oficiais", async () => {
  const x = await consultarDadosPublicos(ibge, async (url) => {
    assert.equal(String(url), "https://servicodados.ibge.gov.br/api/v1/localidades/estados/RJ/municipios");
    return json([{ id: 3303906, nome: "Petrópolis", "regiao-imediata": { ignorar: true } }]);
  });
  assert.deepEqual(x, {
    tipo: "municipios_por_uf", fonte: "https://servicodados.ibge.gov.br/api/docs/localidades",
    uf: "RJ", municipios: [{ codigo: 3303906, nome: "Petrópolis" }],
  });
});

test("argumentos fora do contrato não chegam ao transporte", async () => {
  let chamadas = 0;
  const rede: typeof fetch = async () => { chamadas++; return json([]); };
  for (const invalida of [
    { ...bcb, serie: 11 }, { ...bcb, url: "https://exemplo.invalid" },
    { ...ibge, uf: "rj" }, { ...ibge, uf: "ZZ" }, { ...ibge, uf: "RJ/municipios?x=1" },
    { ...ibge, uf: "constructor" }, { ...ibge, identificacaoCliente: "não enviar" },
    { tipo: "outra" }, null,
  ]) await assert.rejects(consultarDadosPublicos(invalida as ConsultaDadosPublicos, rede), motivo("argumentos"));
  assert.equal(chamadas, 0);
});

test("dados fora da forma não viram informação válida", async () => {
  for (const d of [
    [], [{ data: "29/02/2023", valor: "10.25" }], [{ data: "01/12/2026", valor: "Infinity" }],
    [{ data: "01/12/2026", valor: "10.25%" }],
  ]) await assert.rejects(consultarDadosPublicos(bcb, http(json(d))), motivo("conteudo"));
  const rio = { id: 3303906, nome: "Petrópolis" };
  for (const d of [
    [rio, rio], [{ ...rio, id: 3550308 }], [{ ...rio, nome: "x\u0000y" }], [{ ...rio, id: "3303906" }],
  ]) await assert.rejects(consultarDadosPublicos(ibge, http(json(d))), motivo("conteudo"));
});

test("sem retry, sem redirects e sem retorno de HTML ou resposta excessiva", async () => {
  assert.equal(await consultarDadosPublicos(bcb, http(json([{ data: "01/12/2026", valor: "10.25" }]))).then(x => x.tipo), bcb.tipo);
  await assert.rejects(consultarDadosPublicos(bcb, http(new Response(null, { status: 302 }))), motivo("http"));
  await assert.rejects(consultarDadosPublicos(bcb, http(new Response(null, { status: 429 }))), motivo("http"));
  await assert.rejects(consultarDadosPublicos(bcb, http(new Response("<html>erro</html>"))), motivo("conteudo"));
  await assert.rejects(consultarDadosPublicos(bcb, http(new Response("x".repeat(5000), {
    headers: { "content-type": "application/json" },
  }))), motivo("limite"));
  let pedidos = 0;
  await assert.rejects(consultarDadosPublicos(bcb, async () => { pedidos++; throw new Error("rede"); }), motivo("transporte"));
  assert.equal(pedidos, 1);
});

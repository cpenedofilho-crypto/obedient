// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { verificarConfiguracaoDoAgente } from "./configuracao-operador.ts";

test("inventário sem variáveis não inventa conexões", () => {
  const r = verificarConfiguracaoDoAgente({});
  assert.equal(r.ok, true);
  assert.ok(r.itens.every(i => i.estado === "desligado"));
});
test("inventário aponta token ausente, sem expor URL, usuário, credencial nem ferramentas", () => {
  const config = JSON.stringify([{ id:"motor_iga", nome:"Motor", url:"https://example.invalid/mcp", token_env:"OBEDIENT_MCP_MOTOR_TOKEN", usuarios:["teste"], ferramentas:["motor_quem_sou_eu"] }]);
  const faltando = verificarConfiguracaoDoAgente({OBEDIENT_MCP_SERVIDORES:config});
  assert.equal(faltando.ok,false);
  assert.equal(faltando.itens.find(i=>i.sistema==="motor_iga")?.estado,"incompleto");
  const pronto = verificarConfiguracaoDoAgente({OBEDIENT_MCP_SERVIDORES:config,OBEDIENT_MCP_MOTOR_TOKEN:"segredo-ficticio"});
  assert.equal(pronto.ok,true);
  const json = JSON.stringify(pronto);
  for (const segredo of ["segredo-ficticio","example.invalid","teste","motor_quem_sou_eu","OBEDIENT_MCP_MOTOR_TOKEN"]) assert.ok(!json.includes(segredo));
});
test("inventário inválido retorna classificação genérica e não reproduz entradas", () => {
  const r = verificarConfiguracaoDoAgente({ OBEDIENT_MCP_SERVIDORES:"segredo-invalido", OBEDIENT_GOOGLE_CLIENT_ID:"id-ficticio" });
  assert.equal(r.ok,false);
  assert.equal(r.itens.find(i=>i.sistema==="mcp")?.estado,"invalido");
  assert.equal(r.itens.find(i=>i.sistema==="google")?.estado,"incompleto");
  assert.ok(!JSON.stringify(r).includes("segredo-invalido"));
});

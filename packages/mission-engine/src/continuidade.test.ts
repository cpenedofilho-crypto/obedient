// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { decidirContinuidade } from "./continuidade.ts";

const estado = { falhasConsecutivas: 0, ultimoHead: "abc123" } as const;

describe("continuidade de missões (dados sintéticos)", () => {
  it("não confunde CI pendente com aprovação ou progresso", () => {
    const r = decidirContinuidade(estado, { head: "abc123", ci: "pending", evidencias: [] });
    assert.equal(r.progressoComprovado, false);
    assert.equal(r.acao, "avancar_independente");
    assert.equal(r.falhasConsecutivas, 1);
  });
  it("diagnostica após duas rodadas sem evidência", () => {
    const r = decidirContinuidade({ ...estado, falhasConsecutivas: 1 }, { head: "abc123", ci: "success", evidencias: [] });
    assert.equal(r.acao, "diagnosticar_bloqueio");
    assert.equal(r.falhasConsecutivas, 2);
  });
  it("prioriza corrigir CI falha mesmo com progresso", () => {
    const r = decidirContinuidade(estado, { head: "def456", ci: "failure", evidencias: [{ tipo: "commit", referencia: "https://github.com/example/repo/commit/def456" }] });
    assert.equal(r.acao, "corrigir_ci");
    assert.equal(r.progressoComprovado, true);
    assert.equal(r.falhasConsecutivas, 0);
  });
  it("não considera referência vazia como entrega", () => {
    const r = decidirContinuidade(estado, { head: "def456", ci: "unknown", evidencias: [{ tipo: "teste_aprovado", referencia: "   " }] });
    assert.equal(r.progressoComprovado, false);
  });
  it("recusa estado inconsistente", () => {
    assert.throws(() => decidirContinuidade({ ...estado, falhasConsecutivas: -1 }, { head: "abc123", ci: "success", evidencias: [] }));
    assert.throws(() => decidirContinuidade(estado, { head: "", ci: "success", evidencias: [] }));
  });
});

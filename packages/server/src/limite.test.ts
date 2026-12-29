// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { LimiteDeTaxa } from "./limite.ts";

test("pressão de chaves de um minuto não descarta limite ativo de uma hora", () => {
  const clock = new ManualClock(new Date("2026-12-28T00:00:00Z"));
  const limite = new LimiteDeTaxa(clock, 2);
  const hora = { maximo: 1, janelaMs: 3_600_000 };
  const minuto = { maximo: 1, janelaMs: 60_000 };
  assert.equal(limite.tentar("missao", hora).ok, true);
  assert.equal(limite.tentar("sessao-a", minuto).ok, true);
  assert.equal(limite.tentar("sessao-b", minuto).ok, false);
  clock.advance(60_001);
  assert.equal(limite.tentar("sessao-b", minuto).ok, true);
  assert.equal(limite.tentar("missao", hora).ok, false);
  clock.advance(3_600_000);
  assert.equal(limite.tentar("missao", hora).ok, true);
});

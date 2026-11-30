// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { decidirEstrategia } from "./anti-estagnacao.ts";
test("alternates after repeated attempts without progress", () => {
  const a = { estrategia: "a", evidencia: null };
  assert.deepEqual(decidirEstrategia([a,a], ["a","b"]), { tipo: "alternar", estrategia: "b" });
});
test("blocks when authorized strategies are exhausted", () => {
  const a = { estrategia: "a", evidencia: null };
  const b = { estrategia: "b", evidencia: null };
  assert.deepEqual(decidirEstrategia([a,a,b,b], ["a","b"]), { tipo: "bloquear" });
});
test("repeated evidence is not progress", () => {
  const a = { estrategia: "a", evidencia: "verified-1" };
  assert.deepEqual(decidirEstrategia([a,a,a], ["a"]), { tipo: "bloquear" });
});
test("never selects an unauthorized strategy", () => {
  assert.deepEqual(decidirEstrategia([{ estrategia: "a", evidencia: null }], []), { tipo: "bloquear" });
});

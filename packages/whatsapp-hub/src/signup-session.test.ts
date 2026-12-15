import { test } from "node:test";
import assert from "node:assert/strict";
import { SignupSessions, type SignupSessionStore } from "./signup-session.js";

test("signup state is hashed, tenant bound and consumed only once", async () => {
  type Row = Parameters<SignupSessionStore["insert"]>[0];
  const rows = new Map<string, Row>();
  const store: SignupSessionStore = {
    async insert(row) { rows.set(row.digest, row); },
    async consume(digest, actor, tenant) {
      const row = rows.get(digest);
      if (!row || row.actorId !== actor || row.tenantId !== tenant || row.expiresAt <= Date.now()) return false;
      return rows.delete(digest);
    },
  };
  const service = new SignupSessions(store, async () => true);
  const state = await service.issue("actor", "tenant");
  assert.ok(state);
  assert.equal(rows.has(state), false);
  assert.equal(await service.consume(state, "other", "tenant"), false);
  assert.equal(await service.consume(state, "actor", "other"), false);
  const results = await Promise.all(Array.from({ length: 10 }, () => service.consume(state, "actor", "tenant")));
  assert.equal(results.filter(Boolean).length, 1);
  const expired = await service.issue("actor", "tenant");
  assert.ok(expired);
  for (const row of rows.values()) row.expiresAt = 0;
  assert.equal(await service.consume(expired, "actor", "tenant"), false);
});

test("unauthorized or malformed state never reaches storage", async () => {
  const service = new SignupSessions({
    async insert() { assert.fail("unexpected insert"); },
    async consume() { assert.fail("unexpected consume"); },
  }, async () => false);
  assert.equal(await service.issue("actor", "tenant"), null);
  assert.equal(await service.consume("a".repeat(64), "actor", "tenant"), false);
  assert.equal(await service.consume("invalid", "actor", "tenant"), false);
});

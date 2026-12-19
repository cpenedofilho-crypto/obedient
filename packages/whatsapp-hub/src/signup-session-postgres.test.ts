import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PostgresSignupSessionStore } from "./signup-session-postgres.js";

test("signup SQL is repeatable, denies unprivileged access and consumes matching sessions once", async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE SCHEMA whatsapp_hub");
    const sql = await readFile(new URL("../sql/signup-sessions.sql", import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    await db.exec("CREATE ROLE signup_test_client; GRANT USAGE ON SCHEMA whatsapp_hub TO signup_test_client; GRANT SELECT, INSERT, UPDATE ON whatsapp_hub.signup_sessions TO signup_test_client");
    const store = new PostgresSignupSessionStore({ transaction: work => db.transaction(tx => work({ query: (sql, params) => tx.query(sql, params) })) });
    const session = { digest: "a".repeat(64), actorId: "actor-a", tenantId: "tenant-a", expiresAt: Date.now() + 600000 };
    await store.insert(session);
    await db.exec("SET ROLE signup_test_client");
    assert.deepEqual((await db.query("SELECT digest FROM whatsapp_hub.signup_sessions")).rows, []);
    await assert.rejects(db.query("INSERT INTO whatsapp_hub.signup_sessions (digest, actor_id, tenant_id, expires_at) VALUES ($1, $2, $3, now())", ["b".repeat(64), session.actorId, session.tenantId]));
    await db.exec("RESET ROLE");
    await db.exec("SET ROLE whatsapp_hub_signup");
    assert.deepEqual((await db.query("SELECT digest FROM whatsapp_hub.signup_sessions")).rows, []);
    await db.exec("RESET ROLE");
    await assert.rejects(store.insert(session));
    await db.exec("SET ROLE whatsapp_hub_signup");
    assert.deepEqual((await db.query("SELECT digest FROM whatsapp_hub.signup_sessions")).rows, []);
    await db.exec("RESET ROLE");
    assert.equal(await store.consume(session.digest, "actor-b", session.tenantId), false);
    assert.equal(await store.consume(session.digest, session.actorId, "tenant-b"), false);
    const results = await Promise.all(Array.from({ length: 10 }, () => store.consume(session.digest, session.actorId, session.tenantId)));
    assert.equal(results.filter(Boolean).length, 1);
    const expired = { ...session, digest: "c".repeat(64), expiresAt: Date.now() - 60000 };
    await store.insert(expired);
    assert.equal(await store.consume(expired.digest, expired.actorId, expired.tenantId), false);
  } finally { await db.close(); }
});

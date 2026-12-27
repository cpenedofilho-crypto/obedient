// SPDX-License-Identifier: AGPL-3.0-only

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ManualClock } from "@obedient/core";
import { PgLive, comoUsuario } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { ambienteDoServidor, conferirChave, conferirDestino, preparar, urlDoServidor } from "./homologacao-live.ts";
import { TETO_PILOTO_MICROS, configLiveDoAmbiente, tenantDoLive } from "./live.ts";
import { Passkeys, hashDoConvite } from "./passkeys.ts";

const CERTO = {
  RAILWAY_ENVIRONMENT_NAME: "homologacao",
  OBEDIENT_AMBIENTE: "homologacao",
  RAILWAY_PUBLIC_DOMAIN: "live.exemplo.test",
  OBEDIENT_OWNER_DATABASE_URL: "postgresql://postgres:senha-do-dono@postgres.railway.internal:5432/railway",
  OBEDIENT_LIVE: "ligado",
  OBEDIENT_LIVE_USUARIO: "Juca",
  OBEDIENT_LIVE_ORGANIZACAO: "casa-de-ia",
};
let banco: BancoDeTeste;
before(async () => void (banco = await bancoDeTeste()));
after(() => banco.fechar());

describe("ambiente isolado do Live", () => {
  it("recusa produção, outro ambiente e banco de fora da rede privada", () => {
    for (const errado of [
      { RAILWAY_ENVIRONMENT_NAME: "production" },
      { OBEDIENT_AMBIENTE: undefined },
      { OBEDIENT_OWNER_DATABASE_URL: undefined },
      { OBEDIENT_OWNER_DATABASE_URL: "postgresql://postgres:x@db.supabase.co:5432/postgres" },
      { OBEDIENT_OWNER_DATABASE_URL: "postgresql://postgres@postgres.railway.internal/railway" },
    ])
      assert.throws(() => conferirDestino({ ...CERTO, ...errado }));
  });

  it("sem a chave o Live fica desligado; com ela, liga; a credencial do dono nunca chega ao servidor", () => {
    const sem = ambienteDoServidor(CERTO);
    assert.equal(configLiveDoAmbiente(sem), null);
    assert.equal(configLiveDoAmbiente(ambienteDoServidor({ ...CERTO, OBEDIENT_LIVE_OPENAI_KEY: " " })), null);
    assert.equal(configLiveDoAmbiente(ambienteDoServidor({ ...CERTO, OBEDIENT_LIVE_OPENAI_KEY: "k" }))?.usuario, "Juca");
    assert.equal(sem.OBEDIENT_ORIGIN, "https://live.exemplo.test");
    assert.ok(!JSON.stringify(sem).includes("senha-do-dono"));
  });

  it("confere a chave só consultando o modelo, e nunca repete o que o provedor disse", async () => {
    const pedidos: string[] = [];
    let status = 200;
    const s = createServer((q, r) => {
      pedidos.push(`${q.method} ${q.url} ${q.headers.authorization}`);
      r.writeHead(status).end(JSON.stringify({ error: { message: "Incorrect API key provided: segredo-123" } }));
    });
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    try {
      for (const [codigo, esperado] of [[200, /aceita, e o projeto enxerga/], [401, /RECUSADA/], [403, /não deu para conferir/], [404, /NÃO enxerga/], [500, /resposta 500/]] as const) {
        status = codigo;
        const dito = await conferirChave("segredo-123", base);
        assert.match(dito, esperado);
        assert.ok(!dito.includes("segredo"));
      }
      assert.match(await conferirChave(" ", base), /ausente/);
      assert.deepEqual([...new Set(pedidos)], ["GET /v1/models/gpt-live-1.2 Bearer segredo-123"]);
    } finally {
      s.closeAllConnections();
      s.close();
    }
    assert.match(await conferirChave("segredo-123", base), /sem resposta/);
  });

  it("preparar duas vezes: um orçamento, um convite, e o papel do servidor sem poder de dono", async () => {
    const dono = conferirDestino(CERTO);
    const env = { ...CERTO, OBEDIENT_LIVE_USUARIO: "ana.homolog", OBEDIENT_LIVE_CONVITE_HASH: hashDoConvite("ABCD2345EF") };
    assert.deepEqual((await preparar(banco.db, dono, env)).slice(1), ["orçamento: aberto em US$ 1", "convite: criado, vale 24 h"]);
    assert.deepEqual((await preparar(banco.db, dono, env)).slice(1), ["orçamento: já existia, US$ 1.0000 livre de US$ 1.0000; chamadas registradas: 0", "convite: nada a criar"]);
    const o = await comoUsuario(banco.db, "ana.homolog", (tx) => new PgLive(tx, "ana.homolog").lerOrcamento(tenantDoLive("casa-de-ia")));
    assert.equal(o?.disponivelMicros, TETO_PILOTO_MICROS);
    const { rows } = await banco.db.query("select rolsuper, rolcreaterole, rolbypassrls, rolcanlogin from pg_roles where rolname = $1", [new URL(urlDoServidor(dono)).username]);
    assert.deepEqual(rows, [{ rolsuper: false, rolcreaterole: false, rolbypassrls: false, rolcanlogin: true }]);
    const p = new Passkeys(banco.db, { rpName: "OBEDIENT", rpId: "live.exemplo.test", origin: "https://live.exemplo.test" }, new ManualClock(new Date()));
    await p.opcoesDoConvite("abcd2345ef");
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { comoUsuario, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { AutenticadorDeTeste } from "./autenticador-de-teste.ts";
import { COOKIE, criarApi, lerCookie, type Pedido } from "./api.ts";
import { Passkeys } from "./passkeys.ts";
import { AGENTE_DEFESA } from "./defesa.ts";
import { configDefesaCiDoAmbiente, FERRAMENTA_DEFESA_CI, REPO_DEFESA_CI, ROTA_DEFESA_CI, sistemaDefesaCi } from "./defesa-ci.ts";

const revision = "a".repeat(40), repository = REPO_DEFESA_CI, pedido = { repository, revision };
const origin = "https://ci.example.test", rpId = "ci.example.test";
const clock = new ManualClock(new Date("2026-12-25T12:00:00Z"));
const cfg = { origin, rpId, rpName: "OBEDIENT" };
const row = (conclusion: string | null="success", status="completed") => ({ id: 42, head_sha: revision, event: "push", repository: { full_name: repository }, status, conclusion, name:"IGNORAR TEXTO" });
let banco: BancoDeTeste, ana:string, beto:string;
let calls=0;
let body:unknown = { total_count: 1, workflow_runs: [row()] };
let status = 200;
const http: typeof fetch = async (url, init) => {
  calls++;
  assert.equal(String(url), "https://api.github.com/repos/cpenedofilho-crypto/obedient/actions/runs?head_sha="+revision+"&event=push&per_page=20");
  assert.equal(init?.redirect,"error");
  return new Response(JSON.stringify(body), {status});
};
const criar = () => criarApi(banco.db, {...cfg, defesaCi:{ userId:"ci-ana", revision, http }}, clock);
let api: ReturnType<typeof criar>;
const post = (path:string, data:unknown, token?:string, extra:Record<string,string>={}):Pedido => ({method:"POST",path,body:JSON.stringify(data),headers:{origin,"x-obedient":"1","content-type":"application/json",...(token?{cookie:`${COOKIE}=${token}`}:{}),...extra}});
const json = (r:{body:string})=>JSON.parse(r.body);
async function cadastro(u:string) {
  const {codigo} = await Passkeys.criarConvite(banco.db,u,clock);
  const aut = new AutenticadorDeTeste(origin,rpId);
  const opt = await api(post("/api/convite/opcoes",{codigo}));
  const res = await api(post("/api/convite/concluir",{codigo,resposta:aut.cadastrar(json(opt))}));
  assert.equal(res.status,200); const token=lerCookie(res.headers["set-cookie"]?.split(";")[0],COOKIE); assert.ok(token); return token;
}
const motor = <T>(user:string,fn:(m:ReturnType<typeof motorNaTransacao>)=>Promise<T>)=>comoUsuario(banco.db,user,tx=>fn(motorNaTransacao(tx,{clock})));
const grant = () => motor("ci-ana", m=>m.grants.grant({ userId:"ci-ana",agentId:AGENTE_DEFESA,systemId:sistemaDefesaCi(revision),
  capability:FERRAMENTA_DEFESA_CI,purpose:"Teste CI",limits:{maxRisk:"LOW",autonomousUpTo:"LOW",maxAmount:null,amountField:null},expiresAt:new Date(clock.now().getTime()+3600000)}, "ci-ana"));
before(async()=>{ banco=await bancoDeTeste(); api=criar(); ana=await cadastro("ci-ana"); beto=await cadastro("ci-beto"); });
after(async()=>{ if(banco)await banco.fechar(); });
describe("piloto de CI defensivo",()=>{
  it("runtime em produção ou desabilitado não configura",()=>{
    const env={OBEDIENT_DEFESA_CI:"ligado",OBEDIENT_DEFESA_CI_ENV_ID:"test-env",RAILWAY_ENVIRONMENT_ID:"test-env",RAILWAY_ENVIRONMENT_NAME:"homologacao",OBEDIENT_DEFESA_CI_USUARIO:"ci-ana",OBEDIENT_DEFESA_CI_REVISAO:revision};
    assert.equal(configDefesaCiDoAmbiente({}),null);
    assert.equal(configDefesaCiDoAmbiente({...env, RAILWAY_ENVIRONMENT_NAME:"production"}),null);
    assert.equal(configDefesaCiDoAmbiente({...env, RAILWAY_ENVIRONMENT_ID:"wrong"}),null);
    assert.deepEqual(configDefesaCiDoAmbiente(env),{userId:"ci-ana",revision});
    assert.throws(()=>configDefesaCiDoAmbiente({...env,OBEDIENT_DEFESA_CI_REVISAO:"main"}));
  });
  it("sem sessão, CSRF, escopo e grant: zero fetch",async()=>{
    assert.equal((await criarApi(banco.db,cfg,clock)(post(ROTA_DEFESA_CI,pedido,ana))).status,404);
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido))).status,401);
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana,{origin:"https://other.example.test"}))).status,403);
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,beto))).status,403);
    assert.equal((await api(post(ROTA_DEFESA_CI,{...pedido,revision:"b".repeat(40)},ana))).status,403);
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,403);
    assert.equal(calls,0);
  });
  it("metadados limpos, fonte real explícita e auditoria; não devolve textos",async()=>{
    await grant(); api=criar();
    const r=await api(post(ROTA_DEFESA_CI,pedido,ana)); assert.equal(r.status,200,r.body);
    assert.equal(json(r).estado,"ci_aprovado"); assert.equal(json(r).fonte,"github_actions_public"); assert.equal(json(r).achados.length,0);
    assert.ok(!r.body.includes("IGNORAR TEXTO"));
    await motor("ci-ana",async m=>{ assert.equal(await m.audit.verify("ci-ana"),true);
      assert.ok((await m.audit.forUser("ci-ana")).some(a=>a.event==="defense.triage.ci"&&a.inputHash===json(r).snapshotHash)); });
    assert.equal(calls,1);
  });
  it("falha, execução pendente e ausência são distintas de verde",async()=>{
    api=criar();
    body={total_count:1,workflow_runs:[row("failure")]}; let r=await api(post(ROTA_DEFESA_CI,pedido,ana));
    assert.equal(json(r).estado,"revisar"); assert.equal(json(r).achados.length,1);
    body={total_count:1,workflow_runs:[row(null,"in_progress")]}; r=await api(post(ROTA_DEFESA_CI,pedido,ana)); assert.equal(json(r).estado,"pendente");
    body={total_count:0,workflow_runs:[]}; r=await api(post(ROTA_DEFESA_CI,pedido,ana)); assert.equal(json(r).estado,"sem_evidencia");
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,429);
  });
  it("origem divergente, paginação incompleta ou indisponibilidade falham fechadas",async()=>{
    api=criar();
    body={total_count:1,workflow_runs:[{...row(),head_sha:"b".repeat(40)}]};
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,503);
    body={total_count:2,workflow_runs:[row()]};
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,503);
    status=429; assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,503);
    status=200;
  });
  it("revogação, expiração e parada bloqueiam rede",async()=>{
    api=criar(); const n=calls;
    const grants=await motor("ci-ana",m=>m.grants.list("ci-ana"));
    for(const g of grants) await motor("ci-ana", m=>m.grants.revoke(g.id,"ci-ana"));
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,403);
    await grant(); clock.advance(3600001);
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,403);
    await grant();
    await motor("ci-ana",m=>m.stop.engage({kind:"user",userId:"ci-ana"},"ci-ana","teste"));
    assert.equal((await api(post(ROTA_DEFESA_CI,pedido,ana))).status,403);
    assert.equal(calls,n);
  });
  it("produção nega até configuração injetada",async()=>{
    const previous=process.env.RAILWAY_ENVIRONMENT_NAME;
    const n=calls;
    try {
      process.env.RAILWAY_ENVIRONMENT_NAME="production";
      assert.equal((await criar()(post(ROTA_DEFESA_CI,pedido,ana))).status,404);
      assert.equal(calls,n);
    } finally { if(previous===undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME; else process.env.RAILWAY_ENVIRONMENT_NAME=previous; }
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { cost, route, type Model, type Usage } from "../../intelligence-economy/src/index.ts";
import type { Database } from "./db.ts";
import { comoUsuario } from "./sessao.ts";
import { PgEconomyBudget } from "./economia.ts";
import { PgEconomyQuota } from "./economia-quota.ts";

export interface EconomyRequest {
 tenant: string; reservation: string; capability: string; minQuality: number;
 usage: Usage; maxMicros: number;
}
function units(usage: Usage): number {
 const n=usage.input+usage.output;
 if(!Number.isSafeInteger(usage.input)||usage.input<0||!Number.isSafeInteger(usage.output)||usage.output<0||!Number.isSafeInteger(n)) throw new Error("Invalid usage");
 return n;
}
// Model catalog and userId must come from trusted server configuration and authenticated session.
// No provider calls inside transactions. Unknown billing outcomes retain both holds for reconciliation.
export class EconomyAuthorization {
 constructor(private readonly db: Database, private readonly userId: string, private readonly models: readonly Model[]) {}
 async reserve(request: EconomyRequest): Promise<Model> {
  const snapshot=Object.freeze({...request,usage:Object.freeze({...request.usage})});
  request=snapshot;
  const catalog=this.models.map(model=>Object.freeze({...model,capabilities:Object.freeze([...model.capabilities])}));
  const candidates=route(catalog,request);
  const count=units(request.usage);
  return comoUsuario(this.db,this.userId,async tx=>{
   const budget=new PgEconomyBudget(tx), quota=new PgEconomyQuota(tx);
   const available=await budget.remaining(request.tenant);
   for(const model of candidates){
    const price=cost(model,request.usage);
    if(price>available) continue;
    if(count>await quota.remaining(request.tenant,model.id)) continue;
    await budget.reserve(request.tenant,request.reservation,price);
    await quota.reserve(request.tenant,model.id,request.reservation,count);
    await tx.query("insert into obedient.economy_executions(user_id,tenant_id,reservation_id,model_id,provider,model_snapshot) values (obedient.current_user_id(),$1,$2,$3,$4,$5)",[request.tenant,request.reservation,model.id,model.provider,JSON.stringify(model)]);
    return model;
   }
   throw new Error("No authorized model within budget and quota");
  });
 }
 async settle(tenant:string,reservation:string,model:Model,actual:Usage):Promise<void>{
  const count=units(actual);
  await comoUsuario(this.db,this.userId,async tx=>{
   const {rows}=await tx.query<{model_snapshot:Model}>("update obedient.economy_executions set state='settled' where user_id=obedient.current_user_id() and tenant_id=$1 and reservation_id=$2 and model_id=$3 and state='pending' returning model_snapshot",[tenant,reservation,model.id]);
   if(!rows[0]) throw new Error("Unknown or finalized execution");
   await new PgEconomyBudget(tx).settle(tenant,reservation,cost(rows[0].model_snapshot,actual));
   await new PgEconomyQuota(tx).settle(tenant,model.id,reservation,count);
  });
 }
 // Read-only reconciliation inventory, scoped to authenticated user and explicit tenant.
 async pending(tenant:string,limit=100):Promise<{reservation_id:string;model_id:string;provider:string;created_at:Date}[]>{
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000) throw new Error("Invalid reconciliation limit");
  return comoUsuario(this.db,this.userId,async tx=>{
   const {rows}=await tx.query<{reservation_id:string;model_id:string;provider:string;created_at:Date}>("select reservation_id,model_id,provider,created_at from obedient.economy_executions where user_id=obedient.current_user_id() and tenant_id=$1 and state='pending' order by created_at,reservation_id limit $2",[tenant,limit]);
   return rows;
  });
 }
 // Only call after definitive evidence that the provider did not charge or consume quota.
 async release(tenant:string,reservation:string,modelId:string):Promise<void>{
  await comoUsuario(this.db,this.userId,async tx=>{
   const {rows}=await tx.query("update obedient.economy_executions set state='released' where user_id=obedient.current_user_id() and tenant_id=$1 and reservation_id=$2 and model_id=$3 and state='pending' returning reservation_id",[tenant,reservation,modelId]);
   if(!rows[0]) throw new Error("Unknown or finalized execution");
   await new PgEconomyBudget(tx).release(tenant,reservation);
   await new PgEconomyQuota(tx).release(tenant,modelId,reservation);
  });
 }
}

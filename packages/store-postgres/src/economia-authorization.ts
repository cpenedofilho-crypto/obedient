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
  const candidates=route(this.models,request);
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
    return model;
   }
   throw new Error("No authorized model within budget and quota");
  });
 }
 async settle(tenant:string,reservation:string,model:Model,actual:Usage):Promise<void>{
  const price=cost(model,actual), count=units(actual);
  await comoUsuario(this.db,this.userId,async tx=>{
   await new PgEconomyBudget(tx).settle(tenant,reservation,price);
   await new PgEconomyQuota(tx).settle(tenant,model.id,reservation,count);
  });
 }
 // Only call after definitive evidence that the provider did not charge or consume quota.
 async release(tenant:string,reservation:string,modelId:string):Promise<void>{
  await comoUsuario(this.db,this.userId,async tx=>{
   await new PgEconomyBudget(tx).release(tenant,reservation);
   await new PgEconomyQuota(tx).release(tenant,modelId,reservation);
  });
 }
}

// SPDX-License-Identifier: AGPL-3.0-only
import type {Database} from "./db.ts";
import {comoUsuario} from "./sessao.ts";
import type {Outcome} from "../../intelligence-economy/src/roi.ts";
export class PgRoiTracker {
 constructor(private readonly db:Database,private readonly userId:string){}
 async record(tenant:string,outcome:Outcome):Promise<void>{
  if(!tenant.trim()||!outcome.id.trim()) throw new Error("Invalid identity");
  for(const n of [outcome.costMicros,outcome.realizedValueMicros])
   if(!Number.isSafeInteger(n)||n<0) throw new Error("Invalid amount");
  await comoUsuario(this.db,this.userId,async tx=>{
   await tx.query("insert into obedient.economy_roi(user_id,tenant_id,outcome_id,cost_micros,realized_value_micros) values(obedient.current_user_id(),$1,$2,$3,$4) on conflict do nothing",[tenant,outcome.id,outcome.costMicros,outcome.realizedValueMicros]);
   const {rows}=await tx.query<{cost_micros:string;realized_value_micros:string}>("select cost_micros,realized_value_micros from obedient.economy_roi where user_id=obedient.current_user_id() and tenant_id=$1 and outcome_id=$2",[tenant,outcome.id]);
   const row=rows[0];
   if(!row||BigInt(row.cost_micros)!==BigInt(outcome.costMicros)||BigInt(row.realized_value_micros)!==BigInt(outcome.realizedValueMicros)) throw new Error("Conflicting outcome");
  });
 }
 async summary(tenant:string){
  if(!tenant.trim()) throw new Error("Invalid identity");
  return comoUsuario(this.db,this.userId,async tx=>{
   const {rows}=await tx.query<{count:string;cost:string;value:string}>("select count(*)::text as count,coalesce(sum(cost_micros),0)::text as cost,coalesce(sum(realized_value_micros),0)::text as value from obedient.economy_roi where user_id=obedient.current_user_id() and tenant_id=$1",[tenant]);
   const row=rows[0]!;
   const costMicros=BigInt(row.cost),realizedValueMicros=BigInt(row.value),netMicros=realizedValueMicros-costMicros;
   return {count:Number(row.count),costMicros,realizedValueMicros,netMicros,roiBasisPoints:costMicros===0n?null:netMicros*10000n/costMicros};
  });
 }
}

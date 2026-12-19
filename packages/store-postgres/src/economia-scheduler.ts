// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from "node:crypto";
import type {Database} from "./db.ts";
import {comoUsuario} from "./sessao.ts";
import type {EconomyTask} from "../../intelligence-economy/src/scheduler.ts";
export class PgEconomyScheduler {
 constructor(private readonly db:Database,private readonly userId:string){}
 async enqueue(task:EconomyTask):Promise<void>{
  if(!task.tenant.trim()||!task.id.trim()||!Number.isSafeInteger(task.priority)||Math.abs(task.priority)>2147483647||!Number.isSafeInteger(task.dueAt)||task.dueAt<0) throw new Error("Invalid task");
  await comoUsuario(this.db,this.userId,tx=>tx.query("insert into obedient.economy_tasks(user_id,tenant_id,task_id,priority,due_at) values(obedient.current_user_id(),$1,$2,$3,$4)",[task.tenant,task.id,task.priority,task.dueAt]));
 }
 async claim(tenant:string,now:number):Promise<(EconomyTask & {token:string})|undefined>{
  if(!tenant.trim()||!Number.isSafeInteger(now)||now<0) throw new Error("Invalid claim");
  const token=randomUUID();
  return comoUsuario(this.db,this.userId,async tx=>{
   const {rows}=await tx.query<{task_id:string;priority:number;due_at:string|number}>("with candidate as (select task_id from obedient.economy_tasks where user_id=obedient.current_user_id() and tenant_id=$1 and state='queued' and due_at<=$2 order by priority desc,due_at,task_id limit 1 for update skip locked) update obedient.economy_tasks t set state='claimed',claim_token=$3 from candidate c where t.user_id=obedient.current_user_id() and t.tenant_id=$1 and t.task_id=c.task_id returning t.task_id,t.priority,t.due_at",[tenant,now,token]);
   const row=rows[0];return row?{id:row.task_id,tenant,priority:row.priority,dueAt:Number(row.due_at),token}:undefined;
  });
 }
 // Read-only, bounded inventory for reconciliation after restart. No claim token is exposed
 // and no uncertain task is put back into the queue automatically.
 async claimed(tenant:string,limit=100):Promise<EconomyTask[]>{
  if(!tenant.trim()||!Number.isSafeInteger(limit)||limit<1||limit>1000) throw new Error("Invalid claim inventory");
  return comoUsuario(this.db,this.userId,async tx=>{
   const {rows}=await tx.query<{task_id:string;priority:number;due_at:string|number}>("select task_id,priority,due_at from obedient.economy_tasks where user_id=obedient.current_user_id() and tenant_id=$1 and state='claimed' order by due_at,task_id limit $2",[tenant,limit]);
   return rows.map(row=>({id:row.task_id,tenant,priority:row.priority,dueAt:Number(row.due_at)}));
  });
 }
 // Claimed tasks survive restart and are never automatically retried: provider outcome may be unknown.
 async complete(tenant:string,id:string,token:string):Promise<void>{
  await comoUsuario(this.db,this.userId,async tx=>{
   const {rows}=await tx.query("update obedient.economy_tasks set state='completed' where user_id=obedient.current_user_id() and tenant_id=$1 and task_id=$2 and claim_token=$3 and state='claimed' returning task_id",[tenant,id,token]);
   if(!rows[0]) throw new Error("Unknown or finalized claim");
  });
 }
}

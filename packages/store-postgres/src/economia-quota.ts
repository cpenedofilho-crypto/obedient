// SPDX-License-Identifier: AGPL-3.0-only
import type { Executor } from "./db.ts";
function natural(n:number):number {
 if(!Number.isSafeInteger(n)||n<0) throw new Error("Invalid units or clock");
 return n;
}
function id(s:string):string {
 if(!s.trim()||s.length>128||s.trim()!==s) throw new Error("Invalid identifier");
 return s;
}
// Use only within comoUsuario; all operations serialize on the quota row.
export class PgEconomyQuota {
 constructor(private readonly tx:Executor,private readonly now:()=>number=Date.now){}
 private async key(tenant:string,model:string):Promise<string[]> {
  const {rows}=await this.tx.query<{u:string}>("select obedient.current_user_id() as u");
  if(!rows[0]?.u) throw new Error("Authenticated user required");
  return [rows[0].u,id(tenant),id(model)];
 }
 async configure(tenant:string,model:string,limit:number,windowMs:number):Promise<void>{
  if(natural(windowMs)===0) throw new Error("Invalid window");
  await this.tx.query("insert into obedient.economy_quotas(user_id,tenant_id,model_id,limit_units,window_ms,window_start) values($1,$2,$3,$4,$5,$6)",[...await this.key(tenant,model),natural(limit),windowMs,natural(this.now())]);
 }
 private async lock(tenant:string,model:string){
  const k=await this.key(tenant,model);
  const {rows}=await this.tx.query<{limit_units:string;used_units:string;window_ms:string;window_start:string}>("select limit_units,used_units,window_ms,window_start from obedient.economy_quotas where user_id=$1 and tenant_id=$2 and model_id=$3 for update",k);
  const q=rows[0];if(!q) throw new Error("Unknown quota");
  const h=await this.tx.query<{total:string;count:string}>("select coalesce(sum(units),0)::text as total,count(*)::text as count from obedient.economy_quota_holds where user_id=$1 and tenant_id=$2 and model_id=$3",k);
  const now=BigInt(natural(this.now())), start=BigInt(q.window_start);
  if(now<start) throw new Error("Clock moved backwards");
  let used=BigInt(q.used_units);
  if(now-start>=BigInt(q.window_ms)&&BigInt(h.rows[0]!.count)===0n){
   await this.tx.query("update obedient.economy_quotas set used_units=0,window_start=$4 where user_id=$1 and tenant_id=$2 and model_id=$3",[...k,now.toString()]);
   used=0n;
  }
  return {k,used,available:BigInt(q.limit_units)-used-BigInt(h.rows[0]!.total)};
 }
 async remaining(tenant:string,model:string):Promise<number>{
  const q=await this.lock(tenant,model);return q.available>0n?Number(q.available):0;
 }
 async reserve(tenant:string,model:string,reservation:string,units:number):Promise<void>{
  const q=await this.lock(tenant,model);
  if(BigInt(natural(units))>(q.available>0n?q.available:0n)) throw new Error("Quota denied");
  await this.tx.query("insert into obedient.economy_quota_holds(user_id,tenant_id,model_id,reservation_id,units) values($1,$2,$3,$4,$5)",[...q.k,id(reservation),units]);
 }
 async settle(tenant:string,model:string,reservation:string,units:number):Promise<void>{
  const q=await this.lock(tenant,model), total=q.used+BigInt(natural(units));
  if(total>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Quota overflow");
  await this.remove(q.k,reservation);
  await this.tx.query("update obedient.economy_quotas set used_units=$4 where user_id=$1 and tenant_id=$2 and model_id=$3",[...q.k,total.toString()]);
 }
 async release(tenant:string,model:string,reservation:string):Promise<void>{
  const q=await this.lock(tenant,model);await this.remove(q.k,reservation);
 }
 private async remove(k:string[],reservation:string){
  const {rows}=await this.tx.query("delete from obedient.economy_quota_holds where user_id=$1 and tenant_id=$2 and model_id=$3 and reservation_id=$4 returning reservation_id",[...k,id(reservation)]);
  if(!rows.length) throw new Error("Unknown reservation");
 }
}

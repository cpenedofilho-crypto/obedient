import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ingest } from "./routing.js";
import type { Inbound } from "./routing.js";

const bindings = [{tenantId:"a",wabaId:"w1",phoneId:"p1"},{tenantId:"b",wabaId:"w2",phoneId:"p2"}];
const entry = (wabaId:string,phoneId:string) => ({id:wabaId,changes:[{field:"messages",value:{metadata:{phone_number_id:phoneId},messages:[{id:"m1",from:"synthetic",timestamp:"1",type:"text",text:{body:"synthetic hello"}}]}}]});
function fixture(entries:unknown[]) {
  const raw = Buffer.from(JSON.stringify({object:"whatsapp_business_account",entry:entries}));
  const sig = "sha256="+createHmac("sha256","test").update(raw).digest("hex");
  return {raw,sig};
}
function memory() {
  const rows = new Map<string,Inbound>();
  return {rows,store:{async insertOnce(e:Inbound) {const key=JSON.stringify([e.tenantId,e.phoneId,e.messageId]);if(rows.has(key))return false;rows.set(key,e);return true;}}};
}
test("routes independent tenants and deduplicates replay",async()=>{
  const {raw,sig}=fixture([entry("w1","p1"),entry("w2","p2")]);
  const {rows,store}=memory();
  assert.deepEqual(await ingest(raw,sig,"test",bindings,store),{status:200,inserted:2});
  assert.deepEqual(await ingest(raw,sig,"test",bindings,store),{status:200,inserted:0});
  assert.deepEqual([...rows.values()].map(x=>x.tenantId),["a","b"]);
  assert.deepEqual([...rows.values()].map(x=>x.textBody),["synthetic hello","synthetic hello"]);
});
test("rejects mismatched or ambiguous bindings before any write",async()=>{
  const {raw,sig}=fixture([entry("w1","p1"),entry("w1","p2")]);
  const {rows,store}=memory();
  assert.equal((await ingest(raw,sig,"test",bindings,store)).status,403);
  const valid=fixture([entry("w1","p1")]);
  assert.equal((await ingest(valid.raw,valid.sig,"test",[...bindings,{tenantId:"c",wabaId:"w1",phoneId:"p1"}],store)).status,403);
  assert.equal((await ingest(valid.raw,null,"test",bindings,store)).status,401);
  assert.equal(rows.size,0);
});

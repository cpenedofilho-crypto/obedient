import {test} from "node:test";
import assert from "node:assert/strict";
import {SemanticCache} from "./cache.ts";
const s={user:"a",tenant:"t",policyRevision:"1",model:"m"};
test("semantic cache isolates scope and requires explicit cacheability",()=>{
 const c=new SemanticCache(3,100);
 c.put(s,"x",[1,0],"answer",true);
 assert.equal(c.get(s,[1,0.01],true),"answer");
 for(const scope of [{...s,user:"b"},{...s,tenant:"other"},{...s,policyRevision:"2"},{...s,model:"other"}]) assert.equal(c.get(scope,[1,0],true),undefined);
 assert.equal(c.get(s,[0,1],true),undefined);
 assert.equal(c.get(s,[1,0],false),undefined);
 c.put(s,"private",[0,1],"private",false);
 assert.equal(c.get(s,[0,1],true),undefined);
});
test("cache expires, invalidates and bounds entries",()=>{
 let now=0;const c=new SemanticCache(1,100,0.99,()=>now);
 c.put(s,"x",[1,0],"x",true);c.put(s,"y",[0,1],"y",true);
 assert.equal(c.get(s,[1,0],true),undefined);
 assert.equal(c.get(s,[0,1],true),"y");
 now=100;assert.equal(c.get(s,[0,1],true),undefined);
 c.put(s,"z",[1,0],"z",true);c.invalidate(s);
 assert.equal(c.get(s,[1,0],true),undefined);
 assert.throws(()=>c.put(s,"bad",[0,0],"bad",true));
});

test("strict cosine threshold accepts identical normalized vectors without crossing bounds",()=>{
 const c=new SemanticCache(3,100,1,()=>0);
 c.put(s,"axis",[1,0],"axis",true);
 assert.equal(c.get(s,[2,0],true),"axis");
 assert.equal(c.get(s,[-1,0],true),undefined);
 assert.equal(c.get(s,[1,0,0],true),undefined);
});
test("cache replacement does not extend another scope or expose disabled reads",()=>{
 let now=0; const c=new SemanticCache(3,100,0.99,()=>now);
 const other={...s,tenant:"other"};
 c.put(s,"same",[1,0],"first",true);
 c.put(other,"same",[1,0],"other",true);
 now=50; c.put(s,"same",[1,0],"updated",true);
 assert.equal(c.get(s,[1,0],false),undefined);
 now=100;
 assert.equal(c.get(other,[1,0],true),undefined);
 assert.equal(c.get(s,[1,0],true),"updated");
 c.invalidate(other);
 assert.equal(c.get(s,[1,0],true),"updated");
});

test("extreme finite embeddings preserve direction without overflow or underflow",()=>{
 const c=new SemanticCache(3,100,0.99,()=>0);
 c.put(s,"large",[Number.MAX_VALUE,Number.MAX_VALUE],"diagonal",true);
 assert.equal(c.get(s,[1,1],true),"diagonal");
 assert.equal(c.get(s,[1,0],true),undefined);
 assert.equal(c.get(s,[Number.MIN_VALUE,Number.MIN_VALUE],true),"diagonal");
 assert.equal(c.get(s,[-Number.MIN_VALUE,-Number.MIN_VALUE],true),undefined);
});

test("capacity eviction removes expired entries even after clock adjustment",()=>{
 let now=50; const c=new SemanticCache(2,100,0.99,()=>now);
 c.put(s,"live",[1,0],"live",true);
 now=0; c.put(s,"expired",[0,1],"expired",true);
 now=100; c.put(s,"new",[-1,0],"new",true);
 assert.equal(c.get(s,[1,0],true),"live");
 assert.equal(c.get(s,[0,1],true),undefined);
 assert.equal(c.get(s,[-1,0],true),"new");
});

test("cache scope encoding prevents delimiter collisions and invalid scopes fail closed",()=>{
 const c=new SemanticCache(3,100,0.99,()=>0);
 const a={...s,user:"a:b",tenant:"c"};
 const b={...s,user:"a",tenant:"b:c"};
 c.put(a,"same",[1,0],"private",true);
 assert.equal(c.get(b,[1,0],true),undefined);
 assert.throws(()=>c.get({...a,policyRevision:" "},[1,0],true));
 c.invalidate(b);
 assert.equal(c.get(a,[1,0],true),"private");
});

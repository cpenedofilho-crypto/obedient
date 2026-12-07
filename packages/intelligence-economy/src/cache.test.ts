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

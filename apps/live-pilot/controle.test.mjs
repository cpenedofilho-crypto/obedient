// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ledgerLocal, sidebandOpen, supervise, usageFrom } from './controle.mjs';

import { FakeSocket } from './fake-sideband.mjs';
const usage={seconds:90,active_seconds:80,paused_seconds:10,video_seconds:60};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('local durable attempt cannot be reused on restart', t=>{
  const dir=mkdtempSync(join(tmpdir(),'live-receipt-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'receipt.jsonl'), a=ledgerLocal(path), b=ledgerLocal(path);
  a.reserve(); assert.throws(()=>b.reserve(),{code:'EEXIST'});
  a.receipt({event:'close_unconfirmed'});
  assert.equal(statSync(path).mode&0o777,0o600);
  const records=readFileSync(path,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(records[0].cents,100); assert.equal(records[1].event,'close_unconfirmed');
  assert.throws(()=>ledgerLocal(path).reserve(),{code:'EEXIST'});
});
test('sideband uses opaque provider ID, fixed host and server-only header',()=>{
  let args;
  class Fake {constructor(...a){args=a;}}
  sidebandOpen({sessionId:'live_test',apiKey:'secret-test',WebSocketClass:Fake});
  assert.deepEqual(args,['wss://api.openai.com/v1/live/sessions/live_test/attach',{headers:{Authorization:'Bearer secret-test'}}]);
  assert.throws(()=>sidebandOpen({sessionId:'../x',apiKey:'key',WebSocketClass:Fake}));
});
test('server timer sends a single close and waits for aggregate usage',async()=>{
  const socket=new FakeSocket(), receipts=[];
  const ctl=supervise(socket,{deadline:performance.now()+15,receipt:r=>receipts.push(r),closeWaitMs:100});
  await ctl.ready; assert.ok(ctl.alive);
  await delay(25); ctl.requestClose();
  assert.deepEqual(socket.sent,[{type:'session.close'}]); assert.equal(receipts.length,0);
  socket.event({type:'session.input_audio.append',audio:'sensitive'});
  socket.event({type:'session.closed',usage,session:{secret:'not retained'}});
  assert.equal(receipts.length,1);
  assert.deepEqual(receipts[0],{event:'closed',usage:usageFrom({usage})});
  assert.equal(socket.closed,true); assert.equal(ctl.alive,false);
  assert.doesNotMatch(JSON.stringify(receipts),/secret|sensitive/);
});
test('attach failure, lost control, and missing final usage never claim success',async()=>{
  const socket=new FakeSocket(); socket.readyState=0; const r=[];
  const ctl=supervise(socket,{deadline:performance.now()+500,receipt:x=>r.push(x),attachWaitMs:5});
  await assert.rejects(ctl.ready); assert.equal(r[0].event,'attach_unconfirmed');
  const s2=new FakeSocket(), ctl2=supervise(s2,{deadline:performance.now()+500,receipt:x=>r.push(x)});
  await ctl2.ready; s2.close(); assert.equal(r[1].event,'close_unconfirmed');
  const s3=new FakeSocket(),ctl3=supervise(s3,{deadline:performance.now()+500,receipt:x=>r.push(x)});
  await ctl3.ready; s3.event({type:'session.closed',usage:{seconds:1}});
  assert.equal(r[2].event,'closed_usage_unconfirmed');
});
test('close timeout stays uncertain and never retries',async()=>{
  const socket=new FakeSocket(), r=[];
  const ctl=supervise(socket,{deadline:performance.now()+500,receipt:x=>r.push(x),closeWaitMs:5});
  await ctl.ready; ctl.requestClose(); ctl.requestClose(); await delay(20);
  assert.equal(socket.sent.length,1); assert.equal(r[0].event,'close_unconfirmed');
});
test('duration estimates are validated and never called a bill',()=>{
  assert.equal(usageFrom({usage}).estimatedUsd,0.09);
  assert.equal(usageFrom({usage:{...usage,video_seconds:100}}),null);
  assert.equal(usageFrom({usage:{...usage,seconds:NaN}}),null);
});

test('native Node WebSocket sends a server-only authorization header on a loopback mock',async t=>{
  const server=createServer().listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const upgrade=once(server,'upgrade').then(([req,socket])=>{
    const authorization=req.headers.authorization;
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return authorization;
  });
  const socket=new WebSocket('ws://127.0.0.1:'+server.address().port,{headers:{Authorization:'Bearer fake-local'}});
  socket.addEventListener('error',()=>{});
  assert.equal(await upgrade,'Bearer fake-local');
});

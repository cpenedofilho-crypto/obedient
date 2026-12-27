// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createPilot, HOST, MODEL } from './server.mjs';
import { FakeSocket } from './fake-sideband.mjs';

const offer = {sdp:'v=0\r\ns=mock\r\n'};
const answer = {session:{id:'live_mock'}, transport:{type:'webrtc',sdp:'v=0\r\ns=answer\r\n'}};
async function running(t, options) {
  const sockets=[];
  const attach=()=>{ const socket=new FakeSocket(); sockets.push(socket); return socket; };
  const server = createPilot({ledger:{reserve(){},receipt(){}},attach,...options}).listen(0, HOST);
  await once(server,'listening');
  t.after(() => { sockets.forEach(socket=>socket.close()); return new Promise(resolve => server.close(resolve)); });
  const origin = 'http://' + HOST + ':' + server.address().port;
  return {origin, sockets, call: (body = offer, from = origin) => fetch(origin + '/api/session',{
    method:'POST', headers:{'content-type':'application/json',origin:from}, body:JSON.stringify(body),
  })};
}

test('serves the local UI but refuses billable calls by default', async t => {
  const {origin,call} = await running(t,{provider:() => assert.fail('unexpected dispatch')});
  const page = await fetch(origin);
  assert.equal(page.status,200);
  assert.match(await page.text(), /Mostrar painel fictício/);
  assert.equal(page.headers.get('cache-control'),'no-store');
  assert.equal((await call()).status,503);
});

test('rejects missing key, foreign origins, unknown fields and oversized SDP', async t => {
  const noProvider = () => assert.fail('unexpected dispatch');
  const {call:missing} = await running(t,{enabled:true,provider:noProvider});
  assert.equal((await missing()).status,503);
  const {call} = await running(t,{enabled:true,apiKey:'test',provider:noProvider});
  assert.equal((await call(offer,'https://example.invalid')).status,403);
  assert.equal((await call({...offer,model:'unexpected'})).status,400);
  assert.equal((await call({sdp:'x'})).status,400);
  assert.equal((await call({sdp:'v=0\n' + 'x'.repeat(70_000)})).status,413);
});

test('sends the documented offer once, with fixed model, no storage and no backend tools', async t => {
  let count = 0;
  const {call} = await running(t,{enabled:true,apiKey:'test',provider:async (url,req) => {
    count++;
    assert.equal(url,'https://api.openai.com/v1/live/sessions');
    assert.equal(req.headers.authorization,'Bearer test');
    const payload = JSON.parse(req.body);
    assert.equal(payload.session.model,MODEL);
    assert.equal(payload.session.store,false);
    assert.equal(payload.session.delegation,undefined);
    assert.deepEqual(payload.transport,{...offer,type:'webrtc'});
    return Response.json(answer,{status:201});
  }});
  const results = await Promise.all([call(),call()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,429]);
  assert.deepEqual(await results.find(r=>r.ok).json(),{sdp:answer.transport.sdp});
  assert.equal(count,1);
});

test('ambiguous failures are sanitized and cannot trigger a repeat', async t => {
  let count = 0;
  const {call} = await running(t,{enabled:true,apiKey:'test',provider:async () => {
    count++; throw new Error('SECRET_TEST');
  }});
  const failed = await call();
  assert.equal(failed.status,502);
  assert.doesNotMatch(await failed.text(),/SECRET_TEST/);
  assert.equal((await call()).status,429);
  assert.equal(count,1);
});

test('does not forward a malformed provider response or provider details', async t => {
  const {call} = await running(t,{enabled:true,apiKey:'test',provider:async () =>
    Response.json({session:{id:'secret'},transport:{type:'webrtc',sdp:'invalid'}},{status:201})});
  const bad = await call();
  assert.equal(bad.status,502);
  assert.doesNotMatch(await bad.text(),/secret|invalid"/);
});

test('missing or exhausted durable reservation prevents any provider call', async t => {
  const rejected=()=>assert.fail('unexpected dispatch');
  const {call:missing}=await running(t,{enabled:true,apiKey:'test',ledger:undefined,provider:rejected});
  assert.equal((await missing()).status,503);
  const {call:exhausted}=await running(t,{enabled:true,apiKey:'test',ledger:{reserve(){throw Error('locked');}},provider:rejected});
  assert.equal((await exhausted()).status,429);
});
test('does not disclose SDP if sideband connection is unavailable', async t => {
  let n=0;
  const {call}=await running(t,{enabled:true,apiKey:'test',provider:async()=>{n++;return Response.json(answer,{status:201});},attach:()=>{throw Error('attach failure');}});
  assert.equal((await call()).status,502);
  assert.equal((await call()).status,429);
  assert.equal(n,1);
});

test('status goes inactive when sideband disconnects', async t => {
  const {origin,call,sockets}=await running(t,{enabled:true,apiKey:'test',provider:async()=>Response.json(answer,{status:201})});
  const status=()=>fetch(origin+'/api/status').then(x=>x.json());
  assert.deepEqual(await status(),{active:false});
  assert.equal((await call()).status,201);
  assert.deepEqual(await status(),{active:true});
  sockets[0].close();
  assert.deepEqual(await status(),{active:false});
});
test('blocks excessive provider answer and never opens a second attempt', async t => {
  const {call}=await running(t,{enabled:true,apiKey:'test',provider:async()=>new Response('x'.repeat(300_000),{status:201})});
  assert.equal((await call()).status,502);
  assert.equal((await call()).status,429);
});

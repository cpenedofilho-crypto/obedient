// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createPilot, HOST } from './server.mjs';
import { FakeSocket } from './fake-sideband.mjs';

test('mobile viewport: consent, demo capture, stopping video, and ending a call', async t => {
  const browser = await chromium.launch({
    executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await page.addInitScript(() => {
    window.calls = {mic:0,camera:0,commands:[],sentVideo:[],peerClosed:false};
    const c = window.calls;
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.video) { c.camera++; throw new Error('Camera denied'); }
      c.mic++;
      const output = new AudioContext().createMediaStreamDestination();
      c.audioTrack = output.stream.getAudioTracks()[0];
      return output.stream;
    };
    class Channel extends EventTarget {
      readyState = 'open';
      emit(type) { this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type})})); }
      send(data) {
        const {type} = JSON.parse(data);
        c.commands.push(type);
        if (type === 'session.close') queueMicrotask(() => this.emit('session.closed'));
      }
      close() { this.readyState = 'closed'; }
    }
    window.RTCPeerConnection = class extends EventTarget {
      iceGatheringState = 'complete';
      addTrack() {}
      addTransceiver(kind,init) {
        if (kind !== 'video' || init.direction !== 'sendonly') throw new Error('Invalid video negotiation');
        return {currentDirection:'sendonly',sender:{replaceTrack:async track => { c.sentVideo.push(track); }}};
      }
      createDataChannel(name) {
        if (name !== 'oai-events') throw new Error('Invalid channel');
        return (this.channel = new Channel());
      }
      async createOffer() { return {sdp:'v=0\r\ns=sim\r\n'}; }
      async setLocalDescription(offer) { this.localDescription = offer; }
      async setRemoteDescription(answer) {
        if (answer.type !== 'answer' || !answer.sdp.includes('sim-answer')) throw new Error('Invalid answer');
        this.channel.emit('session.started');
      }
      close() { c.peerClosed = true; }
    };
  });
  const errors = [];
  page.on('pageerror',err=>errors.push(err.message));
  let requests = 0;
  const socket=new FakeSocket();
  t.after(()=>socket.close());
  const server = createPilot({enabled:true,apiKey:'mock',ledger:{reserve(){},receipt(){}},attach:()=>socket,provider:async () => {
    requests++;
    return Response.json({
      session:{id:'live_mock'},transport:{type:'webrtc',sdp:'v=0\r\ns=sim-answer\r\n'},
    },{status:201});
  }}).listen(0,HOST);
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await page.goto('http://' + HOST + ':' + server.address().port);
  const button = name => page.getByRole('button',{name,exact:true});
  assert.ok(await button('Iniciar chamada').isDisabled());
  assert.ok(await button('Compartilhar câmera').isDisabled());
  assert.equal(requests,0);
  assert.equal(await page.evaluate(()=>window.calls.mic),0);
  await page.getByRole('checkbox').check();
  await button('Iniciar chamada').click();
  await page.getByText(/Conectado em/).waitFor({timeout:6000});
  assert.equal(requests,1);
  assert.ok(await button('Parar vídeo').isDisabled());
  await button('Compartilhar câmera').click();
  await page.getByText(/Vídeo não compartilhado/).waitFor();
  await button('Mostrar painel fictício').click();
  await page.getByText('Compartilhando apenas o painel fictício.').waitFor();
  assert.equal(await page.evaluate(()=>window.calls.sentVideo[0].readyState),'live');
  await button('Alternar valor do frete').click();
  await button('Parar vídeo').click();
  await page.getByText('Vídeo desligado.',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>[
    window.calls.sentVideo[0].readyState,window.calls.sentVideo[1],window.calls.audioTrack.readyState,
  ]),['ended',null,'live']);
  await page.getByRole('checkbox').uncheck();
  await page.getByText('Chamada encerrada pela OpenAI.').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls.commands),['session.instructions.append','session.instructions.append','session.close']);
  assert.deepEqual(await page.evaluate(()=>[window.calls.peerClosed,window.calls.audioTrack.readyState]),[true,'ended']);
  assert.ok(await button('Iniciar chamada').isDisabled());
  assert.equal(requests,1);
  assert.deepEqual(errors,[]);
});

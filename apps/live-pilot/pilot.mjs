// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
const $ = id => document.getElementById(id);
const [consent,start,stop,demo,screen,camera,hide,status,visual,voice,fixture,change] =
  ['consent','start','stop','demo','screen','camera','hide','status','visual','voice','fixture','change'].map($);
const devices = navigator.mediaDevices;
const supported = !!devices?.getUserMedia && typeof RTCPeerConnection === 'function';
let call;
const stopTracks = stream => stream?.getTracks().forEach(t => t.stop());

let freight = 0;
function draw() {
  const c = fixture.getContext('2d');
  if (!c) return;
  c.fillStyle = '#132945';
  c.fillRect(0,0,640,310);
  c.fillStyle = '#fff';
  c.font = 'bold 38px sans-serif';
  c.fillText('Pedido fictício', 42, 62);
  c.font = '34px sans-serif';
  c.fillText('Item: R$ 20',42,131);
  c.fillText(freight ? 'Frete: R$ 5' : 'Frete: grátis',42,191);
  c.fillText('Total: R$ ' + (20 + freight),42,251);
}
draw();
change.onclick = () => { freight = freight ? 0 : 5; draw(); };

function controls() {
  start.disabled = !consent.checked || !!call || !supported;
  stop.disabled = !call || call.closing;
  const visualReady = consent.checked && call?.ready && !call.closing &&
    !call.pending && call.video?.currentDirection === 'sendonly';
  demo.disabled = !visualReady || !!call?.share || !fixture.captureStream;
  camera.disabled = !visualReady || !!call?.share;
  screen.disabled = !visualReady || !!call?.share || !devices?.getDisplayMedia;
  hide.disabled = !visualReady || !call?.share;
  if (!supported) status.textContent = 'Use um navegador compatível em localhost ou HTTPS.';
}
function finish(c,message) {
  if (call !== c) return;
  call = undefined;
  clearTimeout(c.timer);
  clearTimeout(c.finalTimer);
  clearInterval(c.redraw);
  clearTimeout(c.guardTimer);
  c.abort.abort();
  stopTracks(c.mic);
  stopTracks(c.share);
  c.events?.close();
  c.peer.close();
  voice.srcObject = null;
  visual.textContent = 'Vídeo desligado.';
  status.textContent = message;
  controls();
}
function send(c,payload) {
  if (c.events?.readyState !== 'open') return false;
  try { c.events.send(JSON.stringify(payload)); return true; } catch { return false; }
}
function close(c) {
  if (!c || call !== c || c.closing) return;
  c.closing = true;
  stopTracks(c.mic);
  stopTracks(c.share);
  clearInterval(c.redraw);
  clearTimeout(c.timer);
  clearTimeout(c.guardTimer);
  visual.textContent = 'Vídeo desligado.';
  status.textContent = 'Encerrando; áudio e vídeo já desligados.';
  controls();
  if (!send(c,{type:'session.close'})) return finish(c,'Chamada encerrada localmente.');
  c.finalTimer = setTimeout(() => finish(c,'Chamada encerrada localmente; fechamento remoto não confirmado.'),4000);
}
function changeContext(c,active) {
  send(c,{type:'session.instructions.append',event_id:crypto.randomUUID(),delegation_id:null,
    content: active ? 'Use os novos quadros para descrever a vista atual. Não anuncie esta mudança.' :
      'O vídeo foi desligado. Quadros anteriores são histórico, não vista atual. Não anuncie esta mudança.'});
}
async function disableVisual(c) {
  if (call !== c || c.closing) return;
  c.pending = true;
  const sharing = c.share;
  c.share = undefined;
  stopTracks(sharing);
  clearInterval(c.redraw);
  visual.textContent = 'Vídeo desligado.';
  controls();
  try { await c.video.sender.replaceTrack(null); } catch { /* A mídia local já parou. */ }
  if (call !== c || c.closing) return;
  c.pending = false;
  changeContext(c,false);
  controls();
}
function waitIce(peer,signal) {
  return new Promise((resolve,reject) => {
    const timeout = setTimeout(() => done(new Error('Conexão de mídia demorou demais.')),7000);
    const abort = () => done(new Error('Chamada interrompida.'));
    const state = () => { if (peer.iceGatheringState === 'complete') done(); };
    function done(error) {
      clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange',state);
      signal.removeEventListener('abort',abort);
      error ? reject(error) : resolve();
    }
    peer.addEventListener('icegatheringstatechange',state);
    signal.addEventListener('abort',abort,{once:true});
    if (signal.aborted) abort(); else state();
  });
}
// The local client cooperates with the independent server deadline. Failure to
// verify the sideband promptly stops capture; no second session is requested.
async function watchControl(c) {
  if (call !== c || c.closing) return;
  try {
    const response = await fetch('/api/status',{cache:'no-store',signal:AbortSignal.timeout(2000)});
    const body = await response.json();
    if (!response.ok || body.active!==true) throw Error('Controle indisponível.');
    if (call===c&&!c.closing) c.guardTimer=setTimeout(()=>void watchControl(c),1000);
  } catch { if (call===c&&!c.closing) close(c); }
}
async function begin() {
  if (call || !consent.checked || !supported) return;
  let peer;
  try { peer = new RTCPeerConnection(); }
  catch { status.textContent = 'Não foi possível iniciar mídia neste navegador.'; return; }
  const c = {peer,abort:new AbortController(),begin:performance.now(),ready:false,closing:false};
  call = c;
  status.textContent = 'Conectando…';
  c.timer = setTimeout(() => finish(c,'O tempo de conexão se esgotou.'),25_000);
  controls();
  try {
    const mic = await devices.getUserMedia({audio:true,video:false});
    if (call !== c || c.closing) return stopTracks(mic);
    c.mic = mic;
    const audioTracks = mic.getAudioTracks();
    if (!audioTracks.length) throw new Error('Microfone indisponível.');
    for (const track of audioTracks) {
      peer.addTrack(track,mic);
      track.addEventListener('ended',() => close(c),{once:true});
    }
    c.video = peer.addTransceiver('video',{direction:'sendonly'});
    c.events = peer.createDataChannel('oai-events');
    c.events.addEventListener('close',() => finish(c,'A conexão foi fechada; uso final não confirmado.'));
    c.events.addEventListener('message',({data}) => {
      if (call !== c) return;
      let event;
      try { event = JSON.parse(data); } catch { return; }
      if (event?.type === 'session.started' && !c.ready && !c.closing) {
        c.ready = true;
        clearTimeout(c.timer);
        c.timer = setTimeout(() => close(c),90_000);
        status.textContent = 'Conectado em ' + Math.round(performance.now() - c.begin) + ' ms. Teste de até 90 s.';
        if (c.video.currentDirection !== 'sendonly') visual.textContent = 'Vídeo não negociado. Você pode continuar por voz.';
        controls();
      }
      if (event?.type === 'session.closed') finish(c,'Chamada encerrada pela OpenAI.');
    });
    peer.addEventListener('connectionstatechange',() => {
      if (['failed','disconnected','closed'].includes(peer.connectionState))
        finish(c,'Conexão interrompida; uso final não confirmado.');
    });
    peer.addEventListener('track',({track}) => {
      if (call !== c || c.closing || track.kind !== 'audio') return;
      voice.srcObject = new MediaStream([track]);
      void voice.play().catch(() => {});
    });
    await peer.setLocalDescription(await peer.createOffer());
    await waitIce(peer,c.abort.signal);
    const response = await fetch('/api/session',{
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({sdp:peer.localDescription?.sdp}), signal:c.abort.signal,
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.erro ?? 'Falha de conexão.');
    if (call !== c || c.closing) return;
    await peer.setRemoteDescription({type:'answer',sdp:body.sdp});
    void watchControl(c);
  } catch (e) {
    if (!c.closing) finish(c,e instanceof DOMException ? 'Não foi possível iniciar a mídia.' : e.message);
  }
}
async function show(source) {
  const c = call;
  if (!c?.ready || c.pending || c.closing || c.share || c.video?.currentDirection !== 'sendonly') return;
  c.pending = true;
  controls();
  let stream;
  try {
    if (source === 'demo') {
      stream = fixture.captureStream(5);
      draw();
      c.redraw = setInterval(draw,200);
    } else if (source === 'screen') {
      stream = await devices.getDisplayMedia({video:true,audio:false});
    } else {
      stream = await devices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    }
    if (call !== c || c.closing) return stopTracks(stream);
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('Vídeo indisponível.');
    c.share = stream;
    for (const item of stream.getAudioTracks()) item.stop();
    await c.video.sender.replaceTrack(track);
    if (call !== c || c.closing) return;
    if (track.readyState === 'ended') { await disableVisual(c); return; }
    track.addEventListener('ended',() => {
      if (c.share === stream) void disableVisual(c);
    },{once:true});
    visual.textContent = {demo:'Compartilhando apenas o painel fictício.',screen:'Compartilhando a tela escolhida.',camera:'Compartilhando a câmera.'}[source];
    changeContext(c,true);
  } catch {
    stopTracks(stream);
    clearInterval(c.redraw);
    c.share = undefined;
    if (call === c && !c.closing) visual.textContent = 'Vídeo não compartilhado. A chamada pode continuar por voz.';
  } finally {
    c.pending = false;
    if (call === c) controls();
  }
}
consent.onchange = () => {
  if (!consent.checked) close(call);
  controls();
};
start.onclick = begin;
stop.onclick = () => close(call);
demo.onclick = () => show('demo');
screen.onclick = () => show('screen');
camera.onclick = () => show('camera');
hide.onclick = () => { if (call) void disableVisual(call); };
addEventListener('pagehide',() => { if (call) { close(call); if (call) finish(call,'Página fechada.'); } });
controls();

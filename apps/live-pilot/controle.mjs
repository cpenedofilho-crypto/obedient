// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
// Local-only laboratory. This receipt is not the production budget/authorization engine.
import { openSync, writeSync, fsyncSync, closeSync, appendFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const MAX_MS = 90_000;
export const MAX_CENTS = 100;
const USAGE_FIELDS = ['seconds','active_seconds','paused_seconds','video_seconds'];

export function ledgerLocal(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw Error('Caminho absoluto do recibo obrigatório.');
  return {
    reserve() {
      // An existing or unreadable receipt always denies. Never reset after an ambiguous request.
      const fd = openSync(path, 'wx', 0o600);
      try {
        writeSync(fd, JSON.stringify({ event:'reserved', cents:MAX_CENTS, at:new Date().toISOString() })+'\n');
        fsyncSync(fd);
      } finally { closeSync(fd); }
    },
    receipt(result) {
      appendFileSync(path, JSON.stringify({...result, at:new Date().toISOString()})+'\n', {encoding:'utf8',flush:true});
    },
  };
}

export function usageFrom(event) {
  const usage = event?.usage;
  if (!usage || USAGE_FIELDS.some(k=>typeof usage[k]!=='number'||!Number.isFinite(usage[k])||usage[k]<0)) return null;
  const {seconds,active_seconds,paused_seconds,video_seconds}=usage;
  if (active_seconds+paused_seconds>seconds+0.001 || video_seconds>active_seconds+0.001) return null;
  // Round up to the nearest micro-dollar, not down. These are published duration rates, not an invoice.
  return {seconds,active_seconds,paused_seconds,video_seconds,
    estimatedUsd: Math.ceil((active_seconds*50_000+paused_seconds*20_000+video_seconds*20_000)/60)/1e6};
}

export function sidebandOpen({sessionId,apiKey,WebSocketClass=WebSocket}) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length>256 || /[\s/?#]/.test(sessionId))
    throw Error('Sessão inválida.');
  return new WebSocketClass('wss://api.openai.com/v1/live/sessions/'+encodeURIComponent(sessionId)+'/attach',
    {headers:{Authorization:'Bearer '+apiKey}});
}

// Retain no media, transcripts, raw events, credentials or provider session ID in the receipt.
export function supervise(socket,{deadline,receipt,now=()=>performance.now(),closeWaitMs=4000,attachWaitMs=5000}) {
  let readyResolve, readyReject, reached=false, finished=false, closing=false, alarm, attachAlarm, closeAlarm;
  const ready = new Promise((res,rej)=>{readyResolve=res;readyReject=rej;});
  const complete = (outcome,usage=null)=>{
    if (finished) return;
    finished=true; clearTimeout(alarm); clearTimeout(attachAlarm); clearTimeout(closeAlarm);
    if (!reached) readyReject(Error('Canal de controle indisponível.'));
    try { receipt({event:outcome,usage}); } catch { /* Reservation stays locked, even when the receipt cannot be persisted. */ }
    try { socket.close(); } catch {}
  };
  const requestClose=()=>{
    if (finished || closing) return;
    closing=true;
    if (socket.readyState!==1) return complete('close_unconfirmed');
    try { socket.send(JSON.stringify({type:'session.close'})); }
    catch { return complete('close_unconfirmed'); }
    closeAlarm=setTimeout(()=>complete('close_unconfirmed'),closeWaitMs);
  };
  socket.addEventListener('message',({data})=>{
    if (finished || typeof data!=='string' || data.length>64*1024) return;
    let event; try { event=JSON.parse(data); } catch {return;}
    if (event?.type==='session.closed') {
      const usage=usageFrom(event);
      complete(usage?'closed':'closed_usage_unconfirmed',usage);
    }
  });
  socket.addEventListener('close',()=>complete('close_unconfirmed'));
  socket.addEventListener('error',()=>{ if (!closing) requestClose(); });
  const onOpen=()=>{
    if (finished||reached) return;
    clearTimeout(attachAlarm);
    if (now()>=deadline) {requestClose(); return;}
    reached=true; readyResolve();
  };
  socket.addEventListener('open',onOpen);
  attachAlarm=setTimeout(()=>complete('attach_unconfirmed'),attachWaitMs);
  alarm=setTimeout(requestClose,Math.max(0,deadline-now()));
  if (socket.readyState===1) onOpen();
  return {ready,requestClose,get alive(){return reached&&!closing&&!finished;}};
}

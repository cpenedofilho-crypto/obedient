// SPDX-License-Identifier: AGPL-3.0-only
export class FakeSocket extends EventTarget {
  readyState=1; sent=[]; closed=false;
  send(data){this.sent.push(JSON.parse(data));}
  close(){this.closed=true;this.readyState=3;this.dispatchEvent(new Event('close'));}
  event(event){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(event)}));}
}

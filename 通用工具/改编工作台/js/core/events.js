// events.js · 本页的事件总线 + 服务端推送（SSE）。
// 服务端事件 job / delta / changed 收到后原样转发到总线；断了自动重连（1s → 2s → 5s，之后一直 5s），
// 重连成功后发一个本地事件 'reconnected'（data: { pid }），让视图有机会重新拉数据。
// 另外发本地事件 'connection'（data: { state: 'open' | 'lost', pid }），需要的视图可以显示「连接断了」。
// 推送经软件共用的 Base.LINK.req（公用/底座.js，带上本机服务认的头；浏览器自带的那种推送读法带不了头）一块一块读：
// 回话头到了算连上；回话不是 2xx、读到头了、读的时候断了，都算断了。

import { apiUrl } from './base.js';

const handlers = new Map();
const RETRY = [1000, 2000, 5000];
const SERVER_EVENTS = new Set(['job', 'delta', 'changed', 'ping']);

let ctrl = null;       // 当前这一条连接（AbortController）；断了、换项目、disconnect 时换掉
let openNow = null;    // 回话头已经到了的那一条（就是 ctrl 时算连着）
let curPid = null;
let attempt = 0;
let retryTimer = null;
let everOpened = false;
let lost = false;

function on(type, fn) {
  if (!handlers.has(type)) handlers.set(type, new Set());
  handlers.get(type).add(fn);
  return () => off(type, fn);
}

function off(type, fn) {
  const set = handlers.get(type);
  if (set) set.delete(fn);
}

function emit(type, data) {
  const set = handlers.get(type);
  if (set) {
    for (const fn of Array.from(set)) {
      try { fn(data); } catch (err) { console.error('事件处理出错', type, err); }
    }
  }
  const all = handlers.get('*');
  if (all && type !== '*') {
    for (const fn of Array.from(all)) {
      try { fn(type, data); } catch (err) { console.error('事件处理出错', type, err); }
    }
  }
}

// 读 SSE：一块一块喂进来（一行、一个换行都可能被切在两块中间）。
// 一行一行看：空行 = 一段完了；冒号开头的是注释；event: 定名字；data: 可以有好几行（用 \n 接起来）；别的字段（id、retry…）不管。
// 换行认 \r\n、\n、\r。一段完了有 data 才算一个事件：onEvent(名字（没写就是 'message'）, data 的字)
export function sseParser(onEvent) {
  let buf = '';
  let skipLF = false;   // 上一块正好以 \r 收尾：这一块开头的 \n 和它是同一个换行
  let type = '';
  let data = [];
  const line = (s) => {
    if (s === '') {
      if (data.length) onEvent(type || 'message', data.join('\n'));
      type = '';
      data = [];
      return;
    }
    if (s[0] === ':') return;
    const i = s.indexOf(':');
    const field = i < 0 ? s : s.slice(0, i);
    let value = i < 0 ? '' : s.slice(i + 1);
    if (value[0] === ' ') value = value.slice(1);
    if (field === 'event') type = value;
    else if (field === 'data') data.push(value);
  };
  return (text) => {
    if (!text) return;
    if (skipLF) {
      skipLF = false;
      if (text[0] === '\n') text = text.slice(1);
    }
    buf += text;
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      const c = buf[i];
      if (c !== '\n' && c !== '\r') continue;
      line(buf.slice(start, i));
      if (c === '\r') {
        if (i + 1 === buf.length) skipLF = true;
        else if (buf[i + 1] === '\n') i++;
      }
      start = i + 1;
    }
    buf = buf.slice(start);
  };
}

function open() {
  clearTimeout(retryTimer);
  retryTimer = null;
  if (typeof fetch !== 'function' || typeof AbortController !== 'function') return;
  const pid = curPid;
  const me = new AbortController();
  ctrl = me;
  const done = () => dropped(me, pid);
  read(me, pid).then(done, done);
}

async function read(me, pid) {
  const res = await window.Base.LINK.req('GET', apiUrl('/api/events' + (pid ? '?pid=' + encodeURIComponent(pid) : '')), undefined,
    { Accept: 'text/event-stream' }, { signal: me.signal });   // 不是 2xx 它会抛：一样算断了
  if (ctrl !== me) return;
  if (!res.body || !/text\/event-stream/i.test(res.headers.get('content-type') || '')) return;
  opened(me, pid);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const push = sseParser((type, text) => {
    if (ctrl !== me || !SERVER_EVENTS.has(type)) return;
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (type === 'changed' && data && typeof data === 'object' && !data.pid) data.pid = pid;
    emit(type, data);
  });
  while (ctrl === me) {
    const { value, done } = await reader.read();
    if (done) break;
    push(dec.decode(value, { stream: true }));
  }
}

function opened(me, pid) {
  openNow = me;
  const wasLost = lost || attempt > 0;
  attempt = 0;
  lost = false;
  emit('connection', { state: 'open', pid });
  if (everOpened && wasLost) emit('reconnected', { pid });
  everOpened = true;
}

// 这一条断了（或者根本没连上）：还是当前这一条的话，标「断了」，按 1s/2s/5s 再连。已经换掉的（disconnect、换项目）不管
function dropped(me, pid) {
  if (ctrl !== me) return;
  ctrl = null;
  openNow = null;
  me.abort();   // 底下的连接也关掉（比如回话不是 2xx、读的时候出错）
  if (!lost) { lost = true; emit('connection', { state: 'lost', pid }); }
  const wait = RETRY[Math.min(attempt, RETRY.length - 1)];
  attempt++;
  retryTimer = setTimeout(() => { if (curPid === pid) open(); }, wait);
}

function connect(pid) {
  if (pid === curPid && (ctrl || retryTimer)) return;
  disconnect();
  curPid = pid;
  attempt = 0;
  everOpened = false;
  lost = false;
  open();
}

function disconnect() {
  clearTimeout(retryTimer);
  retryTimer = null;
  const c = ctrl;
  ctrl = null;
  openNow = null;
  if (c) c.abort();
  curPid = null;
}

export const bus = {
  on, off, emit, connect, disconnect,
  get pid() { return curPid; },
  get connected() { return !!ctrl && openNow === ctrl; },
};
export default bus;

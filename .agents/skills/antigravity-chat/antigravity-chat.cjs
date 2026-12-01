#!/usr/bin/env node
'use strict';
// 给 Antigravity 发话、等它做完、读回回复。用法见同目录 SKILL.md。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const HOME = path.join(os.homedir(), '.gemini', 'antigravity');
const MINE = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'antigravity-chat');
const LAST = path.join(MINE, 'last_conversation.txt');
const LONG = 20000; // 接着说走命令行，超过这么多字改成「去读这个文件」
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- protobuf：只拆到够用 ----------
function fields(b) {
  const out = [];
  let i = 0;
  const vint = () => {
    let v = 0, s = 0, x;
    do { if (i >= b.length || s > 49) return -1; x = b[i++]; v += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80);
    return v;
  };
  while (i < b.length) {
    const tag = vint();
    const f = Math.floor(tag / 8), wt = tag % 8;
    if (tag < 0 || !f) return null;
    if (wt === 0) { if (vint() < 0) return null; }
    else if (wt === 1 || wt === 5) i += wt === 1 ? 8 : 4;
    else if (wt === 2) {
      const n = vint();
      if (n < 0 || i + n > b.length) return null;
      out.push({ f, v: b.subarray(i, i + n) });
      i += n;
    } else return null;
    if (i > b.length) return null;
  }
  return out;
}
// 顺着字段号往下找，取第一个对得上的那一段
function dig(b, ...nums) {
  for (const f of nums) {
    const hit = b && (fields(b) || []).find(x => x.f === f);
    if (!hit) return null;
    b = hit.v;
  }
  return b;
}
const text = (b, ...nums) => { const v = dig(b, ...nums); return v ? Buffer.from(v).toString('utf8') : ''; };

// ---------- 对话库 ----------
// steps 表一步一行：14 是第一句话，101 是接着说的话，15 是它的回复（字在 20.1）
const REPLY = 15;
function replyAfter(rows, after) {
  let last = '';
  for (const r of rows) {
    if (r.idx <= after || r.step_type !== REPLY) continue;
    const t = text(r.step_payload, 20, 1).trim();
    if (t) last = t;
  }
  return last;
}
function errorAfter(rows, after) {
  const r = rows.find(x => x.idx > after && x.error_details && x.error_details.length);
  return r ? Buffer.from(r.error_details).toString('utf8').replace(/[\p{C}�]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}
function sqlite() { // node:sqlite 会打一句「实验功能」的提醒，压掉
  const warn = process.emitWarning;
  process.emitWarning = () => {};
  try { return require('node:sqlite'); } finally { process.emitWarning = warn; }
}
function query(file, sql) {
  if (!fs.existsSync(file)) return [];
  const db = new (sqlite().DatabaseSync)(file, { readOnly: true });
  try { return db.prepare(sql).all(); } finally { db.close(); }
}
const convDb = id => path.join(HOME, 'conversations', id + '.db');
const steps = id => query(convDb(id), 'select idx, step_type, step_payload, error_details from steps order by idx');
function lastIdx(id) { const r = query(convDb(id), 'select max(idx) m from steps')[0]; return r && r.m != null ? Number(r.m) : -1; }
function modelOf(id) {
  for (const r of query(convDb(id), 'select data from gen_metadata order by idx desc')) { const m = text(r.data, 1, 19); if (m) return m; }
  return '';
}

// ---------- 文件夹对项目 ----------
const norm = p => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
function uriPath(u) { try { return decodeURIComponent(String(u).replace(/^file:\/\/\//i, '')); } catch { return ''; } }
// 在对话总表里找工作区包住这个文件夹的项目，取最贴身、最近用过的
function projectFor(folder, rows) {
  const want = norm(folder);
  let best = null;
  for (const r of rows) {
    if (!r.project_id) continue;
    let uris = [];
    try { uris = JSON.parse(r.workspace_uris || '[]'); } catch {}
    for (const u of uris) {
      const ws = uriPath(u), w = norm(ws);
      if (!w || (want !== w && !want.startsWith(w + '/'))) continue;
      const t = String(r.last_modified_time);
      if (!best || w.length > best.len || (w.length === best.len && t > best.t)) best = { id: r.project_id, workspace: ws, len: w.length, t };
    }
  }
  return best && { id: best.id, workspace: best.workspace };
}
function lastModel() { // Antigravity 里最后选的模型
  try { return (fs.readFileSync(path.join(HOME, 'antigravity_state.pbtxt'), 'utf8').match(/last_selected_agent_model:\s*(\S+)/) || [])[1] || ''; } catch { return ''; }
}

// ---------- 连后台 ----------
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
// 活着的后台，新的在前
function liveHubs(list, alive = pidAlive) {
  return list.filter(h => h && h.pid && h.httpPort && h.csrfToken && alive(h.pid)).sort((a, b) => b.mtime - a.mtime);
}
function readHubs() {
  const dir = path.join(HOME, 'daemon');
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => /^hub_\d+\.json$/.test(n)); } catch {}
  return names.map(n => {
    const p = path.join(dir, n);
    try { return { ...JSON.parse(fs.readFileSync(p, 'utf8')), mtime: fs.statSync(p).mtimeMs }; } catch { return null; }
  });
}
function lsExe() {
  try {
    const m = fs.readFileSync(path.join(HOME, 'bin', 'agentapi.bat'), 'utf8').match(/"([^"]+language_server\.exe)"/i);
    if (m && fs.existsSync(m[1])) return m[1];
  } catch {}
  const p = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
  if (fs.existsSync(p)) return p;
  throw new Error('找不到 Antigravity（language_server.exe）');
}
async function call(hub, method, body) {
  const res = await fetch(`http://127.0.0.1:${hub.httpPort}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': hub.csrfToken },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`${method} 没成（${res.status}）：${raw.slice(0, 300)}`);
  return raw ? JSON.parse(raw) : {};
}
async function connect() {
  for (let n = 0; n < 45; n++) {
    for (const h of liveHubs(readHubs())) {
      try { await call(h, 'ListConversations', { pageSize: 1 }); return h; } catch {}
    }
    if (n === 0) {
      try {
        const exe = path.join(path.dirname(lsExe()), '..', '..', 'Antigravity.exe');
        if (fs.existsSync(exe)) spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
      } catch {}
    }
    await sleep(2000);
  }
  throw new Error('连不上 Antigravity：请先打开 Antigravity');
}
function sendMessage(hub, id, content) {
  let out;
  try {
    out = execFileSync(lsExe(), ['agentapi', 'send-message', id, content], {
      env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${hub.httpPort}`, ANTIGRAVITY_CSRF_TOKEN: hub.csrfToken },
      encoding: 'utf8', windowsHide: true, timeout: 60000,
    });
  } catch (e) { out = String(e.stdout || '') || String(e.message); }
  let j;
  try { j = JSON.parse(out); } catch { throw new Error('接着说没成：' + out.slice(0, 300)); }
  if (j.error || !j.response) throw new Error('接着说没成：' + (j.error || out.slice(0, 300)));
}
async function waitIdle(hub, id, sentAt, ms) {
  let running = false;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const st = (await call(hub, 'GetConversation', { conversationId: id })).state || {};
      const upd = Date.parse(String(st.updateTime || '').replace(/(\.\d{3})\d+/, '$1')) || 0;
      if (st.runState !== 'RUN_STATE_IDLE') running = true;
      else if (running || upd > sentAt) return true;
    } catch {}
    await sleep(2000);
  }
  return false;
}

// ---------- 命令行 ----------
function parseArgs(argv) {
  if (argv[0] === 'read') return { cmd: 'read', thread: argv[1] || 'last' };
  const o = { cmd: 'send', words: [], timeout: 1800, wait: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(a + ' 后面少了值'); return argv[++i]; };
    if (a === '-f') o.file = val();
    else if (a === '--cwd') o.cwd = val();
    else if (a === '--thread') o.thread = val();
    else if (a === '--model') o.model = val();
    else if (a === '--title') o.title = val();
    else if (a === '--timeout') o.timeout = Number(val());
    else if (a === '--no-wait') o.wait = false;
    else o.words.push(a);
  }
  if (!(o.timeout > 0)) throw new Error('--timeout 要填秒数');
  return o;
}
function resolveId(t) {
  if (t !== 'last') return t;
  try { const id = fs.readFileSync(LAST, 'utf8').trim(); if (id) return id; } catch {}
  throw new Error('还没有上一个对话，请给对话 ID');
}
function remember(id) { fs.mkdirSync(MINE, { recursive: true }); fs.writeFileSync(LAST, id); }

async function main() {
  const t0 = Date.now(), r = { ok: false, status: '', error: '', conversation_id: '', project_id: '', workspace: '', model_id: '', seconds: 0, warnings: [] };
  let reply = '', code = 1, o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { r.error = e.message; code = 2; }
  if (o) {
    try {
      let prompt = '';
      if (o.cmd === 'send') {
        prompt = o.file === '-' ? fs.readFileSync(0, 'utf8') : o.file ? fs.readFileSync(o.file, 'utf8') : o.words.join(' ');
        if (!prompt.trim()) { code = 2; throw new Error('没有要发的话'); }
      }
      const hub = await connect();
      if (o.cmd === 'read') {
        r.conversation_id = resolveId(o.thread);
        const st = (await call(hub, 'GetConversation', { conversationId: r.conversation_id })).state || {};
        r.status = st.runState === 'RUN_STATE_IDLE' ? 'done' : 'running';
        reply = replyAfter(steps(r.conversation_id), -1);
        if (r.status === 'running') r.warnings.push('它还在做，回复是之前最后一条');
      } else {
        const sentAt = Date.now();
        let after = -1;
        if (o.thread) {
          r.conversation_id = resolveId(o.thread);
          after = lastIdx(r.conversation_id);
          if (prompt.length > LONG) {
            fs.mkdirSync(path.join(MINE, 'prompts'), { recursive: true });
            const f = path.join(MINE, 'prompts', new Date().toISOString().replace(/[:.]/g, '-') + '.md');
            fs.writeFileSync(f, prompt);
            prompt = `请先完整读这个文件，再照里面的要求做：${f}`;
            r.warnings.push('话太长，存进了 ' + f + '，只发了「去读这个文件」');
          }
          sendMessage(hub, r.conversation_id, prompt);
        } else {
          const folder = o.cwd || process.cwd();
          const p = projectFor(folder, query(path.join(HOME, 'conversation_summaries.db'), 'select project_id, workspace_uris, last_modified_time from conversation_summaries'));
          if (p) { r.project_id = p.id; r.workspace = p.workspace; }
          else r.warnings.push(`Antigravity 里没有包住 ${folder} 的项目，这个对话没有工作区`);
          const body = { model: o.model || lastModel() || 'pro', prompt: [{ text: prompt }] };
          if (o.title) body.title = o.title;
          if (p) body.projectId = p.id;
          const res = await call(hub, 'CreateConversation', body);
          r.conversation_id = (res.conversation && res.conversation.id) || '';
          if (!r.conversation_id) throw new Error('新对话没建成：' + JSON.stringify(res).slice(0, 300));
        }
        remember(r.conversation_id);
        r.status = 'sent';
        if (o.wait) {
          r.status = (await waitIdle(hub, r.conversation_id, sentAt, o.timeout * 1000)) ? 'done' : 'running';
          let rows = [];
          for (let n = 0; n < 3; n++) { try { rows = steps(r.conversation_id); break; } catch { await sleep(500); } }
          reply = replyAfter(rows, after);
          if (r.status === 'done' && !reply) {
            r.error = errorAfter(rows, after);
            if (!r.error) r.warnings.push('它做完了，但没认出回复文字');
          }
        }
      }
      try { r.model_id = modelOf(r.conversation_id); } catch {}
      r.ok = !r.error;
      code = r.error ? 1 : r.status === 'running' && o.cmd === 'send' && o.wait ? 124 : 0;
    } catch (e) { r.error = e.message; }
  }
  r.seconds = Math.round((Date.now() - t0) / 100) / 10;
  if (reply) console.log('=== Antigravity 回复 ===\n' + reply);
  console.log('RESULT_JSON ' + JSON.stringify(r));
  process.exitCode = code;
}

module.exports = { fields, dig, text, replyAfter, errorAfter, projectFor, liveHubs, parseArgs };
if (require.main === module) main();

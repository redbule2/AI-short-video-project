// script/model.js · 对剧本对象的纯操作（不碰 DOM，Node 里能测）。
// 约定：所有改动都是「就地改」传进来的 script（视图里就是 sync.doc，它从头到尾是同一个对象），
// 需要「撤销」的操作返回一份 info，交给对应的 restore* / revert* 原样放回去。

import { parseLines, parseLine, speakersOf, beatSec, estimateBeatSec, withDefaults, parseEpisodeText, mergeParsedIntoScript, sameTextKey } from '../../core/scriptfmt.js';

// ───────── 小工具 ─────────
const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
export function makeId(prefix) {
  let s = '';
  for (let i = 0; i < 8; i++) s += ABC[Math.floor(Math.random() * ABC.length)];
  return prefix + '_' + s;
}

export function clone(x) {
  if (x === undefined) return undefined;
  if (typeof structuredClone === 'function') return structuredClone(x);
  return JSON.parse(JSON.stringify(x));
}

const scenesOf = (script) => (script && Array.isArray(script.scenes) ? script.scenes : []);

// 一整集按顺序摊平：[{ beat, scene, si, bi, no }]
export function flatBeats(script) {
  const out = [];
  let no = 0;
  scenesOf(script).forEach((scene, si) => {
    (scene.beats || []).forEach((beat, bi) => { out.push({ beat, scene, si, bi, no: ++no }); });
  });
  return out;
}

export function findBeat(script, beatId) {
  let no = 0;
  const scenes = scenesOf(script);
  for (let si = 0; si < scenes.length; si++) {
    const beats = scenes[si].beats || [];
    for (let bi = 0; bi < beats.length; bi++) {
      no++;
      if (beats[bi].id === beatId) return { beat: beats[bi], scene: scenes[si], si, bi, no };
    }
  }
  return null;
}

export function findScene(script, sceneId) {
  const scenes = scenesOf(script);
  const si = scenes.findIndex((s) => s.id === sceneId);
  return si < 0 ? null : { scene: scenes[si], si };
}

export function beatIds(script) {
  return new Set(flatBeats(script).map((x) => x.beat.id));
}

export function newBeat(newId = makeId, text = '', extra = {}) {
  return { id: newId('b'), text, sec: null, src: null, fidelity: null, origin: 'user', locked: false, ...extra };
}

export function newScene(newId = makeId, extra = {}) {
  return { id: newId('s'), io: '', place: '', time: '', tag: '', beats: [], ...extra };
}

// 「我自己写」：一场一条的空稿，标题和接讲钩从大纲来
export function emptyScript({ eid, episode, newId = makeId } = {}) {
  const ep = episode || {};
  const scene = newScene(newId, { place: (ep.places && ep.places[0]) || '' });
  scene.beats.push(newBeat(newId, ''));
  return {
    episodeId: eid || ep.id, status: 'edited',
    title: ep.title || '', pickup: ep.pickup || '', core: ep.core || '', hook: ep.hook || '',
    scenes: [scene], suggestions: [], notes: [], aiRef: null,
    basedOnPlanHash: ep.planHash || '',
  };
}

// ───────── 条的增删移 ─────────

// 在 beatId 这一条后面加一条；beatId 为空 → 加在最后一场的最后（一场都没有就先建一场）
export function addBeatAfter(script, beatId, { newId = makeId, text = '', extra } = {}) {
  const b = newBeat(newId, text, extra);
  const hit = beatId ? findBeat(script, beatId) : null;
  if (hit) { hit.scene.beats.splice(hit.bi + 1, 0, b); return b; }
  if (!Array.isArray(script.scenes)) script.scenes = [];
  if (!script.scenes.length) script.scenes.push(newScene(newId));
  const last = script.scenes[script.scenes.length - 1];
  (last.beats ||= []).push(b);
  return b;
}

// 在某一场开头加一条
export function addBeatAtSceneStart(script, sceneId, { newId = makeId, text = '' } = {}) {
  const hit = findScene(script, sceneId);
  if (!hit) return null;
  const b = newBeat(newId, text);
  (hit.scene.beats ||= []).unshift(b);
  return b;
}

// 在 sceneId 后面加一场（带一条空的）；sceneId 为空 → 加在最后
export function addSceneAfter(script, sceneId, { newId = makeId, withBeat = true, copyFrom = null } = {}) {
  if (!Array.isArray(script.scenes)) script.scenes = [];
  const hit = sceneId ? findScene(script, sceneId) : null;
  const sc = newScene(newId, copyFrom ? { io: copyFrom.io || '', time: copyFrom.time || '', tag: copyFrom.tag || '' } : {});
  const beat = withBeat ? newBeat(newId, '') : null;
  if (beat) sc.beats.push(beat);
  script.scenes.splice(hit ? hit.si + 1 : script.scenes.length, 0, sc);
  return { scene: sc, beat };
}

// 拿掉指向这些条的建议和批注（返回拿掉的，带原来的位置，撤销时放回去）
function takeRefs(script, ids) {
  const out = { suggestions: [], notes: [] };
  for (const key of ['suggestions', 'notes']) {
    const list = Array.isArray(script[key]) ? script[key] : [];
    const keep = [];
    list.forEach((x, index) => {
      if (x && x.beatId && ids.has(x.beatId)) out[key].push({ item: x, index });
      else keep.push(x);
    });
    if (Array.isArray(script[key])) script[key] = keep;
  }
  return out;
}
function putRefs(script, refs) {
  for (const key of ['suggestions', 'notes']) {
    const back = (refs && refs[key]) || [];
    if (!back.length) continue;
    if (!Array.isArray(script[key])) script[key] = [];
    const list = script[key];
    for (const { item, index } of back) {
      if (list.some((x) => x && x.id === item.id)) continue;
      list.splice(Math.min(index, list.length), 0, item);
    }
  }
}

// 删一条（指向它的建议和批注一起拿掉）→ info，给 restoreBeat
export function deleteBeat(script, beatId) {
  const hit = findBeat(script, beatId);
  if (!hit) return null;
  hit.scene.beats.splice(hit.bi, 1);
  const refs = takeRefs(script, new Set([beatId]));
  return { kind: 'beat', beat: hit.beat, sceneId: hit.scene.id, index: hit.bi, no: hit.no, refs };
}

export function restoreBeat(script, info) {
  if (!info || findBeat(script, info.beat.id)) return false;
  let sc = findScene(script, info.sceneId);
  if (!sc) {
    // 那一场也没了：放回最近的一场
    if (!scenesOf(script).length) script.scenes = [newScene()];
    sc = { scene: script.scenes[Math.min(script.scenes.length - 1, 0)], si: 0 };
  }
  sc.scene.beats.splice(Math.min(info.index, sc.scene.beats.length), 0, info.beat);
  putRefs(script, info.refs);
  return true;
}

// 删一场（连同里面的条、指向这些条的建议和批注）
export function deleteScene(script, sceneId) {
  const hit = findScene(script, sceneId);
  if (!hit) return null;
  script.scenes.splice(hit.si, 1);
  const ids = new Set((hit.scene.beats || []).map((b) => b.id));
  const refs = takeRefs(script, ids);
  return { kind: 'scene', scene: hit.scene, index: hit.si, refs };
}

export function restoreScene(script, info) {
  if (!info || findScene(script, info.scene.id)) return false;
  if (!Array.isArray(script.scenes)) script.scenes = [];
  script.scenes.splice(Math.min(info.index, script.scenes.length), 0, info.scene);
  putRefs(script, info.refs);
  return true;
}

// 上移 / 下移一条：到了场的边上就挪进上一场的末尾 / 下一场的开头
export function moveBeat(script, beatId, dir) {
  const hit = findBeat(script, beatId);
  if (!hit) return false;
  const { scene, si, bi, beat } = hit;
  const scenes = script.scenes;
  if (dir < 0) {
    if (bi > 0) { scene.beats.splice(bi, 1); scene.beats.splice(bi - 1, 0, beat); return true; }
    if (si === 0) return false;
    scene.beats.splice(bi, 1);
    scenes[si - 1].beats.push(beat);
    return true;
  }
  if (bi < scene.beats.length - 1) { scene.beats.splice(bi, 1); scene.beats.splice(bi + 1, 0, beat); return true; }
  if (si === scenes.length - 1) return false;
  scene.beats.splice(bi, 1);
  scenes[si + 1].beats.unshift(beat);
  return true;
}

// 拖到 beforeBeatId 前面（null = 那一场的最后）
export function moveBeatBefore(script, beatId, targetSceneId, beforeBeatId) {
  if (beatId === beforeBeatId) return false;
  const hit = findBeat(script, beatId);
  const tgt = findScene(script, targetSceneId);
  if (!hit || !tgt) return false;
  const before = hit.scene.beats.slice();
  hit.scene.beats.splice(hit.bi, 1);
  let i = beforeBeatId ? tgt.scene.beats.findIndex((b) => b.id === beforeBeatId) : -1;
  if (i < 0) i = tgt.scene.beats.length;
  tgt.scene.beats.splice(i, 0, hit.beat);
  return !(tgt.scene === hit.scene && before.every((b, k) => b === tgt.scene.beats[k]));
}

export function moveScene(script, sceneId, dir) {
  const hit = findScene(script, sceneId);
  if (!hit) return false;
  const j = hit.si + (dir < 0 ? -1 : 1);
  if (j < 0 || j >= script.scenes.length) return false;
  script.scenes.splice(hit.si, 1);
  script.scenes.splice(j, 0, hit.scene);
  return true;
}

// 从 pos 处拆成两条：前半留在原条，后半成新的一条（出处、新编跟着走；时长改回估算）
export function splitBeat(script, beatId, pos, { newId = makeId } = {}) {
  const hit = findBeat(script, beatId);
  if (!hit) return null;
  const text = String(hit.beat.text || '');
  const p = Math.max(0, Math.min(text.length, Number(pos) || 0));
  const a = text.slice(0, p).replace(/[ \t]*\n*$/, '');
  const b = text.slice(p).replace(/^\n+/, '');
  if (!a.trim() || !b.trim()) return null;
  hit.beat.text = a;
  hit.beat.sec = null;
  hit.beat.origin = 'user';
  const nb = newBeat(newId, b, { src: hit.beat.src ?? null, fidelity: hit.beat.fidelity ?? null, locked: !!hit.beat.locked });
  hit.scene.beats.splice(hit.bi + 1, 0, nb);
  return nb;
}

// 没有光标位置时，从中间那个换行处拆开
export function middleSplitPos(text) {
  const t = String(text || '');
  const idx = [];
  for (let i = 0; i < t.length; i++) if (t[i] === '\n' && t.slice(0, i).trim() && t.slice(i).trim()) idx.push(i);
  if (!idx.length) return -1;
  const mid = t.length / 2;
  return idx.reduce((best, i) => (Math.abs(i - mid) < Math.abs(best - mid) ? i : best), idx[0]);
}

// 和下一条合并（同一场里的下一条；这一场最后一条就和下一场第一条合）
export function mergeBeatWithNext(script, beatId) {
  const flat = flatBeats(script);
  const k = flat.findIndex((x) => x.beat.id === beatId);
  if (k < 0 || k === flat.length - 1) return null;
  const a = flat[k];
  const b = flat[k + 1];
  const info = { a: clone(a.beat), b: clone(b.beat), bSceneId: b.scene.id, bIndex: b.bi };
  const ta = String(a.beat.text || '').replace(/\s+$/, '');
  const tb = String(b.beat.text || '').replace(/^\s+/, '');
  a.beat.text = ta && tb ? ta + '\n' + tb : ta || tb;
  a.beat.sec = typeof a.beat.sec === 'number' && typeof b.beat.sec === 'number' ? a.beat.sec + b.beat.sec : null;
  a.beat.origin = 'user';
  if (a.beat.src == null && b.beat.src != null) a.beat.src = b.beat.src;
  b.scene.beats.splice(b.bi, 1);
  // 指向被并掉那条的建议、批注改指向合并后的这一条
  for (const key of ['suggestions', 'notes']) {
    for (const x of script[key] || []) if (x && x.beatId === b.beat.id) x.beatId = a.beat.id;
  }
  return info;
}

// 和上一场合并：这一场的条接到上一场末尾
export function mergeSceneWithPrev(script, sceneId) {
  const hit = findScene(script, sceneId);
  if (!hit || hit.si === 0) return false;
  const prev = script.scenes[hit.si - 1];
  prev.beats.push(...(hit.scene.beats || []));
  script.scenes.splice(hit.si, 1);
  return true;
}

// 人改了这一条的字
export function setBeatText(beat, text) {
  if (!beat || beat.text === text) return false;
  beat.text = text;
  beat.origin = 'user';
  return true;
}

export function setBeatSec(beat, sec) {
  if (!beat) return false;
  const v = sec == null || sec === '' ? null : Math.max(1, Math.min(600, Math.round(Number(sec))));
  if (v != null && !Number.isFinite(v)) return false;
  if (beat.sec === v) return false;
  beat.sec = v;
  return true;
}

// ───────── 建议和批注 ─────────

export function pruneOrphans(script) {
  const ids = beatIds(script);
  let n = 0;
  for (const key of ['suggestions', 'notes']) {
    if (!Array.isArray(script[key])) continue;
    const before = script[key].length;
    script[key] = script[key].filter((x) => !x || !x.beatId || ids.has(x.beatId));
    n += before - script[key].length;
  }
  return n;
}

// 稿纸上要显示的建议：开着、指向的条还在 → Map(beatId → [建议])
export function visibleSuggestions(script) {
  const ids = beatIds(script);
  const map = new Map();
  for (const g of (script && script.suggestions) || []) {
    if (!g || g.state !== 'open' || !g.beatId || !ids.has(g.beatId)) continue;
    if (!map.has(g.beatId)) map.set(g.beatId, []);
    map.get(g.beatId).push(g);
  }
  return map;
}

export function openSuggestionCount(script, jobId) {
  let n = 0;
  for (const list of visibleSuggestions(script).values()) for (const g of list) if (!jobId || g.jobId === jobId) n++;
  return n;
}

// 照改 → undo info（给 revertAccept）
export function acceptSuggestion(script, gid, { newId = makeId } = {}) {
  const g = (script.suggestions || []).find((x) => x && x.id === gid);
  if (!g || g.state !== 'open') return null;
  const hit = findBeat(script, g.beatId);
  if (!hit) return null;
  const info = { gid, kind: g.kind, prevState: g.state };
  if (g.kind === 'add') {
    const nb = newBeat(newId, String(g.newText || ''), { fidelity: 'new' });
    hit.scene.beats.splice(hit.bi + 1, 0, nb);
    info.addedId = nb.id;
  } else if (g.kind === 'remove') {
    g.state = 'accepted';
    info.removed = deleteBeat(script, g.beatId);
    // deleteBeat 会把这条建议一起拿走；这条建议本身记成已照改，跟着条一起放回去
    return info;
  } else {
    info.beatId = hit.beat.id;
    info.prevText = hit.beat.text;
    info.prevOrigin = hit.beat.origin;
    hit.beat.text = String(g.newText ?? '');
    hit.beat.origin = 'user';
  }
  g.state = 'accepted';
  return info;
}

export function revertAccept(script, info) {
  if (!info) return false;
  if (info.kind === 'remove') {
    if (info.removed) {
      restoreBeat(script, info.removed);
    }
    const g = (script.suggestions || []).find((x) => x && x.id === info.gid);
    if (g) g.state = 'open';
    return true;
  }
  const g = (script.suggestions || []).find((x) => x && x.id === info.gid);
  if (info.kind === 'add') {
    const hit = findBeat(script, info.addedId);
    if (hit) hit.scene.beats.splice(hit.bi, 1);
  } else {
    const hit = findBeat(script, info.beatId);
    if (hit) { hit.beat.text = info.prevText; hit.beat.origin = info.prevOrigin; }
  }
  if (g) g.state = 'open';
  return true;
}

export function rejectSuggestion(script, gid) {
  const g = (script.suggestions || []).find((x) => x && x.id === gid);
  if (!g || g.state !== 'open') return false;
  g.state = 'rejected';
  return true;
}

// 全部照改 / 全部不改（jobId 给了只动那个任务的）→ 动了几条
export function acceptAll(script, jobId, opts) {
  const ids = [];
  for (const list of visibleSuggestions(script).values()) for (const g of list) if (!jobId || g.jobId === jobId) ids.push(g.id);
  let n = 0;
  for (const id of ids) if (acceptSuggestion(script, id, opts)) n++;
  return n;
}
export function rejectAll(script, jobId) {
  const ids = [];
  for (const list of visibleSuggestions(script).values()) for (const g of list) if (!jobId || g.jobId === jobId) ids.push(g.id);
  let n = 0;
  for (const id of ids) if (rejectSuggestion(script, id)) n++;
  return n;
}

export function applyNoteFix(script, noteId) {
  const n = (script.notes || []).find((x) => x && x.id === noteId);
  if (!n || n.fix == null) return false;
  const hit = findBeat(script, n.beatId);
  if (!hit) return false;
  hit.beat.text = String(n.fix);
  hit.beat.origin = 'user';
  n.state = 'done';
  return true;
}

export function setNoteState(script, noteId, state) {
  const n = (script.notes || []).find((x) => x && x.id === noteId);
  if (!n || !['open', 'done', 'dismissed'].includes(state) || n.state === state) return false;
  n.state = state;
  return true;
}

// ───────── 撤销用的快照 ─────────
const SNAP_KEYS = ['title', 'pickup', 'core', 'hook', 'scenes'];

export function snapshot(script) {
  const s = {};
  for (const k of SNAP_KEYS) s[k] = clone(script[k]);
  s.suggestions = clone(script.suggestions || []);
  s.notes = clone(script.notes || []);
  return s;
}

// 放回一份快照：正文整份换；建议和批注用快照里的那份，快照之后 AI 新加的（快照里没有这个 id）留着；
// 最后把指向不存在的条的拿掉
export function applySnapshot(script, snap) {
  for (const k of SNAP_KEYS) script[k] = clone(snap[k]);
  for (const key of ['suggestions', 'notes']) {
    const mine = clone(snap[key] || []);
    const known = new Set(mine.map((x) => x && x.id));
    const extra = (script[key] || []).filter((x) => x && !known.has(x.id));
    script[key] = mine.concat(extra);
  }
  pruneOrphans(script);
  return script;
}

export function sameBody(a, b) {
  return JSON.stringify(SNAP_KEYS.map((k) => a && a[k])) === JSON.stringify(SNAP_KEYS.map((k) => b && b[k]));
}

// 手上的稿子（doc）和撤销栈里「现在这一步」（cur）比一比，这一下该怎么记：
//   'push'    正文变了 → 记新的一步（重做那一摞清空）
//   'refresh' 正文没变，但建议 / 批注变了（AI 后来加的、撤销时留下来的）→ 把现在这一步换成最新的样子，
//             步数不动、能重做的留着（不然「改一条 → 撤销 → 重做」会说没有能重做的了）
//   'keep'    一样 → 什么都不用做
export function stepKind(doc, cur) {
  if (!sameBody(doc, cur)) return 'push';
  const side = (s) => JSON.stringify([(s && s.suggestions) || [], (s && s.notes) || []]);
  return side(doc) === side(cur) ? 'keep' : 'refresh';
}

// ───────── 纯文本模式：把框里的字拆回稿子 ─────────

// 这一趟纯文本里，因为条在框里被删了、暂时拿下来的建议 / 批注。条粘回来时再放回去。
// 一趟（从切进纯文本到离开）从头到尾用同一个。
export function plainHeld() {
  return { suggestions: new Map(), notes: new Map() };
}

const HEAD_KEYS = ['title', 'pickup', 'core', 'hook'];
const parsedKey = (p) => JSON.stringify([p.title, p.pickup, p.core, p.hook, p.scenes]);
const bodyOf = (s) => {
  const o = { suggestions: [], notes: [] };
  for (const k of SNAP_KEYS) o[k] = clone(s[k]);
  return o;
};

// 把框里的字（text）拆回稿子（doc，就地改）。
//   snap        切进纯文本时的整份稿子（snapshot：正文 + 建议 + 批注）
//   baseText    切进来时框里的字；baseParsed = 它拆出来的样子
//   parsed      parseEpisodeText(text) 的结果（text === baseText 时用不着）
//   held        plainHeld()
// 正文：每次都对着切进来时的那一份拆，不对着上一回拆出来的 ——
//   · 中途删掉、后来又粘回来的条，编号、锁定、出处（AI 写的 / 人改的）都认得回来；
//   · 字改回切进来时的样子，或者只多了空行空格（拆出来和切进来时拆出来的一个样）→ 正文和切进来时一模一样，
//     不会多出一步看不见的改动；
//   · 没动过的集名、接讲钩照切进来时的原样留着（它们里面的回车、首尾空格在框里放不下，拆回来会被压掉）；
//   · 对不上切进来那一份的条（这一趟里新加的、挨着改了又加的），再对着上一回拆出来的认一遍，沿用它的编号 ——
//     不然新条每停一次手就换一个编号，AI 刚挂在它身上的建议和批注就丢了。
// 建议 / 批注：以手上现在这一份为准（AI、别处后来加的、删的、换了状态的都算数）；
//   条没了的先拿下来放进 held，条回来了再放回原来的位置。
// 回 false = 一场也没认出来，稿子没动。
export function applyPlainText(doc, snap, { text, baseText, parsed, baseParsed, newId, held } = {}) {
  if (!doc || !snap) return false;
  const same = text === baseText || (!!parsed && !!baseParsed && parsedKey(parsed) === parsedKey(baseParsed));
  if (!same && (!parsed || !(parsed.scenes || []).length)) return false;
  let body;
  if (same) {
    body = bodyOf(snap);
  } else {
    body = mergeParsedIntoScript(bodyOf(snap), parsed, { newId });
    if (baseParsed) keepUntouched(body, snap, parsed, baseParsed);
    const prev = bodyOf(doc);
    adoptPrevIds(body, snap, mergeParsedIntoScript(prev, parsed, { newId: () => '' }), prev);
  }
  for (const k of SNAP_KEYS) doc[k] = body[k];
  const ids = beatIds(doc);
  const keep = held || plainHeld();
  for (const key of ['suggestions', 'notes']) doc[key] = settleSide(doc[key], keep[key], snap[key], ids);
  return true;
}

// 框里没动过的地方（拆出来和切进来时拆出来的一样），照切进来时的原样留着：
// 集名、接讲钩、场头、出处里那些框里放不下的写法（回车、首尾空格、「室内」、地点里的｜、没写改没改），
// 拆回来会被改成规矩的样子 —— 没动过的不该跟着变
function keepUntouched(body, snap, parsed, baseParsed) {
  for (const k of HEAD_KEYS) if (parsed[k] === baseParsed[k]) body[k] = clone(snap[k]);
  const ss = snap.scenes || [];
  const bs = baseParsed.scenes || [];
  const ps = parsed.scenes || [];
  if (ss.length === bs.length) {
    (body.scenes || []).forEach((sc, i) => {
      if (!ss[i] || !ps[i]) return;
      for (const k of ['io', 'place', 'time', 'tag']) if (ps[i][k] === bs[i][k] && ss[i][k] != null) sc[k] = ss[i][k];
    });
  }
  const flat = (x) => (x.scenes || []).flatMap((s) => s.beats || []);
  const sf = flat(snap);
  const bf = flat(baseParsed);
  const pf = flat(parsed);
  if (sf.length !== bf.length) return;
  const at = new Map(sf.map((b, i) => [b.id, i]));
  flat(body).forEach((b, j) => {
    const i = at.get(b.id);
    if (i == null || !pf[j]) return;
    for (const k of ['src', 'fidelity']) if (pf[j][k] === bf[i][k]) b[k] = sf[i][k];
  });
}

// body = 对着切进来那一份拆出来的；prev = 同样的字对着上一回拆出来的那一份（prevDoc）拆出来的（场、条的位置一一对应）。
// 1) body 里没对上的条 / 场（编号是新发的），prev 里对上了、那个编号 body 里又没人用 → 沿用 prev 的那一条；
// 2) 还是没认出来的条（多半是剪下来粘到别处去了）：按字找一条现在没人用的老条 —— 先找切进来那一份的，
//    再找上一回拆出来的。找到了就还是它：编号、锁定、出处都跟着走，挂在它身上的建议和批注也就还在
function adoptPrevIds(body, snap, prev, prevDoc) {
  const snapBeats = beatIds(snap);
  const known = new Set([...snapBeats, ...beatIds(prevDoc)]);
  const snapScenes = new Set((snap.scenes || []).map((s) => s && s.id));
  const usedBeats = beatIds(body);
  const usedScenes = new Set((body.scenes || []).map((s) => s.id));
  (body.scenes || []).forEach((sc, si) => {
    const ps = (prev.scenes || [])[si];
    if (!ps) return;
    if (!snapScenes.has(sc.id) && ps.id && !usedScenes.has(ps.id)) { usedScenes.add(ps.id); sc.id = ps.id; }
    (sc.beats || []).forEach((b, bi) => {
      const pb = (ps.beats || [])[bi];
      if (!pb || !pb.id || snapBeats.has(b.id) || usedBeats.has(pb.id)) return;
      usedBeats.add(pb.id);
      sc.beats[bi] = pb;
    });
  });
  const pool = new Map();
  for (const src of [snap, prevDoc]) {
    for (const sc of src.scenes || []) for (const b of sc.beats || []) {
      if (!b || !b.id) continue;
      const k = sameTextKey(b.text);
      if (!pool.has(k)) pool.set(k, []);
      pool.get(k).push(b);
    }
  }
  for (const sc of body.scenes || []) {
    (sc.beats || []).forEach((b, bi) => {
      if (known.has(b.id)) return;
      const old = (pool.get(sameTextKey(b.text)) || []).find((x) => !usedBeats.has(x.id));
      if (!old) return;
      usedBeats.add(old.id);
      const nb = clone(old);
      for (const k of ['src', 'fidelity', 'sec']) if (b[k] != null) nb[k] = b[k];
      sc.beats[bi] = nb;
    });
  }
}

// 一份建议（或批注）单子怎么留：now = 手上现在的；held = 之前因为条没了拿下来的；
// order = 切进来时的那一份（放回去时照它排位置）；ids = 现在还在的条
function settleSide(now, held, order, ids) {
  const alive = (x) => !x.beatId || ids.has(x.beatId);
  const out = [];
  for (const x of Array.isArray(now) ? now : []) {
    if (!x) continue;
    if (alive(x)) { out.push(x); held.delete(x.id); } else held.set(x.id, x);
  }
  const have = new Set(out.map((x) => x.id));
  const back = [...held.values()].filter((x) => alive(x) && !have.has(x.id));
  if (!back.length) return out;
  const rank = new Map((order || []).map((x, i) => [x && x.id, i]));
  const at = (x) => (rank.has(x.id) ? rank.get(x.id) : Infinity);
  back.sort((a, b) => (at(a) - at(b)) || 0);
  for (const x of back) {
    held.delete(x.id);
    // 放在「切进来时排在它后面的第一条」之前；切进来以后才有的都算排在后面
    const i = at(x) === Infinity ? -1 : out.findIndex((y) => at(y) > at(x));
    out.splice(i < 0 ? out.length : i, 0, x);
  }
  return out;
}

// ───────── 名字、颜色、标签 ─────────

// 这一集的人：已经说过话的人（按出场顺序）+ 大纲里的人
export function nameOrder(script, episode) {
  const out = [];
  const seen = new Set();
  for (const n of [...(script ? speakersOf(script) : []), ...((episode && episode.people) || [])]) {
    const v = String(n || '').trim();
    if (v && !seen.has(v)) { seen.add(v); out.push(v); }
  }
  return out;
}

// 名字 → who-1..5（说过话的按出场顺序，没说过话的接在后面）
export function whoClassMap(names) {
  const m = new Map();
  names.forEach((n, i) => m.set(n, 'who-' + ((i % 5) + 1)));
  return m;
}

// 场景标签 → g-chip--tag1..6（按出现顺序）
export function tagClassMap(script) {
  const m = new Map();
  for (const sc of scenesOf(script)) {
    const t = String(sc.tag || '').trim();
    if (t && !m.has(t)) m.set(t, 'g-chip--tag' + ((m.size % 6) + 1));
  }
  return m;
}

// Tab 起台词：光标前面这一行是不是空的（行首或空行）
export function lineStartInfo(text, pos) {
  const t = String(text || '');
  const p = Math.max(0, Math.min(t.length, pos));
  const ls = t.lastIndexOf('\n', p - 1) + 1;
  const before = t.slice(ls, p);
  return { lineStart: ls, atStart: before.trim() === '', before };
}

// 光标前最近一句台词是谁说的
export function lastSpeakerBefore(text, pos) {
  const lines = String(text || '').slice(0, pos).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const p = parseLine(lines[i]);
    if (p && p.type === 'dialog') return p.who;
  }
  return null;
}

// 第一次按 Tab 用谁：不是上一个说话的人里排最前的
export function firstSpeakerIndex(names, lastSpeaker) {
  if (!names.length) return -1;
  if (!lastSpeaker) return 0;
  const i = names.indexOf(lastSpeaker);
  if (i < 0) return 0;
  return names.length > 1 ? (i + 1) % names.length : i;
}

// ───────── 显示 ⇄ 打字框的光标换算 ─────────

// 第 li 行（按 \n 切，从 0 数）开头在整段文字里的位置
export function lineStartOffset(text, li) {
  const lines = String(text || '').split('\n');
  let p = 0;
  for (let i = 0; i < li && i < lines.length; i++) p += lines[i].length + 1;
  return Math.min(p, String(text || '').length);
}

// 显示用：按 \n 切行，保留原来的行号（空行不显示）
export function displayLines(text) {
  const out = [];
  String(text || '').split('\n').forEach((raw, li) => {
    const p = parseLine(raw);
    if (p) out.push({ ...p, li });
  });
  return out;
}

// ───────── 时长 ─────────
export function beatSecInfo(beat, settings) {
  const s = withDefaults(settings);
  const manual = typeof (beat && beat.sec) === 'number' && Number.isFinite(beat.sec);
  const sec = beatSec(beat, s);
  const estimate = estimateBeatSec((beat && beat.text) || '', s);
  // 空的一条算 0 秒，时长写「—」（规格 16.2 第 8 条；没有字的条估出来是 0）
  const empty = estimate === 0;
  return {
    sec, manual, empty,
    label: empty ? '—' : manual ? sec + ' 秒' : '约 ' + sec + ' 秒',
    over: sec > s.beatWarnSec && sec <= s.beatMaxSec,
    over2: sec > s.beatMaxSec,
    estimate,
  };
}

export function sceneSec(scene, settings) {
  const s = withDefaults(settings);
  return (scene.beats || []).reduce((k, b) => k + beatSec(b, s), 0);
}

// ───────── 粘贴：像不像好几条 ─────────
// 两个以上「【n】」，或者三段以上空行隔开的段落 → 拆好的几段（去掉条头）；不像就 null
export function splitPasted(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!t) return null;
  const heads = t.match(/^[ \t]*[【\[［]\s*[0-9０-９一二三四五六七八九十百]+\s*[】\]］]/gm) || [];
  if (heads.length >= 2) {
    const parsed = parseEpisodeText(t);
    const parts = [];
    for (const sc of parsed.scenes || []) for (const b of sc.beats || []) if (String(b.text || '').trim()) parts.push(String(b.text).trim());
    return parts.length >= 2 ? parts : null;
  }
  const paras = t.split(/\n[ \t]*\n+/).map((x) => x.trim()).filter(Boolean);
  return paras.length >= 3 ? paras : null;
}

// 贴进来的文字在这一条里的位置 [start, start+len) → 拆成几条：前面的字接在第一段前，后面的字接在最后一段后
export function splitBeatByPaste(script, beatId, start, len, parts, { newId = makeId } = {}) {
  const hit = findBeat(script, beatId);
  if (!hit || !parts || parts.length < 2) return [];
  const text = String(hit.beat.text || '');
  const before = text.slice(0, start).replace(/\s+$/, '');
  const after = text.slice(start + len).replace(/^\s+/, '');
  const texts = parts.slice();
  if (before) texts[0] = before + '\n' + texts[0];
  if (after) texts[texts.length - 1] = texts[texts.length - 1] + '\n' + after;
  hit.beat.text = texts[0];
  hit.beat.origin = 'user';
  hit.beat.sec = null;
  const added = [];
  let at = hit.bi;
  for (let i = 1; i < texts.length; i++) {
    const nb = newBeat(newId, texts[i]);
    hit.scene.beats.splice(++at, 0, nb);
    added.push(nb);
  }
  return added;
}

// ───────── 左栏 ─────────
// 一集的状态 → { dot, text }；summary 是 GET /scripts 的那一项（没写过是 null）
// paused：排在一个暂停着的写剧本任务里、还没写（规格 18.4 第 6 条：不说「排队」）
// demo：这一集是演示模式出的示意稿、现在的引擎又不是演示（规格 18.4 第 8 条）
export function episodeRowState(summary, { busy = false, queued = false, paused = false, demo = false } = {}) {
  if (busy) return { dot: 'g-dot--busy', text: 'AI 正在写…', status: 'busy' };
  if (!summary) return { dot: 'g-dot--plan', text: paused ? '暂停着' : queued ? '排队等 AI 写' : '还没写', status: 'none' };
  const r = baseRowState(summary);
  if (demo) r.text += ' · 示意稿';
  return r;
}
function baseRowState(summary) {
  const st = summary.status || 'draft';
  if (st === 'final') return { dot: 'g-dot--final', text: '定稿', status: st };
  if (st === 'edited') return { dot: 'g-dot--edited', text: '改到一半', status: st };
  return { dot: 'g-dot--ai', text: 'AI 初稿', status: 'draft' };
}

// 「写后面 N 集」：当前这一集后面最多 3 集没写的；后面都写了就从头找
export function nextUnwritten(episodes, writtenIds, currentId, max = 3) {
  const list = episodes || [];
  const i = Math.max(0, list.findIndex((e) => e.id === currentId));
  const after = list.slice(i).filter((e) => !writtenIds.has(e.id));
  const pool = after.length ? after : list.filter((e) => !writtenIds.has(e.id));
  return pool.slice(0, max).map((e) => e.id);
}

// 正在写哪一集：job 是 write 并在跑 → params.episodeIds[progress.done]
export function writingEpisodeOf(job) {
  if (!job || job.type !== 'write' || job.state !== 'running') return null;
  const ids = (job.params && job.params.episodeIds) || [];
  const done = Number(job.progress && job.progress.done) || 0;
  return ids[done] || null;
}

// 还没结束的写剧本任务的几种状态（等限流、暂停中、暂停着都还算「在里面」）
export const WRITE_ACTIVE = ['queued', 'waiting', 'running', 'pausing', 'paused'];
export function isPausedJob(job) { return !!job && (job.state === 'paused' || job.state === 'pausing'); }

// 一个写剧本任务里，某一集现在怎样：'busy' 正在写 | 'queued' 排着队 | 'paused' 任务暂停着、还没写到它 | null 不相干
// 这个任务已经写完的集（progress.doneIds）不算；暂停中（pausing）时手上那一集还在收尾，算正在写
export function writeJobEpisodeState(job, eid) {
  if (!job || job.type !== 'write' || !WRITE_ACTIVE.includes(job.state)) return null;
  const ids = (job.params && job.params.episodeIds) || [];
  const i = ids.indexOf(eid);
  if (i < 0) return null;
  const pr = job.progress || {};
  if (Array.isArray(pr.doneIds) && pr.doneIds.includes(eid)) return null;
  const done = job.state === 'queued' ? 0 : Number(pr.done) || 0;
  if (i < done) return null;
  if (i === done && ['running', 'waiting', 'pausing'].includes(job.state)) return 'busy';
  return isPausedJob(job) ? 'paused' : 'queued';
}

// 这一集是不是演示模式出的示意稿、而现在的引擎已经不是演示了（规格 18.4 第 8 条）
export function isDemoScript(engineOfScript, currentEngine) {
  return engineOfScript === 'mock' && !!currentEngine && currentEngine !== 'mock';
}

// GET scripts 里不在现在大纲里的旧稿（orphan: true）分开：现在的集不算它们（规格 18.3 第 4 条）
export function splitOrphans(list) {
  const current = [];
  const orphans = [];
  for (const s of Array.isArray(list) ? list : []) (s && s.orphan ? orphans : current).push(s);
  return { current, orphans };
}

// 旧稿对话框里一行的两段字
export function orphanRowText(s) {
  const title = (s && s.title) || '没起标题';
  const t = s && s.prevNo != null ? '原第 ' + s.prevNo + ' 集　' + title : title;
  const parts = [(Number(s && s.beats) || 0) + ' 条'];
  const when = fmtWhen(s && s.updatedAt);
  if (when) parts.push('最后改于 ' + when);
  return { t, s: parts.join(' · ') };
}
// 「2026-12-13 02:10:33」→「12 月 13 日 02:10」
function fmtWhen(at) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/.exec(String(at || ''));
  if (!m) return '';
  return Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日 ' + m[4].padStart(2, '0') + ':' + m[5];
}

// 章号显示：「原著第 5–6 章」
export function chapterRangeText(nos) {
  const list = (nos || []).filter((n) => n != null).map(Number).sort((a, b) => a - b);
  if (!list.length) return '';
  const runs = [];
  let s = list[0];
  let p = list[0];
  for (const n of list.slice(1)) {
    if (n === p + 1) { p = n; continue; }
    runs.push(s === p ? String(s) : s + '–' + p);
    s = p = n;
  }
  runs.push(s === p ? String(s) : s + '–' + p);
  return '原著第 ' + runs.join('、') + ' 章';
}

export { parseLines };

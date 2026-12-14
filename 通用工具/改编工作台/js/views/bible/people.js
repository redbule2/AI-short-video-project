// bible/people.js · 「人物」页签：卡片网格、搜索、加人物、⋯ 菜单（编辑 / 并到另一个人 / 删除+撤销）、
// 「可能是同一个人」提示条（是同一个人 / 不是）。

import { h, iconNode, autosize } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { menu, modal, toast } from '../../core/ui.js';
import { TIERS, tierRank, newId, clone, uniq, srcChip, editedMark, reconcile, iconBtn, waitRev, LIVE_MS } from './common.js';

const MAX_SRC = 3;

// 「说过的话」的一条 → { line, from, obj }（新数据是 { line, from }，旧数据是纯字符串）
export function sampleItem(x) {
  if (typeof x === 'string') return x.trim() ? { line: x, from: null, obj: false } : null;
  if (x && typeof x === 'object' && typeof x.line === 'string') return { line: x.line, from: x.from || null, obj: true };
  return null;
}

export function sortCharacters(list) {
  return list.slice().sort((a, b) => (tierRank(a.tier) - tierRank(b.tier))
    || ((Number(b.chapterCount) || 0) - (Number(a.chapterCount) || 0))
    || String(a.name || '').localeCompare(String(b.name || ''), 'zh'));
}

// 搜人物：名字、别名、身份
export function matchCharacter(c, q) {
  if (!q) return true;
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [c.name, ...(c.aliases || []), c.identity].some((x) => String(x || '').toLowerCase().includes(s));
}

export function createPeopleTab(V) {
  const el = h('div', { class: 'stack', style: 'gap:16px' });
  const askBox = h('div', { class: 'stack', style: 'gap:6px' });
  const grid = h('div', { class: 'char-grid' });
  const none = h('div', { class: 'empty', hidden: true });
  el.append(askBox, grid, none);

  let query = '';
  let focusAsk = null;      // 突出哪一条「可能是同一个人」
  let showAllAsks = false;
  const busyAsk = new Set();

  const search = h('input', {
    class: 'input input--sm', type: 'search', style: 'width:180px', placeholder: '搜人物', 'aria-label': '搜人物：名字、别名、身份',
    onInput: () => { query = search.value; applyFilter(); },
  });
  const addBtn = h('button', { class: 'btn sm', type: 'button', onClick: () => openEditor(null) }, iconNode('plus'), '加一个人物');

  const chars = () => (V.doc.characters || []);
  const byId = (id) => chars().find((c) => c.id === id);
  const openAsks = () => (V.doc.mergeAsks || []).filter((m) => m && m.state === 'ask' && byId(m.a) && byId(m.b));

  // ───────── 卡片 ─────────
  function latestChange(c) {
    const tl = (c.timeline || []).filter((t) => t && t.what);
    if (!tl.length) return '';
    return tl.slice().sort((a, b) => V.ch.pos(a.from) - V.ch.pos(b.from))[tl.length - 1].what;
  }

  function cardNode(c) {
    const isLead = c.tier === '主角';
    const kv = [];
    const add = (k, v) => { if (v) kv.push(h('dt', null, k), h('dd', null, v)); };
    add('想要', c.want);
    add('性格', c.traits);
    add('变化', latestChange(c));
    const rels = (c.relations || []).filter((r) => r && r.with);
    if (rels.length) add('关系', rels.slice(0, 2).map((r) => r.with + (r.what ? '：' + r.what : '')).join('；') + (rels.length > 2 ? '……' : ''));
    const refs = uniq(c.refs && c.refs.length ? c.refs : [c.firstChapter]).sort((a, b) => V.ch.pos(a) - V.ch.pos(b));
    const asks = openAsks().filter((m) => m.a === c.id || m.b === c.id);
    const moreBtn = iconBtn('more', '「' + c.name + '」的更多操作', (e) => openMenu(c, e.currentTarget));
    return h('article', { class: 'char', dataset: { id: c.id }, style: 'content-visibility:auto;contain-intrinsic-size:auto 240px' },
      h('div', { class: 'char__head' },
        h('span', { class: ['avatar', isLead && 'avatar--lead'], 'aria-hidden': 'true' }, Array.from(c.name || '？')[0]),
        h('div', { class: 'grow' },
          h('div', { class: 'char__name' }, c.name || '（没名字）', ' ', h('span', { class: ['g-chip', isLead && 'g-chip--accent'] }, c.tier || '配角')),
          (c.aliases || []).length ? h('div', { class: 'char__alias ellipsis', title: c.aliases.join('、') }, '又叫：' + c.aliases.join('、')) : null),
        moreBtn),
      c.identity ? h('p', null, c.identity) : h('p', { class: 'faint' }, '还没有身份说明'),
      kv.length ? h('dl', { class: 'kv' }, kv) : null,
      h('div', { class: 'row row--wrap' },
        refs.slice(0, MAX_SRC).map((cid) => srcChip(V, cid)),
        refs.length > MAX_SRC ? h('span', { class: 'faint small', title: '一共出现在 ' + refs.length + ' 章' }, '…') : null,
        asks.map((m) => {
          const other = byId(m.a === c.id ? m.b : m.a);
          return h('button', {
            class: 'g-chip g-chip--warn', type: 'button', title: '到上面的提示条里回答',
            onClick: () => { focusAsk = m.id; showAllAsks = false; renderAsks(); V.scrollTop(); const b = askBox.querySelector('.merge-ask button'); if (b) b.focus(); },
          }, '可能和「' + (other ? other.name : '?') + '」是同一个人');
        }),
        editedMark(c.edited)));
  }

  function openMenu(c, anchor) {
    const others = chars().filter((x) => x.id !== c.id);
    menu(anchor, [
      { label: '编辑', icon: 'pen', fn: () => openEditor(c.id) },
      { label: '并到另一个人', icon: 'merge', disabled: !others.length, fn: () => pickMergeTarget(c) },
      'sep',
      { label: '删除这个人物', icon: 'trash', danger: true, fn: () => removeCharacter(c.id) },
    ]);
  }

  // ───────── 删除 + 撤销 ─────────
  function removeCharacter(id) {
    const list = chars();
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) return;
    const c = list[i];
    const names = uniq([c.name, ...(c.aliases || [])]);
    const removed = Array.isArray(V.doc.removed) ? V.doc.removed : (V.doc.removed = []);
    const added = names.filter((n) => !removed.includes(n));
    removed.push(...added);
    list.splice(i, 1);
    V.touch();
    V.rerender();
    toast('已删除「' + c.name + '」', {
      action: {
        label: '撤销', fn: () => {
          const cur = chars();
          if (!cur.some((x) => x.id === c.id)) cur.splice(Math.min(i, cur.length), 0, c);
          if (Array.isArray(V.doc.removed)) V.doc.removed = V.doc.removed.filter((n) => !added.includes(n));
          V.touch();
          V.rerender();
        },
      },
    });
  }

  // ───────── 并人物 ─────────
  // 并之前把两个人和牵涉到的东西记下来，「撤销」时放回去
  function snapshotFor(keepId, dropId) {
    const keep = byId(keepId); const drop = byId(dropId);
    const relations = new Map();
    for (const c of chars()) {
      if (c.id === keepId || c.id === dropId) continue;
      if ((c.relations || []).some((r) => r && (r.with === drop.name))) relations.set(c.id, clone(c.relations));
    }
    return { keep: clone(keep), drop: clone(drop), dropIndex: chars().indexOf(drop), relations, asks: clone(V.doc.mergeAsks || []) };
  }

  async function undoMerge(snap, rev) {
    await waitRev(V, rev);
    const list = chars();
    const k = byId(snap.keep.id);
    if (k) { for (const key of Object.keys(k)) delete k[key]; Object.assign(k, clone(snap.keep)); }
    else list.push(clone(snap.keep));
    if (!byId(snap.drop.id)) list.splice(Math.min(snap.dropIndex, list.length), 0, clone(snap.drop));
    for (const [id, rels] of snap.relations) { const c = byId(id); if (c) c.relations = rels; }
    const asks = Array.isArray(V.doc.mergeAsks) ? V.doc.mergeAsks : (V.doc.mergeAsks = []);
    for (const a of snap.asks) {
      const ex = asks.find((x) => x.id === a.id);
      if (ex) Object.assign(ex, a); else asks.push(clone(a));
    }
    V.touch();
    V.rerender();
    toast('已拆回成两个人');
  }

  async function doMerge(keepId, dropId) {
    const keep = byId(keepId); const drop = byId(dropId);
    if (!keep || !drop) return;
    const snap = snapshotFor(keepId, dropId);
    await V.sync.flush();
    let res;
    try {
      res = await api.post(V.base + '/bible/merge', { keep: keepId, drop: dropId });
    } catch (err) {
      toast('没并成：' + (err.message || '再试一次。'), { type: 'error' });
      return;
    }
    V.sync.remote({ rev: res && res.rev });
    toast('已把「' + snap.drop.name + '」并到「' + snap.keep.name + '」', { action: { label: '撤销', fn: () => undoMerge(snap, res && res.rev) } });
  }

  function pickMergeTarget(c) {
    const input = h('input', { class: 'input', type: 'search', placeholder: '搜名字或别名', 'aria-label': '搜要并到谁' });
    const list = h('div', { class: 'pick-list', role: 'listbox', 'aria-label': '人物' });
    const others = sortCharacters(chars().filter((x) => x.id !== c.id));
    const draw = () => {
      const q = input.value;
      const hits = others.filter((x) => matchCharacter(x, q)).slice(0, 200);
      list.replaceChildren(...(hits.length ? hits.map((x) => h('button', {
        class: 'pick-list__row pick-list__btn', type: 'button',
        onClick: () => { m.close(); doMerge(x.id, c.id); },
      }, h('span', { class: ['avatar avatar--sm', x.tier === '主角' && 'avatar--lead'], 'aria-hidden': 'true' }, Array.from(x.name || '？')[0]),
      h('b', null, x.name), h('span', { class: 'faint small' }, x.tier || ''),
      (x.aliases || []).length ? h('span', { class: 'faint small ellipsis grow' }, '又叫：' + x.aliases.join('、')) : h('span', { class: 'grow' }))) : [h('div', { class: 'pick-list__row faint' }, '没有叫这个名字的人')]));
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { const b = list.querySelector('button'); if (b) { e.preventDefault(); b.click(); } }
    });
    draw();
    const m = modal({
      title: '把「' + c.name + '」并到谁身上',
      body: h('div', { class: 'stack' },
        h('p', { class: 'muted' }, '选一个人，「' + c.name + '」的别名、出场章节、变化都并过去，名字记成别名。并错了可以撤销。'),
        input, list),
      foot: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '不并了')],
      initialFocus: input,
    });
  }

  // ───────── 可能是同一个人 ─────────
  async function answer(ask, ans) {
    if (busyAsk.has(ask.id)) return;
    busyAsk.add(ask.id);
    renderAsks();
    const a = byId(ask.a); const b = byId(ask.b);
    // 服务端按出场多少决定谁留下，两种情况的快照都先记好
    const snapAB = ans === 'same' && a && b ? snapshotFor(ask.a, ask.b) : null;
    const snapBA = ans === 'same' && a && b ? snapshotFor(ask.b, ask.a) : null;
    await V.sync.flush();
    let res;
    try {
      res = await api.post(V.base + '/bible/ask', { id: ask.id, answer: ans });
    } catch (err) {
      busyAsk.delete(ask.id);
      renderAsks();
      toast('没记上：' + (err.message || '再试一次。'), { type: 'error' });
      return;
    }
    busyAsk.delete(ask.id);
    if (focusAsk === ask.id) focusAsk = null;
    V.sync.remote({ rev: res && res.rev });
    if (ans === 'same' && snapAB) {
      // 看回来的档案里谁不在了
      const aStays = (res.characters || []).some((x) => x.id === ask.a);
      const s2 = aStays ? snapAB : snapBA;
      toast('已并成一个人：「' + s2.keep.name + '」', { action: { label: '撤销', fn: () => undoMerge(s2, res.rev) } });
    } else {
      toast('记下了：不是同一个人', {
        action: {
          label: '撤销', fn: async () => {
            await waitRev(V, res.rev);
            const m = (V.doc.mergeAsks || []).find((x) => x.id === ask.id);
            if (m) { m.state = 'ask'; V.touch(); V.rerender(); }
          },
        },
      });
    }
  }
  function askRow(m, strong) {
    const a = byId(m.a); const b = byId(m.b);
    const busy = busyAsk.has(m.id);
    return h('div', { class: 'merge-ask', role: 'group', 'aria-label': '可能是同一个人', dataset: { ask: m.id }, style: strong ? '' : 'opacity:.92' },
      iconNode('alert'),
      h('span', { class: 'grow' }, h('b', null, a.name), ' 和 ', h('b', null, b.name), ' 可能是同一个人', m.reason ? '（' + m.reason + '）' : ''),
      h('button', { class: ['btn sm', busy && 'is-busy'], type: 'button', onClick: () => answer(m, 'same') }, busy && h('i', { class: 'wt-ring', 'aria-hidden': 'true' }), '是同一个人'),
      h('button', { class: ['btn ghost sm', busy && 'is-busy'], type: 'button', onClick: () => answer(m, 'different') }, busy && h('i', { class: 'wt-ring', 'aria-hidden': 'true' }), '不是'));
  }

  function renderAsks() {
    const asks = openAsks();
    if (!asks.length) { askBox.replaceChildren(); askBox.hidden = true; return; }
    askBox.hidden = false;
    const first = asks.find((m) => m.id === focusAsk) || asks[0];
    const rest = asks.filter((m) => m !== first);
    const kids = [askRow(first, true)];
    if (rest.length) {
      if (showAllAsks) kids.push(...rest.map((m) => askRow(m, false)));
      kids.push(h('div', null, h('button', {
        class: 'btn ghost sm', type: 'button', 'aria-expanded': showAllAsks ? 'true' : 'false',
        onClick: () => { showAllAsks = !showAllAsks; renderAsks(); },
      }, showAllAsks ? '收起' : '还有 ' + rest.length + ' 条', iconNode(showAllAsks ? 'up' : 'chev-down'))));
    }
    askBox.replaceChildren(...kids);
  }

  // ───────── 编辑对话框（全部字段） ─────────
  function openEditor(id) {
    const live = id ? byId(id) : null;
    const before = live ? clone(live) : null;
    const f = clone(live) || { name: '', aliases: [], tier: '配角', identity: '', want: '', traits: '', voice: '', look: '', timeline: [], relations: [], samples: [] };
    f.aliases = (f.aliases || []).slice();
    f.timeline = (f.timeline || []).map((t) => ({ ...t }));
    f.relations = (f.relations || []).map((r) => ({ ...r }));
    // 「说过的话」新数据是 { line, from }，旧数据是纯字符串：两种都认，出处原样留着
    f.samples = (f.samples || []).map(sampleItem).filter(Boolean);

    const text = (key, label, { multi = false, placeholder = '' } = {}) => {
      const inp = multi
        ? h('textarea', { class: 'textarea textarea--auto', rows: 1, style: 'font-size:var(--fs-14);line-height:1.6;min-height:0', placeholder })
        : h('input', { class: 'input', type: 'text', placeholder });
      inp.value = f[key] || '';
      inp.addEventListener('input', () => { f[key] = inp.value; });
      inp.id = 'ce-' + key;
      return h('div', { class: 'field' }, h('label', { class: 'field__label', for: inp.id }, label), inp);
    };

    // 级别：三选一
    const tierSeg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': '级别' });
    const drawTier = () => tierSeg.replaceChildren(...TIERS.map((t) => h('button', {
      class: ['seg__item', f.tier === t && 'is-on'], type: 'button', role: 'radio', 'aria-checked': f.tier === t ? 'true' : 'false',
      onClick: () => { f.tier = t; drawTier(); },
    }, t)));
    drawTier();

    // 别名：可增删的小标签
    const aliasBox = h('div', { class: 'row row--wrap' });
    const aliasIn = h('input', { class: 'input input--sm', type: 'text', style: 'width:140px', placeholder: '加一个别名，回车', 'aria-label': '加一个别名' });
    const drawAliases = () => aliasBox.replaceChildren(...f.aliases.map((a, i) => h('span', { class: 'g-chip' }, a,
      h('button', { class: 'g-chip__x', type: 'button', 'aria-label': '去掉别名「' + a + '」', title: '去掉', onClick: () => { f.aliases.splice(i, 1); drawAliases(); } }, iconNode('x')))), aliasIn);
    const addAlias = () => {
      const vs = aliasIn.value.split(/[，,、\s]+/).map((s) => s.trim()).filter(Boolean);
      for (const v of vs) if (!f.aliases.includes(v) && v !== f.name) f.aliases.push(v);
      aliasIn.value = '';
      drawAliases();
      aliasIn.focus();
    };
    aliasIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addAlias(); } });
    aliasIn.addEventListener('blur', () => { if (aliasIn.value.trim()) addAlias(); });
    drawAliases();

    // 时间线、关系、原话：可增删的行
    const chNoInput = (cid, onSet, label) => {
      const inp = h('input', { class: 'input input--sm input--num', type: 'number', min: '1', value: V.ch.no(cid) ?? '', 'aria-label': label, placeholder: '章' });
      inp.addEventListener('input', () => onSet(V.ch.idOfNo(inp.value) || null));
      return inp;
    };
    const rowsBox = (title, items, renderRow, blank, addLabel) => {
      const box = h('div', { class: 'stack', style: 'gap:6px' });
      const draw = () => box.replaceChildren(
        ...items.map((it, i) => h('div', { class: 'row' }, renderRow(it, i),
          iconBtn('trash', '去掉这一行', () => { items.splice(i, 1); draw(); }))),
        h('div', null, h('button', {
          class: 'btn ghost sm', type: 'button',
          onClick: () => { items.push(blank()); draw(); const rows = box.querySelectorAll('.row'); const last = rows[rows.length - 1]; const inp = last && last.querySelector('input[type="text"]'); if (inp) inp.focus(); },
        }, iconNode('plus'), addLabel)));
      draw();
      return h('div', { class: 'field' }, h('span', { class: 'field__label' }, title), box);
    };
    const tlRows = rowsBox('变化（从第几章起变成什么样）', f.timeline, (t) => [
      h('span', { class: 'muted small nowrap' }, '第'), chNoInput(t.from, (v) => { t.from = v; }, '从第几章起'), h('span', { class: 'muted small nowrap' }, '章起'),
      (() => { const i = h('input', { class: 'input input--sm grow', type: 'text', value: t.what || '', placeholder: '变成什么样', 'aria-label': '变化' }); i.addEventListener('input', () => { t.what = i.value; }); return i; })(),
    ], () => ({ from: null, what: '' }), '加一条变化');
    const names = chars().filter((x) => x.id !== id).map((x) => x.name);
    const dlId = 'ce-names-' + Math.random().toString(36).slice(2, 8);
    const relRows = rowsBox('关系', f.relations, (r) => [
      (() => { const i = h('input', { class: 'input input--sm', type: 'text', value: r.with || '', placeholder: '和谁', list: dlId, style: 'width:120px', 'aria-label': '和谁' }); i.addEventListener('input', () => { r.with = i.value.trim(); }); return i; })(),
      (() => { const i = h('input', { class: 'input input--sm grow', type: 'text', value: r.what || '', placeholder: '什么关系，比如：互相试探 → 搭档', 'aria-label': '什么关系' }); i.addEventListener('input', () => { r.what = i.value; }); return i; })(),
      h('span', { class: 'muted small nowrap' }, '第'), chNoInput(r.from, (v) => { r.from = v; }, '从第几章起'), h('span', { class: 'muted small nowrap' }, '章'),
    ], () => ({ with: '', what: '', from: null }), '加一条关系');
    const sampleItems = f.samples.map((x) => ({ s: x.line, from: x.from, obj: x.obj }));
    const smpRows = rowsBox('原话（这个人说过的话）', sampleItems, (o) => [
      (() => { const i = h('input', { class: 'input input--sm grow', type: 'text', value: o.s || '', placeholder: '原文里的一句台词', 'aria-label': '原话' }); i.addEventListener('input', () => { o.s = i.value; }); return i; })(),
    ], () => ({ s: '' }), '加一句原话');

    const err = h('div', { class: 'note note--danger', role: 'alert', hidden: true });
    const nameField = text('name', '名字', { placeholder: '正式名字' });
    const body = h('div', { class: 'stack' },
      h('div', { style: 'display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:end' }, nameField,
        h('div', { class: 'field' }, h('span', { class: 'field__label' }, '级别'), tierSeg)),
      h('div', { class: 'field' }, h('span', { class: 'field__label' }, '别名'), aliasBox),
      text('identity', '身份（一句话）', { placeholder: '比如：雾港夜班修理铺的修理工' }),
      text('want', '想要', { multi: true }),
      text('traits', '性格', { multi: true }),
      text('voice', '说话方式', { multi: true, placeholder: '比如：说话短，爱反问' }),
      text('look', '样子', { multi: true, placeholder: '长相、穿着（可不填）' }),
      h('div', { class: 'modal-section stack' }, tlRows, relRows, smpRows),
      h('datalist', { id: dlId }, names.map((n) => h('option', { value: n }))),
      err);
    for (const ta of body.querySelectorAll('textarea')) autosize(ta);

    // 停手就存（规格 17.8 第 5 条）：打字停 0.8 秒把整张表收进档案存一次；对话框不关，光标不动。
    // Esc、关闭、「好了」、Ctrl+Enter 都是「写完」：字留着（第 6 条）。要反悔用打字框里的 Ctrl+Z。
    let curId = id;          // 新加的人物第一次存上以后就有 id 了
    let base = before;       // 上一次收进档案时的样子（只把又改了的字段放进去）
    let closed = false;
    let liveTimer = null;
    let unhook = null;
    const sampleOut = (o) => {
      const line = (o.s || '').trim();
      if (!line) return null;
      return o.obj || o.from ? { line, from: o.from || null } : line;
    };
    // 表单 → 要存的人物；名字有毛病时返回 { problem }
    const collect = () => {
      const name = String(f.name || '').trim();
      let problem = '';
      if (!name) problem = '名字不能空着。';
      else if (chars().some((x) => x.id !== curId && x.name === name)) problem = '已经有一个叫「' + name + '」的人物了。要是同一个人，用「并到另一个人」。';
      const seen = new Set();
      const out = {
        name,
        aliases: uniq(f.aliases.map((s) => s.trim())).filter((a) => a !== name),
        tier: f.tier || '配角',
        identity: (f.identity || '').trim(), want: (f.want || '').trim(), traits: (f.traits || '').trim(),
        voice: (f.voice || '').trim(), look: (f.look || '').trim(),
        timeline: f.timeline.filter((t) => (t.what || '').trim()).map((t) => ({ from: t.from || null, what: t.what.trim() })),
        relations: f.relations.filter((r) => (r.with || '').trim()).map((r) => ({ with: r.with.trim(), what: (r.what || '').trim(), from: r.from || null })),
        samples: sampleItems.map(sampleOut).filter((x) => { const k = typeof x === 'string' ? x : x && x.line; if (!k || seen.has(k)) return false; seen.add(k); return true; }),
      };
      return { out, problem };
    };
    const hasAnything = (out) => !!(out.name || out.identity || out.want || out.traits || out.voice || out.look || out.aliases.length || out.timeline.length || out.relations.length || out.samples.length);
    // 收进档案；返回 null（存上了 / 没东西要存）或名字的毛病
    const applyLive = () => {
      clearTimeout(liveTimer); liveTimer = null;
      const { out, problem } = collect();
      if (problem) {
        if (!curId) return hasAnything(out) ? problem : null;    // 新的人物没名字：先不加
        const cur = byId(curId);
        out.name = cur ? cur.name : (base && base.name) || out.name;   // 改的人物：名字先不动，别的照存
        out.aliases = out.aliases.filter((a) => a !== out.name);
      }
      const c = commit(curId, base, out);
      if (c) { curId = c.id; base = clone(c); }
      return problem || null;
    };
    const arm = () => {
      if (closed) return;
      clearTimeout(liveTimer);
      liveTimer = setTimeout(() => {
        liveTimer = null;
        if (closed) return;
        if (body.querySelector('[data-composing]')) { arm(); return; }
        const p = applyLive();
        if (p) { err.textContent = p + (curId ? '名字先没改，别的已经存上了。' : '写上名字才会加进人物里。'); err.hidden = false; } else err.hidden = true;
        if (V.sync) V.sync.flush();
      }, LIVE_MS);
    };
    body.addEventListener('input', (e) => { if (!e.isComposing) arm(); });
    body.addEventListener('click', (e) => { if (e.target.closest('button')) arm(); });   // 换级别、去掉别名、加删行
    body.addEventListener('compositionstart', (e) => { if (e.target.dataset) e.target.dataset.composing = '1'; clearTimeout(liveTimer); }, true);
    body.addEventListener('compositionend', (e) => { if (e.target.dataset) delete e.target.dataset.composing; arm(); }, true);
    const done = (fromButton) => {
      if (closed) return;
      if (aliasIn.value.trim()) addAlias();
      if (fromButton) {
        // 点「好了」/ Ctrl+Enter：名字有毛病就先说清楚，不关
        const { out, problem } = collect();
        if (problem && (curId || hasAnything(out))) { err.textContent = problem; err.hidden = false; body.querySelector('#ce-name').focus(); return; }
      }
      m.close();
    };
    const onClosed = () => {
      if (closed) return;
      closed = true;
      if (unhook) { try { unhook(); } catch { /* 没关系 */ } unhook = null; }
      if (V.editing && V.editing.key === 'char-editor') V.editing = null;
      if (aliasIn.value.trim()) { for (const v of aliasIn.value.split(/[，,、\s]+/).map((s) => s.trim()).filter(Boolean)) if (!f.aliases.includes(v)) f.aliases.push(v); }
      const p = applyLive();
      if (p) toast(curId ? '名字没改：' + p : '没写名字，这个人物没加上。', { type: 'error' });
      if (V.sync) V.sync.flush();
    };
    const okBtn = h('button', { class: 'btn zhu', type: 'button', onClick: () => done(true) }, '好了');
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(true); } });
    const m = modal({
      title: live ? '编辑人物：' + live.name : '加一个人物',
      wide: true, body,
      onClose: onClosed,
      foot: [h('span', { class: 'small faint grow', style: 'align-self:center' }, '停手就存上，改过的人物 AI 以后不会覆盖。写完按 Esc 或 Ctrl+Enter；要反悔，在框里按 Ctrl+Z。'), okBtn],
      initialFocus: body.querySelector(live ? '#ce-want' : '#ce-name'),
    });
    // Ctrl+S、关页面、换页之前先把表里的字收进档案
    if (V.sync && typeof V.sync.beforeFlush === 'function') unhook = V.sync.beforeFlush(() => { if (!closed) applyLive(); });
    V.editing = { key: 'char-editor', commit: () => { if (!closed) applyLive(); }, close: () => m.close() };
    return m;
  }

  // 只把对话框里真改了的字段放进档案（AI 这期间更新了别的字段也不冲掉）
  function commit(id, before, out) {
    const list = chars();
    let c = id ? byId(id) : null;
    const removed = Array.isArray(V.doc.removed) ? V.doc.removed : null;
    if (!c) {
      c = { id: id || newId('ch'), ...out, firstChapter: (before && before.firstChapter) || null, chapterCount: (before && before.chapterCount) || 0, refs: (before && before.refs) || [], edited: true, locked: false, mergedFrom: (before && before.mergedFrom) || [] };
      list.push(c);   // 新加的；或者改的时候这个人刚被并掉 / 删掉了——不丢编剧的字，放回来
      if (removed) V.doc.removed = removed.filter((n) => n !== out.name && !out.aliases.includes(n));
      V.touch();
      V.rerender();
      V.flashKey('char', c.id);
      return c;
    }
    const oldName = c.name;
    let any = false;
    for (const k of Object.keys(out)) {
      const was = before ? before[k] : undefined;
      if (JSON.stringify(was ?? null) === JSON.stringify(out[k] ?? null)) continue;
      c[k] = out[k];
      any = true;
    }
    if (!any) return c;
    c.edited = true;
    if (out.name !== oldName) {
      // 别人关系里写的旧名字跟着改；新名字不再算「删掉的人」
      for (const x of list) for (const r of x.relations || []) if (r && r.with === oldName) r.with = out.name;
      if (removed) V.doc.removed = removed.filter((n) => n !== out.name);
    }
    V.touch();
    V.rerender();
    return c;
  }

  // ───────── 画 ─────────
  function applyFilter() {
    let shown = 0;
    for (const node of grid.children) {
      const c = byId(node.dataset.id);
      const ok = c ? matchCharacter(c, query) : false;
      node.hidden = !ok;
      if (ok) shown++;
    }
    const total = chars().length;
    none.hidden = !(total === 0 || shown === 0);
    if (total === 0) {
      none.replaceChildren(h('div', { class: 'empty__title' }, V.isReading() ? 'AI 正在读，人物一会儿就出来' : '还没有人物'),
        h('div', { class: 'empty__text' }, V.isReading() ? '读完这一批会自动整理人物，你也可以先自己加。' : '通读之后 AI 会整理出人物，也可以点「加一个人物」自己加。'));
    } else if (shown === 0) {
      none.replaceChildren(h('div', { class: 'empty__text' }, '没找到「' + query.trim() + '」。试试别名，或者换个字搜。'));
    }
  }

  function render(reason) {
    const flashIt = reason === 'remote' || reason === 'merged';
    const askSig = JSON.stringify(openAsks().map((m) => [m.a, m.b]));
    reconcile(grid, sortCharacters(chars()), {
      key: (c) => c.id,
      sig: (c) => JSON.stringify(c) + '|' + askSig + '|' + V.chVersion,
      render: cardNode,
      flashChanged: flashIt,
    });
    renderAsks();
    applyFilter();
  }

  return {
    el, render,
    count: () => chars().length,
    tools: () => [search, addBtn],
    flash(id) { const n = grid.querySelector('[data-id="' + CSS.escape(id) + '"]'); if (n) { n.scrollIntoView({ block: 'nearest' }); n.classList.add('is-flash'); setTimeout(() => n.classList.remove('is-flash'), 1300); } },
    openEditor,
  };
}

export default createPeopleTab;

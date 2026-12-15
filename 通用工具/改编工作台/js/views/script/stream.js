// script/stream.js · AI 正在写整集：稿纸只读，.sc-stream 流式显示它写出来的字，写完换成正式的条。
// 正在写哪一集看 delta.episodeId 和 params.episodeIds[progress.done]（规格 15 节第 8 条），不靠 job 的 note。

import { h, iconNode } from '../../core/dom.js';
import { parseLine } from '../../core/scriptfmt.js';
import { nameCtx, lineEl } from './lines.js';
import { streamLineKind, streamKeep } from './look.js';

// AI 写出来的字怎么排：写完的一行，认一认再排成和卡片里一样的记号（场号小牌、条号方块、头像、图标）；
// 正在出的那半行先照原样放着，等它换行了再排。只管样子，原稿（V.writing.text）一个字不动；认不出来的行照原样。
//   el      .sc-stream 那个盒子
//   people  大纲里这一集的出场人物（头像颜色先照它排，稿子里新冒出来的人接在后面）
// 回 { set(text) }：把到现在为止的整份原稿给它，它只补新写完的行。
export function createStreamView(el, people = []) {
  const base = [...new Set((people || []).map((n) => String(n || '').trim()).filter(Boolean))];
  const st = { names: [...base], ctx: null, body: false };
  st.ctx = nameCtx(st.names);
  let laid = [];     // 已经排好的整行（原样）
  let tail = null;   // 正在出的那半行

  function lineNode(raw) {
    const k = streamLineKind(raw);
    if (k.kind === 'gap') return null;
    if (k.kind === 'scene') {
      st.body = true;
      return h('p', { class: 'st-scene' },
        h('span', { class: 'sc-scene__no' }, '场 ' + k.no),
        h('span', { class: 'st-scene__place' }, k.place),
        k.rest.length ? h('span', { class: 'st-scene__rest' }, k.rest.join(' · ')) : null);
    }
    if (k.kind === 'beat') {
      return h('p', { class: 'st-beat' },
        h('span', { class: 'sc-beat__no' }, String(k.no)),
        k.src ? h('span', { class: 'st-beat__src' }, k.src) : null);
    }
    // 开头那几行（集名、接讲钩）只在第一场之前认；正文里碰巧这么写的，当普通的一行
    if (!st.body && k.kind === 'title') return h('p', { class: 'st-head' }, raw.trim());
    if (!st.body && k.kind === 'jjg') {
      return h('p', { class: 'st-jjg' },
        h('span', { class: ['st-jjg__k', k.key === '钩' && 'is-gou'] }, k.key),
        h('span', { class: 'st-jjg__v' }, k.text));
    }
    const ln = parseLine(raw);
    if (!ln) return null;
    if (ln.type === 'dialog' && ln.who && !st.names.includes(ln.who)) {
      st.names.push(ln.who);
      st.ctx = nameCtx(st.names);
    }
    return lineEl({ ...ln, li: 0 }, st.ctx);
  }

  function set(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const partial = lines.pop();
    // 新原稿不是接着排好的那几行往下写（AI 从头再写、换了一版、清空了）：清掉从头排
    if (laid.length && streamKeep(laid, lines) === 0) {
      el.replaceChildren();
      laid = []; tail = null;
      st.body = false; st.names = [...base]; st.ctx = nameCtx(st.names);
    }
    if (tail) { tail.remove(); tail = null; }
    for (let i = laid.length; i < lines.length; i++) {
      laid.push(lines[i]);
      const node = lineNode(lines[i]);
      if (node) el.appendChild(node);
    }
    if (partial) { tail = h('p', { class: 'st-raw' }, partial); el.appendChild(tail); }
  }
  return { set };
}

// 顶上那一条：AI 正在写 / 暂停了 / 没写完
export function writingBanner(V) {
  const w = V.writing;
  if (!w) return null;
  if (w.error) {
    return h('div', { class: 'sc-banner sc-banner--error', role: 'alert' },
      h('span', { class: 'grow' }, 'AI 这次没写完：' + w.error + (V.doc ? ' 原来的稿子还在。' : '')),
      h('button', { class: 'btn sm', type: 'button', dataset: { act: 'w-retry' } }, iconNode('refresh'), '再试一次'),
      h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'w-drop' } }, '算了'));
  }
  if (w.paused) return pausedBanner('w');
  return h('div', { class: 'sc-banner sc-banner--ai', role: 'status' },
    h('i', { class: 'wt-ring', 'aria-hidden': 'true' }),
    h('span', { class: 'grow' }, 'AI 正在写这一集' + (w.rewrite ? '，写完会换掉现在这版（现在这版会先存进历史）' : '') + '。别的集照常能改。'),
    h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'w-cancel' } }, '取消'));
}

// 写剧本的任务暂停着（规格 18.4 第 6 条）：不说「排着队」，给「继续」和「不写了」
// who = 'w'（写到一半的这一集）或 'q'（排在任务里还没写到的这一集）
export function pausedBanner(who) {
  return h('div', { class: 'sc-banner sc-banner--paused', role: 'status' },
    iconNode('pause'),
    h('span', { class: 'grow' }, '写剧本的任务暂停着。'),
    h('button', { class: 'btn sm', type: 'button', dataset: { act: who + '-resume' } }, iconNode('play'), '继续'),
    h('button', { class: 'btn ghost sm', type: 'button', title: '取消这个写剧本的任务。已经写好的集不受影响。', dataset: { act: who + '-cancel' } }, '不写了'));
}

// 稿纸：同一个头（小字 + 集名，放进页头、不跟着滚）+ 一张淡黛青的卡片，字一行行往里出（末尾光标闪）
// 回 { title（放页头）, page（放下面滚的那一块）, streamEl, stream }
export function writingPage(V) {
  const ep = V.ep || {};
  const paused = !!(V.writing && V.writing.paused);
  const streamEl = h('div', { class: 'sc-stream', 'aria-live': 'off' });
  const stream = createStreamView(streamEl, ep.people);
  stream.set(V.writing ? V.writing.text : '');
  const title = h('div', { class: 'sc-title' },
    h('div', { class: 'sc-title__txt' },
      h('span', { class: 'sc-title__no' }, '第 ' + V.epNo(V.ep) + ' 集'),
      h('span', { class: 'sc-title__name' }, ep.title || '')));
  const page = h('article', { class: 'sc-page', 'aria-busy': 'true' },
    h('div', { class: ['sc-streamcard', paused && 'is-paused'] }, streamHead(paused), streamEl));
  return { title, page, streamEl, stream };
}

// 卡片头那一句（暂停 / 继续时 paper.renderBanner 就地换它）
export function streamHead(paused) {
  return h('div', { class: 'sc-streamcard__head' }, paused
    ? [iconNode('pause'), '暂停着，点上面的「继续」接着写']
    : [h('i', { class: 'wt-ring', 'aria-hidden': 'true' }), 'AI 正在写，写完自动排成一条一条的']);
}

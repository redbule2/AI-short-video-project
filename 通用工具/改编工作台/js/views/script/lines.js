// script/lines.js · 卡片里的一行一行（稿纸和右边「历史」里看旧版本共用一套）。图纸：设计/03_分集剧本_卡片版.md 第 6 节。
// 一行 = 左边 24px 一个记号（图标或圆头像）+ 右边字。前缀「名字：」「△」「//」「字幕」「音效」不写出来，换成头像和图标。
// 正文那一段一律包在 .ln__t 里：稿纸点字换算光标只量它（paper.js 的 caretFromEvent）。

import { h, iconNode } from '../../core/dom.js';
import * as M from './model.js';
import { avatarText, voiceLabel, lineTag, lineTagClass } from './look.js';

// 一行左边那个记号：图标名 + 读屏念的字
const MARK = { action: ['film', '画面'], subtitle: ['caption', '字幕'], sfx: ['sound', '音效'], note: ['note', '备注'] };

// 名字 → 颜色类和头像上的字（一集算一次）
export function nameCtx(names) {
  const list = names || [];
  return { names: list, whoMap: M.whoClassMap(list), avs: avatarText(list) };
}

// 圆头像：谁说话（底色照 who-1…5，字由 look.avatarText 给）
export function avatarEl(name, ctx) {
  const t = (ctx.avs && ctx.avs.get(name)) || [...String(name || '?')][0] || '?';
  return h('span', { class: ['av', ctx.whoMap.get(name), [...t].length > 1 && 'is-2'], role: 'img', 'aria-label': name, title: name }, t);
}

export function lineEl(ln, ctx) {
  const li = { li: String(ln.li) };
  const how = ln.how ? h('span', { class: 'ln__how' }, '（' + ln.how + '）') : null;
  if (ln.type === 'dialog' || ln.type === 'vo') {
    const voice = ln.type === 'dialog' ? voiceLabel(ln.voice) : '';
    const av = ln.type === 'vo'
      ? h('span', { class: 'av av--vo', role: 'img', 'aria-label': '旁白', title: '旁白' }, '旁')
      : avatarEl(ln.who, ctx);
    return h('p', { class: 'ln ln--' + ln.type, dataset: li }, av,
      h('span', { class: 'ln__c' }, how, h('span', { class: 'ln__say ln__t' }, ln.text), voice ? h('span', { class: 'ln__voice' }, voice) : null));
  }
  const type = MARK[ln.type] ? ln.type : 'action';
  const [ic, label] = MARK[type];
  const cls = type === 'subtitle' ? 'sub' : type;
  // 画面行开头写了「【里】」「【外】」这类小标签：记号换成一个小色块，正文里不再写一遍（原文不动，打字框里还是原样）
  const tg = type === 'action' ? lineTag(ln.text) : null;
  const mark = tg
    ? h('span', { class: ['ln__mark', 'ln__tag', lineTagClass(tg.tag)], role: 'img', 'aria-label': tg.tag, title: '【' + tg.tag + '】画面' }, tg.tag)
    : h('span', { class: 'ln__mark', role: 'img', 'aria-label': label, title: label }, iconNode(ic));
  return h('p', { class: 'ln ln--' + cls, dataset: li }, mark,
    h('span', { class: 'ln__c' }, how, h('span', { class: type === 'subtitle' ? 'ln__cap ln__t' : 'ln__t' }, tg ? tg.rest : ln.text)));
}

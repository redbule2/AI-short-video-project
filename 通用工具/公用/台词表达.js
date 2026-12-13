'use strict';
/* 视频提示词交稿时查说话人的音色和每句怎么说。分镜、合并、台词写法共用。
   改稿只查新增或改过的话和音色，不借改别处的机会要求重写旧台词。 */
const Draft = require('./写稿状态.js');
const Voice = require('./音色.js');
const { HOW, linesOf } = require('./台词写法.js');
const flat = s => s.replace(/\s+/g, '');
const offscreen = /^(?:画外音?|画内|镜外|镜内|场外)[，,；;：:、]/;
const empty = /^(?:待定|待填|待补充?|同上|略|无|怎么说|按剧情|自然处理|参考录音|照录音|照旧|声音|停顿|重音|句尾|原话)$/;

// 引用的原话本身可能有逗号。“画外”另算，不占怎么说的四项。
function complete(value, fields) {
  let s = flat(value).replace(/[。.!！?？]+$/, '');
  if (fields === HOW) s = s.replace(offscreen, '');
  const parts = s.replace(/“[^”]*”|「[^」]*」|‘[^’]*’|"[^"]*"/g, q => q.replace(/[,，;；]/g, '、')).split(/[,，;；]/);
  if (parts.length !== fields.length) return false;
  return parts.every((part, i) => {
    if (/〔[^〕]*〕/.test(part)) return false;
    const p = part.replace(/[【】\[\]]/g, '');
    const label = fields.find(k => p.startsWith(k + '：') || p.startsWith(k + ':'));
    if (label && label !== fields[i]) return false;
    const v = label ? p.slice(label.length + 1) : p;
    return /[\p{L}\p{N}]/u.test(v) && !fields.includes(v) && !empty.test(v);
  });
}

function read(text) {
  const doc = Draft.parse(String(text || '').replace(/[〖〗]/g, ''));
  const voices = new Map(), lines = [], unmarked = [];
  const pictures = Voice.pictureVoices(doc.fmt === 'pe' ? doc.refs : []);
  if (doc.fmt !== 'pe') return { voices, pictures, lines, unmarked };
  for (const row of doc.seg.join('\n').replace(/([：:，,；;])\n(?![^，。\n]*的音色[：:])/g, '$1').split('\n')) {
    const m = /^(.+?)的音色\s*[：:](.*)$/.exec(row);
    if (m) {
      const name = flat(m[1]);
      if (!voices.has(name)) voices.set(name, []);
      voices.get(name).push(flat(m[2]));
    }
  }
  const names = [...new Set([...voices.keys(), ...pictures.keys()])].sort((a, b) => b.length - a.length);
  let singing = false;
  const script = Draft.shotText(doc).split(/\r\n?|\n/).filter(l => {
    if (/^唱(?:词|歌)[：:]$/.test(l.trim())) singing = true;
    if (/^(?:台词[：:]|镜头\s*[0-9０-９])/.test(l.trim())) singing = false;
    return !singing;
  }).join('\n');
  // 四项说法之后常见的漏写，整句都没有 {} 时也要查出来。
  for (const m of script.matchAll(/[（(]([^（）()\n]+)[）)]\s*[：:](?!\s*\{)[ \t]*([^\n]*)/g)) {
    if (complete(m[1], HOW)) unmarked.push(m[0]);
  }

  // 每次只向前读到上一句结束处。一个动作里有两人接话、括号和原话折行都能认。
  let start = 0;
  for (const hit of script.matchAll(/\{([^{}]*)\}/g)) {
    const pre = script.slice(start, hit.index).trim().replace(/[：:]$/, '').trim();
    start = hit.index + hit[0].length;
    const m = /[（(]([^()（）]*)[）)]$/.exec(pre);
    const lead = (m ? pre.slice(0, m.index) : pre).trim().split(/[，,。！？!?；;：:\n]/).pop();
    const name = flat(lead.replace(/^\s*[0-9０-９]{1,3}\s*/, '')).replace(/^(?:画外音?|镜外)的?/, '');
    if (/旁白$|(?:唱词|歌词|唱[起着出歌道]?)$/.test(name) || /^(?:旁白|唱歌|演唱)(?:[，,；;]|$)/.test(m?.[1] || '')) continue;
    // 如「只听见爸爸（……）」；短称谓优先精确对上，避免把「童爸爸」认成「爸爸」。
    const who = names.find(n => name === n || (name.endsWith(n) && name.length - n.length >= 3)) || name;
    const how = flat(m ? m[1] : ''), said = flat(hit[1]);
    lines.push({ who, how, said, key: who + '（' + how + '）{' + said + '}' });
  }
  return { voices, pictures, lines, unmarked };
}

function check(text, before = '', options = {}) {
  const { voices, pictures, lines, unmarked } = read(text);
  if (!lines.length && !unmarked.length) return [];
  const old = before && read(before), counts = new Map(), bad = [], speakers = new Set();
  for (const s of unmarked) if (!old || !old.unmarked.includes(s))
    bad.push('「' + s.slice(0, 22) + '…」的原话要放进 {}');
  for (const x of old ? old.lines : []) counts.set(x.key, (counts.get(x.key) || 0) + 1);
  for (const { who, how, said, key } of lines) {
    if (counts.get(key)) { counts.set(key, counts.get(key) - 1); continue; }
    if (!said || !who || who === '谁' || /〔|〕/.test(who + said) || !complete(how, HOW))
      bad.push('「' + said.slice(0, 18) + '」要写成「说话人（' + HOW.join('，') + '）：{原话}」，四项都写具体');
    else {
      speakers.add(who);
      const letters = s => s.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
      for (const m of how.matchAll(/“([^”]+)”|「([^」]+)」|‘([^’]+)’|"([^"]+)"/g)) {
        const hit = letters(m[0]);
        if (hit && !letters(said).includes(hit)) bad.push('说法里的' + m[0] + '和原话「' + said.slice(0, 22) + '」对不上');
      }
    }
  }
  if (options.skipVoice) return bad;
  // 接手人已经写好的对话时，只要 AI 在自己负责的区块补音色，原话和说法保持不动。
  if (options.requireVoice) {
    for (const { who } of linesOf(text)) if (who !== Voice.NARRATOR) speakers.add(flat(who));
    for (const { who, how } of lines) if (who && complete(how, HOW)) speakers.add(who);
  }
  // 有图的说话人只在主图句末写一次声线。按批注改老稿时，没动的独立音色行仍然有效。
  for (const { who } of lines) if (old && (pictures.get(who)?.join('\n') !== old.pictures.get(who)?.join('\n')
      || voices.get(who)?.join('\n') !== old.voices.get(who)?.join('\n'))) speakers.add(who);
  for (const name of speakers) {
    const sounds = pictures.get(name);
    if (!sounds) {
      if ((!old || options.requireVoice) && !voices.has(name))
        bad.push('【主体与关系】缺「' + name + '的音色：' + Voice.FIELDS.join('，') + '」');
      continue;
    }
    if (old && !options.requireVoice && !sounds.length && voices.has(name)) continue;
    if (sounds.length > 1 || voices.has(name)) bad.push(name + '的音色只写一次，放在人物主图句末');
    const value = sounds[0], fixed = Voice.timbre(options.profiles?.[name]?.[1]);
    if (!value || empty.test(value) || /〔|〕/.test(value) || !/[\p{L}\p{N}]/u.test(value))
      bad.push(name + '的音色写在人物句末，用「嗓音」加一个具体短语');
    else if (fixed && value !== flat(fixed)) bad.push(name + '的声线质感要照全片设定原样写');
  }
  for (const [name, rows] of voices) {
    if (name === Voice.NARRATOR || (old && old.voices.get(name)?.join('\n') === rows.join('\n'))) continue;
    if (rows.length > 1) bad.push('【主体与关系】里「' + name + '的音色」只写一次');
    else if (!complete(rows[0], Voice.FIELDS))
      bad.push('【主体与关系】里「' + name + '的音色」要依次写齐五项，' + Voice.FIELDS.join('，'));
    else {
      const fixed = options.profiles?.[name];
      if (!Array.isArray(fixed)) continue;
      const got = rows[0].split(/[,，;；]/).map(Voice.phrase);
      const changed = Voice.FIELDS.filter((k, i) => fixed[i] && flat(fixed[i]) !== got[i]);
      if (changed.length) bad.push(name + '的' + changed.join('、') + '要照全片设定原样写');
    }
  }
  return bad;
}

module.exports = { check };

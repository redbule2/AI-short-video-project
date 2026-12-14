// 纯文本：规格 9.C。每集是 serializeEpisode 的结果，集与集之间空两行；备注行（//）不导出。
// 「带时长」→ 每条都写〔约N秒〕（没人定的用估算）；不带 → 一个都不写。「带出处」→ 写〔第K章〕〔新编〕。
import { serializeEpisode } from '../../js/core/scriptfmt.js';
import { safeName, rangeTag } from './model.mjs';

export function episodeText(e, m) {
  const s = { ...e.script, title: e.title, pickup: e.pickup, core: e.core, hook: e.hook, scenes: e.scenes };
  return serializeEpisode(s, {
    no: e.no,
    chapterIdToNo: m.chapterNo,
    withSec: m.withSec ? true : 'none',
    withSrc: m.withSrc,
    withHeader: true,
    withNotes: false,
    settings: m.settings,
  });
}

export function buildPlaintext(m, { max } = {}) {
  const eps = max ? m.episodes.slice(0, max) : m.episodes;
  return eps.map((e) => episodeText(e, m)).join('\n\n');
}

export function plaintextName(m) {
  return `${safeName(m.title)}_${rangeTag(m.from, m.to)}.txt`;
}

'use strict';
/* ============================================================
   台词写法（2026-11-30 他定；格式本身在 通用工具/公用/台词写法.js）接进本机服务。jobs.js 过了 1500 行，这里放逻辑，那边只挂钩子：
     写提示词（AI 先写）：任务书后面接上台词写法那一节，不要分区、合并、每镜秒数；回来的稿先查一遍，写稿资料记「写法：台词」「台词：对话/唱歌」
     交给 AI 写完（pe-finish.js）、按批注改、批注提示词：稿子是台词写法的，任务书后面接上那一节，改出来的稿再查一遍
     秒数：不让 AI 估，照台词字数（每秒七个字）、唱段录音长度（读这一条登记的 @音频 的 wav 头）自己算，记成「整条」
   测试：通用工具/测试/台词写法_任务测试.js
   ============================================================ */
module.exports = function makeTaici(d) {
  const { fsp, pj, fail, unbom, str, Secs, Taici } = d;
  /* 写提示词（AI 先写）的请求里带的：对话、唱歌，别的给 '' */
  const kindOfJob = j => !!Taici && Taici.kindOk(str(j && j.台词)) ? str(j.台词) : '';
  /* 一份稿是不是台词写法、是哪一种：写稿资料记着的为准，没记的照字认；不是给 '' */
  function kindOf(raw, side) {
    if (!Taici) return '';
    const s = side && typeof side === 'object' ? side : {};
    if (s.写法 === '台词') return Taici.kindOk(s.台词) ? s.台词 : Taici.kindOf(raw);
    return Taici.is(raw) ? Taici.kindOf(raw) : '';
  }
  const part = kind => Taici.bookPart(kind).join('\n');
  const partFor = (raw, side) => { const k = kindOf(raw, side); return k ? ['', part(k)] : []; };   // 任务书末尾：是台词写法才接
  /* 人写的事件脚本还要不要 AI 照台词写法写一遍：缺段、留着〔〕、写成了镜头的要；只差最后「声音包括」、数字没写成汉字的不要（那是 AI 写别的几块时顺手的事） */
  const needWrite = raw => !!Taici && Taici.check(raw).some(m => !/声音包括|写成汉字/.test(m));
  /* AI 交的稿查一遍：给了 before 的，只算这一回新出的毛病（老毛病不逼着一起改） */
  function mustOk(text, before) {
    if (!Taici) return;
    const old = before == null ? [] : Taici.check(before), bad = Taici.check(text).filter(m => !old.includes(m));
    if (bad.length) throw fail('AI 没照台词写法写：' + bad.slice(0, 3).join('；'));
  }
  /* AI 先写的新稿：写进去的就是它；写稿资料记台词写法（不另写分区、合并） */
  function forNew(j, prompt) {
    const text = String(prompt).replace(/\s+$/, ''), kind = kindOfJob(j);
    return { text, side: { 写法: '台词', 写法范围: '分镜', 台词: kind, 分镜稿: text + '\n', 自由稿: '', 镜头信息: [] }, say: '；照台词写法（' + kind + '）写的' };
  }
  /* wav 有多长（秒）：RIFF 头里 fmt 的每秒字节数、data 的字节数；认不出给 0 */
  function wavLen(buf) {
    if (!buf || buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
    let at = 12, rate = 0;
    while (at + 8 <= buf.length) {
      const id = buf.toString('ascii', at, at + 4), size = buf.readUInt32LE(at + 4);
      if (id === 'fmt ' && at + 20 <= buf.length) rate = buf.readUInt32LE(at + 16);
      if (id === 'data') return rate ? Math.min(size, buf.length - at - 8) / rate : 0;
      at += 8 + size + (size % 2);
    }
    return 0;
  }
  /* 整条几秒（putSecs 的台词写法那一路）：对话照字数；唱歌照这一条登记的、稿里用到的 @音频 里最长的那段 wav */
  async function secsGot(name, rel, text, time) {
    const kind = Taici.kindOf(text);
    let audio = 0;
    if (kind === '唱歌') {
      let map = null;
      try { map = JSON.parse(unbom(await fsp.readFile(pj(name, '资产', '参考素材映射.json'), 'utf8'))); } catch (e) { map = null; }
      const refs = ((((map || {}).prompts || {})[rel.join('/')] || {}).references || [])
        .filter(r => r && /^@音频\d+$/.test(str(r.ref)) && new RegExp(str(r.ref) + '(?![0-9])').test(text) && /\.wav$/i.test(str(r.path)));
      for (const r of refs) { try { audio = Math.max(audio, wavLen(await fsp.readFile(pj(name, ...str(r.path).split('/'))))); } catch (e) { /* 文件不在了 */ } }
    }
    return { rec: Secs.whole(Taici.secs(text, audio), text, time), missing: [], whole: true, kind };
  }
  const say = g => g.rec ? '；整条 ' + Secs.total(g.rec) + ' 秒（照' + (g.kind === '唱歌' ? '唱段录音的长度' : '台词字数') + '算的）'
    : g.kind === '唱歌' ? '；唱段录音读不出长度（要 wav），出片时自己填时长' : '；台词还空着，出片时自己填时长';
  return { kindOfJob, kindOf, part, partFor, needWrite, mustOk, forNew, wavLen, secsGot, say };
};

'use strict';
// 人物设定里只保存平常的声音。说这一句时的变化只进提示词，永远不写回人物表。
module.exports = function ({ Voice, Taici, check, fail }) {
  const rows = flow => (Array.isArray(flow && flow.人物) ? flow.人物 : []).filter(x => x && x.名 && x.名 !== Voice.NARRATOR);
  const fields = Voice.FIELDS;
  // 任务书和验收用同一份设定，避免等回复时另一个窗口改动了人物表。
  function part(j, flow, kind, mode = '') {
    if (kind === '唱歌') return '';
    const known = rows(flow).map(r => [r.名, Object.values(Voice.profile(r)).map(Voice.phrase)]);
    j.人物音色 = Object.fromEntries(known.filter(([, parts]) => parts.some(Boolean)));
    const fixed = Object.entries(j.人物音色).map(([name, parts]) => parts.every(Boolean)
      ? name + '的音色：' + parts.join('，') + '。'
      : name + '（部分已定）：' + parts.map((v, i) => v && fields[i] + '为' + v).filter(Boolean).join('；'));
    return ['## 人物音色与台词表达（只管开口说话的角色，旁白、唱歌照旧，无对白不写）',
      '每位说话人的音色只写一次，称谓与开口处一致。有图的在人物句末写「嗓音」加一个短语，沿用已定的声线质感，其余几项供写台词时参考，不另列音色行。',
      '只有没挂人物图的说话人才在【主体与关系】里各写一行「称谓的音色：' + fields.join('，') + '。」五项照已定的写，中文逗号隔开，项内用顿号。',
      '没定的声音按人物设定和前后文拟，不凭空指定口音。人物录音只管音色和口音，当句的情绪和节奏照当句的说法。',
      Taici.DELIVERY,
      '原话、标点只放在 {} 里。括号里可以用中文双引号点出停顿、重音和收尾对应的字，不把说明念出来。逐人核对音色、逐句核对四项。两种分镜写法的台词和说法要一致。',
      mode === '保留' ? '人已写好事件脚本，逐字保留，在人物句或无图说话人的音色行补齐音色。' :
        mode === '改稿' ? '只检查本次要改的台词或音色，保留人指定的原句。旧稿已有独立音色行且批注没要求改它时，保留该行，人物句不重复写嗓音。' : '',
      fixed.length ? '全片已定的音色（有图人物只摘声线质感，即五项中的第二项）：' : '', ...fixed].filter(Boolean).join('\n');
  }
  function mustOk(j, text, before = '', options = {}) {
    if (j.台词 === '唱歌' || Taici.kindOf(text) === '唱歌') return;
    const bad = check(text, before, { ...options, profiles: j.人物音色 });
    if (bad.length) throw fail('AI 没按要的格式回：' + bad.slice(0, 4).join('；') + '。补齐后再交，保留原话。');
  }
  return { part, mustOk };
};

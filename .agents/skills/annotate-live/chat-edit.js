'use strict';
/* ============================================================
   照对话改提示词（2026-11-28 他定：「我希望 codex 能直接回写流水线，然后每次修改都直接改流水线」）。
   流水线把写、改视频提示词的事交给 AI，只收第一回的回复，收完就不等了。之后人在同一个对话里接着让 AI 改，AI 自己开这一样交回来：
     node server.js 改 <提示词文件> <这回要改什么>    开一个「照对话改提示词」，打印任务书、回复文件和交回去的那一句（server.js）
   AI 照任务书回改动清单，跑 node server.js reply <任务号>。怎么改、怎么落盘都借「按批注改提示词」（jobs.js）：
   任务书换开头、批注换成这回要改的；没出过片的就地改、不留历史记录（12-08 他定），出过片的照旧另存成下一版；点的不是最新一版，改最新那一版。
   项目里不写批注文件：人写了还没交的批注不碰，留着照旧交。等的是 AI 不是人（aiOwn）：页面不催人去交、不摆「交给 AI 的话」。
   交给 AI 的话里那几句也在这里（more、codexEnd）：Codex 那条路、给我提示词共用。
   测试：node --test 通用工具/测试/照对话改提示词_测试.cjs
   ============================================================ */
const path = require('path');

module.exports = function makeChatEdit({ str, fail, exists, today, nameOk, RE_VP, vpPath, pj, segDir, filmed, edit }) {
  /* edit：jobs.js 的「按批注改提示词」。先拿住它没包过的 book、apply（和 review-fork.js 一样，要在 PF.wrap 以前登记） */
  const { book: editBook, apply: editApply } = edit;
  const NAME = '照对话改提示词';
  const SERVER_JS = path.join(__dirname, 'server.js').replace(/\\/g, '/');
  const KINDS_OF_PROMPT = new Set(['写完提示词', '写提示词', '按批注改提示词', '照审片批注另存', '批注提示词', '另写一种', NAME]);   // 写、改视频提示词的这几样
  const MUST = 'AI 说这回没有要改的地方，提示词一字没动';
  const stem = n => str(n).replace(/\.txt$/i, '');
  const target = j => str(j.下一版 || j.名);   // 照审片批注另存的：改好的是下一版，之后接着改它
  /* 交给 AI 的话末尾那一句（写、改视频提示词的才有）：流水线收完这一回就不等了，人在对话里再让它改，它自己交回来 */
  function more(j) {
    if (!j || !KINDS_OF_PROMPT.has(j.事) || !j.段 || !nameOk(target(j)) || !RE_VP.test(target(j))) return '';
    return '流水线收完这一回就不等了。之后我在这个对话里每让你改一次这条提示词，改好都要自己交回流水线，别只回在对话里，也别直接改文件：跑 node "' + SERVER_JS + '" 改 "'
      + pj(j.项目, '提示词', segDir(j.段), target(j)) + '" "一句话写清这回要改什么"，照它给的任务书写回复，再跑它给的那一句交回去。';
  }
  /* Codex 那条路的话结尾：这一回只读、只回复（流水线自己从对话里收）；写、改视频提示词的再接上面那一句 */
  function codexEnd(j) {
    const m = more(j);
    return m ? '不要用 Computer Use，不要打开记事本或别的软件、窗口。这一回只读不写：不要改、不要新建任何文件，只回复结果，流水线会自己收走、存好。' + m
      : '只读不写：不要改、不要新建任何文件。不要用 Computer Use，不要打开记事本或别的软件、窗口。只回复结果。';
  }
  return { more, codexEnd, KINDS: { [NAME]: {
    title: j => '照对话改 · ' + stem(j.名), need: ['段'], key: j => j.段 + '/' + j.名, file: j => j.段 + '/' + j.名,   // file 和按批注改提示词一样：同一份稿一次只做一件
    aiOwn: true,   // AI 自己开、自己交：等的是 AI
    async prep(j) {
      j.要求 = str(j.要求).trim();
      if (!nameOk(str(j.名)) || !RE_VP.test(j.名)) throw fail('要说清是哪一条视频提示词');
      if (!j.要求) throw fail('要写清这回要改什么');
      if (j.要求.length > 4000) throw fail('这回要改的写得太长了：四千字以内');
      if (filmed) {
        let f = await filmed.state(j.项目, j.段, j.名);
        if (f.最新 && f.最新 !== j.名) { j.原名 = j.名; j.名 = f.最新; f = await filmed.state(j.项目, j.段, j.名); }   // 不是最新一版：改最新那一版（出过片的只能从最新一版往下另存）
        if (f.出过片 && f.不能另存) throw fail(f.在出 ? '这一版正在出片：出完再改（改好另存成新的一版，原稿不动）' : '这一版出过片，原稿不能改，也另存不了：' + f.不能另存);
        j.下一版 = f.出过片 ? f.下一版 : '';
      }
      if (!(await exists(vpPath(j)))) throw fail('这条提示词不在了：' + j.名);
      j.rel = null;   // 不是照哪份批注文件改的：落盘时没有批注要收
    },
    book: j => editBook(j, { note: j.要求, head: ['# 任务：照用户在对话里说的改视频提示词', '',
      '今天 ' + today() + '。下面这份 Seedance 视频提示词「' + j.名 + '」，用户在和你的对话里要改（见下面「批注」，是你照用户的话写下的这回要改什么）。请照着改，只回改动清单：项目照清单改好、存好。'
        + (j.下一版 ? '这一版已经出过片：项目把改好的另存成「' + j.下一版 + '」，原稿和样片都不动。' : '')] }),
    apply: (j, text) => editApply(j, text, { must: MUST }),
  } } };
};

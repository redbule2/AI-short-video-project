// D3：「照标题的样子写」浏览器这边先查的三样；「上一次的切法还留着」那一行的字
import test from 'node:test';
import assert from 'node:assert/strict';
import { explainPattern, undoLine, undoWarn } from '../../改编工作台/js/views/source/resplit.js';

test('照标题的样子写：空的、全是 *、超过 3 个 * 先拦下', () => {
  assert.match(explainPattern(''), /还没写/);
  assert.match(explainPattern('   '), /还没写/);
  assert.equal(explainPattern('***'), '光有 * 认不出标题，前后加上固定的字，比如 第*章');
  assert.equal(explainPattern(' * '), '光有 * 认不出标题，前后加上固定的字，比如 第*章');
  assert.match(explainPattern('第*章*节*卷*'), /最多打 3 个 \*/);
});

test('照标题的样子写：正常的样子不拦，括号点号这些也不拦（交给服务端按字面认）', () => {
  for (const p of ['第*章', '第*回', '卷*', 'Chapter *', '第*卷 第*章', '(*)', '1.*', '第*章*节*']) assert.equal(explainPattern(p), '', p);
});

test('上一次的切法还留着：章数和时间', () => {
  const now = new Date();
  const p2 = (x) => String(x).padStart(2, '0');
  const at = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate()) + ' 09:05:00';
  assert.equal(undoLine({ at, chapters: 16 }), '上一次的切法还留着（16 章，今天 09:05）');
  assert.equal(undoLine(null), '');
});

test('换回去之前：读过新章才提醒', () => {
  assert.equal(undoWarn({ readAfter: 0 }), '');
  assert.equal(undoWarn(null), '');
  assert.match(undoWarn({ readAfter: 4 }), /这次切法下读过的 4 章会进回收站/);
});

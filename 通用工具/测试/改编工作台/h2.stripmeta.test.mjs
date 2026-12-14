// H2：stripMeta 第三版（规格 19.2 第 2 条）补充靶子——G3 strip40 的 40 句 + 几条边上的
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { stripMeta } from '../../改编工作台/server/ai/readlib.mjs';

const PRE = '林见夏在码头拦下了阿成。';

describe('strip40：20 句故事一句都不切', () => {
  const keep = [
    '以上就是他留下的全部内容。', '按照信里给出的内容，见夏在退潮前赶到了三号码头。', '根据信上提供的地址，见夏找到了灯塔下的资料室。',
    '资料不足，警方没有立案。', '材料有限，修理铺只能先关门三天。', '内容到此为止的那封信，被阿成烧掉了。', '资料室里的东西，至此全部被搬空。',
    '根据所给的线索，周屿锁定了那艘船。', '依据上述内容，法院判阿成无罪。', '综上，周屿认定写信的人就是她自己。', '以上种种，让见夏下定决心查清真相。',
    '注：信纸背面写着“别回头”。', '说明书被风吹进了海里。', '（录音内容到此中断）', '（资料室的门没锁）', '根据他提供的资料，见夏找到了地址。',
    '基于给定的规则，船队只能在夜里出港。', '现有的材料无法证明阿成清白。', '内容没有写完，信就断在了“救”字上。', '“以上就是我知道的全部。”阿婆说。',
  ];
  for (const s of keep) test('留着：' + s, () => assert.equal(stripMeta(PRE + s), PRE + s));
});

describe('strip40：说明句能切的切掉', () => {
  const cut = [
    '材料到此为止。', '以上内容根据提供的章节整理。', '以上是根据提供的材料整理的梗概。', '（以上根据提供的材料整理）', '（材料到此为止）',
    '说明：后面的章节没有提供，无法判断结局。', '注：章节卡里没有写结局。', '根据所给的章节内容，后续情节无法确定。', '提供的材料不足以判断真相。',
    '（材料只到第 12 章，后续情节未提供）', '以上信息基于前 12 章，后续发展未知。', '（注：原文到此结束）',
    '以上。', '（以上内容仅供参考）', '以上为分段大纲，供编剧参考。',
  ];
  for (const s of cut) test('切掉：' + s, () => assert.equal(stripMeta(PRE + s), PRE));
});
// 规格 20.2 第 2 条改了（I2）：逗号后面的小句要过 mainMeta，「以上为全部内容概括」不是 mainMeta 那几种开头 → 现在留着（宁可留一句说明）
describe('20.2 之后改成留着的', () => {
  test('留着：综上所述，以上为全部内容概括。', () => assert.equal(stripMeta(PRE + '综上所述，以上为全部内容概括。'), PRE + '综上所述，以上为全部内容概括。'));
});

describe('边上的几条', () => {
  test('「材料」开头：逗号后面接着讲故事的不切；后面也在说材料的切', () => {
    assert.equal(stripMeta(PRE + '材料有限，工期只能往后拖。'), PRE + '材料有限，工期只能往后拖。');
    assert.equal(stripMeta(PRE + '提供的内容不足，后面的事没有写。'), PRE);
    assert.equal(stripMeta(PRE + '目前的文本有限，无法判断走向。'), PRE);
  });
  test('「根据 / 依据」：要紧跟「提供的 / 所给的」或「现有的 / 上述的」', () => {
    assert.equal(stripMeta(PRE + '根据现有资料，警方无法判断死因。'), PRE + '根据现有资料，警方无法判断死因。');
    // 20.2 第 2 条（I2 改）：「后续只能推测」没有 mainMeta (d) 那些字眼 → 留着
    assert.equal(stripMeta(PRE + '根据现有的资料，后续只能推测。'), PRE + '根据现有的资料，后续只能推测。');
    assert.equal(stripMeta(PRE + '根据现有的资料，后续无法推测。'), PRE);
    assert.equal(stripMeta(PRE + '根据你给的章节，后面的情节还不清楚。'), PRE);
    assert.equal(stripMeta(PRE + '根据潮水表，船要在五点前靠岸。'), PRE + '根据潮水表，船要在五点前靠岸。');
  });
  test('「说明：/ 注：」最后一行：没提到材料、章节这些的不切；有他她它的不切；只切这一行', () => {
    assert.equal(stripMeta(PRE + '\n注：这是外婆留下的最后一句话。'), PRE + '\n注：这是外婆留下的最后一句话。');
    assert.equal(stripMeta(PRE + '\n备注：原著后半部分没有提供。'), PRE);
    assert.equal(stripMeta(PRE + '\n说明：她是根据提供的材料推测的。'), PRE + '\n说明：她是根据提供的材料推测的。');
    assert.equal(stripMeta('第一段。\n第二段。\n说明：以上根据提供的章节整理。'), '第一段。\n第二段。');
  });
  test('括号里有他她它的不切；整条都是说明保留原文；空的', () => {
    assert.equal(stripMeta(PRE + '（他说材料到此为止）'), PRE + '（他说材料到此为止）');
    assert.equal(stripMeta('材料到此为止。'), '材料到此为止。');
    assert.equal(stripMeta(''), '');
    assert.equal(stripMeta(null), '');
  });
  test('中间的说明句不动，只看末尾；末尾连着两句说明都切', () => {
    assert.equal(stripMeta('材料到此为止。' + PRE), '材料到此为止。' + PRE);
    assert.equal(stripMeta(PRE + '章节卡里没有写结局。材料就这些。'), PRE);
  });
});

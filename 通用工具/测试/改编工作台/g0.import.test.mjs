// 联调之后设计师补的几处小改（规格 18.6 第 1 条、19.1）
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { splitChapters } from '../../改编工作台/server/lib/importer.mjs';

const body = (n) => Array.from({ length: n }, (_, i) => `这是正文的第 ${i + 1} 行，写得长一点，好让这一章超过五十个字，不被当成目录。`).join('\n');
const titles = (lines) => splitChapters(lines.join('\n'), { rule: 'auto' }).chapters.map((c) => c.title);

describe('序 / 尾声 / 后记这类标题：后面紧贴着一句正文的不算', () => {
  const book = (extra) => ['第一章 开头', body(4), ...extra, body(4), '第二章 后来', body(4)];

  test('正文里的「尾声渐渐散去，船也靠了岸。」不切成一章', () => {
    const t = titles(book(['尾声渐渐散去，船也靠了岸。']));
    assert.equal(t.length, 2, t.join(' / '));
  });
  test('「后记得那年冬天特别冷」「序列号对不上」「外传来一阵脚步声」不切', () => {
    for (const line of ['后记得那年冬天特别冷', '序列号对不上', '外传来一阵脚步声', '前言不搭后语', '引子弹还卡在枪膛里']) {
      const t = titles(book([line]));
      assert.equal(t.length, 2, line + ' → ' + t.join(' / '));
    }
  });
  test('真的标题照旧认：单独一行、带空格或冒号、番外一、【序】', () => {
    for (const line of ['尾声', '尾声 雾散了', '后记：写在最后', '番外一 旧事', '【序】', '楔子', '序章 雾起', '终章']) {
      const t = titles(book([line]));
      assert.equal(t.length, 3, line + ' → ' + t.join(' / '));
    }
  });
  // 规格 19.1 第 5 条：接续字补几个；后面跟着 2 个字以上才看接续字
  test('「序幕」「序曲」单独一行是标题', () => {
    for (const line of ['序幕', '序曲']) {
      const t = titles(book([line]));
      assert.equal(t.length, 3, line + ' → ' + t.join(' / '));
    }
  });
  test('「序幕拉开了」「序曲响起」「番外地来的客人」「番外人都走了」「终章写完了吗」不切', () => {
    for (const line of ['序幕拉开了', '序曲响起', '番外地来的客人', '番外人都走了', '番外国的船', '终章写完了吗', '序号对不上']) {
      const t = titles(book([line]));
      assert.equal(t.length, 2, line + ' → ' + t.join(' / '));
    }
  });
});

describe('章回体紧贴着写（规格 19.1 第 5 条：「回」的接续字去掉「来去到」）', () => {
  test('「第三回来客夜话」是标题', () => {
    const t = titles(['第一回 开头', body(4), '第二回去国离乡', body(4), '第三回来客夜话', body(4), '第四回到港', body(4)]);
    assert.deepEqual(t, ['开头', '去国离乡', '来客夜话', '到港']);
  });
  test('「第一回合」「第二回想起来」还是正文', () => {
    const t = titles(['第一回 开头', body(4), '第一回合他就输了', '第二回想起来还是心疼', body(4)]);
    assert.deepEqual(t, ['开头']);
  });
});

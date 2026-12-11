'use strict';
/* ============================================================
   即梦视频模型清单：拉新的（2026-12-11 他要：「批准出片」的模型下拉要全，以后自己能更新）
   清单在 通用工具/公用/即梦视频模型.json（即梦命令行 model ls --type video 回的 items 原样，加上什么时候拉的），页面直接读这份文件列下拉。
   POST /api/jimeng?models[&profile=登录位]（jobs.js 转过来）：照即梦现在的重拉一遍、换上，不花积分；
   回 { ok, 更新于, 共, 加: [新加的], 去: [没了的], items }；拉不到清单照旧，回 { ok: false, error }。
   model ls 要登着号：先用这个项目出片的那个号，不行再用默认号。连点两下只拉一回。
   读清单、认模型都在 公用/即梦模型.js（Models）。测试：通用工具/测试/即梦模型_测试.cjs
   ============================================================ */
const NOTE = '即梦能出视频的模型：即梦命令行 model ls --type video 回的 items，原样存着。「批准出片」弹窗照它列模型下拉；点模型旁边的「更新」照即梦现在的重拉一遍（不花积分）。怎么读在 公用/即梦模型.js。';

module.exports = function makeJmModels({ jm, file, fsp, writeFile, Models, now = () => new Date() }) {
  const two = n => String(n).padStart(2, '0');
  const stamp = d => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
  const why = r => String((r && (r.error || (r.data && r.data.error && r.data.error.message) || r.raw)) || '没有回话').slice(0, 300);
  /* 现在存着的清单：{ 更新于, items }；没有、坏了回 null */
  async function read() { try { return Models.parse(await fsp.readFile(file, 'utf8')); } catch (e) { return null; } }
  async function pull(profile) {
    let r = null;
    for (const p of [...new Set([profile || '', ''])]) {
      r = await jm([...(p ? ['--profile', p] : []), 'model', 'ls', '--type', 'video', '--format', 'json'], 60e3);
      const items = r && r.ok ? Models.itemsOf(r.data) : [];
      if (items.length) return { items };
    }
    return { error: why(r) };
  }
  async function update(profile) {
    const got = await pull(profile);
    if (!got.items) return { ok: false, error: '即梦没给模型清单（' + got.error + '），清单照旧' };
    const old = await read(), was = old ? Models.list(old.items).map(x => x.名) : [], is = Models.list(got.items).map(x => x.名);
    const 更新于 = stamp(now());
    await writeFile(file, JSON.stringify({ 说明: NOTE, 更新于, items: got.items }, null, 1) + '\n');
    return { ok: true, 更新于, 共: is.length, 加: old ? is.filter(x => !was.includes(x)) : [], 去: was.filter(x => !is.includes(x)), items: got.items };
  }
  let busy = null;
  return { read, update: profile => busy || (busy = update(profile).finally(() => { busy = null; })) };
};

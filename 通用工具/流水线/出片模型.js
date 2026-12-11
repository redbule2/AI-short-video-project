'use strict';
/* ============================================================
   「批准出片」弹窗里的模型一格（2026-12-11 他要：「下拉能全面，而且未来可以手动更新」）
   下拉照 公用/即梦视频模型.json 列即梦能出视频的全部模型：Seedance 一组，别家一组（公用/即梦模型.js 的 list）。
   这一条出不了的灰着，括号里写为什么：挂了素材它不收、只能纯文字、提示词太长……（JmModels.gap；出片任务书、流水线出片同一套）。
   模型旁边「更新」：叫本机服务照即梦现在的清单重拉一遍、存好（POST /api/jimeng?models，jm-models.js；不花积分），新加的马上能挑。
   挑了哪个，清晰度、秒数能填多少跟着它（提示词.html 的 approve 照 now().s 换）。
   清单读不了（文件丢了、坏了）：先自己拉一遍；也拉不到，下拉写「没有模型清单」，点「批准出片」会拦下。
   只提示词页用。用到 公用 的 h、toast、LINK 和 JmModels。
   ============================================================ */
const JmPick = (() => {
  let got = null;   // 读到的清单 { 更新于, items }
  /* 照即梦现在的重拉一遍（profile：这个项目出片用的登录位；没登着服务再用默认号） */
  async function update(profile) {
    let r;
    try { r = await (await LINK.req('POST', '/api/jimeng?models&profile=' + encodeURIComponent(profile || ''))).json(); } catch (e) { r = { ok: false, error: e.message }; }
    if (r && r.ok && Array.isArray(r.items)) got = { 更新于: r.更新于 || '', items: r.items };
    return r || { ok: false, error: '本机服务没回话' };
  }
  async function load(profile) {
    try { const d = JmModels.parse(await (await LINK.req('GET', '../公用/即梦视频模型.json')).text()); if (d) return (got = d); } catch (e) { /* 读不了：拉一遍 */ }
    await update(profile);
    return got;
  }
  /* 弹窗里那一格。o：n（这一条挂了几样素材，JmModels.countOf；纯文字是 { total: 0 }）、字数（发给即梦的提示词多少字）、
     比例()（现在挑的画面比例）、profile()（这个项目出片用的登录位）、onPick（换了模型、更新了清单：弹窗重画）。
     回 { el: 格子, sel: 下拉, now(): 挑的那个 { 名, m, s: 这种出法的规格, why: 出不了为什么 }, paint(): 比例换了，重算哪几个灰着 } */
  async function field(o) {
    const sel = h('select', { class: 'inp' });
    const btn = h('button', { class: 'fl-link', type: 'button', style: 'margin-left:8px;letter-spacing:0;font-size:12px' }, '更新');
    const profile = () => (o.profile && o.profile()) || '';
    await load();   // 每回开弹窗读一遍文件（别处更新过也跟上）；读不了用默认号拉一遍。这里不碰 profile()：弹窗那头的号这会儿还没查好
    let rows = [];
    const paint = () => {
      const keep = sel.value;
      rows = got ? JmModels.list(got.items).map(x => ({ ...x, why: JmModels.gap(x.m, { 名: x.名, n: o.n, 字数: o.字数, 比例: o.比例 && o.比例() }) })) : [];
      const opt = x => h('option', { value: x.名, disabled: !!x.why, title: x.why || '' }, x.名 + (x.why ? '（' + (x.why.startsWith(x.名 + ' ') ? x.why.slice(x.名.length + 1) : x.why).replace(/（([^（）]*)）/g, '，$1') + '）' : ''));
      const groups = [['Seedance', 'Seedance'], ['别家', '别家的模型']].map(([g, label]) => [label, rows.filter(x => x.组 === g)]).filter(([, xs]) => xs.length);
      sel.replaceChildren(...(rows.length ? groups.map(([label, xs]) => h('optgroup', { label }, xs.map(opt))) : [h('option', { value: '', disabled: true }, '没有模型清单：点「更新」')]));
      const ok = rows.filter(x => !x.why);
      sel.value = ok.some(x => x.名 === keep) ? keep : ok.length ? ok[0].名 : '';
      btn.title = got ? '即梦的模型清单（' + (got.更新于 ? got.更新于 + ' 拉的' : '') + '，共 ' + rows.length + ' 个）。点一下照即梦现在的重拉一遍，不花积分' : '还没有模型清单：点一下从即梦拉一遍，不花积分';
    };
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '在更新…';
      const r = await update(profile());
      btn.disabled = false;
      btn.textContent = '更新';
      if (!r.ok) { toast('模型清单没更新成：' + (r.error || '说不清'), 'err'); return; }
      const add = r.加 || [], gone = r.去 || [];
      toast('模型清单更新好了：即梦现在有 ' + r.共 + ' 个视频模型' + (add.length ? '，新加了 ' + add.join('、') : '') + (gone.length ? '，没了 ' + gone.join('、') : '') + (add.length || gone.length ? '' : '，和原来一样'));
      paint();
      if (o.onPick) o.onPick();
    });
    paint();
    const now = () => {
      const x = rows.find(r => r.名 === sel.value);
      if (!x) return { 名: sel.value, m: null, s: null, why: got ? '先挑一个模型' : '没有即梦的模型清单：点模型旁边的「更新」拉一遍' };
      return { 名: x.名, m: x.m, s: JmModels.spec(x.m, o.n && o.n.total ? 'm2v' : 't2v'), why: x.why };
    };
    return { el: h('div', { class: 'fld' }, h('span', null, '模型', btn), sel), sel, now, paint };
  }
  return { field, load, update };
})();

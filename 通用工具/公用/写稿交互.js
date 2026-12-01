/* 写稿页交互。只操作用户当前选择的稿。 */
'use strict';

/* 新稿只替换分镜正文。旧版整页自由稿原样保留在自由分镜里，首次保存才迁移。
   认不出分区的整页老稿（不是新格式、也不是标准旧稿）：whole，照原样整页改、整页存，不往骨架里套（2026-11-20） */
let WHOLE = false;
/* 台词写法（11-30，公用/台词写法.js）：唱歌、对话专用。事件脚本一整块一个框，照文件里的写（没有另一份分镜稿），不换成分镜、自由模式 */
const freeLike = () => MODE === '自由' || MODE === '台词';
const taiciKind = () => !window.Taici ? '对话' : Taici.kindOk(SIDE && SIDE.台词) ? SIDE.台词 : Taici.kindOf(LASTTEXT || '');
function readEditorDraft(text, side) {
  const parsed = parsePrompt(text);
  if (side.写法 === '台词' || (!side.写法 && window.Taici && Taici.is(text))) return { mode: '台词', doc: parsed, free: PromptDraft.shotText(parsed), conflict: false };
  const mode = side.写法 === '自由' || (!side.写法 && !parsed.has.shots) ? '自由' : '分镜';
  if (mode === '分镜') return { mode, doc: parsed, free: String(side.自由稿 || ''), conflict: false };
  let doc = parsePrompt(side.分镜稿 || (parsed.fmt === 'pe' ? PromptDraft.skeleton('\n') : '本段事件：\n\n素材\n\n基础设定\n\n本段\n\n分镜\n\n保持一致：\n'));
  const scoped = side.写法范围 === '分镜';
  let free = scoped ? String(side.自由稿 || '') : text;
  // 标准旧稿可确认边界：采用当前文件的公共区，并继续保留备用结构化镜头。
  const known = parsed.fmt === 'pe' || parsed._source.parts.map(part => part.key).join(',') === 'pre,event,refs,basic,seg,shots,keep';
  if (!scoped && known) {
    free = PromptDraft.shotText(parsed);
    doc = parsePrompt(PromptDraft.withShotText(parsed, PromptDraft.shotText(doc)));
  }
  return { mode, doc, free, conflict: scoped && PromptDraft.withShotText(doc, free) !== text, whole: !scoped && !known };
}

let COMMON_SECTION = '';
function commonControls() {
  return h('nav', { class: 'section-nav', 'aria-label': '各区快捷入口' },
    SECS.filter(s => s.key !== 'shots').map(s => h('button', { class: 'mini-b', 'data-common': s.key, 'aria-expanded': 'false', onclick: () => {
      if (COMMON_SECTION === s.key) { COMMON_SECTION = ''; updateCommonSections(); }
      else openCommonSection(s.key);
    } }, s.name, h('span', { class: 'faint' }, ' ▾'))),
    h('button', { class: 'linkb', onclick: editGNote }, '＋ 整体批注'));
}
function updateCommonSections() {
  for (const el of $$('.shared-settings > section')) {
    el.hidden = el.dataset.sec !== COMMON_SECTION;
    if (!el.hidden) {
      if (el.dataset.sec === 'event') foldMine(el, false, true);
      else toggleFold(el, true);
      $$('.wr-ta', el).forEach(grow);
    }
  }
  for (const button of $$('[data-common]')) {
    const active = button.dataset.common === COMMON_SECTION;
    button.classList.toggle('on', active); button.setAttribute('aria-expanded', String(active));
  }
}
function openCommonSection(key) {
  const el = $('.shared-settings > section[data-sec="' + key + '"]');
  if (!el) return;
  COMMON_SECTION = key; updateCommonSections();
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function paintOutline() {
  const nav = $('#editor-outline');
  if (!nav || !DOC) return;
  nav.replaceChildren(h('p', { class: 'faint small' }, '本条提示词'),
    ...SECS.filter(s => s.key !== 'shots').map(s => h('button', { class: 'outline-link', onclick: () => openCommonSection(s.key) }, s.name)),
    h('button', { class: 'outline-link on', onclick: () => $('[data-sec="shots"]').scrollIntoView({ behavior: 'smooth', block: 'start' }) }, '分镜' + (MODE === '分镜' ? ' ' + $$('.p-shot').length : MODE === '台词' ? ' · 台词' : ' · 自由')),
    ...$$('.p-shot').map(el => h('button', { class: 'outline-link outline-shot' + (el.dataset.id === SELECTED_ID ? ' selected' : ''), onclick: () => {
      foldMine(el, false); selectShot(el.dataset.id); el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } }, el.dataset.no + ' ' + ($('.shot-title', el).value || Zone.peekOf(el).trim().slice(0, 14) || '未命名镜头'))));
}

function renderMode() {
  for (const [id, mode] of [['modeStructured', '分镜'], ['modeFree', '自由']]) {
    if (!$('#' + id)) continue;
    $('#' + id).classList.toggle('on', MODE === mode);
    $('#' + id).setAttribute('aria-selected', String(MODE === mode));
    $('#' + id).disabled = !DOC || (WHOLE && mode === '分镜');   // 整页自由写的老稿：认不出分区，不往分镜模式换
  }
  if ($('#importStructured')) $('#importStructured').hidden = MODE !== '自由';
  if ($('#modeTabs')) $('#modeTabs').hidden = MODE === '台词';   // 台词写法不换模式（11-30）
  if ($('#modeTaici')) { $('#modeTaici').hidden = MODE !== '台词'; $('#modeTaici').textContent = '台词写法 · ' + taiciKind(); }
}
function modeControls() {   // 摆在左栏最上面（2026-11-15）；说明收进鼠标悬停提示
  return h('div', { class: 'mode-bar' },
    h('span', { id: 'modeTaici', class: 'mini-b on', hidden: true, title: '唱歌、对话专用：事件脚本里写节奏、镜头原则、台词，镜头交给模型。不换成分镜、自由模式，要换就新写一条' }, '台词写法'),
    h('div', { id: 'modeTabs', class: 'mode-tabs', role: 'tablist', 'aria-label': '分镜写法', title: '只换分镜的写法；生成目标、素材等其他几块两种写法共用' },
      h('button', { id: 'modeStructured', class: 'mini-b', role: 'tab', onclick: () => switchMode('分镜') }, '分镜模式'),
      h('button', { id: 'modeFree', class: 'mini-b', role: 'tab', onclick: () => switchMode('自由') }, '自由模式')),
    h('button', { id: 'importStructured', class: 'mini-b', 'data-ins': '', title: '把分镜模式里各镜的文字接到自由稿后面', onclick: () => { const ta = $('#freeText'); typeInto(ta, ta.value.length, ta.value.length, (ta.value ? '\n\n' : '') + PromptDraft.shotText(collect())); } }, '带入分镜文字'));
}
function renderFree() {
  const wr = writer('free', 12, window.FreeDraft && FreeDraft.is() ? FreeDraft.HINT : MODE === '台词' ? '一句一行写台词：01 谁（怎么说）：{原话}；要的运镜、动作写在那一句下面「画面：……」。\n\n节奏、轴线里的〔〕填好，点上面「交给 AI 写完」：你写的不动，AI 写生成目标、素材这些。' : isPe() ? '在这里自由写这一条的戏：谁做什么、说什么，先后照剧本来，一大段也行。\n\n写好点上面「交给 AI 写完」：AI 拆成一镜一镜，生成目标、素材这些一起写好。' : '在这里自由写分镜……\n\n可以写一整段，也可以自己分行、分镜。\n素材、基础设定等统一使用上方的设置。', FREE);
  $('.wr-ta', wr).id = 'freeText';
  $('.wr-ta', wr).setAttribute('aria-label', '自由提示词');
  $('#shot-editor').replaceChildren(Zone.bar() || '', WHOLE ? h('div', { class: 'whole-note' }, '这份稿是整页写的老格式，认不出分区：这里照原样整页改，存的时候一字不添。') : '', h('div', { class: 'free-section' },
    wr, h('div', { class: 'free-footer' }, (MODE === '台词' ? '台词写法 · ' + taiciKind() : '分镜正文') + ' · 输入 @ 引用素材', h('span', { id: 'freeCount' }, FREE.length + ' 字'))));
  if (window.FreeDraft && FreeDraft.is()) FreeDraft.dress();   // 写初步剧本：稿纸上加打气的话、人物小牌子、字数（公用/写稿自由稿.js，11-26）
  grow($('#freeText'));
  LASTF = $('#freeText'); LAST = null;
}
function renderShotEditor() {
  renderMode();
  $('#sheet').classList.toggle('whole', MODE === '自由' && WHOLE);   // 整页老稿：共用的几区不摆（公用/写稿分区.css）
  if (freeLike()) renderFree();
  else {
    $('#shot-editor').replaceChildren(Zone.bar() || '', h('div', { class: 'pshots' }, DOC.shots.length ? DOC.shots.flatMap((s, i) => [shotEl(s), i < DOC.shots.length - 1 ? h('button', { class: 'mini-b insert-shot', onclick: () => insertShot(i + 1) }, '＋ 在这里插入一镜') : null]) : h('p', { class: 'empty-shots' }, '还没有镜头，从空白开始写。')), h('button', { class: 'add-shot', onclick: () => addShot() }, '＋ 添加空白镜头'));
    $$('.wr-ta', $('#shot-editor')).forEach(grow); updateShotControls();
  }
  paintOutline();
}
let switchingMode = false;
async function switchMode(mode) {
  if (!READY || switchingMode || mode === MODE) return;
  if (MODE === '台词') return toast('台词写法不换成分镜、自由模式：要换就新写一条');
  if (WHOLE && mode === '分镜') return toast('这份稿是整页写的老格式，认不出分区：只能照原样整页改');
  const look = !!(window.Filmed && Filmed.on());   // 出过片锁着（公用/写稿出过片.js）：只换着看，不存、不记恢复草稿（11-28 他说「应该可以切，至少不能改而已」）
  switchingMode = true;
  try {
    if (!look && !await save()) return;
    DOC = collect(); if (MODE === '自由') FREE = freeText();
    MODE = mode; LASTF = null; LAST = null;
    closeAt(); renderShotEditor(); setAsk(); paintMarks(); renderNotes();
    if (!look) { touch(); await save(); }
  } finally { switchingMode = false; }
}
function selectShot(id) {
  SELECTED_ID = id;
  $$('.p-shot').forEach(el => el.classList.toggle('selected', el.dataset.id === id));
  setAsk(); paintOutline();
}
function updateShotControls() {
  const list = $$('.p-shot');
  list.forEach((el, i) => {
    $('[data-move="-1"]', el).disabled = i === 0;
    $('[data-move="1"]', el).disabled = i === list.length - 1;
  });
  if (!list.some(el => el.dataset.id === SELECTED_ID)) SELECTED_ID = list[0]?.dataset.id || '';
  selectShot(SELECTED_ID);
}
function refreshShotList(focusId) {
  DOC.shots.forEach((s, i) => { s.no = DOC.fmt === 'pe' ? String(i + 1) : two(i + 1); });   // PE 稿写「镜头1：」，旧稿写「镜头 01｜」
  const list = $('.pshots');
  list.replaceChildren(...(DOC.shots.length ? DOC.shots.flatMap((s, i) => [shotEl(s), i < DOC.shots.length - 1 ? h('button', { class: 'mini-b insert-shot', onclick: () => insertShot(i + 1) }, '＋ 在这里插入一镜') : null]).filter(Boolean) : [h('p', { class: 'empty-shots' }, '还没有镜头，从空白开始写。')]));
  if (focusId) SELECTED_ID = focusId;
  $$('.wr-ta', list).forEach(grow); updateShotControls(); touch(); paintMarks(); renderNotes();
  if (focusId) {
    const el = list.querySelector('[data-id="' + CSS.escape(focusId) + '"]');
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (el) $('.shot-title', el).focus();
  }
}
function insertShot(index, content = {}) {
  if (MODE !== '分镜') return;
  DOC = collect();
  const s = { no: '', title: '', lines: [], purpose: '', keywords: {}, sourceNo: '', ...content, id: newShotId() };
  DOC.shots.splice(index === undefined ? DOC.shots.length : index, 0, s);
  refreshShotList(s.id);
}
function moveShot(el, step) {
  DOC = collect();
  const from = DOC.shots.findIndex(s => s.id === el.dataset.id), to = from + step;
  if (from < 0 || to < 0 || to >= DOC.shots.length) return;
  DOC.shots.splice(to, 0, DOC.shots.splice(from, 1)[0]);
  refreshShotList(el.dataset.id);
}
function copyShot(el) {
  DOC = collect();
  const index = DOC.shots.findIndex(s => s.id === el.dataset.id), src = DOC.shots[index];
  if (!src) return;
  insertShot(index + 1, { title: src.title, lines: [...src.lines], purpose: src.purpose, keywords: structuredClone(src.keywords || {}), ...(src.alt ? { alt: [...src.alt], altKey: src.altKey } : {}) });   // 另一种写法跟着复制（公用/写稿分区.js）
}
function previewDraft() {
  showEditorDialog('当前草稿预览', activeText());
}
function showEditorDialog(title, text) {
  const dialog = h('dialog', { class: 'editor-dialog' }, h('b', null, title), h('pre', null, text));
  dialog.append(h('footer', null, btn('关闭', () => dialog.close())));
  dialog.addEventListener('close', () => dialog.remove()); document.body.append(dialog); dialog.showModal();
}
function reportConflict(message) {
  CONFLICT = true; rememberDraft(); setStatus(message || '检测到其他修改，当前草稿已保留', true);
  if ($('#saveConflict')) return;
  const box = h('div', { id: 'saveConflict', class: 'save-conflict' },
    h('b', null, '这份稿在别处也改过。'), h('div', null, '当前输入保留在本页和浏览器恢复草稿中。先查看两份内容，再决定如何处理。'),
    btn('查看我的草稿', previewDraft),
    btn('查看文件内容', async () => { try { showEditorDialog('文件里的最新内容', (await FS.text(PROMPT)).text); } catch (e) { toast(e.message); } }),
    btn('以我的草稿保存', async () => {
      if (!confirm('先将文件里的最新版本归入历史记录，再保存当前页面草稿？')) return;
      try {
        const [r, state] = await Promise.all([FS.text(PROMPT), readSideState()]);
        const binding = editorSnapshot().挂图;
        LASTTEXT = r.text; MTIME = r.mtime; BASE_EDITOR = structuredClone(editorPart(state.side));
        SIDE = { ...state.side, 挂图: { ...state.side.挂图, ...binding } }; SIDE_MT = state.mtime;
        CONFLICT = false; ARCHIVED = false; box.remove(); touch(); await save();
      } catch (e) { toast(e.message); }
    }));
  $('#canvas').prepend(box);
}
async function saveEditor() {
  if (window.Filmed && Filmed.on()) return true;   // 出过片的锁着（公用/写稿出过片.js）：不存，也不挡着离开
  if (GONE) return goneSave();   // 这一条不在原处了：不再存
  if (!READY || CONFLICT || RECOVERY_PENDING) return false;
  if (PULLING) { clearTimeout(ST); ST = setTimeout(save, 300); return false; }
  if (SAVE_PROMISE) { AGAIN = true; return SAVE_PROMISE; }
  SAVE_PROMISE = (async () => {
    SAVING = true;
    SAVE_RETRY = false;
    let ok = true;
    do {
      AGAIN = false;
      const version = VER, snapshot = editorSnapshot(), text = activeText();
      const fork = !!(window.Filmed && Filmed.pending());   // 出过片的另存还没存成：这一回存就另存成下一版（公用/写稿出过片.js）；没改过的不存
      if (!dirty() && JSON.stringify(snapshot) === (fork ? Filmed.base() : JSON.stringify(BASE_EDITOR))) break;   // 另存的：和点另存那一刻比（页面读进来时补的几样不算改过）
      try {
        const r = fork ? await Filmed.post(text, snapshot) : await fetch(api(PROMPT, '?draft'), { method: 'POST', headers: { ...HDR, 'Content-Type': 'application/json' }, body: JSON.stringify({ text, baseText: LASTTEXT, sidePatch: snapshot, baseEditor: BASE_EDITOR, archive: !ARCHIVED, archiveOnlyChanged: true }) });
        if (r.status === 422) {   // 提示词、素材都和出过片的那一版一样（11-23 晚他定）：不存，也不挡着离开；页面上的字都在出过片的那一版里
          SAVEDVER = version;
          try { localStorage.removeItem(draftKey()); } catch (e) { /* 下次打开会比较内容 */ }
          setStatus((await r.text()) || '提示词和素材都没变：没存', true);
          break;
        }
        if (r.status === 409 && fork) { rememberDraft(); await Filmed.miss(await r.text()); ok = false; break; }   // 下一版的名字刚被占了……：照新排的名字接着另存
        if (r.status === 409) { reportConflict('检测到其他修改，当前草稿已保留'); ok = false; break; }
        if (r.status === 423 && window.Filmed) { rememberDraft(); await Filmed.hit(await r.text()); ok = false; break; }   // 这一版刚出了片：锁上，字留在恢复草稿里
        if (!r.ok) throw new Error((await r.text()) || String(r.status));
        const result = await r.json();
        if (!result.side || typeof result.mtime !== 'number') throw new Error('服务尚未支持新的保存方式，请更新本机服务');
        if (fork) Filmed.made(result);   // 另存成了：这一页换成新的一版，下面照常记下存好的
        LASTTEXT = text; MTIME = result.mtime; SIDE_MT = result.sideMtime; BASE_EDITOR = structuredClone(editorPart(result.side));
        const pendingBindings = SIDE.挂图; SIDE = result.side;
        if (VER !== version) SIDE.挂图 = { ...SIDE.挂图, ...pendingBindings };
        if (result.archived !== false) ARCHIVED = true;   // 服务说这回没留底（字、挂图都没变）：等真改了再留；老服务不回这一项，照旧算留过了
        SAVEDVER = version; SAVED_AT = new Date();
        if (!dirty()) { try { localStorage.removeItem(draftKey()); } catch (e) { /* 下次打开会比较内容 */ } }
        setStatus(dirty() ? '正在保存…' : savedText());
        AGAIN = AGAIN || VER !== version;
      } catch (e) {
        if (await goneCheck()) { ok = goneSave(); break; }   // 存不上是因为这一条不在原处了：不再试
        SAVE_RETRY = true;
        rememberDraft();
        const message = e.message === 'Failed to fetch' ? '暂时连不上本机保存服务，恢复后会自动重试' : e.message;
        setStatus('没存上：' + message + '；输入已保留', true);
        ok = false; break;
      }
    } while (AGAIN && !CONFLICT);
    SAVING = false; return ok;
  })();
  try { return await SAVE_PROMISE; } finally { SAVE_PROMISE = null; }
}
/* 这一条不在原处了（别处把它挪进了历史记录、合并进了别的稿、改了名），这一页存不回去了。
   11-28：6.txt 合并进 6-8.txt、挪进了历史记录，开着的写稿页一存就报「找不到文件」，「回到流水线」也一直拦着回不去。
   存不上时问一回服务：文件夹里真没有它了才算，服务问不到的当是断了一下。不在了：顶上说清挪去了哪，不再存、不再试 */
let GONE = '', DRAFT_AT = '';   // DRAFT_AT：恢复草稿记在哪一条名下（写稿页的 draftKey），空的就是打开的这一条
async function goneCheck() {
  let names = [];
  try { names = (await window.Base.FS.list(DIR)).map(x => x.name); }
  catch (e) { if (e.message !== '没有这个文件') return false; }   // 整段的文件夹都不在了也算
  if (names.includes(PROMPT[PROMPT.length - 1])) return false;
  const to = (await FS.list(HIST)).map(x => x.name).filter(n => n.startsWith(STEM + '__') && /\.txt$/i.test(n)).sort().pop();
  GONE = '这一条已经不在了：' + (to ? '挪进了历史记录（' + to + '）' : '挪走了，或者改了名') + '，这里改的存不回去';
  followDraft(to ? [...HIST.slice(1), to].join('/') : OPENPATH + '__不在了' + Date.now());
  SAVE_RETRY = false;
  return true;
}
/* 恢复草稿跟着稿子走：挪进历史记录的，记到历史记录那一份名下；不知道挪去哪的，另起一个名。
   原处以后再有同名的新稿，不把这一份当成新稿没存上的字（11-28 晚：旧 6.txt 挪走后留的草稿，同名的新 6.txt 一打开就问要不要恢复） */
function followDraft(at) {
  const from = draftKey();
  DRAFT_AT = at;
  try {
    const v = localStorage.getItem(from);
    if (v != null && draftKey() !== from) { localStorage.setItem(draftKey(), v); localStorage.removeItem(from); }
  } catch (e) { /* 浏览器存不了：留在原处 */ }
}
/* 写稿资料那几样（EDITOR_KEYS）两份一样不一样。挂图空的和没写算一样：老的写稿资料没这一项，页面一读就补上空的 */
const sameEditor = (a, b) => EDITOR_KEYS.every(k => { const none = k === '挂图' ? {} : null; return JSON.stringify(a[k] ?? none) === JSON.stringify(b[k] ?? none); });
/* 不在原处了：不存。页面上的和读进来时一样（没改什么）算存好了、不挡着离开，恢复草稿也清掉；改了的回 false，流水线问一句 */
function goneSave() {
  setStatus(GONE, true);
  if (activeText() !== LASTTEXT || !sameEditor(editorSnapshot(), BASE_EDITOR)) return false;
  SAVEDVER = VER;
  try { localStorage.removeItem(draftKey()); } catch (e) { /* 不要紧 */ }
  return true;
}
/* 流水线要走开（回到流水线、点页头去别处，流水线.js 的 openWrite）：先存。存好了、没有要存的回 ''；
   存不上回一句话（为什么、回去会怎样），流水线照它问一句「回去还是留下」（11-28：原来存不上就一直拦着） */
async function leaveCheck() {
  if (!READY || await save()) return '';   // 没打开好（稿子读不出来）：没有要存的
  return GONE ? GONE + '。现在回去，改的就不要了。' : '这页上还有没存上的字。现在回去，它们留在这台电脑的浏览器里，下回打开这一条会问你要不要恢复。';
}
/* 恢复草稿里的正文：照它记的写法拼出来（看草稿、恢复到页面、比它照的那一版都用这一套） */
const draftText = s => s.写法 === '自由' ? s.写法范围 === '分镜' ? PromptDraft.withShotText(parsePrompt(s.分镜稿 || ''), s.自由稿 || '') : s.自由稿 || '' : s.分镜稿 || '';
async function offerRecovery() {
  let recovery;
  try { recovery = JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch (e) { return; }
  if (!recovery?.editor) return;
  const same = JSON.stringify(recovery.editor) === JSON.stringify(editorSnapshot());
  const untouched = !!recovery.baseEditor && draftText(recovery.editor) === recovery.baseText && sameEditor(recovery.editor, recovery.baseEditor);   // 和它照的那一版一模一样：一个字没改，不算没存上的字（11-28 晚：这样一份被同名的新 6.txt 拿出来问）；老草稿没记 baseEditor 的照旧问
  if (same || untouched) { localStorage.removeItem(draftKey()); return; }
  RECOVERY_PENDING = true; $('#sheet').inert = true;
  const unlock = () => { RECOVERY_PENDING = false; $('#sheet').inert = false; };
  const bar = h('div', { class: 'save-conflict' }, '发现此前未保存的浏览器草稿。',
    btn('查看恢复草稿', () => showEditorDialog('浏览器里的恢复草稿', draftText(recovery.editor))),
    btn('恢复到页面', () => {
      unlock();
      const s = recovery.editor;
      const draft = readEditorDraft(draftText(s), s);
      MODE = draft.mode; FREE = draft.free; WHOLE = !!draft.whole;
      DOC = hydrateShots(draft.doc, s.镜头信息, false); SIDE.挂图 = { ...SIDE.挂图, ...s.挂图 };
      render(); touch(); bar.remove();
      if (recovery.baseText !== LASTTEXT) reportConflict('恢复草稿和文件内容有差异，请核对后保存');
    }),
    btn('继续使用文件内容', () => { if (confirm('清除此浏览器恢复草稿，并继续使用文件里的内容？')) { localStorage.removeItem(draftKey()); unlock(); bar.remove(); } }));
  $('#canvas').prepend(bar);
}

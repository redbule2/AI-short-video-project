'use strict';
/* ============================================================
   AI 任务：页面上点一下（按批注改、提炼、出图、批注提示词……），这里开一个任务，
   去调本机的 AI，做完按固定格式落盘。页面隔两秒来问一次进度，所以能显示「在做什么、做了多久」。

   三条通道，都只让 AI 回文字，落盘由这里做（剧本、镜头表走 通用工具/剧本读写.js，旧版自动进历史记录）：
     claude    本机的 Claude Code 命令行：claude -p --tools ""（不给它任何工具，只写字）
     codex     本机的 Codex 桌面版：经 codex-chat 开一个看得见的对话，读任务书、回复
     deepseek  DeepSeek 接口：经 deepseek.py
   每个任务在项目的 历史记录/AI任务/<时间>_<事>/ 里留一份 任务书.md 和 答卷.md，出了问题好查。

   接口（都要带 X-Antou 头，server.js 里已经查过）：
     POST /api/job            {事, 渠道, 项目, 段?, …}  → 开一个任务
     GET  /api/job?p=项目      这个项目最近的任务
     GET  /api/job?channels   哪几条通道能用
     GET  /api/job/<id>       一个任务现在什么样
     POST /api/job/<id>?cancel 停掉
     交给 AI 等回复的（给我提示词、Claude 桌面版、DeepSeek 窗口，下面「交给 AI」那一节）：
     GET  /api/job/<id>?msg    要交代的话；POST ?reply 回复到了（带回复＝页面贴回来的）；POST ?reopen Claude 再开一次
   ============================================================ */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

module.exports = function makeJobs({ ROOT, TOOLS, log, withFileLocks = async (paths, fn) => fn(), filmed = null, recycle = null }) {   // filmed：出过片的提示词（11-22，filmed.js）；recycle：送回收站（12-08，recycle.js 的 send）
  const SKILLS = path.resolve(__dirname, '..');   // .agents/skills
  const HOME = path.join(ROOT, '项目');
  const RW = path.join(TOOLS, '剧本读写.js');
  /* 白模＋关键帧的写法（2026-11-14 他定：和普通写法分开，照官方指南）。2026-11-15 他定不再用：白模只当普通素材，可以只管其中几秒；
     这里只剩认老稿：已经一镜一镜写参考哪张的（「@图片…是各镜头的关键帧」），关键帧照这个写法留着、去掉关键帧时照它重排 */
  const BmKey = (() => { try { return require(path.join(TOOLS, '公用', '白模关键帧写法.js')); } catch (e) { log('读不了 公用/白模关键帧写法.js：' + e.message); return null; } })();
  /* 拍摄风格（2026-11-14 他定：剧本定稿以后照剧本挑，记在流水线.json 的「风格」）：风格库怎么读、交给 AI 时写哪几行，和页面同一套 */
  const Style = (() => { try { return require(path.join(TOOLS, '公用', '风格库.js')); } catch (e) { log('读不了 公用/风格库.js：' + e.message); return null; } })();
  /* 提示词的无损读写（和写稿页同一套） */
  const PromptDraft = (() => { try { return require(path.join(TOOLS, '公用', '写稿状态.js')); } catch (e) { log('读不了 公用/写稿状态.js：' + e.message); return null; } })();
  const Core = (() => { try { return require(path.join(TOOLS, '公用', '核心.js')); } catch (e) { log('读不了 公用/核心.js：' + e.message); return null; } })();
  /* 镜头表的固定号、关键帧绑在哪一镜哪一刻（2026-11-16 他定：号不挪，中间加的是 3b）：和流水线各页同一套 */
  const SB = (() => { try { return require(path.join(TOOLS, '公用', '关键帧绑定.js')); } catch (e) { log('读不了 公用/关键帧绑定.js：' + e.message); return null; } })();
  /* 每镜几秒（11-15 他定：AI 写稿、照批注改稿时顺手估，出片弹窗照它填时长）：和提示词那一步同一套 */
  const Secs = (() => { try { return require(path.join(TOOLS, '公用', '秒数.js')); } catch (e) { log('读不了 公用/秒数.js：' + e.message); return null; } })();
  const JmModels = (() => { try { return require(path.join(TOOLS, '公用', '即梦模型.js')); } catch (e) { log('读不了 公用/即梦模型.js：' + e.message); return null; } })();   // 即梦视频模型清单怎么读（12-11 他要出片弹窗的模型下拉列全、能自己更新）：叫法、能怎么出、收不收
  const Taici = (() => { try { return require(path.join(TOOLS, '公用', '台词写法.js')); } catch (e) { log('读不了 公用/台词写法.js：' + e.message); return null; } })();   // 台词写法（11-30）：唱歌、对话专用，事件脚本里写节奏、镜头原则、台词
  /* 镜头表每一镜的作用（「标签｜目的，关系」）和预估秒数（11-16 他定）：和提炼页、写提示词勾镜头同一套 */
  const Why = (() => { try { return require(path.join(TOOLS, '公用', '镜头作用.js')); } catch (e) { log('读不了 公用/镜头作用.js：' + e.message); return null; } })();
  const secOf = x => Why ? Why.secOf(x) : 0;
  const Voice = (() => { try { return require(path.join(TOOLS, '公用', '音色.js')); } catch (e) { log('读不了 公用/音色.js：' + e.message); return null; } })();
  const isNarr = n => !!Voice && n === Voice.NARRATOR;   // 旁白是画外音（11-17）：不写字、不出图，只挂音色
  const TxtWord = (() => { try { return require(path.join(TOOLS, '公用', '文字描写.js')); } catch (e) { log('读不了 公用/文字描写.js：' + e.message); return null; } })();   // 只用文字写的资产的文字描写（11-17）
  const FaceCard = (() => { try { return require(path.join(TOOLS, '公用', '人物卡.js')); } catch (e) { log('读不了 公用/人物卡.js：' + e.message); return null; } })();   // 人物卡（11-26）：人物图左边脸部特写、右边全身；成群的只要全身
  const AssetEdit = (() => { try { return require(path.join(TOOLS, '公用', '资产改过.js')); } catch (e) { log('读不了 公用/资产改过.js：' + e.message); return null; } })();   // 资产改了，照新资产改提示词（11-17）
  const HardMark = (() => { try { return require(path.join(TOOLS, '公用', '难点标红.js')); } catch (e) { log('读不了 公用/难点标红.js：' + e.message); return null; } })();   // 难点标红（11-29）：〖〗写稿页画红，出片去掉括号
  const RefDuty = (() => { try { return require(path.join(TOOLS, '公用', '素材职责.js')); } catch (e) { log('读不了 公用/素材职责.js：' + e.message); return null; } })();   // 检查人物句和素材分工：AI 交稿时查，不合格打回去重写
  const AP = require(path.join(TOOLS, '公用', '资产路径.js'));   // 资产放哪（2026-11-20：人物和道具、场景、关键帧/第N段）；老路径换新的、画布节点名也照它
  const Scope = (() => { try { return require(path.join(TOOLS, '公用', '资产归类.js')); } catch (e) { log('读不了 公用/资产归类.js：' + e.message); return null; } })();   // 出场的分全局、用在哪几镜，删掉的（11-17）
  const Src = (() => { try { return require(path.join(TOOLS, '公用', '资产照的.js')); } catch (e) { log('读不了 公用/资产照的.js：' + e.message); return null; } })();   // 每张图、每份字照的哪一句描写（11-23）
  const Match = (() => { try { return require(path.join(TOOLS, '公用', '资产认图.js')); } catch (e) { log('读不了 公用/资产认图.js：' + e.message); return null; } })();   // 项目里本来就有的图：提炼时把名字告诉 AI，好和图对上（11-25）
  const two = n => String(n).padStart(2, '0');
  const stampOf = (d = new Date()) => d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds());
  const nowText = (d = new Date()) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
  const today = () => nowText().slice(0, 10);
  const mmdd = () => nowText().slice(5, 10);
  const timeOf = t => { const n = Date.parse(String(t || '').trim().replace(' ', 'T')); return isNaN(n) ? 0 : n; };
  const unbom = s => s.replace(/^\uFEFF/, '');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const segOk = s => /^[0-9]+(-[0-9]+)*$/.test(s);
  /* 文件名能不能用、场景文字起名、视频提示词第几条改几：和流水线各页、审片台同一份（公用/核心.js）；读不了它就报错，服务照开 */
  const core = k => Core ? Core[k] : () => { throw fail('读不了 公用/核心.js'); };
  const nameOk = core('nameOk'), sceneStem = core('sceneStem');
  const exists = p => fsp.stat(p).then(() => true, () => false);
  const str = v => typeof v === 'string' ? v : '';
  const fail = msg => Object.assign(new Error(msg), { plain: true });
  const retry = msg => Object.assign(new Error(msg), { plain: true, retry: true });   // 交给 AI 等回复的：还差一点（图还没存好），接着等，不算没成
  const pj = (name, ...parts) => path.join(HOME, name, ...parts);
  const segDir = seg => '第' + seg + '段';
  const stemOf = f => path.basename(String(f)).replace(/\.[^.]+$/, '');   // 文件名去掉后缀
  const IMG_RE = /\.(png|jpe?g|webp)$/i;   // 认的图
  async function writeFile(p, text) {
    await fsp.mkdir(path.dirname(p), { recursive: true });
    const tmp = p + '.antou-tmp';
    await fsp.writeFile(tmp, text);
    await fsp.rename(tmp, p);
  }
  /* 改版前的那一份挪进历史记录：项目/历史记录/同样的路径/原名__时间.后缀 */
  async function archive(name, relParts, stamp) {   // stamp：几样一起收（图和它的批注）时用同一个时间，放回来时才对得上
    const src = pj(name, ...relParts);
    if (!(await exists(src))) return '';
    const base = relParts[relParts.length - 1], dot = base.lastIndexOf('.');
    const dst = pj(name, '历史记录', ...relParts.slice(0, -1), (dot > 0 ? base.slice(0, dot) : base) + '__' + (stamp || stampOf()) + (dot > 0 ? base.slice(dot) : ''));
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    await fsp.rename(src, dst);
    return dst;
  }

  /* ---------- 起一个子进程，等它做完 ---------- */
  function kill(child) {
    if (!child || child.exitCode !== null) return;
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else child.kill('SIGKILL');
  }
  function run(cmd, args, { cwd, input, env, timeout = 25 * 60e3, job } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try { child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true }); }
      catch (e) { reject(e); return; }
      if (job) job.child = child;
      const out = [], err = [];
      child.stdout.on('data', c => out.push(c));
      child.stderr.on('data', c => err.push(c));
      const timer = setTimeout(() => { kill(child); reject(fail('等了 ' + Math.round(timeout / 60e3) + ' 分钟还没好，停掉了')); }, timeout);
      child.on('error', e => { clearTimeout(timer); reject(e); });
      child.on('close', code => {
        clearTimeout(timer);
        if (job && job.child === child) job.child = null;
        resolve({ code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8') });
      });
      child.stdin.on('error', () => { /* 对方先关了 */ });
      child.stdin.end(input == null ? '' : input);
    });
  }
  const node = (args, opt) => run(process.execPath, args, opt);

  /* ---------- 三条通道：给一份任务书，拿回一段文字 ---------- */
  const CLAUDE = process.env.ANTOU_CLAUDE || [path.join(os.homedir(), '.local', 'bin', 'claude.exe')].find(p => fs.existsSync(p)) || 'claude';
  const PY = [process.env.BRIDGE_PY, 'D:/Apps/Blender/blender-5.2.3-windows-x64/5.2/python/bin/python.exe'].find(p => p && fs.existsSync(p)) || '';
  const DS = path.join(SKILLS, 'deepseek', 'deepseek.py');
  const CX = process.env.ANTOU_CODEX_CHAT || path.join(SKILLS, 'codex-chat', 'codex-chat.ps1');   // ANTOU_CODEX_CHAT：试验服务上换成假的，免得试页面时真去出片
  /* 2026-11-14 他定：用 AI 的地方都有两种——「给我提示词」（人贴进自己开的对话）、项目直接调；直接调一律看得见：
     Claude 在 Claude 桌面版开新对话（人按发送），DeepSeek 在 DeepSeek Harness 的窗口里做，Codex 本来就是看得见的对话。
     桌面版、Harness 没装的，照旧后台调（他说没装就不要求看得见）。装没装、怎么开在 handoff.js；等回复和「给我提示词」是同一套（下面「交给 AI」那一节） */
  const HAND = require('./handoff.js')({ log });
  const SELF = '自己交给 AI';   // 「给我提示词」的渠道号（11-14 头一版叫「自己交给 AI」，页面、记录里都认这个号，名字改了号不改）
  const resultJson =out => { const m = /RESULT_JSON (\{.*\})\s*$/m.exec(out); try { return m ? JSON.parse(m[1]) : null; } catch (e) { return null; } };
  const SEE = imgs => '先用 Read 工具把下面 ' + imgs.length + ' 张图各看一遍（只读，不要动任何文件，不要用别的工具）：\n' + imgs.join('\n') + '\n\n看完再照下面的任务书做，回复里只要任务书要的内容。\n\n';
  /* 推理深度（2026-11-14 加，页面顶栏「推理」选，跟着「AI 用」选的那个 AI 走）：Claude、DeepSeek 每个任务能定。
     Codex 定不了：深链接没有这一项；临时改 项目\.codex\config.toml 试过，输入框会记住改过的那一档、下一个对话也跟着错。
     Codex 照它自己的设置，做完从会话记录读出这一回实际用的档（codex-chat 回的 effort）
     模型（11-14 同一天加，顶栏「模型」选）：Claude 传 --model，DeepSeek 传 deepseek.py 的 --model；Codex 跟上面一样定不了，做完读实际用的（model_id）。
     Claude 改成回 JSON，从 modelUsage 读出这一回实际是哪个模型答的 */
  const DEPTH_NAME = { none: '不推理', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: 'Ultra' };
  const depthName = d => DEPTH_NAME[d] || d;
  const MODEL_NAME = { 'deepseek-flash': 'Flash', 'deepseek-v4-pro': 'V4 Pro' };
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const modelName = m => {   // claude-opus-5-5 → Opus 5.5；gpt-6.1-terra → Terra
    if (!m) return '';
    if (MODEL_NAME[m]) return MODEL_NAME[m];
    let x = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(m);
    if (x) return cap(x[1]) + ' ' + x[2] + '.' + x[3];
    x = /^gpt-[\d.]+-([a-z]+)$/.exec(m);
    return x ? cap(x[1]) : m;
  };
  const cxConf = k => { try { return (new RegExp('^[ \\t]*' + k + '[ \\t]*=[ \\t]*"([^"]+)"', 'm').exec(fs.readFileSync(path.join(HOME, '.codex', 'config.toml'), 'utf8')) || [])[1] || ''; } catch (e) { return ''; } };
  const seen = { codex: {}, claude: {} };   // 开服务以来最近一回实际用的：Codex 的模型和档；Claude 不指定模型时是哪个
  const cxNow = k => seen.codex[k] || cxConf(k === 'model' ? 'model' : 'model_reasoning_effort');   // Codex 输入框里换过，做完一回就跟上
  const cxSeen = (j, res) => {   // Codex 做完：记下这一回实际用的模型和档；选的是 Codex 时才记到任务上（选别的 AI 时，模型、推理说的是那个 AI）
    if (!res) return;
    if (res.effort) seen.codex.effort = String(res.effort);
    if (res.model_id) seen.codex.model = String(res.model_id);
    if (j.渠道 !== 'codex') return;
    if (res.effort) j.实际深度 = String(res.effort);
    if (res.model_id) j.实际模型 = String(res.model_id);
  };
  /* 跑一回 codex-chat：话在 file 里；secs 是它自己最多等几秒，ms 是这边最多等多久。顺手记下这一回实际用的模型和档 */
  async function cxRun(job, file, secs, ms) {
    const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CX, '-PromptFile', file, '-Path', HOME, '-Timeout', String(secs)], { job, timeout: ms });
    const res = resultJson(r.out);
    cxSeen(job, res);
    return { ...r, res };
  }
  const CX_HEAD = '=== Codex 回复 ===';
  const cxReply = out => { const a = out.indexOf(CX_HEAD), z = out.lastIndexOf('RESULT_JSON '); return a >= 0 && z > a ? out.slice(a + CX_HEAD.length, z) : ''; };   // Codex 回的那一段
  const depthOf = j => j.深度 || j.实际深度 || '';   // 这个任务用的推理深度：选了的，或者做完读出来的
  const modelOf = j => j.模型 || j.实际模型 || '';   // 这个任务用的模型：选了的，或者做完读出来的
  const chLabel = j => { if (KINDS[j.事] && KINDS[j.事].local) return '流水线'; if (j.渠道 === SELF) return '你自己交的 AI'; const t = [modelName(modelOf(j)), depthName(depthOf(j))].filter(Boolean).join(' · '); return ((CHANNELS[j.渠道] || {}).名 || j.渠道) + (t ? '（' + t + '）' : ''); };   // 本机的活（排任务书、出片）不经 AI，叫「流水线」
  /* DeepSeek 接口（deepseek.py）：没装 DeepSeek Harness 时的 DeepSeek 通道，和资产改了自动核对（后台静默，12-02）共用 */
  async function askDeepSeekPy(job, book, files, images) {
    const fwd = p => p.replace(/\\/g, '/');
    const mine = job.渠道 === 'deepseek', m = (mine && job.模型) || 'deepseek-flash';
    if (m === 'deepseek-v4-pro' && (images || []).length) throw fail('DeepSeek V4 Pro 看不了图，这件事要看图：模型换成 Flash 再点一次');
    const r = await run(PY, ['-I', DS, '--model', m, '--effort', (mine && job.深度) || 'high', '-f', fwd(files.book), '--out', fwd(files.raw), ...(images || []).flatMap(p => ['--image', fwd(p)])], { env: { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', MSYS_NO_PATHCONV: '1' }, job });
    const j = resultJson(r.out);
    if (j && mine) { if (j.model) job.实际模型 = String(j.model); if (j.effort) job.实际深度 = String(j.effort); }
    if (!j || !j.ok) throw fail('DeepSeek 没答上来：' + ((j && j.error) || r.err.trim() || '没有结果').slice(0, 300));
    if (j.truncated) throw fail('DeepSeek 的回答太长，被截断了。换 Claude 或 Codex 试试');
    const text = await fsp.readFile(j.out || files.raw, 'utf8');
    await fsp.unlink(j.out || files.raw).catch(() => {});
    return text;
  }
  const CHANNELS = {
    claude: HAND.claudeDesktop ? {
      名: 'Claude', 说明: '在 Claude 桌面版新开一个对话，任务填好，你按一下发送；看得见、能插话，做完它告诉项目', hand: 'claude',
      模型: [], 默认模型: () => '', 模型说明: '在 Claude 新开的那个对话里，按发送前用输入框下面的按钮换',
      深度: [], 默认深度: () => '', 深度说明: '在 Claude 新开的那个对话里，按发送前用输入框下面的按钮换',
      ok: () => true,
      ask: (job, book, files, images) => handoff(job, files, 'claude', images, files.check),
    } : {
      名: 'Claude', 说明: '本机的 Claude Code，只让它写字（没装 Claude 桌面版，在后台写）',
      模型: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],   // 11-14 四个都实测能用
      默认模型: () => seen.claude.model || 'claude-opus-5-5', 模型说明: '默认＝不指定，照 Claude Code 自己的默认（11-14 实测是 Opus 5.5）。Fable 最强，也最费额度',
      深度: ['low', 'medium', 'high', 'xhigh', 'max'], 默认深度: () => '', 深度说明: '默认＝不指定，照 Claude Code 自己的默认档',
      ok: () => CLAUDE === 'claude' || fs.existsSync(CLAUDE),
      async ask(job, book, files, images) {
        const imgs = images || [];   // 要它看的图：只给它开「读文件」这一样工具，别的都不给
        const args = imgs.length ? ['-p', '--tools', 'Read', '--allowedTools', 'Read', '--add-dir', pj(job.项目), '--no-session-persistence', '--output-format', 'json'] : ['-p', '--tools', '', '--no-session-persistence', '--output-format', 'json'];
        const mine = job.渠道 === 'claude';   // 选的是 Claude 时才用页面上选的模型和档（选别的 AI 时，那两样说的是那个 AI）
        if (mine && job.模型) args.push('--model', job.模型);
        if (mine && job.深度) args.push('--effort', job.深度);
        const r = await run(CLAUDE, args, { cwd: os.tmpdir(), input: imgs.length ? SEE(imgs) + book : book, job });
        const s = r.out.trim();
        let o = null;
        try { o = JSON.parse(s); } catch (e) { try { o = JSON.parse(s.slice(s.lastIndexOf('\n{') + 1)); } catch (e2) {} }
        if (!o) throw fail('Claude 没答上来：' + (r.err.trim() || s || '退出码 ' + r.code).slice(0, 300));
        const used = Object.entries(o.modelUsage || {}).sort((a, b) => ((b[1] || {}).outputTokens || 0) - ((a[1] || {}).outputTokens || 0))[0];
        if (used && mine) { job.实际模型 = used[0]; if (!job.模型) seen.claude.model = used[0]; }
        const text = typeof o.result === 'string' ? o.result : '';
        if (o.is_error || r.code !== 0 || !text.trim()) throw fail('Claude 没答上来：' + (text.trim() || r.err.trim() || '退出码 ' + r.code).slice(0, 300));
        return text;
      },
    },
    codex: {
      名: 'Codex', 说明: '本机的 Codex 桌面版，会开一个看得见的对话',
      模型: [], 默认模型: () => cxNow('model'), 模型说明: '这里定不了，照 Codex 自己的设置（在 Codex 输入框下面的模型按钮里换）',
      深度: [], 默认深度: () => cxNow('effort'), 深度说明: '这里定不了，照 Codex 自己的设置（在 Codex 输入框下面的模型按钮里换）',
      ok: () => process.platform === 'win32' && fs.existsSync(CX) && (HAND.codexDesktop || !!process.env.ANTOU_CODEX_CHAT),   // ANTOU_CODEX_CHAT：试验服务上的假 codex-chat，不要真装了 Codex
      async ask(job, book, files, images) {
        // 11-14：原来写「不要运行命令」，Codex 读不了文件，就用 Computer Use 开记事本一份一份读。读文件让它用命令行，只是不许写
        // 11-24：头一行写对话名，叫它先改名（开发规范第 19 条）
        // 11-28：写、改视频提示词的，只读只管这一回；之后人在这个对话里再让它改，它自己交回流水线（chat-edit.js）
        await writeFile(files.msg, nameLine(job, files.tag) + '\n' + '请读 ' + files.book + '，照里面的要求回复。' + ((images || []).length ? '动笔前先用 view_image 把这几张图各看一遍：' + images.join('　') + '。' : '')
          + '读文件用命令行（Get-Content -Raw -Encoding UTF8），要用的材料任务书里都带齐了。' + Chat.codexEnd(job));
        const r = await cxRun(job, files.msg, 1500, 27 * 60e3);
        await fsp.unlink(files.msg).catch(() => {});
        if (job.停) throw fail('停掉了');
        const sent = !!(r.res && r.res.thread_id), text = sent && r.res.ok ? cxReply(r.out) : '';
        if (text.trim()) return text;
        /* 没答上来就改成给我提示词，接着等别的 AI 交回复（开发规范第 18 条）：没发进 Codex 的（没开起来、找不到输入框）；
           11-28 他定发进去了半路停的也这样（在 Codex 里点了停止、出错、回了空的）：原来记「没成」，他把话贴给别的 AI，回复没处交 */
        const why = oneLine((r.res && r.res.error) || r.err || (sent ? '回了空的' : '没有结果')).slice(0, 80);
        job.换成 = sent ? 'Codex 半路停了，改成给我提示词' : 'Codex 没开起来（' + why + '），改成给我提示词';
        log(job.标题 + '：' + job.换成 + (sent ? '（' + why + '）' : ''));
        return handoff(job, files, 'self', images, files.check);
      },
    },
    deepseek: HAND.dsHarness ? {
      名: 'DeepSeek', 说明: '在 DeepSeek Harness 的窗口里做（只读），看得见它想什么、读什么；对话存在 DeepSeek Harness 里，按量计费', hand: 'deepseek',
      模型: [], 默认模型: () => '', 模型说明: '照 DeepSeek Harness 自己的设置',
      深度: [], 默认深度: () => '', 深度说明: '照 DeepSeek Harness 自己的设置',
      ok: () => true,
      ask: (job, book, files, images) => handoff(job, files, 'deepseek', images, files.check),
    } : {
      名: 'DeepSeek', 说明: 'DeepSeek 接口，按量计费（没装 DeepSeek Harness，在后台调）',
      模型: ['deepseek-flash', 'deepseek-v4-pro'], 默认模型: () => 'deepseek-flash', 模型说明: '默认＝Flash，能看图。V4 Pro 看不了图，贵三四倍',
      深度: ['none', 'low', 'high', 'max'], 默认深度: () => 'high', 深度说明: '默认＝高。越深越慢、花钱越多',
      ok: () => !!PY && fs.existsSync(DS),
      ask: askDeepSeekPy,
    },
    doubao: {   // 11-24 他定半自动：豆包工作不让外面的程序替人发话，这边复制好、把它叫到前面，人点「新工作任务」、按 Ctrl+V、回车（handoff.js）
      名: '豆包工作', 说明: '把豆包工作叫到前面、话复制好，你点「新工作任务」，按 Ctrl+V、回车；看得见、能插话，做完它告诉项目', hand: 'doubao',
      模型: [], 默认模型: () => '', 模型说明: '在豆包工作的输入框下面换',
      深度: [], 默认深度: () => '', 深度说明: '在豆包工作的输入框下面换',
      ok: () => !!HAND.doubaoWork,
      ask: (job, book, files, images) => handoff(job, files, 'doubao', images, files.check),
    },
    [SELF]: {   // 给我提示词：不调 AI，人把话贴进自己开的对话（下面「交给 AI」那一节）
      名: '给我提示词', 说明: '不调 AI：把要交代的话给你，贴进你自己开的对话（Codex、豆包工作、DeepSeek 都行）；它做完告诉项目，这里自动接着做', hand: 'self',
      模型: [], 默认模型: () => '', 模型说明: '', 深度: [], 默认深度: () => '', 深度说明: '',
      ok: () => true,
      ask: (job, book, files, images) => handoff(job, files, 'self', images, files.check),
    },
  };
  /* 试页面用的假通道：ANTOU_MOCK_DIR 里放 <事>.txt 当答卷；一个任务里问几回的，<事>_<这一回的名>.txt（比如 出图_核图.txt），没有就用 <事>.txt（只在试验服务上开） */
  if (process.env.ANTOU_MOCK_DIR) CHANNELS.mock = {
    名: '假的（试页面用）', 说明: '', ok: () => true, 模型: ['mock-a', 'mock-b'], 默认模型: () => '', 模型说明: '试页面用', 深度: ['low', 'high'], 默认深度: () => '', 深度说明: '试页面用',
    async ask(job, book, files) {
      await sleep(Number(process.env.ANTOU_MOCK_MS) || 2500);
      const d = process.env.ANTOU_MOCK_DIR, one = files && files.tag ? path.join(d, job.事 + '_' + files.tag + '.txt') : '';
      return fsp.readFile(one && (await exists(one)) ? one : path.join(d, job.事 + '.txt'), 'utf8');
    },
  };
  /* 页面「AI 用」里摆哪几个、什么顺序（11-24 他定，开发规范第 18 条：交给 AI 一律开看得见的新对话，开不了才给提示词复制）。
     没选过的用头一个这台电脑上开得起来的；Claude 他没要，不摆（以前交给 Claude、服务重开后接着等的照旧接） */
  const SHOWN = ['codex', 'deepseek', 'doubao', SELF, 'mock'];
  const shownOk = id => SHOWN.includes(id) && !!CHANNELS[id] && CHANNELS[id].ok();
  /* 后台静默问 AI（12-02，资产改了自动核对，asset-sync.js）：不开窗口、不抢焦点，只走 DeepSeek 接口（Claude 他没要）；试验服务走假通道。
     没配 DeepSeek（没 Python、没 deepseek.py、没 key）就不自动，页面照旧手点「照新资产改」 */
  const silentOk = () => !!CHANNELS.mock || (!!PY && fs.existsSync(DS) && !!HAND.dsKey());
  const silentAsk = (job, book, files, images) => CHANNELS.mock ? CHANNELS.mock.ask(job, book, files, images) : askDeepSeekPy(job, book, files, images);

  /* ---------- 读项目里的东西 ---------- */
  const AI_FILE = '流水线_AI扩写.json';
  async function readFlow(name) {
    const p = pj(name, '定稿的剧本', '流水线.json');
    if (!(await exists(p))) throw fail('这个项目还没有流水线');
    return JSON.parse(unbom(await fsp.readFile(p, 'utf8')));
  }
  async function imgsAt(name, list) {   // 流水线里记的几张图（项目里的路径）：还在的，换成完整路径
    const out = [];
    for (const g of list || []) { const p = pj(name, ...String(g).replace(/\\/g, '/').split('/')); if (IMG_RE.test(p) && await exists(p)) out.push(p); }
    return out;
  }
  const sceneOf = (flow, seg) => (Array.isArray(flow.场) ? flow.场 : []).find(s => s && str(s.段) === seg) || null;
  const parasOf = s => {   // 号：镜头表的固定号（页面存的；老数据没有就照先后补）
    const raw = (Array.isArray(s.段落) && s.段落.length ? s.段落 : Array.isArray(s.镜头) ? s.镜头 : []).filter(x => x && typeof x === 'object'), nos = SB ? SB.nosOf(raw) : raw.map((x, i) => String(i + 1));
    return raw.map((x, i) => ({ 号: nos[i], 写什么: str(x.写什么 !== undefined ? x.写什么 : x.拍什么).trim(), 作用: str(x.作用).trim(), 秒数: secOf(x), ...(x.秒数人定 && secOf(x) ? { 秒数人定: true } : {}), ...(Scope ? Scope.rowCast(x) : {}) })).filter(x => x.写什么 || x.作用);   // 人物、场景、道具：这一镜出场的（11-17）
  };
  const shotsOf = (s, name) => s && SB ? SB.shotsOf(vpCode(name), name, parasOf(s).map(x => x.号)) : null;   // 这份稿拍的是哪几镜：名字是镜头号的照镜头表认，老稿「镜头6-9_视频提示词」照名字里的数认，认不出给 null
  const rowsText = (rows, pick) => (Array.isArray(rows) ? rows : []).filter(e => e && e.名 && (!pick || pick.includes(e.名))).map(e => e.名 + '：' + (str(e.描写).trim() || '（还没写）')).join('\n') || '（没有）';
  const castText = (flow, s) => s?.人物?.length ? '\n## 本场人物设定（核对年龄和性格，不整段照抄）\n' + rowsText(flow.人物, s.人物) : '';
  async function docText(file) {
    if (/\.txt$/i.test(file)) return unbom(await fsp.readFile(file, 'utf8')).replace(/\r\n/g, '\n').replace(/\n+$/, '');   // 自由稿（先写提示词的段，11-21）
    const r = await node([RW, '读', file]);
    if (r.code !== 0) throw fail('读不了 ' + path.basename(file) + '：' + (r.out + r.err).trim().slice(0, 200));
    return r.out.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  }
  const scriptPath = (name, seg) => pj(name, '定稿的剧本', segDir(seg), segDir(seg) + '_剧本.docx');
  const shotsPath = (name, seg) => pj(name, '定稿的剧本', segDir(seg), segDir(seg) + '_镜头表.docx');
  const PF = require('./prompt-first.js')({ Core, pj, segDir, scriptPath, readFlow, sceneOf, has: p => fs.existsSync(p) }), srcPath = PF.srcPath;   // 写初步剧本的段（11-21 起，11-26 改叫初步剧本）：「剧本」是人写的初步剧本
  async function skill(name, from, to) {   // 技能说明里的一段：从哪个小标题到哪个小标题之前
    const t = unbom(await fsp.readFile(path.join(SKILLS, name, 'SKILL.md'), 'utf8')).replace(/\r\n/g, '\n');
    const a = from ? t.indexOf(from) : 0, z = to ? t.indexOf(to, a + 1) : -1;
    return (a < 0 ? t : t.slice(a, z > a ? z : undefined)).trim();
  }
  const sceneSkill = () => skill('scene-desc', '# 场景描述');   // scene-desc 的正文：很短，用得上时整份贴进任务书（开头那几行是给应用看的，不贴）
  /* AI 的回答里掐出正文：去掉代码块的围栏，从认得出的那一行开始 */
  function body(text, startRe) {
    const lines = text.replace(/\r\n/g, '\n').split('\n').filter(l => !/^\s*```/.test(l));
    const i = startRe ? lines.findIndex(l => startRe.test(l.trim())) : 0;
    return lines.slice(i < 0 ? 0 : i).join('\n').trim();
  }
  function jsonIn(text) {
    const a = text.indexOf('{'), z = text.lastIndexOf('}');
    if (a < 0 || z <= a) throw fail('AI 没按要的格式回（要一段 JSON）');
    try { return JSON.parse(text.slice(a, z + 1)); } catch (e) { throw fail('AI 回的 JSON 读不了：' + e.message); }
  }
  /* 照固定格式查一遍，再写成 Word（那里已有的旧文件，剧本读写.js 会先挪进历史记录） */
  async function writeDoc(job, kind, file, text) {
    const tmp = path.join(job.dir, kind + '.txt');
    await writeFile(tmp, text + '\n');
    const c = await node([RW, '查', tmp, kind]);
    if (c.code !== 0) throw fail('AI 写的' + kind + '不合固定格式：' + (c.out + c.err).trim().split('\n').slice(0, 4).join('；').slice(0, 300));
    const w = await node([RW, kind === '剧本' ? '写剧本' : '写镜头表', file, tmp]);
    if (w.code !== 0) throw fail('没写成：' + (w.out + w.err).trim().slice(0, 300));
  }
  const settingText = flow => ['梗概：' + (str(flow.梗概).trim() || '（还没写）'), '', '人物（叫法：描写）：', rowsText(flow.人物), '', '场景：' + (str(flow.场景).trim() || '（还没写）'), '', '道具（名字：描写）：', rowsText(flow.道具), ...(Scope ? ['', Scope.globalLine(flow)] : [])].join('\n');
  const segRefs = s => ['人物', '道具'].flatMap(k => (Array.isArray(s[k + '图']) ? s[k + '图'] : []).map(f => ({ k, f: String(f).replace(/\\/g, '/'), n: stemOf(f) })));   // 这一段文件夹里的图，这一场当人物、道具用的（流水线 11-13 起有；不挂表里哪一行）
  function sceneText(flow, s) {
    const ps = parasOf(s), seg = segRefs(s), say = str(s.表达).trim();   // 表达：老数据里的「想写什么」（11-16 晚删了这一格），有才列
    return ['出场的人物：' + ((s.人物 || []).join('、') || '（没选）'), '出场的道具：' + ((s.道具 || []).join('、') || '（没选）'),
      ...(seg.length ? ['这一段另挂的参考图（这一段文件夹里的，只这一段用）：' + seg.map(x => x.k + '「' + x.n + '」').join('、')] : []),
      ...(say ? ['这一段主要表达：' + say] : []), '', '镜头表（一共 ' + ps.length + ' 个镜头，照这个顺序；镜头号是固定的：删过的镜头不挪号，中间加的带字母，像 3b。作用写成「标签｜目的，关系」，关系里的镜N 是镜头号；秒数是提炼时照真人快慢估的，只作参考）：',
      ...ps.map(x => '镜头' + x.号 + '　写什么：' + (x.写什么 || '（空）') + '　起什么作用：' + (x.作用 || '（没写）') + (x.秒数 ? '　约 ' + x.秒数 + ' 秒' : '') + (Scope && Scope.castSay(x) ? '　' + Scope.castSay(x) : ''))].join('\n');   // 出场：这一镜出场的（提炼时标的，11-17）
  }
  function finalOk(s, scriptMtime) {   // 剧本定稿了没有：有这个时间，也不早于剧本文件最后改动的时间（11-16 起剧本在段落前面，不再和段落定下来的时间比）；之后只是照片子改过（回填，11-18）也算，和页面同一条（公用/核心.js）
    if (Core && Core.scriptFinal) return Core.scriptFinal(s.剧本定稿, s.回填, scriptMtime);
    const fin = timeOf(s.剧本定稿);
    return !!fin && fin + 999 >= scriptMtime;
  }

  /* ---------- 各样事：怎么写任务书（book），AI 答完怎么落盘（apply） ---------- */
  const TAIL = '\n\n只回复要的内容本身，不要解释，不要寒暄，不要用代码块围起来。';
  /* 提炼、提炼按批注改共用（11-16 他定：先写剧本，剧本定稿以后 AI 一次提炼出梗概、人物、场景、道具和镜头表）。
     AI 回的写进 定稿的剧本/第N段/第N段_提炼.json（原来那一份先收进历史记录）；页面看到新的一版，并进全片设定和这一场，人再改、写批注 */
  const DISTILL_RULES = ['1. 梗概：全片讲什么，三五句话。现在的梗概写过的，照这一段的剧本补上，改动尽量小，别的段的内容留着；还没写的，照这一段写。',
    '2. 人物：这一段剧本里出场的人（有台词、有动作的），一人一项。全片人物表里有的，名字和描写都照抄表里的，一个字不改；表里没有的新写：名字用剧本里的叫法，描写只写看得见的（年纪、长相、身材、穿着、一两处特征），两三句话，不写性格和心理。群众（路人若干这一类）不列。',
    '3. 道具：这一段剧情用到、要出图的东西（人拿着用的、剧情围着它转的；特效也算），一样一项。表里有的照抄名字和描写；新的写样子、结构、材质、颜色、新旧，两三句话。背景里随手的杂物不列。',
    '4. 场景：这一段在哪儿，一处地方一行，写成「地方名：一句话写在哪、什么样」。全片场景里有的那一行一个字不改照抄；没有的新写。',
    shotRule('镜N 的 N 是这个镜头在你回复的镜头表里排第几（从 1 数）'),
    '6. 都照剧本来：不改剧本内容，不加剧本里没有的；不写机位、运镜；秒数只写在「秒数」里。', ...(Scope ? Scope.rules(7) : [])];   // 7、8：每一镜出场的，哪些是全局的（11-17）
  /* 镜头表那一条（11-16 他定：作用二十个字以内写成「标签｜目的，关系」，每镜一个预估秒数；公用/镜头作用.js）。how：镜N 的 N 怎么认 */
  function shotRule(how) {
    return '5. 镜头表：照剧本正文的先后分镜头，每个镜头是连着的一段戏、讲一件事（一个小目的、一个转折）。镜头数照戏来，别硬凑，也别切得太碎。几个镜头连起来要盖住整个剧本：不漏、不重。每个镜头写三样：「写什么」一句话，这个镜头发生了什么，二十个字以内；'
      + (Why ? Why.ruleWhy(how) + Why.RULE_SEC : '「作用」一两句，为什么要有这个镜头，它让观众看到什么、明白什么、感觉到什么；「秒数」照真人做事的快慢估一个整秒数。');
  }
  const distillJson = withNo => '{"梗概": "……", "人物": [{"名": "……", "描写": "……"}], "道具": [{"名": "……", "描写": "……"}], "场景": ["地方名：……"], ' + (Scope ? Scope.GLOBAL_JSON + ', ' : '') + '"镜头表": [' + [1, 2].map(n => '{' + (withNo ? '"号": "' + n + '", ' : '') + '"写什么": "……", "作用": "……", "秒数": ' + (n + 2) + (Scope ? ', ' + Scope.SHOT_JSON : '') + '}').join(', ') + ']}';   // 「镜头表」11-16 以前叫「段落」：AI 回的两个都认；全局、每一镜的人物场景道具 11-17 加
  const distillRel = seg => ['定稿的剧本', segDir(seg), segDir(seg) + '_提炼.json'];
  async function distillBase(j) {
    const flow = await readFlow(j.项目), s = sceneOf(flow, j.段), sp = srcPath(j.项目, s, j.段), pf = PF.isPF(s);
    if (!s) throw fail('流水线里没有第' + j.段 + '段');
    if (!(await exists(sp))) throw fail(pf ? '这一段还没有初步剧本' : '这一段还没有剧本');
    if (!finalOk(s, Math.floor((await fsp.stat(sp)).mtimeMs))) throw fail(pf ? '初步剧本写好、点了「提炼分镜」才能提炼' : '剧本定稿以后才能提炼');
    const lib = Match ? Match.bookLine(Match.freeNames(flow, await Match.poolOn(d => fsp.readdir(d).catch(() => []), c => pj(j.项目, '资产', c)))) : '';   // 项目里已经有图、全片设定里还没列的名字（11-25）
    return { flow, s, script: await docText(sp), lib };
  }
  const restScenes = (flow, s) => (Array.isArray(flow.场) ? flow.场 : []).filter(x => x && x !== s && x.段).map(x => '第' + x.段 + '段 ' + (str(x.名).trim() || '（没起名）') + (str(x.表达).trim() ? '：' + str(x.表达).trim() : '')).join('\n') || '（没有别的段）';   // 表达：老数据里的「想写什么」，有才带
  const rowsOf = list => { const seen = new Set(); return (Array.isArray(list) ? list : []).filter(x => x && typeof x === 'object').map(x => ({ 名: oneLine(x.名), 描写: str(x.描写).trim() })).filter(x => x.名 && !seen.has(x.名) && seen.add(x.名)); };
  /* keepNo：照批注改的、有镜头表以后重新提炼的，AI 照抄了原来的号（新加的照规矩起）：写了的号留着，页面看号都对就照它并，不对就照字认（镜N 照 AI 写的号换）；
     第一回提炼的不留号，页面照字认原来的号。byNotes：照批注改的（人删掉的又列回来，是批注要加回来） */
  async function putDistill(j, text, done, keepNo, byNotes) {
    const got = jsonIn(text);
    const paras = (Array.isArray(got.镜头表) ? got.镜头表 : Array.isArray(got.段落) ? got.段落 : []).filter(x => x && typeof x === 'object').map(x => ({ 号: keepNo && SB ? SB.normNo(x.号) : '', 写什么: oneLine(x.写什么), 作用: str(x.作用).trim(), 秒数: secOf(x), ...(Scope ? Scope.rowCast(x) : {}) })).filter(x => x.写什么 || x.作用);
    if (!paras.length) throw fail('AI 没按要的格式回（要 {"梗概", "人物", "道具", "场景", "镜头表"}，镜头表至少一个镜头）');
    for (const x of paras) { if (!x.号) delete x.号; if (!x.秒数) delete x.秒数; }
    const g = Scope ? Scope.globalIn(got) : null;   // AI 说哪些是全局的（11-17）；没回就不写，页面照旧
    const out = { 梗概: str(got.梗概).trim(), 人物: rowsOf(got.人物), 道具: rowsOf(got.道具), 场景: [...new Set((Array.isArray(got.场景) ? got.场景 : []).map(oneLine).filter(Boolean))], ...(g ? { 全局: g } : {}), 镜头表: paras };
    const rel = distillRel(j.段);
    await archive(j.项目, rel);
    await writeFile(pj(j.项目, ...rel), JSON.stringify({ 说明: 'AI 照定稿的剧本提炼的（页面只读：流水线看到新的一版，就把梗概、人物、道具、场景并进全片设定，这一段的出场和镜头表照它换，人再改）。', 时间: nowText(), 渠道: j.渠道, ...(byNotes ? { 照批注改: true } : {}), ...out }, null, 2) + '\n');   // 照批注改的：人删掉的又列回来，是批注要加回来（11-17）
    return { 结果: done + '：人物 ' + out.人物.length + ' 个、道具 ' + out.道具.length + ' 样、场景 ' + out.场景.length + ' 处、镜头表 ' + paras.length + ' 个镜头，到这一段的「提炼」那一步看', 产出: [rel.join('/')] };
  }
  const distillNoteRel = seg => ['定稿的剧本', segDir(seg), segDir(seg) + '_提炼_批注.md'];   // 提炼页写的批注
  const readNote = async (name, rel) => rel && (await exists(pj(name, ...rel))) ? unbom(await fsp.readFile(pj(name, ...rel), 'utf8')) : '';
  /* 现在这一段的提炼（人可能改过；号是镜头表的固定号）：照批注改、重新提炼都在它上面改 */
  const distillNow = (flow, s, ps) => ({ 梗概: str(flow.梗概).trim(), ...Object.fromEntries(['人物', '道具'].map(k => [k, (s[k] || []).map(n => { const e = (flow[k] || []).find(x => x && x.名 === n); return { 名: n, 描写: e ? str(e.描写).trim() : '' }; })])),
    场景: (s.场景文字 || []).map(oneLine).filter(Boolean), ...(Scope ? { 全局: Scope.segGlobal(flow, s) } : {}),
    镜头表: ps.map(x => ({ 号: x.号, 写什么: x.写什么, 作用: x.作用, ...(x.秒数 ? { 秒数: x.秒数 } : {}), ...(x.秒数人定 ? { 秒数人定: true } : {}), ...(Scope ? Scope.rowCast(x) : {}) })) });
  const NO_RULE = '镜头表每个镜头带「号」：原有的照抄；新加的照规矩起：插在中间的是前一镜的号加 b、c（镜头3 后面加的是 3b），加在最前面的是 0、0b，加在最后的接着最大的号往后排；删掉的号不再用。';
  const newRules = () => [...DISTILL_RULES.slice(1, 4), shotRule('镜N 的 N 是镜头的「号」')].map(x => x.replace(/^\d\. /, '')).join(' ');
  /* 有镜头表以后重新提炼（11-18：原来照排第几重新认号，改了字的那一镜号丢了，提示词名字、关键帧对不上；页面上没交的批注也没带上）：
     在现在的上面改，没变的照抄，号照抄；note：页面上没交的批注，一起交 */
  function redoBook(j, flow, s, script, ps, note, lib) {   // lib：项目里已经有图、全片设定里还没列的名字（11-25）
    const rules = ['剧本里没变的戏：现在的提炼照抄，一个字都不动（包括标点）。',
      '剧本改了的戏：只改用到它的那几镜（写什么、作用、出场的人物场景道具）和那几样，改动尽量小；剧本删掉的戏：那几镜删掉；剧本新加的戏：加镜头。镜头的先后照剧本正文，几个镜头连起来要盖住整个剧本：不漏、不重。',
      NO_RULE + '作用里的「镜N」也是这个号。',
      '梗概：剧本改的地方梗概里写到了的，照着改，改动尽量小，别的段的内容留着。人物、道具、场景：这一段还出场的照抄，不出场了的删掉。',
      '新加的照这几条写：' + newRules(),
      '秒数：标了「秒数人定」的是人定的，照抄' + (note ? '，除非批注说到这一镜的秒数' : '') + '；没标的，这一镜的写什么改了就重估，别的照抄；还没有秒数的补上。回复里不写「秒数人定」。',
      ...(note ? ['下面「批注」那一节是人写的，一并照改：批注说到的地方照批注改，批注把原文改写好了的照抄批注，不要再润色；批注说的那场戏剧本里删掉了的，不用管。'] : []),
      DISTILL_RULES[5].replace(/^\d\. /, ''), '回复改好以后的全部内容（没改的照抄），格式照下面。',
      ...[...(Scope ? [Scope.goneLine(s), Scope.imgLine(s)] : []), lib].filter(Boolean)].map((t, i) => (i + 1) + '. ' + t);
    if (Scope) rules.push(Scope.ruleFix(rules.length + 1));
    return ['# 任务：照定稿的剧本重新对一遍这一段的提炼', '', '今天 ' + today() + '。这是一个 AI 短视频项目。这一段已经提炼过（下面「现在的提炼」，人可能改过' + (note ? '，还写了批注' : '') + '），剧本可能改过。请照这一段定稿的剧本，在现在的上面改。后面的视频提示词、关键帧都认镜头的「号」，没变的要照抄，号不能乱。',
      '', '## 要求', ...rules, '', '## 回复一段 JSON，像这样', distillJson(true),
      '', '## 现在的提炼', JSON.stringify(distillNow(flow, s, ps), null, 2), ...(note ? ['', '## 批注', note] : []),
      '', '## 这一段：第' + j.段 + '段｜' + (str(s.名).trim() || '（没起名）'), ...(str(s.表达).trim() ? ['这一段想写什么：' + str(s.表达).trim()] : []),
      '', '## 定稿的剧本', script, '', '## 现在的全片设定', settingText(flow), '', '## 别的段（只为了写全片梗概）', restScenes(flow, s), TAIL].join('\n');
  }
  const Speech = require('./speech.js')({ Voice, Taici, check: require(path.join(TOOLS, '公用', '台词表达.js')).check, fail, readFlow, jsonIn, TAIL });
  const KINDS = {
    拟音色: Speech.拟音色,
    补细: {
      title: j => '补细描写 · ' + [...(j.人物 || []), ...(j.道具 || [])].join('、'), key: j => 'all',
      async book(j) {
        const flow = await readFlow(j.项目), ask = [];
        for (const k of ['人物', '道具']) for (const n of j[k] || []) {
          const e = (flow[k] || []).find(x => x && x.名 === n);
          if (!e) continue;
          const imgs = (Array.isArray(e.资产) ? e.资产 : e.资产 ? [e.资产] : []).map(f => stemOf(f));
          ask.push(k + '「' + n + '」：现在写的是「' + (str(e.描写).trim() || '（空）') + '」' + (imgs.length ? '；已经有图，图名：' + imgs.join('、') : ''));
        }
        if (!ask.length) throw fail('没有要补的');
        j.要补 = ask.length;
        return ['# 任务：把人物、道具的描写补细', '', '今天 ' + today() + '。这是一个 AI 短视频项目。下面几个人物、道具的描写太粗，请照全片的梗概把它们补细，后面要照这些描写出图。',
          '', '## 要求', '1. 只写看得见的。人物：年纪、长相、身材、穿着、一两处特征；道具：样子、结构、材质、颜色、新旧。两三句话，不写性格和心理。',
          '2. 现在写的那句要是个要求（比如「这辆车要重新生成，要能坐下父子两个人」），就写成满足这个要求的样子。', '3. 和梗概的年代、地方对得上；同一个人物、道具前后别矛盾。',
          '4. 回复一段 JSON，名字照抄，一个字不改，像这样：', '{"人物": {"名字": "补细后的描写"}, "道具": {"名字": "补细后的描写"}}', '', '## 全片的设定', settingText(flow), '', '## 要补细的', ask.join('\n'), TAIL].join('\n');
      },
      async apply(j, text) {
        const got = jsonIn(text), flow = await readFlow(j.项目), p = pj(j.项目, '定稿的剧本', AI_FILE);
        let cur = {};
        try { cur = JSON.parse(unbom(await fsp.readFile(p, 'utf8'))); } catch (e) { cur = {}; }
        let n = 0;
        for (const k of ['人物', '道具']) {
          const src = got[k] && typeof got[k] === 'object' ? got[k] : {};
          for (const name of j[k] || []) {
            const t = str(typeof src[name] === 'string' ? src[name] : src[name] && src[name].描写).trim();
            if (!t || !(flow[k] || []).some(e => e && e.名 === name)) continue;
            cur[k] = cur[k] && typeof cur[k] === 'object' ? cur[k] : {};
            cur[k][name] = { 描写: t, 时间: nowText() }; n++;
          }
        }
        if (!n) throw fail('AI 回的里面没有要补的那几样');
        await writeFile(p, JSON.stringify(cur, null, 2) + '\n');
        return { 结果: '补好了 ' + n + ' 样，到全片设定里点开看，合适再采用', 产出: ['定稿的剧本/' + AI_FILE] };
      },
    },
    按批注改: {
      title: j => '按批注改 · ' + path.basename(str(j.批注)).replace(/_批注\.md$/, ''), key: j => str(j.批注),
      async prep(j) {
        const parts = str(j.批注).split('/').filter(Boolean);
        if (parts[0] === '项目') parts.shift();
        if (parts[0] !== j.项目 || parts[1] !== '定稿的剧本' || !/_批注\.md$/.test(parts[parts.length - 1]) || parts.some(x => !nameOk(x))) throw fail('这份批注不在这个项目的 定稿的剧本 里');
        j.rel = parts.slice(1);
        const doc = j.rel.slice(0, -1).concat(j.rel[j.rel.length - 1].replace(/_批注\.md$/, '.docx'));
        if (!(await exists(pj(j.项目, ...j.rel)))) throw fail('批注文件不在了');
        if (!(await exists(pj(j.项目, ...doc)))) throw fail('要改的那份 Word 不在了');
        j.doc = doc; j.kind = /镜头表/.test(doc[doc.length - 1]) ? '镜头表' : '剧本';
        const m = /第([0-9-]+)段/.exec(doc[doc.length - 1]); if (m) j.段 = m[1];
      },
      async book(j) {
        const note = unbom(await fsp.readFile(pj(j.项目, ...j.rel), 'utf8')), text = await docText(pj(j.项目, ...j.doc));
        return ['# 任务：按批注改' + j.kind, '', '今天 ' + today() + '。下面是一份' + j.kind + '的原文，和人写的批注。请照批注改。',
          '', '## 要求', '1. 只改批注说到的地方，别的一个字都不动（包括标点、空格）。', '2. 批注要是把原文抄下来改过的，就是要这一行改成批注里写的样子，照抄批注，不要再润色。',
          '3. 批注里那句话末尾没打标点的，沿用原句末尾的标点；明显的错别字（的地得、同音字）可以顺手改对；省略号写成「……」；动作行前面的「△ 」要留着。',
          '4. 批注是提要求的（比如「这句太夸张」），就照要求改这一处，改动尽量小。', j.kind === '剧本' ? '5. 在最后「备注」那一节末尾加一行：' + mmdd() + ' 按批注改：（用一句话说清改了哪几处）。原来的备注一行都不动。' : '5. 镜头从 1 连续编号，一镜一行，概述不超过十个字。',
          '6. 回复改好以后的整份' + j.kind + '，从第一行标题开始，格式和原文一样。', '', '## 原文', text, '', '## 批注', note, TAIL].join('\n');
      },
      async apply(j, text) {
        await writeDoc(j, j.kind, pj(j.项目, ...j.doc), body(text, /^第.+段/));
        await archive(j.项目, j.rel);
        return { 结果: j.kind + '按批注改好了，改动的地方显示成红批', 产出: [j.doc.join('/')] };
      },
    },
    /* 提炼（11-16 他定：先写剧本，剧本定稿以后 AI 一次提炼）：梗概、这一场的人物道具场景、镜头表。
       已经有镜头表的（11-18）：照新剧本在现在的上面改（redoBook）；页面上还有没交的批注，页面先存成 第N段_提炼_批注.md、传 批注，一起交，改完收进历史记录 */
    提炼: {
      title: j => '整理镜头表 · 第' + j.段 + '段', need: ['段'],
      async prep(j) { if (j.批注 && (await exists(pj(j.项目, ...distillNoteRel(j.段))))) j.rel = distillNoteRel(j.段); },
      async book(j) {
        const { flow, s, script, lib } = await distillBase(j), ps = parasOf(s), note = await readNote(j.项目, j.rel);
        j.重提 = ps.length > 0;
        if (j.重提) return redoBook(j, flow, s, script, ps, note, lib);
        const more = [...(Scope ? [Scope.goneLine(s), Scope.imgLine(s)] : []), lib, note ? '下面「批注」那一节是人写的要求，提炼时照着办。' : ''].filter(Boolean);   // 挂了场景图的，告诉 AI 图名（11-17）；项目里已经有图的名字（11-25）
        return ['# 任务：照定稿的剧本提炼梗概、人物、道具、场景和镜头表', '', '今天 ' + today() + '。这是一个 AI 短视频项目。下面是这一段定稿的剧本，和现在已有的全片设定（前面几段定稿以后提炼的，可能还空着）。请照剧本提炼下面五样，后面照它出人物、道具、场景图，写视频提示词时照镜头表的先后拍。',
          '', '## 要求', ...DISTILL_RULES, ...more.map((t, i) => (DISTILL_RULES.length + 1 + i) + '. ' + t), '', '## 回复一段 JSON，像这样', distillJson(false), ...(note ? ['', '## 批注', note] : []),
          '', '## 这一段：第' + j.段 + '段｜' + (str(s.名).trim() || '（没起名）'), ...(str(s.表达).trim() ? ['这一段想写什么：' + str(s.表达).trim()] : []),
          '', '## 定稿的剧本', script, '', '## 现在的全片设定', settingText(flow), '', '## 别的段（只为了写全片梗概）', restScenes(flow, s), TAIL].join('\n');
      },
      async apply(j, text) {
        const r = await putDistill(j, text, j.重提 ? '重新提炼好了' : '提炼好了', !!j.重提);
        if (j.rel) await archive(j.项目, j.rel);
        return r;
      },
    },
    /* 提炼按批注改：人在提炼那一步写的批注（页面存成 第N段_提炼_批注.md），AI 照着改，改完批注收进历史记录 */
    提炼按批注改: {
      title: j => '按批注改镜头表 · 第' + j.段 + '段', need: ['段'],
      async prep(j) {
        j.rel = distillNoteRel(j.段);
        if (!(await exists(pj(j.项目, ...j.rel)))) throw fail('批注文件不在了：' + j.rel.join('/'));
      },
      async book(j) {
        const { flow, s, script, lib } = await distillBase(j), ps = parasOf(s);
        if (!ps.length) throw fail('这一段还没有提炼');
        const note = unbom(await fsp.readFile(pj(j.项目, ...j.rel), 'utf8')), now = distillNow(flow, s, ps);
        return ['# 任务：按批注改一段戏的提炼', '', '今天 ' + today() + '。这是一个 AI 短视频项目。下面是照这一段定稿的剧本提炼出来的梗概、人物、道具、场景和镜头表（人可能改过），和人写的批注。请照批注改。',
          '', '## 要求', '1. 只改批注说到的地方，别的一个字都不动（包括标点）。', '2. 批注要加一项、删一项、拆开、并起来的，照做；镜头的先后照剧本正文。',
          '3. 批注是提要求的，照要求改这一处，改动尽量小；批注把原文改写好了的，照抄批注，不要再润色。', '4. 新加的照这几条写：' + newRules(),
          '5. ' + NO_RULE + '批注里的「镜头N」也是这个号。',
          '6. 秒数：标了「秒数人定」的是人定的，照抄，除非批注说到这一镜的秒数；没标的，批注说到这一镜、或者这一镜的写什么改了，就重估，别的照抄；还没有秒数的补上。回复里不写「秒数人定」。',
          '7. 回复改好以后的全部内容（没改的照抄），格式照下面。', ...(Scope ? [Scope.ruleFix(8)] : []), ...[Scope ? Scope.imgLine(s) : '', lib].filter(Boolean).map((t, i) => ((Scope ? 9 : 8) + i) + '. ' + t), '', '## 回复一段 JSON，像这样', distillJson(true),   // 挂了场景图的，告诉 AI 图名（11-17）；项目里已经有图的名字（11-25）
          '', '## 现在的提炼', JSON.stringify(now, null, 2), '', '## 批注', note, '', '## 这一段：第' + j.段 + '段｜' + (str(s.名).trim() || '（没起名）'),
          '', '## 定稿的剧本', script, '', '## 全片的设定（只为了认人物、道具）', settingText(flow), TAIL].join('\n');
      },
      async apply(j, text) {
        const r = await putDistill(j, text, '照批注改好了', true, true);
        await archive(j.项目, j.rel);
        return r;
      },
    },
  };

  /* ---------- 工序三：出图。先让选的那个 AI 把出图提示词写好，再交给 Codex 出图（出图只走 Codex；11-23 起在 Codex 里聊着定，codex-draw.js） ---------- */
  const crypto = require('crypto');
  const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
  async function codexDo(j, msg) {   // 让 Codex 真去做一件事（它会开一个看得见的对话）。只剩 11-21 以前交给 Codex 的出片接着等时用
    if (j.渠道 === SELF) return (await handoff(j, { codex: msg }, 'self', [])).trim();   // 给我提示词：这件事人贴进自己的 Codex 去做
    const f = path.join(j.dir, '发给Codex的话.txt');
    await writeFile(f, msg);
    const r = await cxRun(j, f, 1700, 30 * 60e3);
    if (!r.res || !r.res.ok) throw fail('Codex 没做成：' + ((r.res && r.res.error) || r.err.trim() || r.out.trim() || '没有结果').slice(0, 300));
    return cxReply(r.out).trim();
  }
  async function updateList(name, seg, item) {   // 资产清单里记一笔：页面看到图在了，会替人把它和表里那一行对上
    const p = pj(name, '资产', segDir(seg) + '_资产清单.json');
    let cur = { 资产: [] };
    try { const t = JSON.parse(unbom(await fsp.readFile(p, 'utf8'))); cur = Array.isArray(t) ? { 资产: t } : t; } catch (e) { /* 还没有清单 */ }
    const list = Array.isArray(cur.资产) ? cur.资产 : [], old = list.find(x => x && x.文件 === item.文件);   // 同一张图记一条：前面一步记的（要撑住、核图）留着，这一步的盖上去
    const { _log, ...rest } = item, next = old ? { ...old, ...rest } : rest;
    if (_log) next.过程 = [...(old && Array.isArray(old.过程) ? old.过程 : []), _log].slice(-12);   // AI 在这一样上做过的事：资产那一页列出来，任务书、回复能点开看（11-14 他嫌太黑盒）
    cur.资产 = list.filter(x => x !== old);
    cur.资产.push(next);
    await writeFile(p, JSON.stringify(cur, null, 2) + '\n');
  }
  /* 记一笔「AI 做过的事」：什么时候、做的什么、谁做的、任务书和回复放在哪（项目里的路径） */
  const logOf = (j, 事, who) => ({ 时间: nowText(), 事: 事 || j.事, 渠道: who || chLabel(j), 目录: j.dir ? path.relative(pj(j.项目), j.dir).split(path.sep).join('/') : '' });
  async function logWord(j, txt, 事, fields) {   // 按字找资产清单里那一条（照批注改字只知道字在哪）：记一笔，fields 一起盖上
    const p = pj(j.项目, '资产', segDir(j.段) + '_资产清单.json');
    try {
      const cur = JSON.parse(unbom(await fsp.readFile(p, 'utf8'))), list = Array.isArray(cur) ? cur : Array.isArray(cur.资产) ? cur.资产 : [];
      const hit = list.filter(x => x && x.字 === txt);
      if (!hit.length) return;
      for (const x of hit) { Object.assign(x, fields || {}); x.过程 = [...(Array.isArray(x.过程) ? x.过程 : []), logOf(j, 事)].slice(-12); }
      await writeFile(p, JSON.stringify(Array.isArray(cur) ? { 资产: list } : cur, null, 2) + '\n');
    } catch (e) { /* 还没有清单：不记 */ }
  }
  /* ---------- 文生资产（2026-11-14 他定的流程，讨论记录 通用工具/流水线/文生资产_讨论.md）：字先定，图后出。
     这一场剧本定稿以后：写字（AI 读定稿的剧本：每样写清要撑住什么、核旧图撑不撑得住，没图的写出图提示词，场景先写场景描述）
     → 人批字（自己改，或写批注交给 AI 改）→ 人点「在 Codex 里出图」（资产页「出图」一次勾几样）→ 一样开一个 Codex 对话，人在里面聊，说「定稿」就换上、算确认可用（11-23，codex-draw.js）
     → 人批图（照批注改图，也是开一个 Codex 对话）→ 场景图确认以后照图再核一遍场景描述。
     关键帧也走这一套：在提示词那一步做，字和图放在这一段的文件夹里 ---------- */
  const WORD_CATS = ['人物', '道具', '场景', '关键帧'];
  const imgsOf = e => (!e ? [] : Array.isArray(e.资产) ? e.资产 : e.资产 ? [e.资产] : []).map(g => String(g).replace(/\\/g, '/'));
  const stateOfImg = (name, file) => { const b = stemOf(file); return b === name ? '' : b.startsWith(name + '_') ? b.slice(name.length + 1) : b; };
  const oneLine = t => str(t).replace(/\s+/g, ' ').trim();
  const mtimeOf = async p => { try { return Math.floor((await fsp.stat(p)).mtimeMs); } catch (e) { return 0; } };   // 核图记下核的是哪一张（图的修改时间）：页面照它分清说的是原图还是候选
  /* 场景描述（12-05 他定：废除 scene-geo，场景照 scene-desc 写）：名字、新老怎么认在 公用/核心.js。
     读：先新名字，没有再看老的 GEO 底稿；存：老的和原来那份都收进历史记录，写成新名字 */
  const { SCENE_DOC, SCENE_DOC_OLD, SCENE_DOC_SEG } = Core || {};
  async function readSceneDoc(name, f) {   // f：{ geo, geoOld }。回 { text, old }（old：读到的是老的 GEO 底稿）
    for (const [parts, old] of [[f.geo, false], [f.geoOld, true]]) {
      if (!Array.isArray(parts) || !(await exists(pj(name, ...parts)))) continue;
      const text = unbom(await fsp.readFile(pj(name, ...parts), 'utf8')).trim();
      if (text) return { text, old };
    }
    return { text: '', old: false };
  }
  async function putSceneDoc(name, f, text, stamp) {
    if (Array.isArray(f.geoOld)) await archive(name, f.geoOld, stamp);
    await archive(name, f.geo, stamp);
    await writeFile(pj(name, ...f.geo), text + '\n');
    return f.geo.join('/');
  }
  /* 一样东西的几个文件：字（出图提示词）、场景描述（场景；geoOld 是老的 GEO 底稿）、字的批注、图、候选图、图的批注（看大图时写的） */
  function wordFiles(cat, stem, seg, img) {
    const p = cat === '关键帧' ? ['提示词', segDir(seg)] : ['提示词', '全局资产', cat], a = cat === '关键帧' ? AP.segParts(seg) : AP.catParts(cat);
    return { txt: [...p, stem + '_提示词.txt'], note: [...p, stem + '_提示词_批注.md'], geo: cat === '场景' ? [...p, stem + SCENE_DOC] : null, geoOld: cat === '场景' ? [...p, stem + SCENE_DOC_OLD] : null,
      img: img || [...a, stem + '.png'], cand: [...a, stem + '_候选.png'], imgNote: [...a, stem + '_批注.md'], shots: [...a, stem + '_批注截图'] };
  }
  /* 页面给的那张图（已经挂着的，名字不一定是「叫法.png」，比如 童爸爸_三十出头.png）：要在这一类的文件夹里 */
  function imgParts(cat, seg, file) {
    const img = AP.fromOld(str(file)).replace(/\\/g, '/').split('/').filter(Boolean);
    if (!img.length) return null;
    const dir = cat === '关键帧' ? AP.segParts(seg) : AP.catParts(cat);
    if (img.length !== dir.length + 1 || dir.some((x, i) => img[i] !== x) || !IMG_RE.test(img[img.length - 1]) || !img.every(nameOk)) throw fail('这张图不在 ' + dir.join('/') + ' 里');
    return img;
  }
  async function wordPrep(j) {
    if (!WORD_CATS.includes(j.类别)) throw fail('只出人物、道具、场景、关键帧的图');
    const p = j.参数 && typeof j.参数 === 'object' ? j.参数 : {}, img = imgParts(j.类别, j.段, p.图);
    j.文件名 = img ? stemOf(img[img.length - 1]) : j.状态名 ? str(j.名) + '_' + j.状态名 : str(j.名);
    if (!nameOk(str(j.名)) || !nameOk(j.文件名) || /_候选$/.test(j.文件名)) throw fail('名字里有不能当文件名的字');
    j.files = wordFiles(j.类别, j.文件名, j.段, img);
  }
  async function needFinal(j, flow) {   // 剧本定稿了才写字、出图（先写提示词的段：分镜定下来了才出，11-21 他定）
    const s = sceneOf(flow, j.段), sp = srcPath(j.项目, s, j.段);
    if (!s || !(await exists(sp)) || !finalOk(s, Math.floor((await fsp.stat(sp)).mtimeMs)) || (PF.isPF(s) && !s.定稿)) throw fail(PF.isPF(s) ? '分镜定下来以后才能写字、出图（初步剧本改过的，先到「提炼分镜」点「照旧」或「重新提炼」）' : '剧本定稿以后才能写字、出图');
    return s;
  }
  async function noteList(j, fields) {   // 资产清单里这一张记一笔（关键帧也记，页面照它摆 AI 核图的话）
    await updateList(j.项目, j.段, { 类别: j.类别, 名称: str(j.名), ...(j.状态名 ? { 状态名: j.状态名 } : {}), 文件: j.files.img.join('/'), 字: j.files.txt.join('/'), ...fields });
  }
  /* 出图、照批注改图：一样开一个 Codex 对话，人在里面聊，说「定稿」就换上（11-23）。资产页「用新图」「用旧图」也走它的 take、drop */
  const Draw = require('./codex-draw.js')({ fsp, pj, str, fail, retry, exists, unbom, oneLine, nowText, stampOf, stemOf, archive, writeFile, readFlow, needFinal, wordPrep, noteList, logOf, mtimeOf,
    TxtWord, handoff: (...a) => handoff(...a), withFileLocks, sha256, run, resultJson, sleep, CX, HOME, TOOLS, log, Src, FaceCard });
  Object.assign(KINDS, Draw.KINDS);
  /* 记下字、图照的是哪一句描写（11-23，公用/资产照的.js）：pairs [[项目里的路径, 照的]]，time 不给就是现在。和页面共用一把锁；页面手里那份存的时候会并进来 */
  async function noteSrc(name, pairs, time) {
    if (!Src || !pairs.length) return;
    const p = pj(name, '定稿的剧本', '流水线.json');
    await withFileLocks([p], async () => {
      const flow = JSON.parse(unbom(await fsp.readFile(p, 'utf8'))), t = time || nowText();
      let n = 0;
      for (const [file, snap] of pairs) if (snap === null ? Src.restamp(flow, file, t) : Src.record(flow, file, snap, t)) n++;   // null：照批注改的图，照的还是原来那一句
      if (n) await writeFile(p, JSON.stringify(flow, null, 2) + '\n');
    }).catch(e => log('照的哪一句没记上：' + e.message));
  }
  /* 这一场要写字、要核的几样：出场的人物、道具（全片的图），场景（全片的场景图、只用文字写的场景）。这一段文件夹里的图不走这一步。
     只用文字写、不出图的（这一场的「不出图」，公用/核心.js 的 noImg）：没图的写文字描写（只字，公用/文字描写.js），不写出图提示词；已经有字的不再写，点名的才改。旁白不算
     只：页面点名的那几样，照点名的来，原来有字的也重写（照「要求」改） */
  async function wordItems(j, flow, s) {
    const out = [], seen = new Set();
    const read = async parts => parts && (await exists(pj(j.项目, ...parts))) ? unbom(await fsp.readFile(pj(j.项目, ...parts), 'utf8')).trim() : '';
    const add = async x => {
      const f = wordFiles(x.类别, x.stem, j.段, x.图 ? x.图.split('/') : null), key = f.txt.join('/');
      if (seen.has(key)) return;
      seen.add(key);
      const imgP = pj(j.项目, ...f.img), 有图 = await exists(imgP), 有字 = await exists(pj(j.项目, ...f.txt));
      const mt = 有图 ? Math.floor((await fsp.stat(imgP)).mtimeMs) : 0;
      const 旧 = 有图 && !!Src && (!!Src.imgStale(flow, f.img.join('/'), x.类别, x.名称, mt) || Src.wordEdited(flow, f.img.join('/'), timeOf((flow.可用 || {})[f.img.join('/')]), 有字 ? await mtimeOf(pj(j.项目, ...f.txt)) : 0, mt));   // 照的描写、镜头变了，图出好以后字又改过（11-23；图比字新的不算，11-26）：不算确认过
      const 确认 = 有图 && !旧 && timeOf((flow.可用 || {})[f.img.join('/')]) + 999 >= Math.max(mt, x.描写改 || 0);
      const 写 = !!x.只 || (!有字 && !有图), 不写GEO = x.类别 === '场景' && core('noGeo')(s, x.stem);   // 不写场景描述的场景（11-17，不要GEO）：只写出图提示词
      const sd = 写 && !不写GEO ? await readSceneDoc(j.项目, f) : { text: '' };
      if (x.只字 && !写) return;   // 只用文字的已经有文字描写：没图可核，不用再写
      out.push({ 参考: [], 要求: '', ...x, f, 图: f.img.join('/'), 有图, 有字, 确认, ...(旧 ? { 旧 } : {}), 写, 不写GEO, 旧字: 写 ? await read(f.txt) : '', 旧GEO: sd.text, ...(sd.old ? { 老底稿: true } : {}) });
    };
    const entry = (k, n) => (Array.isArray(flow[k]) ? flow[k] : []).find(e => e && e.名 === n) || null;
    const body = (k, e) => k === '人物' && FaceCard && FaceCard.bodyOnly(e) ? { 只全身: true } : {};   // 成群的路人只要全身（11-26，公用/人物卡.js）
    const inGlobal = (k, g) => { const d = AP.catDir(k) + '/'; return g.startsWith(d) && !g.slice(d.length).includes('/'); };   // 人物、道具都在 资产/人物和道具，场景在 资产/场景（本层）
    if (j.只.length) {
      for (const x of j.只) {
        const e = x.类别 === '人物' || x.类别 === '道具' ? entry(x.类别, x.名称) : null, 只字 = !!TxtWord && core('noImg')(s, x.类别, x.名称) && !imgsOf(e).length;
        if (x.类别 === '人物' && isNarr(x.名称)) continue;
        let img = null;
        try { img = imgParts(x.类别, j.段, x.图); } catch (err) { continue; }
        const stem = img ? stemOf(img[img.length - 1]) : x.状态名 ? x.名称 + '_' + x.状态名 : x.名称;
        if (!nameOk(stem) || /_候选$/.test(stem)) continue;
        const 参考 = [];
        for (const g of x.参考) { const parts = g.split('/').filter(Boolean); if (parts[0] === '资产' && parts.every(nameOk) && IMG_RE.test(g) && await exists(pj(j.项目, ...parts))) 参考.push(parts.join('/')); }
        await add({ 类别: x.类别, 名称: x.名称, 状态名: x.状态名, stem, 图: img ? img.join('/') : '', 描写: e ? str(e.描写).trim() : x.文字, 描写改: e ? timeOf(e.描写改) : 0, 要求: x.要求, 参考, 提示词: x.提示词 || '', 只: true, ...(只字 ? { 只字 } : {}), ...body(x.类别, e) });
      }
      return out;
    }
    const txt = (k, n) => core('noImg')(s, k, n) ? (TxtWord ? { 只字: true } : null) : {};   // 只用文字的：写文字描写（读不了 公用/文字描写.js 就照以前跳过）
    for (const k of ['人物', '道具']) for (const n of Array.isArray(s[k]) ? s[k] : []) {
      if (k === '人物' && isNarr(n)) continue;
      const e = entry(k, n), all = imgsOf(e), mine = all.filter(g => inGlobal(k, g));
      if (mine.length) { for (const g of mine) await add({ 类别: k, 名称: n, 状态名: mine.length > 1 ? stateOfImg(n, g) : '', stem: stemOf(g), 图: g, 描写: e ? str(e.描写).trim() : '', 描写改: e ? timeOf(e.描写改) : 0, ...body(k, e) }); }
      else if (!all.length && nameOk(n) && txt(k, n)) await add({ 类别: k, 名称: n, 状态名: '', stem: n, 图: '', 描写: e ? str(e.描写).trim() : '', 描写改: e ? timeOf(e.描写改) : 0, ...txt(k, n), ...body(k, e) });
    }
    for (const g of (Array.isArray(s.场景图) ? s.场景图 : []).map(x => String(x).replace(/\\/g, '/')).filter(g => inGlobal('场景', g))) await add({ 类别: '场景', 名称: stemOf(g), 状态名: '', stem: stemOf(g), 图: g, 描写: '' });
    for (const t of (Array.isArray(s.场景文字) ? s.场景文字 : []).map(str).filter(Boolean)) { const st = sceneStem(t); if (st && txt('场景', st)) await add({ 类别: '场景', 名称: st, 状态名: '', stem: st, 图: '', 描写: t.trim(), ...txt('场景', st) }); }
    return out;
  }
  function otherScenes(flow, s, items) {   // 别的场也用这几样的：剧本定稿了的一起照顾到，没定稿的只预留
    const lines = [];
    for (const x of Array.isArray(flow.场) ? flow.场 : []) {
      if (!x || x === s || !x.定稿) continue;
      const uses = items.filter(it => it.类别 === '人物' || it.类别 === '道具' ? (x[it.类别] || []).includes(it.名称)
        : it.类别 === '场景' ? (x.场景图 || []).some(g => String(g).replace(/\\/g, '/') === it.图) || (x.场景文字 || []).some(t => sceneStem(t) === it.名称) : false);
      if (uses.length) lines.push('第' + x.段 + '段（' + (x.剧本定稿 ? '剧本定稿了' : '剧本还没定稿，只预留') + '）用到：' + [...new Set(uses.map(it => it.名称))].join('、') + '。这一段主要表达：' + (oneLine(x.表达) || '（没写）').slice(0, 200));
    }
    return lines.join('\n') || '（没有别的段用到这几样）';
  }
  /* 写字的回复：一样一节，【类别｜名称】或【类别｜名称｜状态】开头，里面「要撑住：」「核图：」「场景描述：」「出图提示词：」（老任务书要的「GEO底稿：」照认） */
  function wordSecs(text) {
    const t = text.replace(/\r\n/g, '\n').replace(/^\s*```.*$/gm, ''), re = /^[ \t]*【(人物|道具|场景|关键帧)｜([^｜】\n]+)(?:｜([^】\n]+))?】[ \t]*$/gm;
    const heads = [...t.matchAll(re)];
    return heads.map((m, i) => {
      const part = t.slice(m.index + m[0].length, i + 1 < heads.length ? heads[i + 1].index : t.length), v = {};
      let cur = null;
      for (const l of part.split('\n')) {
        const k = /^\s*(要撑住|核图|替人定的|场景描述|GEO底稿|出图提示词|文字描写)[：:]\s*(.*)$/.exec(l);   // 文字描写：只用文字写的那几样（11-17）
        if (k) { cur = k[1]; v[cur] = k[2] ? [k[2]] : []; } else if (cur) v[cur].push(l);
      }
      for (const k of Object.keys(v)) v[k] = v[k].join('\n').trim();
      return { 类别: m[1], 名称: m[2].trim(), 状态名: (m[3] || '').trim(), v };
    });
  }
  /* 批准出片时记一笔：那一回用的是哪一版提示词（11-14 和 Codex 定的：样片是不是旧的，照提交时的版本算，不照样片下载下来的时间）。
     记在 资产/第N段_出片记录.json（工具文件，照 AGENTS.md 放 资产 根目录） */
  async function noteShot(j) {
    try {
      const pname = core('taskVp')(str(j.名)), pp = pj(j.项目, '提示词', segDir(j.段), pname), rec = pj(j.项目, '资产', segDir(j.段) + '_出片记录.json');
      let cur = { 说明: '流水线每回批准出片记一笔（页面只读）：时间、哪一条提示词、那时候提示词文件的修改时间。样片是不是旧的照它算。', 记录: [] };
      try { const t = JSON.parse(unbom(await fsp.readFile(rec, 'utf8'))); if (t && Array.isArray(t.记录)) cur = t; } catch (e) { /* 还没有 */ }
      cur.记录.push({ 时间: nowText(), 提示词: pname, 提示词时间: (await exists(pp)) ? Math.floor((await fsp.stat(pp)).mtimeMs) : 0, 任务书: str(j.名) });
      cur.记录 = cur.记录.slice(-200);
      await writeFile(rec, JSON.stringify(cur, null, 2) + '\n');
    } catch (e) { log('出片记录没记上：' + e.message); }
  }
  Object.assign(KINDS, {
    写字: {
      title: j => '写出图提示词 · ' + (j.只名 || '第' + j.段 + '段'), need: ['段'], key: j => j.段 + '/' + (j.只名 || '*'),
      async prep(j) {
        const p = j.参数 && typeof j.参数 === 'object' ? j.参数 : {}, raw = Array.isArray(p.只) ? p.只 : [];
        j.只 = raw.slice(0, 12).map(x => ({ 类别: str(x && x.类别), 名称: str(x && x.名称).trim(), 状态名: str(x && x.状态名).trim(), 图: str(x && x.图), 文字: str(x && x.文字).trim().slice(0, 600),
          要求: str(x && x.要求).trim().slice(0, 1500), 参考: (Array.isArray(x && x.参考) ? x.参考 : []).map(g => str(g).replace(/\\/g, '/')).slice(0, 8),
          提示词: x && x.类别 === '关键帧' && RE_VP.test(str(x.提示词)) && nameOk(str(x.提示词)) ? str(x.提示词) : '' }))   // 关键帧对着哪一条视频提示词（提示词那一步点的）
          .filter(x => WORD_CATS.includes(x.类别) && nameOk(x.名称) && (!x.状态名 || nameOk(x.状态名)));
        if (raw.length && !j.只.length) throw fail('要写字的那几样，名字不对');
        j.只名 = j.只.map(x => x.名称 + (x.状态名 ? '（' + x.状态名 + '）' : '')).join('、').slice(0, 60);
      },
      async book(j) {
        const flow = await readFlow(j.项目), s = await needFinal(j, flow), items = await wordItems(j, flow, s);
        if (!items.length) throw fail('这一段没有要写的（只用文字写的已经有文字描写；这一段文件夹里的图不走这一步）');
        j.items = items;
        if (Src) for (const x of items) if (x.写 && !x.只字) x.照 = Src.nowOf(flow, x.类别, x.名称);   // 字照的是这会儿的哪一句（11-23）：写好了记下
        j.images = [...items.filter(x => x.有图).map(x => pj(j.项目, ...x.图.split('/'))), ...items.flatMap(x => x.参考.map(g => pj(j.项目, ...g.split('/'))))];
        const geoW = items.some(x => x.写 && x.类别 === '场景' && !x.不写GEO), noGeoW = items.some(x => x.写 && x.不写GEO && !x.只字);   // 有没有要写场景描述的场景、有没有不写的（只用文字的本来就不写）
        let kfRatio = '横幅 16:9';   // 关键帧照这个项目出片的画面比例画（11-30 起能出竖屏：出片设置里的「比例」）；人物、道具、场景是参考图，照旧
        try { const st = JSON.parse(unbom(await fsp.readFile(pj(j.项目, '资产', '出片设置.json'), 'utf8'))); if (str(st.比例) === '9:16') kfRatio = '竖幅 9:16'; } catch (e) { /* 没有出片设置：横屏 */ }
        const RULE = { 人物: FaceCard ? FaceCard.RULE : '人物：定妆照，画面里只有这一个人，正面全身站立，头到脚完整入画，竖幅 2:3，纯中灰色摄影棚背景；分「长相」「姿势」「穿着」「质感」几小段写；长相普通，不是明星脸，不是任何真人的肖像。',
          道具: '道具：画面里只有这一件道具，完整入画，四周留一点空，横幅 16:9，干净的中灰色背景或它平常所在的简单环境；写清结构、材质、颜色、新旧；有状态的画那个状态。',
          场景: '场景：空镜，横幅 16:9，不出现有名有姓的人物；写清是什么时候、在哪、有什么、各在哪、光从哪来。' + (geoW ? '先照 scene-desc 写场景描述（方向、锚点、要用的场地三行，只写空镜；有图的指着图定方向，还没图的先定方向），出图提示词照它写：画面里远处、近处、左边、右边各是什么，锚点和点了名的场地各在哪，两边对得上。' + (noGeoW ? '标了「不写场景描述」的不写，直接写出图提示词。' : '') : ''),
          关键帧: '关键帧：这一条视频里某一刻的画面（要求里写着是哪一刻），' + kfRatio + '；人物、道具、场景的样子照给的参考图，正文里用「图1」「图2」……指它们，长相衣着不再用字描一遍；写清这一刻谁在哪、在做什么、朝哪、镜头从哪拍、光从哪来；画动着的那一刻，别画成摆拍。' };
        const cats = [...new Set(items.filter(x => x.写 && !x.只字).map(x => x.类别))], tcats = [...new Set(items.filter(x => x.写 && x.只字).map(x => x.类别))];   // tcats：只用文字、写文字描写的（11-17）
        const tag = x => '【' + x.类别 + '｜' + x.名称 + (x.状态名 ? '｜' + x.状态名 : '') + '】';
        const line = x => '- ' + tag(x) + [x.描写 ? '描写：' + x.描写 : '', x.只字 ? '' : x.有图 ? '有图：' + x.图 + '（' + (x.确认 ? '人确认过可用' : x.旧 ? '这张图照的是原来的描写、镜头，还没重画' : '人还没确认') + '）' : '还没有图',
          x.写 ? (x.只字 ? '只用文字，不出图：要写文字描写' : '要写字' + (x.不写GEO ? '（不写场景描述）' : '')) + (x.旧字 ? '（原来的字在最后，照要求改）' : '') : '不用写字', x.只全身 ? '只要全身（成群的路人：照旧出定妆照，不出人物卡）' : '', x.提示词 ? '是「' + x.提示词 + '」这一条视频里的一刻（这一条的提示词在下面）' : '', x.要求 ? '要求：' + x.要求 : '', x.参考.length ? '参考图：' + x.参考.map((g, i) => '图' + (i + 1) + '＝' + g).join('、') : ''].filter(Boolean).join('；');
        const olds = items.filter(x => x.写 && (x.旧字 || x.旧GEO)).map(x => '### ' + tag(x) + '\n' + (x.旧GEO ? (x.老底稿 ? '原来的 GEO 底稿（老格式，已经不用：只取里面的方向、固定的东西、各场地在哪，照 scene-desc 重写成场景描述）：\n' : '原来的场景描述：\n') + x.旧GEO + '\n\n' : '') + (x.旧字 ? '原来的字：\n' + x.旧字 : ''));
        const vps = [];   // 关键帧对着的那几条视频提示词：照它的分镜定这一刻
        for (const n of [...new Set(items.map(x => x.提示词).filter(Boolean))]) {
          const p = pj(j.项目, '提示词', segDir(j.段), n);
          if (await exists(p)) vps.push('### ' + n + '\n' + unbom(await fsp.readFile(p, 'utf8')).trim().slice(0, 8000));
        }
        return ['# 任务：写字（资产图的出图提示词' + (tcats.length ? '；只用文字的写文字描写' : '') + '），核一遍已经有的图', '','今天 ' + today() + '。这是一个 AI 短视频项目，流程是「字先定，图后出」：这一段的剧本定稿了，你先给要用的东西写字，人看过、批过，再照字出图。',
          '', '## 每一样要做的',
          '1. 要撑住：这一段的戏要它做到什么（谁要看得见谁、人往哪走、东西怎么用、在哪儿、什么时候），一两句，只写剧本里有的。「别的段」里剧本定稿了的也用它，一起照顾到；没定稿的不管。',
          '2. 有图的：图已经让你看过了，核它撑不撑得住：写「核图：撑得住」，或者「核图：撑不住：缺什么、哪里不对」，一句话。人确认过的图，没有大问题就算撑得住。',
          '3. 标了「要写字」的：写出图提示词，画面照下面「出图规矩」。原来有字的，照「要求」改，没说到的地方别动。剧本没写到的样子、布局，你出主意' + (geoW ? '（场景的方向、锚点是你定的，也列进来）' : '') + '，在「替人定的」里一处一行列出来，人会一条一条看。',
          '4. 只写画面里有的东西，不写「没有什么」。真人写实的电影剧照质感，不要 AI 明信片感；先想清楚合不合理：东西摆在哪、光从哪来。年代、地方、颜色基调和全片对得上。',
          ...(tcats.length ? ['5. ' + TxtWord.ASK] : []),
          ...(cats.length ? ['', '## 出图规矩', ...cats.map(c => RULE[c])] : []),
          ...(tcats.length ? ['', '## 文字描写规矩（只用文字的）', ...tcats.map(c => TxtWord.RULE[c])] : []),
          '', '## 回复的格式（一样一节，标记照抄，名字一个字不改）', ...(cats.length || !tcats.length ? ['【人物｜童爸爸】', '要撑住：……', '核图：撑得住', '替人定的：', '……（剧本没写、你替人定的样子，一处一行，几个字说清；都照剧本写的就不写这一项）', '出图提示词：', '……（正文，可以几段）', '【场景｜面摊】', '要撑住：……', '场景描述：', '方向：……', '锚点：……', '要用的场地：……', '出图提示词：', '……'] : []),
          ...(tcats.length ? ['【道具｜竹棍】', '要撑住：……', '替人定的：', '……', '文字描写：', '……（正文，一段）'] : []),
          '没有图的不写「核图」；不用写字的不写「替人定的」「场景描述」「出图提示词」；' + (tcats.length ? '只用文字的写「文字描写」，不写「出图提示词」「场景描述」；' : '') + (noGeoW ? '标了「不写场景描述」的场景不写「场景描述」这一项；' : '') + '道具有状态的，标记写成【道具｜名字｜状态】。不要开场白和总结。',
          '', '## 要写的这几样', ...items.map(line),
          '', '## 全片的设定', settingText(flow), await lookPart(j.项目, flow, null, '图', '全片的光影总基调'),
          '', '## 这一段：第' + j.段 + '段｜' + (str(s.名).trim() || '（没起名）'), sceneText(flow, s),
          '', '## 这一段定稿的剧本', await docText(srcPath(j.项目, s, j.段)),
          '', '## 别的段', otherScenes(flow, s, items),
          ...(vps.length ? ['', '## 关键帧对着的视频提示词（照它的分镜定是哪一刻、画面里有什么）', ...vps] : []),
          ...(olds.length ? ['', '## 原来的字（要改的那几样）', ...olds] : []),
          ...(geoW ? ['', '## scene-desc 技能（场景照它写场景描述）', await sceneSkill()] : []), TAIL].join('\n');
      },
      async apply(j, text) {
        const secs = wordSecs(text), stamp = stampOf(), 产出 = [], done = [], miss = [], bad = [], wrote = [];
        if (!secs.length) throw fail('AI 没按要的格式回（要【人物｜名字】这样一样一节）');
        for (const x of j.items) {
          const sec = secs.find(g => g.类别 === x.类别 && g.名称 === x.名称 && g.状态名 === (x.状态名 || '')) || secs.find(g => g.类别 === x.类别 && g.名称 === x.名称);
          if (!sec) { miss.push(x.名称); continue; }
          const v = sec.v, 撑 = oneLine(v.要撑住), 核 = x.有图 ? oneLine(v.核图) : '';
          if (x.有图 && /撑不住/.test(核)) bad.push(x.名称);
          if (x.写) {
            const word = str(x.只字 ? v.文字描写 || v.出图提示词 : v.出图提示词).trim();   // 只用文字的写的是「文字描写」
            if (word.length < (x.只字 ? 10 : 40)) miss.push(x.名称 + '（字太短）');
            else {
              const head = [...x.参考.map((g, i) => '图' + (i + 1) + '：' + pj(j.项目, ...g.split('/')) + '（' + stemOf(g) + '）'),
                '用途：' + (x.只字 ? TxtWord.purpose(x.类别, x.名称, x.状态名) : x.类别 === '关键帧' ? '第' + j.段 + '段' + (x.提示词 ? '「' + x.提示词 + '」' : '') + '的关键帧' :x.类别 + '「' + x.名称 + '」' + (x.状态名 ? '（' + x.状态名 + '）' : '') + '的定妆图，各段照它的样子'), ...(撑 ? ['要撑住：' + 撑] : []), '提示词'];
              await archive(j.项目, x.f.txt, stamp);
              await writeFile(pj(j.项目, ...x.f.txt), head.join('\n') + '\n' + word + '\n');
              产出.push(x.f.txt.join('/'));
              if (x.照) wrote.push([x.f.txt.join('/'), x.照]);
              const geo = str(v.场景描述 || v.GEO底稿).trim();
              if (x.f.geo && !x.不写GEO && geo.length > 40) 产出.push(await putSceneDoc(j.项目, x.f, geo, stamp));
              done.push(x.名称 + (x.状态名 ? '（' + x.状态名 + '）' : ''));
            }
          }
          await updateList(j.项目, j.段, { 类别: x.类别, 名称: x.名称, ...(x.状态名 ? { 状态名: x.状态名 } : {}), 文件: x.图, ...(x.写 || x.有字 ? { 字: x.f.txt.join('/') } : {}), ...(x.提示词 ? { 提示词: x.提示词 } : {}),
            状态: x.有图 ? (x.确认 ? '有了' : '待过目') : '字等你批', 要撑住: 撑, 核图: 核, ...(x.有图 ? { 核图时间: await mtimeOf(pj(j.项目, ...x.图.split('/'))) } : {}),
            ...(x.写 ? { 替人定的: str(v.替人定的).split('\n').map(l => l.replace(/^[-·•\d.、\s]+/, '').trim()).filter(Boolean).slice(0, 12) } : {}), _log: logOf(j, x.写 ? (x.旧字 ? '照要求改字' : '写字') : '核图') });
        }
        if (!done.length && j.items.every(x => x.写)) throw fail('一样都没写成：' + miss.join('、'));
        await noteSrc(j.项目, wrote);
        return { 结果: (done.length ? '字写好了：' + done.join('、') + '，到' + (j.items.every(x => x.类别 === '关键帧') ? '提示词' : '资产') + '那一步批' : '核过了') + (bad.length ? '；AI 说撑不住：' + bad.join('、') : '') + (miss.length ? '；没写成：' + miss.join('、') : ''),
          产出: [...产出, '资产/' + segDir(j.段) + '_资产清单.json'] };
      },
    },
    按批注改字: {
      title: j => '按批注改出图提示词 · ' + j.名, need: ['段'], key: j => j.字.join('/'), file: j => j.字.join('/'),
      async prep(j) {
        const p = j.参数 && typeof j.参数 === 'object' ? j.参数 : {}, parts = str(p.字).replace(/\\/g, '/').split('/').filter(Boolean);
        const okDir = (parts.length === 4 && parts[0] === '提示词' && parts[1] === '全局资产' && ['人物', '道具', '场景'].includes(parts[2])) || (parts.length === 3 && parts[0] === '提示词' && parts[1] === segDir(j.段));
        if (!okDir || !parts.every(nameOk) || !/_提示词\.txt$/.test(parts[parts.length - 1])) throw fail('这份字不在资产提示词该在的地方');
        j.字 = parts; j.名 = parts[parts.length - 1].replace(/_提示词\.txt$/, '');
        j.注 = [...parts.slice(0, -1), j.名 + '_提示词_批注.md'];
        j.geo = parts.length === 4 && parts[2] === '场景' ? [...parts.slice(0, -1), j.名 + SCENE_DOC] : null; j.geoOld = j.geo ? [...parts.slice(0, -1), j.名 + SCENE_DOC_OLD] : null;
        if (!(await exists(pj(j.项目, ...j.字)))) throw fail('字不在了');
        if (!(await exists(pj(j.项目, ...j.注)))) throw fail('还没写批注');
      },
      async book(j) {
        const read = async parts => unbom(await fsp.readFile(pj(j.项目, ...parts), 'utf8')).trim();
        const s = j.geo ? sceneOf(await readFlow(j.项目), j.段) : null, off = !!s && core('noGeo')(s, j.名);   // 这一段标了不写场景描述（11-17，不要GEO）：只改字
        const word = await read(j.字), note = await read(j.注), sd = j.geo && !off ? await readSceneDoc(j.项目, j) : { text: '' }, geo = sd.text;
        j.旧字 = word; j.旧GEO = geo;
        const tx = !!TxtWord && TxtWord.isTxt(word);   // 只用文字、不出图的文字描写（11-17）
        return ['# 任务：按批注改' + (tx ? '文字描写（只用文字写、不出图的）' : '一张图的字（出图提示词）'), '', '今天 ' + today() + '。这是一个 AI 短视频项目。下面是' + (tx ? '一样东西的文字描写（写视频提示词时照它写）' : '一张图的字') + (geo ? '和它的场景描述' + (sd.old ? '（老格式的 GEO 底稿）' : '') : '') + '，和人写的批注。请照批注改。',
          '', '## 要求', '1. 只改批注说到的地方，别的一个字都不动（开头「图1：」「用途：」「要撑住：」「提示词」这几行也照抄，批注说到的除外）。', '2. 批注把原文抄下来改过的，照抄批注，不要再润色。', '3. 批注是提要求的，照要求改这一处，改动尽量小。',
          ...(geo ? ['4. 这是场景：批注说到方向、锚点、场地在哪的，场景描述和字一起改，两边对得上。' + (sd.old ? '场景描述现在是老格式的 GEO 底稿：要改它，就照 scene-desc 整份重写成方向、锚点、要用的场地三行，事实照原来的。' : '')] : []),
          '5. 回复照这个样子：', '【字】', '（改好的整份字，从第一行起）', ...(geo ? ['【场景描述】', '（改好的整份场景描述；没改就原样抄）'] : []),
          '', '## 原来的字', word, ...(geo ? ['', '## 原来的场景描述', geo] : []), '', '## 批注', note, ...(geo ? ['', '## scene-desc 技能（场景描述照它写）', await sceneSkill()] : []), TAIL].join('\n');
      },
      async apply(j, text) {
        const t = text.replace(/\r\n/g, '\n'), a = t.indexOf('【字】'), g = t.indexOf('【场景描述】');
        if (a < 0) throw fail('AI 没按要的格式回（要【字】那一块）');
        const word = body(t.slice(a + 3, g > a ? g : undefined)), geo = g > a ? body(t.slice(g + 6)) : '';
        if (word.length < 40) throw fail('AI 改出来的字太短了');
        const stamp = stampOf(), 产出 = [];
        if (word !== j.旧字) { await archive(j.项目, j.字, stamp); await writeFile(pj(j.项目, ...j.字), word + '\n'); 产出.push(j.字.join('/')); }
        if (j.geo && j.旧GEO && geo.length > 40 && geo !== j.旧GEO) 产出.push(await putSceneDoc(j.项目, j, geo, stamp));
        await archive(j.项目, j.注, stamp);
        const need = /^要撑住[：:]\s*(.+)$/m.exec(word.split(/^提示词$/m)[0] || '');
        await logWord(j, j.字.join('/'), '按批注改字', need ? { 要撑住: oneLine(need[1]) } : null);
        return { 结果: 产出.length ? '字照批注改好了，回资产那一步看' : 'AI 看了批注，说不用改（批注收进历史记录了）', 产出 };
      },
    },
    核GEO: {
      title: j => '照图核场景描述 · ' + j.名, need: ['段'], key: j => j.名,   // 任务名「核GEO」是老叫法
      async prep(j) {
        const p = j.参数 && typeof j.参数 === 'object' ? j.参数 : {};
        j.类别 = '场景';
        const img = imgParts('场景', j.段, p.图);
        if (!img) throw fail('没说核哪一张场景图');
        j.名 = stemOf(img[img.length - 1]); j.files = wordFiles('场景', j.名, j.段, img);
        if (!(await readSceneDoc(j.项目, j.files)).text) throw fail('这张场景图还没有场景描述');
      },
      async book(j) {
        const flow = await readFlow(j.项目), img = j.files.img.join('/');
        j.images = [pj(j.项目, ...j.files.img)];
        const sd = await readSceneDoc(j.项目, j.files);
        j.旧GEO = sd.text;
        const users = (Array.isArray(flow.场) ? flow.场 : []).filter(x => x && (x.场景图 || []).some(g => String(g).replace(/\\/g, '/') === img));
        let script = '';
        try { script = await docText(srcPath(j.项目, sceneOf(flow, j.段), j.段)); } catch (e) { /* 读不了就不带 */ }
        return ['# 任务：场景图确认了，照图把场景描述再核一遍', '', '今天 ' + today() + '。这是一个 AI 短视频项目。这张场景图人已经确认可用了（图已经让你看过）。场景描述（方向、锚点、要用的场地）是出图前写的，现在照图核：图里远处、近处、左边、右边各是什么，锚点在哪，点了名的场地各在哪，都以图为准。各段写视频提示词时，场景照这份描述写。',
          '', '## 要求（先判断要不要改，要改才改）',
          '1. 先判断：拿场景描述一句一句对图，只看方向、锚点、点了名的场地在哪、有没有。颜色、新旧、质感、摆的小东西不算；看不清、说不准的也不算对不上。',
          '2. 都对得上：【不一样的地方】只写「对得上」，【场景描述】只写「不用改」，什么都不动。',
          '3. 有对不上的才改：照 scene-desc，只改对不上的那几句，改成图上的样子，别的一个字不动；描述里点了名、图上没画出来的场地，留着别删，在【不一样的地方】里写明。' + (sd.old ? '现在这份是老格式的 GEO 底稿：要改就照 scene-desc 整份重写成方向、锚点、要用的场地三行，事实照图。' : ''),
          '4. 看下面用到这张图的戏，判断这些对不上的地方会不会影响走位、谁看得见谁、剧情。会影响的写「要：……」，不影响写「不用」。',
          '5. 回复只有三块，按这个顺序：', '【不一样的地方】', '（一处一行，大白话；都对得上就只写「对得上」）', '【要不要拿回去批图】', '（「不用」，或者「要：……」）', '【场景描述】', '（有对不上的：改好的整份场景描述；都对得上：只写「不用改」）',
          '', '## 原来的场景描述' + (sd.old ? '（老格式的 GEO 底稿）' : ''), j.旧GEO, '', '## 用到这张图的段', users.map(x => '第' + x.段 + '段：' + (oneLine(x.表达) || '（没写表达）')).join('\n') || '（只有这一段）',
          ...(script ? ['', '## 第' + j.段 + '段定稿的剧本', script] : []), '', '## scene-desc 技能', await sceneSkill(), TAIL].join('\n');
      },
      async apply(j, text) {   // 11-14 他要的：先判断要不要改，要改才改。AI 说对得上，场景描述一个字不动（以前它回的只要和原来不一样就盖上去）
        const t = text.replace(/\r\n/g, '\n'), tags = ['【不一样的地方】', '【要不要拿回去批图】', '【场景描述】'], pos = tags.map(x => t.indexOf(x));
        if (pos.some(i => i < 0)) throw fail('AI 没按要的格式回（要【不一样的地方】【要不要拿回去批图】【场景描述】三块）');
        const part = k => { const ends = pos.filter(x => x > pos[k]); return body(t.slice(pos[k] + tags[k].length, ends.length ? Math.min(...ends) : undefined)); };
        const diff = part(0).split('\n').map(x => x.replace(/^[-·•\d.、\s]+/, '').trim()).filter(Boolean), back = oneLine(part(1)), geo = part(2);
        const 产出 = [], same = !diff.length || (diff.length === 1 && /对得上/.test(diff[0])), need = !same && /^要/.test(back);
        const fixed = !same && geo.length > 40 && !/^不用改/.test(geo) && geo !== j.旧GEO;
        if (fixed) 产出.push(await putSceneDoc(j.项目, j.files, geo));
        const n = diff.length, 事 = same ? '照图核场景描述：对得上，没改' : fixed ? '照图核场景描述：' + n + ' 处对不上，改了' : '照图核场景描述：' + n + ' 处对不上，没改';
        await updateList(j.项目, j.段, { 类别: '场景', 名称: j.名, 文件: j.files.img.join('/'), 核GEO: same ? '对得上' : diff.join('；').slice(0, 600) + (fixed ? '' : '（AI 没给改好的场景描述，没改）'), 拿回去批图: need ? back.replace(/^要[：:]?/, '').trim() || '要' : '', 核GEO时间: nowText(), _log: logOf(j, 事) });
        return { 结果: same ? '照图核过场景描述：对得上，没动' : fixed ? '照图核过场景描述：' + n + ' 处对不上，照图改了（改之前的那一版收进历史记录）' + (need ? '。有影响走位、视线的，先去批图' : '') : '照图核过场景描述：' + n + ' 处对不上，可 AI 没给改好的，没动', 产出 };
      },
    },
    影响清单: {
      title: j => '改了剧本，看哪几条提示词要再看 · 第' + j.段 + '段', need: ['段'],
      async book(j) {
        const flow = await readFlow(j.项目), s = await needFinal(j, flow), p = j.参数 && typeof j.参数 === 'object' ? j.参数 : {}, since = timeOf(p.上回);
        const hdir = pj(j.项目, '历史记录', '定稿的剧本', segDir(j.段)), re = new RegExp('^' + segDir(j.段) + '_剧本__(\\d{4})(\\d{2})(\\d{2})-(\\d{2})(\\d{2})(\\d{2})(_\\d+)?\\.docx$');
        const olds = (await fsp.readdir(hdir).catch(() => [])).map(n => { const m = re.exec(n); return m ? { n, t: Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6]) } : null; }).filter(Boolean).sort((a, b) => a.t - b.t);
        const pick = (since ? olds.find(x => x.t + 999 >= since) : null) || olds[olds.length - 1];   // 上回定稿以后头一回改的时候存下来的那一份，就是上回定稿的样子
        if (!pick) throw fail('历史记录里找不到改之前的剧本，没法比');
        j.依据 = pick.n;
        const before = await docText(path.join(hdir, pick.n)), after = await docText(scriptPath(j.项目, j.段));
        const pdir = pj(j.项目, '提示词', segDir(j.段)), names = vpLatest(await fsp.readdir(pdir).catch(() => [])).sort();   // 改过几版的只看最新那一版
        j.提示词 = names;
        const texts = [];
        for (const n of names) texts.push('### ' + n + '\n' + unbom(await fsp.readFile(path.join(pdir, n), 'utf8')).trim().slice(0, 3000));
        return ['# 任务：剧本改了，看影响到哪些', '', '今天 ' + today() + '。这是一个 AI 短视频项目。这一段的剧本改过、又定稿了。下面是改之前和改之后的剧本，还有这一段已经写好的视频提示词。请列出哪几条要再看、为什么；没受影响的不列（资产不用管：图照的描写变了，流水线自己会标）。',
          '', '## 要求', '1. 哪几条提示词写的戏和新剧本对不上，说清是哪几镜、为什么。', '2. 拿不准的也列上，为什么里写「拿不准」。只看改了的地方，别把没改的戏也列进来。',
          '3. 回复一段 JSON，像这样：', '{"总": "一两句话说这次改了什么", "提示词": [{"文件": "视频提示词.txt", "为什么": "……"}]}', '提示词「文件」照下面的名字抄。',
          '', '## 改之前的剧本（' + pick.n + '）', before, '', '## 改之后的剧本', after, '', '## 这一段的提示词', texts.join('\n\n') || '（还没写）', TAIL].join('\n');
      },
      async apply(j, text) {
        const got = jsonIn(text);
        const 提示词 = (Array.isArray(got.提示词) ? got.提示词 : []).map(x => ({ 文件: str(x && x.文件).trim(), 为什么: oneLine(x && x.为什么) })).filter(x => j.提示词.includes(x.文件));
        const rel = ['定稿的剧本', segDir(j.段), segDir(j.段) + '_影响清单.json'];
        await writeFile(pj(j.项目, ...rel), JSON.stringify({ 说明: '剧本重新定稿以后 AI 列的影响清单（页面只读）：哪几条提示词要再看、为什么；没列上的照旧。资产不归它管（图照的描写变了，流水线自己标）。', 时间: nowText(), 上回: str((j.参数 || {}).上回), 依据: '历史记录/定稿的剧本/' + segDir(j.段) + '/' + j.依据, 渠道: j.渠道, 总: oneLine(got.总), 提示词 }, null, 2) + '\n');   // 上回：上回定稿的时间（没列上的提示词，页面照它算没受影响）
        return { 结果: '影响清单列好了：提示词 ' + 提示词.length + ' 条要再看', 产出: [rel.join('/')] };
      },
    },

    /* ---------- 工序四：提示词 ---------- */
    写提示词: {
      title: j => '写提示词 · 第' + j.段 + '段 ' + vpLabel(j), need: ['段'], key: j => j.段 + '/' + j.名, file: j => j.段 + '/' + j.名,
      /* 这一条写哪段戏：11-16 他定，写的时候勾镜头表里的镜头，名字就是镜头号（1-5.txt），只写勾的那几个镜头，别的条附在后面好接上。
         老稿（视频提示词.txt……）照 11-15 的：人没写就写这一场整段，别的条不附；写了哪段（老请求带着段落范围的也一样）就只写那段。
         me：第几条；others：这一场别的条 [{ f, no, text }]；shots：勾的镜头号 [1, 2, 3]。给 { text：任务书里说范围的那几句, others：要附上的别的条 } */
      scope(me, others, what, shots) {
        const no = shots ? '拍镜头 ' + shots.join('、') + ' 的一条' : me ? '第 ' + me + ' 条' : '其中一条';
        if (!shots && !what) return { text: '这一份是' + no + '，写这一段的整段戏，从开头写到结尾。一条视频一般 15 秒、最长 30 秒。', others: [] };
        const where = shots ? '这一条只写镜头表里镜头 ' + shots.join('、') + ' 的戏，别的镜头留给别的条，不要写进来。' + (what ? '人另外交代：' + what + '。' : '')
          : '这一条写这段戏：' + what + '。别的戏留给别的条，不要写进来。';
        return { text: '这一段的戏分几条写由人定，这一份是' + no + (others.length ? '，这一段另外还有 ' + others.length + ' 条（附在后面，接头处要接得上）' : '') + '。' + where + '一条视频一般 15 秒、最长 30 秒，装不下的戏留给下一条。', others };
      },
      async prep(j) {
        if (!nameOk(str(j.名)) || !RE_VP.test(j.名) || vpVer(j.名)) throw fail('提示词的文件名要是镜头号，像「1-5.txt」「4-9.txt」');
        if (await exists(vpPath(j))) throw fail('这份提示词已经存在，请打开接着写；AI 初稿不会覆盖它');
        if (j.白模) {   // 这一条要挂的白模：只认这一段文件夹（含下一层）里的视频
          const f = str(j.白模).replace(/\\/g, '/'), q = f.split('/');
          if (!AP.inSeg(f, j.段) || AP.placeOf(f).depth > 1 || !VIDEO_RE.test(f) || q.some(x => !nameOk(x)) || !(await exists(pj(j.项目, ...q)))) throw fail('白模要是 ' + AP.segDir(j.段) + ' 里的视频');
          j.白模 = f;
        }
        if (j.关键帧 != null) {   // 这一条要挂的关键帧：只认这一段文件夹（含下一层）里的图，照页面排好的先后
          if (!Array.isArray(j.关键帧) || j.关键帧.length > 30) throw fail('关键帧的清单不对');
          const out = [];
          for (const x of j.关键帧) {
            const f = str(x).replace(/\\/g, '/'), q = f.split('/');
            if (!AP.inSeg(f, j.段) || AP.placeOf(f).depth > 1 || !IMG_RE.test(f) || q.some(y => !nameOk(y)) || !(await exists(pj(j.项目, ...q)))) throw fail('关键帧要是 ' + AP.segDir(j.段) + ' 里的图');
            if (!out.includes(f)) out.push(f);
          }
          j.关键帧 = out;
        }
        if (j.台词 && !Tai.kindOfJob(j)) throw fail('台词写法只有对话、唱歌两种');   // 台词写法（11-30）
        if (Tai.kindOfJob(j) && Array.isArray(j.关键帧) && j.关键帧.length > 1) throw fail('台词写法只挂首帧：关键帧只留接上一条的那一张');
      },
      async book(j) {
        const flow = await readFlow(j.项目), s = sceneOf(flow, j.段), sp = srcPath(j.项目, s, j.段);
        const tai = Tai.kindOfJob(j);   // 台词写法（11-30）：对话、唱歌，不是给 ''
        if (!s) throw fail('流水线里没有第' + j.段 + '段');
        if (!(await exists(sp))) throw fail(PF.isPF(s) ? '要先有初步剧本，才能写提示词' : '要先有定稿的剧本，才能写提示词');
        if (!SB) throw fail('读不了 公用/关键帧绑定.js');
        const ps = parasOf(s), nos = ps.map(x => x.号), pa = Array.isArray(j.段落) && j.段落.length === 2 ? j.段落 : null;   // 段落：老请求带着的范围 [从, 到]（第几行）
        const code = vpCode(str(j.名)), ex = code ? SB.expand(code, nos) : null;   // 名字就是镜头号（11-16），照镜头表的固定号认：1-5 是镜头表里从镜头1 到镜头5 那几行
        if (ex && (ex.missing.length || !ex.nos.length)) throw fail('镜头表里没有镜头 ' + (ex.missing.join('、') || code) + '（现在的镜头表：' + (nos.join('、') || '空的') + '）');
        const shots = ex ? ex.nos : pa && pa[1] >= pa[0] ? nos.slice(pa[0] - 1, pa[1]) : null;
        if (!ex && pa && shots.length !== pa[1] - pa[0] + 1) throw fail('镜头表只有 ' + ps.length + ' 个镜头');
        const binds = SB.bindsOf(s);
        const assets = sceneImgs(flow, s).map(x => x.行);
        const scriptTx = await docText(sp), narr = !!Voice && (Voice.narrates(scriptTx) || (s.人物 || []).some(isNarr));   // 剧本里有旁白（11-17）
        const vo = await voiceAssets(j.项目, s, flow, narr);   // 出场人物指定的音色（11-15）、旁白的（11-17）
        for (const v of vo) assets.push(v.line);
        const txts = await txtsOf(j, flow, s);
        if (j.白模) assets.push('白模视频（这一条要挂，写成 @视频1）：' + j.白模);
        const frames = Array.isArray(j.关键帧) ? j.关键帧 : [];
        frames.forEach((f, i) => assets.push('关键帧（这一条要挂，第 ' + (i + 1) + ' 张' + (binds[f] ? '，镜头表' + SB.say(binds[f], s.段落) : '') + '）：' + f));
        j.assets = assets.map(x => x.split('：').pop());
        const look = await lookPart(j.项目, flow, s, '写', '全片的光影总基调（【基础设定】的影像风格、光色基调照它写）'), lessons = await lessonsOf(), gp = await geoPart(j, s.场景图, s), bm = await bmPart(j, j.白模 ? [{ ref: '@视频1', path: j.白模 }] : []);
        const fp = framePart(frames, '每张定义了什么照图写（图已经让你看过）：这一刻的构图、人物位置、姿态、镜头方向；事件脚本里对应那一镜的开场要和它对得上。', '', s, shots);
        j.images = [...gp.images, ...frameImgs(j, frames)];
        const others = [];
        try {
          for (const f of vpLatest(await fsp.readdir(pj(j.项目, '提示词', segDir(j.段))))) {
            if (f === j.名) continue;
            others.push({ f, no: vpNo(f), text: unbom(await fsp.readFile(pj(j.项目, '提示词', segDir(j.段), f), 'utf8')).trim() });
          }
        } catch (e) { /* 还没有别的条 */ }
        others.sort(byNo);
        const sc = KINDS.写提示词.scope(vpNo(str(j.名)), others, str(j.写什么).trim(), shots);
        const range = sc.text + (j.白模 ? '这一条挂白模视频 @视频1：它和别的素材一样，管哪几秒、参考它什么照下面「这一条挂的白模视频」写，可以只管其中几秒。' : '') + (frames.length ? '这一条挂 ' + frames.length + ' 张关键帧（见下面「这一条挂的关键帧」），对应镜头的开场照关键帧。' : '');
        const otherText = sc.others.length ? ['', '## 这一段的其他几条提示词（只看，别改；接头处的人物位置、动作、光线要接得上）', ...sc.others.map(o => '### ' + o.f + (o.no ? '（第 ' + o.no + ' 条）' : '') + '\n' + (o.text || '（还是空的）'))].join('\n') : '';
        const pm = await pePart(j, { voice: vo.length > 0, bm: !!j.白模, frame: frames.length > 0 }, s);
        return ['# 任务：给一段戏写 Seedance 视频提示词', '', '今天 ' + today() + '。这是一个 AI 短视频项目。下面有定稿的剧本、镜头表、全片设定、这一段能用的资产图。请照 sd25-pe 的格式写视频提示词。' + range,
          '', '## 要求', '1. 格式照下面「提示词格式」：这一条挂的素材五份以内用写法一，多于五份用写法二。' + (tai ? '【事件脚本】照最后「台词写法」写，不一镜一行；戏照「写戏规矩」写。' : '镜头由剧情需要来设计，不必和镜头表一一对应，写在【事件脚本】里，一镜一行，一镜只讲一两件事；戏照「写戏规矩」写。' + Styles.writeRule), '2. 素材职责里用 @图片1、@图片2……引用资产图，只能用下面「能用的资产图」里的。' + Styles.ASSET_RULE + '。' + (txts.length ? TxtWord.PROMPT_RULE : ''),
          '3. 不写总时长（在生成参数里设）；要说清某一段在第几秒（比如白模只管的那几秒），写整秒「第2-4秒」。不写画面里没有的东西。' + (Secs && !tai ? Secs.ASK : ''), '4. ' + gp.rule, '5. 回复' + ['两', '三', '四', '五', '六'][(gp.make ? 1 : 0) + (Secs && !tai ? 1 : 0) + (tai ? 0 : Styles.writeMore)] + '块' + (gp.make ? '（最前面是【场景描述】）' : '') + '，照这个样子：', ...(gp.make ? ['【场景描述】', '（照 scene-desc「写出来的样子」写，一张场景图一份）'] : []), '【提示词】', '（整份提示词，从「【生成目标】」开始）', '【素材登记】', '[{"ref": "@图片1", "name": "叫法", "path": "资产/……png"}]', ...(Secs && !tai ? Secs.ASK_EG : []), ...(tai ? [] : Styles.writeEg()),
          ...(j.白模 ? ['6. 白模视频 @视频1 要挂：素材职责里照下面「这一条挂的白模视频」那一段写，【素材登记】里也登记它（{"ref": "@视频1", "name": "白模", "path": "' + j.白模 + '"}）。'] : []),
          ...(frames.length ? [(j.白模 ? '7' : '6') + '. 关键帧要挂：照下面「这一条挂的关键帧」那一段写，【素材登记】里也登记它们（name 写「关键帧」）。'] : []),
          ...(vo.length ? [(6 + (j.白模 ? 1 : 0) + (frames.length ? 1 : 0)) + '. ' + voiceRule(vo)] : []),
          '', pm.text, '', '## 能用的资产图', assets.join('\n') || '（没有）', ...(txts.length ? ['', TxtWord.promptPart(txts)] : []), bm, fp, '', '## 全片的设定', settingText(flow), look, gp.text,
          '', '## 这一段：第' + j.段 + '段｜' + str(s.名).trim(), sceneText(flow, s),
          '', '## 定稿的剧本', scriptTx, otherText, lessons ? '\n## 公用教训（写的时候记着）\n' + lessons : '', '', PE_FORMAT, Speech.part(j, flow, tai), '', PE_DRAMA, Styles.sceneCheck('写稿'), ...(tai ? ['', Tai.part(tai)] : []), ...(gp.ref ? ['', gp.ref] : []), TAIL].join('\n');
      },
      async apply(j, text) {
        const sz = Styles.takeBlocks(text, ['分区', '标题']), t = sz.rest, a = t.indexOf('【提示词】'), z = t.indexOf('【素材登记】'), q = t.indexOf('【秒数】', a);   // 分区写法那份、标题先掐出来（shot-styles.js），别混进提示词、素材登记
        if (a < 0) throw fail('AI 没按要的格式回（没有【提示词】）');
        const end = Math.min(...[z, q].filter(x => x > a), t.length);
        const prompt = body(t.slice(a + 5, end), /^本段事件|^【生成目标】/);
        if (prompt.length < 80) throw fail('AI 写的提示词太短了');
        dutyOk(j, prompt);
        const tai = Tai.kindOfJob(j);
        if (tai) Tai.mustOk(prompt);   // 台词写法（11-30）：没照它写的打回去
        const rel = ['提示词', segDir(j.段), j.名];
        const fx = tai ? Tai.forNew(j, prompt) : await Styles.forNew(j, prompt, sz.got), buf = Buffer.from(fx.text + '\n', 'utf8');   // 分区写进去（这一条拨成合并的照合并），另一种记进写稿资料备选
        Speech.mustOk(j, prompt);
        await fsp.mkdir(path.dirname(vpPath(j)), { recursive: true });
        try { await fsp.writeFile(vpPath(j), buf, { flag: 'wx' }); }
        catch (e) { if (e.code === 'EEXIST') throw fail('等待 AI 时这份稿已被创建，保留现有内容；AI 答卷可在任务记录里查看'); throw e; }
        const g0 = t.indexOf('【场景描述】');
        const geoAt = g0 >= 0 && g0 < a ? await saveGeo(j, t.slice(g0 + 6, a)) : '';
        const list = await refsIn(j, z > a ? t.slice(z, q > z ? q : undefined) : '', j.assets || []);
        const fb = SB ? SB.bindsOf(sceneOf((await readFlow(j.项目).catch(() => null)) || {}, j.段) || {}) : {};
        for (const r of list) if (/^@图片/.test(r.ref) && fb[r.path]) r.name = SB.regName(fb[r.path]);   // 关键帧｜镜头11｜开头
        let bmNote = '';
        if (j.白模 && !list.some(r => r.path === j.白模)) {   // AI 没登记白模：照提示词里写的视频编号替它登记；一句都没写，也登记上（生成任务书时会拦下，提醒补那几句）
          const m = /@视频(\d+)/.exec(prompt), ref = m ? '@视频' + m[1] : '@视频1';
          if (!list.some(r => r.ref === ref)) list.push({ ref, name: stemOf(j.白模), path: j.白模, sha256: sha256(await fsp.readFile(pj(j.项目, ...j.白模.split('/')))) });
          if (!m) bmNote = '；注意：AI 没写白模那几句（@视频1），出片前要补上';
        }
        const mp = pj(j.项目, '资产', '参考素材映射.json');
        let map = { schema_version: 1, prompts: {} };
        try { map = JSON.parse(unbom(await fsp.readFile(mp, 'utf8'))); } catch (e) { /* 还没有 */ }
        map.prompts = map.prompts && typeof map.prompts === 'object' ? map.prompts : {};
        map.prompts[rel.join('/')] = { prompt_sha256: sha256(buf), references: list };
        await writeFile(mp, JSON.stringify(map, null, 2) + '\n');
        await Styles.putSide(j, fx.side);
        const secs = await putSecs(j.项目, rel, t);
        const nv = list.filter(r => /^@视频/.test(r.ref)).length, lostF = (Array.isArray(j.关键帧) ? j.关键帧 : []).filter(f => !list.some(r => r.path === f));
        const fNote = lostF.length ? '；注意：关键帧 ' + lostF.map(f => stemOf(f)).join('、') + ' AI 没登记，打开看一眼，出片前要补上' : '';
        return { 结果: '提示词写好了，挂了 ' + (list.length - nv) + ' 张图' + (nv ? '、' + nv + ' 段白模' : '') + bmNote + fNote + (geoAt ? '；AI 看图新写了一份场景描述，等你审' : '') + secsSay(secs) + fx.say, 产出: [rel.join('/'), ...(geoAt ? [geoAt] : [])] };
      },
    },
    /* 生成出片任务书：不用 AI，照固定的样子把这一条要用的东西排好（提示词、挂哪几张图、画布、参数、存到哪） */
    出片任务书: {
      title: j => '生成出片任务书 · 第' + j.段 + '段 ' + vpLabel(j), need: ['段'], key: j => j.段 + '/' + j.名, local: true,
      async run(j) {
        const rel = ['提示词', segDir(j.段), str(j.名)], p = pj(j.项目, ...rel);
        if (!nameOk(str(j.名)) || !RE_VP.test(j.名) || !(await exists(p))) throw fail('没有这份提示词');
        const buf = await fsp.readFile(p), text = unbom(buf.toString('utf8')), label = str(j.名).replace(/\.txt$/i, '');   // 任务书、节点名里写的：提示词的名字（11-18 起样片也和它同名：公用/核心.js clipName）
        let set = {}, map = {};
        try { set = JSON.parse(unbom(await fsp.readFile(pj(j.项目, '资产', '出片设置.json'), 'utf8'))); } catch (e) { /* 没有就空着 */ }
        const prof = str(set.登录位).trim();   // 用哪个即梦账号：和画布一起记在出片设置里，空着是默认号（11-14 起页面不再另选，免得和画布对不上）
        try { map = JSON.parse(unbom(await fsp.readFile(pj(j.项目, '资产', '参考素材映射.json'), 'utf8'))); } catch (e) { /* 没有就空着 */ }
        let refs = (((map.prompts || {})[rel.join('/')] || {}).references || []).slice();
        try {   // 你来写的稿：在写稿页里新 @ 的图、挂上的白模记在旁边的过程文件里（挂图），也算进来
          const side = JSON.parse(unbom(await fsp.readFile(p.replace(/\.txt$/, '_写稿.json'), 'utf8')));
          for (const [ref, file] of Object.entries(side.挂图 || {})) {
            const fp = String(file).replace(/\\/g, '/'), old = refs.find(r => r.ref === ref);
            if (old) {   // 同一个编号两处都记了：对的是同一个文件就行，不是就拦下（不知道该信哪一处）
              if (str(old.path).replace(/\\/g, '/') !== fp) throw fail(ref + ' 在参考素材映射里是 ' + old.path + '，在写稿记录的挂图里是 ' + fp + '：两处对的不是同一个文件。打开稿子核对一下再出片');
              continue;
            }
            if (!(await exists(pj(j.项目, ...fp.split('/'))))) continue;
            const stem = stemOf(fp);
            refs.push({ ref, name: VIDEO_RE.test(fp) ? stem : stem.split('_')[0], path: fp, sha256: sha256(await fsp.readFile(pj(j.项目, ...fp.split('/')))) });
          }
        } catch (e) { if (e.plain) throw e; /* 没有过程文件 */ }
        const holes = text.split(/\r?\n/).filter(l => /〔[^〔〕]*〕/.test(l));   // 模板句里留给人填的空
        if (holes.length) throw fail('提示词里还有 ' + holes.length + ' 句留着〔〕没填（「' + holes[0].trim().slice(0, 50) + '」）：填好再点「批准出片」');
        // 2026-11-15 他定：白模当普通素材，可以只管其中几秒；不再要「白模＋关键帧」的写法，不再拿白模的镜头、长短比稿子
        const used = [...new Set(text.match(/@(?:图片|视频|音频)\d+/g) || [])];
        const lost = used.filter(u => !refs.some(r => r.ref === u));
        if (lost.length) throw fail('提示词里写了 ' + lost.join('、') + '，可是没登记它是哪个文件（资产/参考素材映射.json）。先让 AI 批一批，或者写批注让 AI 改，把素材对上');
        const idle = refs.filter(r => /^@视频\d+$/.test(r.ref) && !used.includes(r.ref));
        if (idle.length) throw fail('挂了白模 ' + idle.map(r => path.basename(str(r.path))).join('、') + '（' + idle.map(r => r.ref).join('、') + '），可是提示词里没写它的编号：在素材里补上白模那几句，或者去掉白模，再点「批准出片」');
        refs = refs.filter(r => used.includes(r.ref)).sort((a, b) => a.ref.localeCompare(b.ref, 'zh', { numeric: true }));
        for (const t of ['图片', '视频', '音频']) {   // 即梦照挂的先后编号：@图片1、@图片2……要从 1 连着，缺一个号，后面的就全对错了（11-13 夜加）
          const nos = refs.filter(r => r.ref.startsWith('@' + t)).map(r => +r.ref.slice(t.length + 1)).sort((a, b) => a - b);
          if (nos.some((n, i) => n !== i + 1)) throw fail('提示词里的 @' + t + ' 没从 1 连着编（现在是 ' + nos.map(n => '@' + t + n).join('、') + '）：即梦照挂的先后编号，缺一个号，后面的就全对错了。你来写的稿：刷新流水线页面，再点「批准出片」，页面先往前挪号（正文、挂图、参考素材映射一起挪）；AI 写的稿：写批注让 AI 改');
        }
        for (const r of refs) if (!(await exists(pj(j.项目, ...r.path.split('/'))))) throw fail(r.ref + ' 对的那个文件不在了：' + r.path);
        for (const r of refs) {   // SHA-256 照现在的文件算（登记以后可能换过：文生资产里候选图「用这张」换上的、白模重渲的）；换过的把历史记录里各版旧的列出来（时间＋SHA-256），画布上的旧节点照 AGENTS.md 加那一版的 __时间
          const q = r.path.split('/'), now = sha256(await fsp.readFile(pj(j.项目, ...q))), name = q[q.length - 1], dot = name.lastIndexOf('.');
          if (dot > 0) {   // 11-15 起图片、白模视频都查：以前只查图片，重渲的白模任务书里没写改名，Codex 在画布上碰到同名的旧白模就停下来问
            const re = new RegExp('^' + name.slice(0, dot).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '__(\\d{8}-\\d{6})' + name.slice(dot).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
            const hd = pj(j.项目, '历史记录', ...q.slice(0, -1));
            const olds = (await fsp.readdir(hd).catch(() => [])).map(n => [n, (re.exec(n) || [])[1]]).filter(x => x[1]).sort((a, b) => b[1].localeCompare(a[1]));   // 新的在前
            if (olds.length) r.换 = await Promise.all(olds.map(async ([n, t]) => ({ t, f: path.join(hd, n), sha: sha256(await fsp.readFile(path.join(hd, n))) })));   // 历史记录里有同名的旧版：这个名字的文件换过（f：认画布节点时比画面用）
          }
          r.sha256 = now;
        }
        const vrefs = refs.filter(r => /^@视频\d+$/.test(r.ref));
        for (const r of vrefs) r.secs = await vidSecs(pj(j.项目, ...r.path.split('/')));
        const vshort = vrefs.filter(r => r.secs && r.secs < 2), vtotal = vrefs.reduce((x, r) => x + (r.secs || 0), 0);
        if (vshort.length) throw fail('参考视频每段至少 2 秒即梦才收：' + vshort.map(r => r.ref + ' 只有 ' + r.secs.toFixed(1) + ' 秒').join('、'));
        if (vrefs.length > 10 || vtotal > 30.05) throw fail('参考视频最多 10 段、合计不超过 30 秒（现在 ' + vrefs.length + ' 段、' + vtotal.toFixed(1) + ' 秒），即梦不收');
        const done = [];   // 这一段出过的样片：成片和历史记录里的都算（移进历史记录名字不改），同一版再出一条接着排 _2、_3
        for (const d of [pj(j.项目, '成片', segDir(j.段)), pj(j.项目, '历史记录', '成片', segDir(j.段))]) { try { done.push(...await fsp.readdir(d)); } catch (e) { /* 没有这个文件夹 */ } }
        const RATIO = /^(16:9|9:16)$/;   // 画面比例（11-30 他要能出竖屏）：弹窗没给就照这个项目出片设置里记的，也没记是横屏 16:9
        const clipFile = core('clipName')(j.名, done), P = Object.assign({ 模型: 'Seedance 2.5 样片', 清晰度: '480p', 比例: RATIO.test(str(set.比例)) ? set.比例 : '16:9', 秒数: 15, 积分上限: 0 }, j.参数 || {});   // 样片和提示词同名（11-18 他定）：1_改3.txt 出的叫 1_改3.mp4
        const nth = clipFile.replace(/\.mp4$/i, '');   // 画布节点名里认它
        if (!JmModels) throw fail('流水线没装上 公用/即梦模型.js，认不出即梦的模型：没排任务书');
        if (!/^[0-9]+[pk]$/i.test(str(P.清晰度)) || !(Number.isInteger(P.秒数) && P.秒数 > 0)) throw fail('清晰度或者时长不对');
        const ML = await jmModels.read(), PM = ML && JmModels.find(ML.items, P.模型);   // 即梦视频模型清单（12-11，公用/即梦视频模型.json）：认得出就照它核；清单读不了的，出片时照现拉的再核（jm-video.js）
        if (ML && !PM) throw fail('即梦的模型清单里没有「' + P.模型 + '」：在「批准出片」弹窗里点模型旁边的「更新」，再挑一次');
        const PMgap = PM ? JmModels.gap(PM, { 名: P.模型, n: JmModels.countOf(refs.map(r => r.ref)), 字数: (HardMark ? HardMark.strip(text) : text).length, 比例: P.比例, 清晰度: P.清晰度, 秒数: P.秒数 }) : '';
        if (PMgap) throw fail(PMgap + '：没排任务书，也没花积分');
        if (!RATIO.test(str(P.比例))) throw fail('画面比例不对：只能是横屏 16:9 或者竖屏 9:16');
        await cmdsOk();   // 即梦命令行升级后还认不认流水线的命令（jm-cmds.js）
        if (!str(set.画布).trim()) {   // 项目还没写画布：新建一张、记进出片设置（11-17 他要；jm-check.js 的 create）
          j.步骤 = '项目还没有即梦画布，在新建';
          const nc = await jmCheck.create(j.项目, prof);
          set = { ...set, 画布: nc.url, 登录位: prof, 任务书目录: set.任务书目录 || '项目/' + j.项目 + '/提示词', 下载目录: set.下载目录 || '项目/' + j.项目 + '/资产' };
          await writeFile(pj(j.项目, '资产', '出片设置.json'), JSON.stringify(set, null, 2) + '\n');
          log('新建了即梦画布「' + nc.name + '」：' + nc.url);
        }
        if ((RATIO.test(str(set.比例)) ? set.比例 : '16:9') !== P.比例) {   // 挑了和上回不一样的画面比例：记进出片设置，这个项目下回默认它（11-30）；一直横屏的项目不动这份文件
          set = { ...set, 比例: P.比例 };
          await writeFile(pj(j.项目, '资产', '出片设置.json'), JSON.stringify(set, null, 2) + '\n');
        }
        j.步骤 = '在核对即梦账号和画布';
        const nodeName = f => AP.nodeTitle(f);   // 素材节点名照 AGENTS.md「即梦画布」：人物和道具_文件名、场景_文件名、第N段_文件名（公用/资产路径.js）
        const nodeNote = f => { const [t, ...old] = AP.titlesOf(f); return '素材节点名：' + t + (old.length ? '；画布上要是还叫 11-20 以前的老名字（' + old.map(x => '「' + x + '」').join('或') + '），先把它改名成「' + t + '」再引用，不重传' : ''); };
        const swapped = refs.filter(r => r.换), cid = (/ai-canvas\/([0-9a-f-]{36})/i.exec(str(set.画布)) || [])[1];   // 换过新的：画布上同名的节点各是哪一版，先认好写进任务书，和核对账号一起查（11-17：原来叫 Codex 去生成记录里查，没记的它就停下问人）
        const seenP = swapped.length && cid ? canvas.versions({ name: j.项目, canvas: cid.toLowerCase(), profile: prof, items: swapped.map(r => ({ title: nodeName(r.path), titles: AP.titlesOf(r.path), cur: pj(j.项目, ...r.path.split('/')), sha: r.sha256, olds: r.换 })) })
          .catch(e => { log('画布上同名的节点没认成，任务书照旧叫 Codex 去认：' + e.message); return null; }) : null;
        const JMOK = await jmCheck(set.画布, prof);   // 这个号登着、画布在它名下才写任务书
        if (seenP) { j.步骤 = '在认画布上同名的节点是哪一版'; (await seenP || []).forEach((v, i) => { swapped[i].节点 = v; }); }
        // 登记照任务书写齐（11-19）：写稿页改了字、挪了号，白模重渲、换了图，参考素材映射这一条没跟着换，Codex 跑 核对参考素材.py 就停下。
        // 编号、文件上面都核过了：这一条登记改成和任务书一样（正文指纹、只留正文用到的编号、每样现在的 SHA-256），秒数这些别的不动
        const regFixed = refs.length ? await resha(j.项目, rel, refs.map(r => ({ ref: r.ref, name: r.name, path: r.path, sha256: r.sha256 })), undefined, text) : false;
        const tag = JmModels.tagOf(P.模型) + P.清晰度, nodeA = '第' + j.段 + '段｜' + nth + '｜' + tag + '｜' + P.秒数 + '秒';   // 节点A 的名字：任务书、出片计划同一个；HappyWan 出的写明（12-11），画布上一眼分得出；别家的模型都写上（公用/即梦模型.js 的 tagOf）
        const out = ['成片', segDir(j.段), clipFile], abs = (...x) => pj(j.项目, ...x).replace(/\\/g, '/');
        const per = /样片/.test(P.模型) && P.清晰度 === '480p' ? (vrefs.length ? 18 : 9) : /^Seedance 2\.5$/.test(P.模型) && P.清晰度 === '720p' ? (vrefs.length ? 26 : 20) : /^Seedance 2\.5$/.test(P.模型) && P.清晰度 === '480p' && !vrefs.length ? 12 : /2\.0 mini/.test(P.模型) && P.清晰度 === '720p' && vrefs.length ? 12 : /2\.0 VIP/.test(P.模型) && P.清晰度 === '720p' && vrefs.length ? 28
          : P.模型 === 'HappyWan' && P.清晰度 === '480p' && !refs.length ? 5 : 0;   // 以往实扣的价（2026-11-11～13）；2.5 不带参考视频的照 生成记录：720p 2026-11-30 起每秒 20（以前 13），480p 每秒 12；HappyWan 纯文字 480p 每秒 5（12-10 两回），挂了素材的没实扣过；提示词.html 的 priceOf 是同一张表，改要两处一起改
        const lines = ['任务：在即梦画布上为《' + j.项目 + '》第' + j.段 + '段出一条视频：' + label + '，' + P.模型 + '，' + P.清晰度 + '，' + P.秒数 + ' 秒。',
          '这份任务书是项目管理的流水线在 ' + nowText() + ' 生成的。用户在页面上点了「批准出片」才会交到你手上；这一条由你从头做到尾：建草稿、核对、报价、提交生成、等出片、下载。不要手改这份任务书。',
          '', '〇、本次可以用的工具', '用本项目的即梦快线 ' + path.join(SKILLS, 'dreamina-video-fastlane').replace(/\\/g, '/') + ' 和它要用的 dreamina-canvas-cli，只限这一次。不要运行任何更新、安装技能的命令。',
          '新素材明确用 CLI 传，每样只传一次；回了状态不明，就用原编号只读核查，查不到就停下告诉我。不要用桌面 Computer Use 去点 Windows 的文件选择对话框。网页要求登录、付费开通，或弹出权限、授权窗口时就停下告诉我，不要代点。',
          '即梦账号：' + (prof ? '用登录位「' + prof + '」，每一条 dreamina-canvas 命令都带上 --profile ' + prof + '。' : '用默认登录位（命令不带 --profile）。') + '这个登录位应是「' + JMOK.nick + '」，画布「' + JMOK.name + '」在它名下（生成任务书时核对过）。开工前先用 auth status 看它是不是登录着、auth account 看是不是这个号；没登录或者不是这个号，就停下告诉我，不要自己登录、不要换账号。',
          ...(vrefs.length ? ['白模：这一条挂了参考视频 ' + vrefs.map(r => r.ref).join('、') + '（白模）。本项目没有白模核验工具，这份任务书没有「〇 核验回执」；用户定了带白模的条不做核验，点了「批准出片」就是跳过核验，交给你的那条消息里写着「白模我看过了，跳过核验」。消息里没有这句就停下问我，不要往下做。'] : []),
          '', '一、画布与节点', '画布：' + (set.画布 || '（资产/出片设置.json 里还没写画布网址：先停下问我）'), '新建一个视频节点，名字写：' + nodeA + '（下称节点A）。',
          '开工前先查画布上有没有同名节点：没有才新建；同名节点已经提交过，就停下告诉我；还是草稿，就在它上面接着做，不另建。这一条在画布上只新建节点A 这一个视频节点，别的节点一律不改、不删、不运行；引用已有的素材节点不算改动。',
          '', '二、模型与参数', P.模型 + '，' + P.清晰度 + '，' + P.比例 + (P.比例 === '9:16' ? '（竖屏）' : '') + '，生成 1 条，' + P.秒数 + ' 秒。全能参考。声音没有单独的开关就照默认，不要杜撰参数。',
          ...(per ? ['照以往实扣，' + (vrefs.length ? '带参考视频的' : '') + '这种出法每秒约 ' + per + ' 积分，这一条预计约 ' + per * P.秒数 + ' 积分；以报价为准。'] : []),
          ...(vrefs.length && vtotal && Math.abs(vtotal - P.秒数) > 1 ? ['白模合计 ' + vtotal.toFixed(1) + ' 秒，这一条照用户填的出 ' + P.秒数 + ' 秒，不要改。'] : []),
          '', '三、参考：' + refs.length + ' 个，按顺序挂，编号要对上', refs.length ? '画布上已经有同名素材节点的（节点名写在括号里），回读确认还在、类型对，就直接引用，不重传；没有的才用 CLI 传：图片传成独立图片节点' + (vrefs.length ? '，视频传成独立视频素材节点（resource upload --type video，再 node create video）' : '') + (refs.some(r => /^@音频\d+$/.test(r.ref)) ? '，音频传成独立音频素材节点（resource upload --type audio，再 node create audio，不带 --run）' : '') + '，节点名照括号里的写。节点A 里用「从画布选择」引用素材节点，不要直接上传进视频节点。' : '这一条没有登记参考素材（纯文字出片）。',
          ...refs.map(r => r.ref + ' ' + r.name + '：' + abs(...r.path.split('/')) + (r.secs ? '，' + r.secs.toFixed(1) + ' 秒' : '') + '，SHA-256 ' + r.sha256 + '（' + nodeNote(r.path) + '）。'
            + (r.节点 ? canvas.plan(nodeName(r.path), r.节点) : r.换 ? '这个文件换过新的，旧版收在历史记录。画布上的同名节点照生成记录里的 SHA-256 认：是下面哪一版旧的，就先把它改成那一版的名字（照 AGENTS.md，只改名，不删）：' + r.换.map(o => '「' + nodeName(r.path) + '__' + o.t + '」（SHA-256 ' + o.sha + '）').join('、') + '；改好再照这个文件传一个新节点，名字写「' + nodeName(r.path) + '」。是现在这个文件的，直接引用；哪一版都对不上、查不到，就停下问我。' : '')),
          ...(refs.some(r => r.换 || AP.titlesOf(r.path).length > 1) ? ['给' + [refs.some(r => r.换) ? '上面写着「换过新的」的旧节点改名' : '', refs.some(r => AP.titlesOf(r.path).length > 1) ? '把还叫老名字的素材节点改成新名字' : ''].filter(Boolean).join('、') + '，是「别的节点一律不改」仅有的例外。'] : []),
          '', '四、提示词', '文件：' + abs(...rel), '核对：非空行 ' + text.split(/\r?\n/).filter(l => l.trim()).length + ' 行，SHA-256 ' + sha256(buf) + '。',
          ...(refs.length ? ['登记：资产/参考素材映射.json 里这份稿的登记，生成任务书时已照这份任务书写齐（正文 SHA-256、第三节的编号和每样的 SHA-256）。跑 核对参考素材.py 不通过，就是任务书生成以后又有人改过：停下告诉我，不要自己改登记。'] : []),...(HardMark && HardMark.has(text) ? ['稿里的〖〗是写稿页标红用的记号：填进节点A 以前先把〖〗两个括号去掉，括号里的字照留；下面说的「全文」「逐字比对」，都照去掉括号以后的算。'] : []),
          '全文原样填进节点A 的提示词，保留换行，不增删、不改字；存草稿后回读，和文件逐字比对一遍。装不下、被截断就停下告诉我，不要删减。',
          '', '五、核对、报价、提交', P.积分上限 > 0 ? '用户批准的积分上限是 ' + P.积分上限 + '：报价不超过它，就直接完成服务端确认、提交，不用再问我；超过就停在草稿，告诉我报价多少。'
            : '用户点了「批准出片」，就是同意按即梦报价出这一条：存好草稿、拿到报价，不用再问我，把这次的报价当作批准的积分上限，直接完成服务端确认、提交（照即梦快线第 4 节「已获明确金额上限」办；服务端要确认，不算要停下问我的情况）。',   // 11-18 他嫌每回都要在 Codex 里再点头：没填上限也直接提交
          '只提交节点A 这一次、生成 1 条。提交返回状态不明时先查节点状态，不重复提交。被版权限制或别的原因拦下就停下告诉我，不改提示词、不换参考、不重试。',
          '', '六、等待与下载', '提交后等它出完。等待查询超时不算失败，用同一个提交编号接着查，不重新提交。生成失败就停下把原因告诉我，不重试。', '成功后用 CLI 下载到 ' + abs(...out) + '。这个文件已经存在就停下告诉我，不覆盖。',
          '', '七、做完回复', '节点A 的编号、实际扣了多少积分、下载到的完整路径。'];
        const tf = ['提示词', segDir(j.段), taskOfVp(j.名)], book = lines.join('\n') + '\n';
        await writeFile(pj(j.项目, ...tf), book);   // 旧的直接盖（12-08 他定：没出片之前不存历史记录；出过片的这一版出不了第二回，盖掉的都是没出成片的）
        /* 同一份任务书的机器读版本（11-21 起出片由流水线自己做，jm-video.js 照它跑）：放这一回的任务文件夹，出片时照任务书的 SHA-256 认 */
        await writeFile(path.join(j.dir, '出片计划.json'), JSON.stringify({ 说明: '出片任务书的机器读版本：流水线自己出片照它做（jm-video.js），和任务书同一回写的', 任务书: tf.join('/'), 任务书SHA: sha256(Buffer.from(book, 'utf8')), 写于: nowText(),
          项目: j.项目, 段: j.段, 画布: str(set.画布), 画布号: cid ? cid.toLowerCase() : '', 登录位: prof, 账号: JMOK.nick, 画布名: JMOK.name, 节点名: nodeA,
          模型: P.模型, ...(PM ? { 模型号: PM.model } : {}), 清晰度: P.清晰度, 比例: P.比例, 秒数: P.秒数, 积分上限: P.积分上限, 提示词: { 路径: rel.join('/'), sha256: sha256(buf) }, 存到: out.join('/'),
          素材: refs.map(r => ({ ref: r.ref, name: r.name, path: r.path, sha256: r.sha256, ...(r.secs ? { secs: r.secs } : {}), 节点名: nodeName(r.path), 老名: AP.titlesOf(r.path).slice(1),
            ...(r.换 ? { 换: r.换.map(o => ({ t: o.t, f: o.f, sha: o.sha })) } : {}), ...(r.节点 ? { 节点: r.节点 } : {}) })) }, null, 1) + '\n');
        const ren = swapped.reduce((n, r) => n + (r.节点 || []).filter(x => x.版 && x.版 !== 'cur').length, 0), odd = swapped.filter(r => (r.节点 || []).some(x => !x.版)).map(r => nodeName(r.path));
        const seen = (ren ? '。画布上 ' + ren + ' 个旧节点要改名，已认好是哪一版' : '') + (odd.length ? '。注意：画布上「' + odd.join('」「') + '」认不出是哪一版，出片会停下问你' : '') + (swapped.some(r => !r.节点) ? '。画布上的旧节点这回没认成，出片时再认' : '');
        return { 结果: '任务书写好了（出 ' + clipFile + '，' + (P.比例 === '9:16' ? '竖屏 9:16' : '横屏 16:9') + '，挂 ' + refs.length + ' 个参考' + (vrefs.length ? '，含 ' + vrefs.length + ' 段白模' : '') + '；即梦用' + (prof ? '「' + prof + '」号' : '默认号') + '「' + JMOK.nick + '」，画布「' + JMOK.name + '」）' + seen + (regFixed ? '。提示词或素材在登记以后改过，登记已照任务书补好' : ''), 产出: [tf.join('/')] };
      },
    },
    /* 出片（要花积分；只在用户点了「批准出片」时才开）：11-21 起流水线自己照任务书做（jm-video.js），不再交给 Codex；出了错停下说为什么。
       任务书照旧写全，要 Codex 接手的照样能贴给它 */
    出片: {
      title: j => '出片 · 第' + j.段 + '段 ' + vpLabelOf(vpOfTask(j.名)), need: ['段'], key: j => j.段 + '/' + j.名, local: true,
      接得上: true,   // 服务重开后照这一回文件夹里的 出片进度.json 接着做：提交过的只等、只下载，不再花积分
      async run(j) {
        const p = pj(j.项目, '提示词', segDir(j.段), str(j.名));
        if (!nameOk(str(j.名)) || !RE_TASK.test(j.名) || !(await exists(p))) throw fail('没有这份出片任务书');
        if (j.批准 !== '用户点了批准出片') throw fail('出片要用户在页面上点「批准出片」');
        if ((process.env.ANTOU_MOCK_DIR || process.env.ANTOU_CODEX_CHAT) && !process.env.ANTOU_JIMENG) throw fail('这是试验服务：不真出片（要试，设 ANTOU_JIMENG 换成假的即梦命令行）');
        let plan = null;
        if (!j.续) {
          plan = await planOf(j.项目, j.段, sha256(await fsp.readFile(p)));
          if (!plan) throw fail('没找到这份任务书排的出片计划（任务书是旧的，或者排好以后又改过）：没出片、没花积分。刷新页面，再点一次「批准出片」');
          await cmdsOk();
          j.步骤 = '在核对即梦账号和画布';   // 任务书排好以后改过号、画布的，这里拦下
          try { await jmCheck(plan.画布, plan.登录位); } catch (e) { throw e.plain ? fail(e.message + '。没出片，也没花积分；出片设置对上以后，再点「批准出片」') : e; }
          await noteShot(j);   // 记下这一回用的是哪一版提示词：样片待不待核对照它算
          await writeFile(path.join(j.dir, '自己交.json'), JSON.stringify({ id: j.id, 项目: j.项目, 建: j.建, 开始: j.开始, 请求: j.请求, 渠道: j.渠道, 方式: 'self', 开: Date.now(), 回复: '', run: true, 本机: true }, null, 1) + '\n');   // 服务重开后照它接回来（resumeSelf）
          j.本机交 = true;
        } else if (!(await exists(path.join(j.dir, '出片进度.json'))) && await exists(path.join(j.dir, '交给AI的话.txt'))) {   // 11-21 以前交给 Codex 的、服务重开前还在等它回话：照旧接着等（只为接得上那几条）
          j.步骤 = 'Codex 在出片（11-21 以前交出去的，接着等它回话）';
          const reply = await codexDo(j, '请照 ' + p + ' 执行。');
          await writeFile(path.join(j.dir, 'Codex的回复.md'), reply + '\n');
          return { 结果: 'Codex 做完了：' + reply.replace(/\s+/g, ' ').slice(0, 120), 产出: [] };
        }
        return await JV.go(j, plan, j.dir);
      },
    },
    /* ---------- 拍摄风格：剧本定稿以后，AI 读梗概和剧本，从风格库里挑一种推荐（11-14 加）。挑哪个还是人定；推荐写进 定稿的剧本/流水线_AI扩写.json 的「风格」 ---------- */
    推荐风格: {
      title: j => '推荐拍摄风格' + (j.段 ? ' · 第' + j.段 + '段' : ''), key: j => j.段 || 'all',
      async book(j) {
        if (!Style) throw fail('读不了 公用/风格库.js');
        if (j.段 && !segOk(j.段)) throw fail('要说清是第几段');
        const flow = await readFlow(j.项目), lib = await styleLib().catch(e => { throw fail('风格库读不了：' + e.message); });
        if (!lib.list.length) throw fail('风格库里还没有风格');
        const tone = await toneOf(j.项目), film = flow.风格 && typeof flow.风格 === 'object' ? str(flow.风格.名).trim() : '';
        j.风格名 = [...lib.list.map(c => c.名), ...(tone ? [Style.OWN] : [])];
        let scripts = '';
        for (const s of (Array.isArray(flow.场) ? flow.场 : []).filter(x => x && x.段 && (!j.段 || str(x.段) === j.段))) {
          const sp = srcPath(j.项目, s, str(s.段));
          if (await exists(sp)) scripts += '\n### 第' + s.段 + '段' + (finalOk(s, Math.floor((await fsp.stat(sp)).mtimeMs)) ? '（定稿了）' : '（还没定稿）') + '\n' + (await docText(sp)).slice(0, 8000);
        }
        const card = c => ['### ' + c.名 + (c.已定 ? '' : '（备选：还没出样片验过）'), ...['一句话', 'AI圈怎么用', '一眼认出', '别和它混', '容易跑偏'].filter(k => c[k]).map(k => k + '：' + c[k])].join('\n');
        return ['# 任务：照剧本给这部片子挑一种拍摄风格', '', '今天 ' + today() + '。这是一个 AI 短视频项目（用 Seedance 出片）。剧本定稿了，要定' + (j.段 ? '第' + j.段 + '段另用' : '全片') + '的拍摄风格。请读梗概和剧本，从下面的风格库里挑一种最合适的推荐；挑哪个由人定。',
          '', '## 要求', '1. 只能从这几种里挑，名字照抄：' + j.风格名.join('、') + '。',
          '2. 看合不合这部戏：年代、地方、人物身份、故事的味道（喜剧、温情、动作、悬疑……），这种风格的招牌用进来会不会别扭。出过样片验过的优先；备选的也能推荐，理由里说一句还没出样片。',
          tone ? '3. 「' + Style.OWN + '」是这个项目自己定的光影总基调（附在最后），合适也可以推荐它。' : '3. 不推荐风格库以外的。',
          '4. 理由用大白话写两三句：为什么合这部戏，用它要注意什么。再给一个备选，没有就空着。' + (film ? '现在定的是「' + film + '」，可以照样推荐它，也可以推荐换一个。' : ''),
          '5. 回复一段 JSON，像这样：', '{"推荐": "风格名", "理由": "两三句", "备选": "另一个风格名，或者空着"}',
          '', '## 全片的设定', settingText(flow), '', '## 剧本' + (scripts || '\n（还没有剧本：只看梗概和设定）'),
          '', '## 风格库', ...lib.list.map(card), tone ? '\n### ' + Style.OWN + '\n' + tone : '', TAIL].join('\n');
      },
      async apply(j, text) {
        const got = jsonIn(text), pick = str(got.推荐).trim(), alt = str(got.备选).trim(), names = j.风格名 || [];
        if (!names.includes(pick)) throw fail('AI 推荐的「' + pick.slice(0, 20) + '」不在风格库里');
        const p = pj(j.项目, '定稿的剧本', AI_FILE);
        return withFileLocks([p], async () => {
          let cur = {};
          try { cur = JSON.parse(unbom(await fsp.readFile(p, 'utf8'))); } catch (e) { cur = {}; }
          if (!cur || typeof cur !== 'object' || Array.isArray(cur)) cur = {};
          cur.风格 = { 推荐: pick, 理由: str(got.理由).trim().slice(0, 600), 备选: names.includes(alt) && alt !== pick ? alt : '', 段: j.段 || '', 时间: nowText() };
          await writeFile(p, JSON.stringify(cur, null, 2) + '\n');
          return { 结果: 'AI 推荐「' + pick + '」，挑哪个你定', 产出: ['定稿的剧本/' + AI_FILE] };
        });
      },
    },
  });

  /* ---------- 提示词的格式和写戏规矩（2026-11-13 起照 sd25-pe；seedance-prompt-format 技能删了，它的写戏规矩并进这里） ---------- */
  const PE_FORMAT = ['## 提示词格式（照 sd25-pe）',
    '1. 段名独占一行。这一条挂的素材五份以内用写法一「带参考素材的生成」：【生成目标】【参考素材职责】【未采用素材】（挂了没用上的才写）【基础设定】【主体与关系】（用得上才写，见第 4 条）【事件脚本】【保持一致】。',
    '2. 素材多于五份用写法二「多素材组织」：只是把【参考素材职责】换成【人物】【道具】【场景】【动作与声音】四组，别的和写法一一样：【生成目标】【人物】【道具】【场景】【动作与声音】【未采用素材】【基础设定】【主体与关系】（用得上才写，见第 4 条）【事件脚本】【保持一致】；首帧、尾帧那几句放在【场景】最前面。【动作与声音】只放视频、录音管什么，没挂视频、录音就不写这一组。',
    '3. 一份素材一句。人物按本项目的短句写，优先于 sd25-pe 的人物范例。两种写法都写成「爸爸对应@图片1，四十来岁，短发蓝衫，嘴硬心软，嗓音低沉微哑。」通常三四十字，用逗号连成一句。年纪、身份照剧本、不照图写，外貌选图里最好认的一两处，性格从人物设定或剧本言行里挑最鲜明的一点。没依据就省略，不看脸猜性格，不拿声音年龄当实际年龄。开口才写嗓音。人物句不用「用于／不用于」「只采用／不采用」，不列全身穿戴、灰底和分格。挂了没用上的素材在【未采用素材】逐个列编号，写「未参与本条」即可。',
    '   群演写共同特征，不逐人编性格。同一人的年龄、性格、嗓音只写在主图那句。同一个人、同一群人挂了几张图的：一张一句说它补哪一样（一群人先对应群像那一张，单人图只补服装这类细节；一张图里画了同一个人的几个视角、几种姿势，写明是同一个人），再加一句「@图片1、@图片2共同定义〔称谓〕」，后面写明成片里是几个人（一群人就写人人长相不同、不是图里那几个人来回重复）。出场的不止一个人、一拨人，人物那几句最后加一句「〔甲〕和〔乙〕的外貌、服装、动作和站位不互相交换。」道具归谁、一共几个可以带在这一句里（「〔道具〕对应@图片3，只属于〔称谓〕，全程只有一台。」）。场景一张图一句，只说这张图管什么、不要什么：写法一「@图片4用于〔场景名〕的空间、布局和光线，不采用图中人物。」写法二「〔场景名〕参考@图片4，只采用空间、布局和光线，不采用图中人物。」哪边是什么、东南西北、这张图从哪往哪看都不写在这一句里，只写在【主体与关系】最前面（第 4 条）。同一个场景挂了几张图的：一张一句，场景名后面带上是哪一面（「〔场景名〕朝东」「〔场景名〕朝西反打」），这几句后面再加一句点明它们是同一个场景：「@图片4、@图片5共同定义〔场景名〕，是同一个场景。」首帧写「@图片N作为首帧。」，下一句写「该首帧定义……」。规模、站位、场景空间、谁在做什么都不接在素材句后面，也不在素材那几块里另起一行。',
    '4. 【主体与关系】用得上才写，写法一、写法二一样（sd25-pe：只保留当前任务需要的段落）：整条片子里要钉住的事才写在这里——场景（放在最前面：方向、锚点、这一条用到的场地；场景只写在这一处，素材句里不写），几个人、各是谁（成群的写规模；没挂人物图的写长相衣着，其中说话的各写一行五项音色；有图的不重复年龄、性格和音色），开场谁在哪、朝着谁，道具几个、归谁。按时段和场所定背景人物的规模、位置，和主角分开写。别处已经说清的小事不用再说一遍；重点（最怕错的那几样，比如人数、规模、人人长相不同）可以在这里再说一遍。没有要钉住的，这一块就不写。',
    '5. 【事件脚本】一镜一行「镜头1：……」，镜头号从 1 连着编、不补 0，不写镜头标题；人和道具用称谓，镜头里指人写名字，不写他、她（台词、旁白里的照原文）。台词 {}、音效 <>、音乐 ()、字幕【】写在发生处，原话不用引号包。分镜里构图点出能看见的背景，动作顺带写出相关动静，合并写法照样写。最后一行写「声音包括〔配乐或无背景音乐、环境声、音效〕。」；整条的影像风格、光色基调不写在这里，写进【基础设定】（第 10 条）；某一镜要交代怎么打光，写在那一镜里（分区写在灯光栏，按需写）。',
    '6. 【保持一致】写「保持……稳定。」，只写最怕错的两三样。',
    '7. 不写总时长、画幅分辨率（在生成参数里设），不写画面里没有的东西。要说清某一段在第几秒（比如白模只管的那几秒），写整秒「第2-4秒」。',
    '8. 稿子已经是旧格式（「本段事件：」开头的，或七分区的）：照它原来的格式改，不改成新格式。',
    '9. 白模视频和别的素材一样（2026-11-15 起）：素材里一句写清它用在第几秒到第几秒（整条都用就写整条）、只采用它的什么，可以只管其中几秒，别的秒数不参考它；关键帧照关键帧的写法，不因为挂了白模换写法。稿子已经一镜一镜写参考哪张的（「@图片…是各镜头的关键帧」），照它原来的写法改。',
    '10. 【基础设定】放在事件脚本前面（2026-11-14 用户定）：一样一行「影像风格：……」「摄影：……」「光色基调：……」，风格名打头，质感、拍法、光色写成看得见的样子；光色基调句末写这一段的时间和主光；它只写整条的底色，哪一镜要交代怎么打光，写在那一镜里（分区写在灯光栏，按需写）。老稿已经写成「最终画面采用……」那一行的，没让改风格就不挪。',
    '11. 一样东西写在它该在的那一块：有图的人物照第 3 条写成短句，道具的样子写在道具句里，人数、规模、站位、空间写进【主体与关系】，动作和变化写进【事件脚本】。重点可以在别的块再说一遍（2026-11-26 用户定：重点允许重复），不是重点的不来回重复。改稿要加话，照这个放进那一块、把原句换掉，不是在后面再接一句；拿掉一份素材，说它的句子一起拿掉；稿里原有的重点句不因为重复就删。',
    '12. 难拍、最怕出不来的几句（比如成片中弹倒下、人潮的规模）用〖〗括起来：写稿页把它显示成红字，出片时自动去掉括号。同一个难点反复写到的几处都括上。稿里已有的〖〗照留，改到这一句就连括号一起改。'].join('\n');
  /* 素材那几块查一遍（11-26 他定：整个流水线不许再把戏补进素材句；查什么在 公用/素材职责.js）。不合格的当成「没按要的格式回」：
     交给 AI 等回复的接着等它改好再交（work 里那个圈），别的渠道算没成、把哪几处不对说清。
     before：改以前的稿——按批注改只算这一回新出的，老毛病不逼着一起改；said：人写的批注，整行照抄在里面的是人自己要这么写，不拦 */
  function dutyOk(j, text, before, said) {
    if (!RefDuty) return;
    const names = j.人物称谓 || [];
    const bad = before == null ? RefDuty.check(text, names) : RefDuty.fresh(text, before, said, names);
    if (bad.length) throw fail('AI 没按要的格式回：' + RefDuty.say(bad));
  }
  const PE_DRAMA = ['## 写戏规矩',
    '1. 目标导向：要什么、怕什么？真人会怎么做？', '2. 反应要由刚发生的事引起。', '3. 听的人顺着话给反应，不必等对方说完再停一拍。', '4. 反应写成看得见的动作。',
    '5. 不过度演绎：被逼到了才爆发。', '6. 最重的那句，写被什么点着。', '7. 再写身体怎么使劲、话怎么往上冲。', '8. 夸张放在事上，人按常理反应。',
    '9. 禁止写一直不变的表情姿势。', '10. 禁止堆表情小动作，挑最清楚的一两处。', '11. 说话做事朝着对方，不无故冲镜头。', '12. 主戏写细，背景人物各忙各的，一笔带过。',
    '13. 人少写明这桌、这组有几人，别把局部人数写成全场人数。', '14. 放手：表情、小动作的细节。', '15. 不放手：人数、站位、道具。', '16. 不放手：台词原文、镜头顺序。', '17. 放手的底：一句台词配一个看得见的动作。'].join('\n');
  /* sd25-pe 地图（11-18 他定）：写哪一块看 sd25-pe 哪几节，地图是 sd25-pe地图.md（pe-map.js 读）。has：这一条挂了什么 { voice, bm, frame }。
     11-18 晚他定：任务书里只给地图和 sd25-pe 的路径（r.text，放在要求后面），写的 AI 先看地图、照地图去读那几节，不再把原文摘进来；旧格式稿也一样。
     对不上的（地图指的节找不到、sd25-pe 升级过地图没重核）：写明这回通读整份，记日志，任务结果里也报一句（j.摘不到） */
  const PeMap = require('./pe-map.js');
  async function pePart(j, has, s) {
    // 交稿时按本场的人物名单识别未分组的素材，包含只在本段挂的图。
    j.人物称谓 = s ? [...(s.人物 || []), ...segRefs(s).filter(x => x.k === '人物').map(x => x.n)] : [];
    const r = PeMap.bookRef(await skill('sd25-pe'), has);
    j.摘不到 = r.missing.length ? '（sd25-pe 地图对不上，这回让 AI 通读整份技能：' + r.missing.slice(0, 2).join('；') + (r.missing.length > 2 ? ' 等 ' + r.missing.length + ' 处' : '') + '）' : '';
    if (r.missing.length) log('sd25-pe 地图对不上：' + r.missing.join('；'));
    return r;
  }
  /* 稿子是不是 sd2.5PE 格式（有独占一行的【生成目标】【基础设定】【主体与关系】【事件脚本】【保持一致】之一）、怎么读成几区：
     都照 公用/写稿状态.js（写稿页同一套），这里不另写 */
  const draft = () => { if (!PromptDraft) throw fail('读不了 公用/写稿状态.js'); return PromptDraft; };
  const isPeText = t => draft().formatOf(String(t || '')) === 'pe';

  /* ---------- 工序四：你来写提示词，AI 批注、按批注改 ----------
     只有分镜部分可在逐镜编辑、自由文本间切换；其余公共区共用。
     读成几区、照原样写回去，和写稿页（通用工具/项目管理_写稿试用.html）是同一套读法 */
  const BOMCH = String.fromCharCode(0xFEFF);
  /* 提示词的名字（11-16 他定）：就是这一条拍的镜头表镜头号，1-5.txt、4-9.txt；老稿 视频提示词.txt、视频提示词_02.txt、镜头a-b_视频提示词.txt 照旧认。
     算法都在 公用/核心.js（和流水线各页共用）。审片以后改出来的另存一份，名字后面加 _改1、_改2……（2026-11-14 他定）：1-5_改1.txt。
     原稿和前几版留在原处不动；流水线里一条只摆最新的那一版，出片也用它 */
  const RE_VP = Core ? Core.RE_VP : { test: core('RE_VP') };
  const vpPath = j => pj(j.项目, '提示词', segDir(j.段), str(j.名));
  const viaStr = f => n => f(str(n));   // 不是字的当空字
  const vpVer = viaStr(core('vpVer')), vpNo = viaStr(core('vpNo')), vpCode = viaStr(core('vpCode')), vpLabelOf = viaStr(core('vpLabel'));
  const vpLabel = j => vpLabelOf(j.名);
  const taskOfVp = viaStr(core('vpTask')), vpOfTask = viaStr(core('taskVp'));   // 视频提示词_改1.txt ↔ 出片任务_改1.txt；老名字 4-6_补1.txt ↔ 4-6_出片任务_补1.txt
  const RE_TASK = Core ? Core.RE_TASK : { test: core('RE_TASK') };
  const vpLatest = names => core('vpFams')(names).map(f => f.vers[f.vers.length - 1]);   // 一条只留最新那一版（接力稿比整条稿新的，整条稿不算：公用/核心.js vpFams）
  const byNo = (a, b) => (a.no || 1e9) - (b.no || 1e9) || a.f.localeCompare(b.f, 'zh', { numeric: true });   // 几条提示词照第几条排，老稿排后面
  async function vpNeed(j) { if (!nameOk(str(j.名)) || !RE_VP.test(j.名) || !(await exists(vpPath(j)))) throw fail('没有这份提示词'); }
  /* 视频提示词改之前不再留一版（12-08 他定：「没有出片之前，不要存到历史记录，出片了，不满意，才能算历史记录」）：
     出过片的稿改不了、只能另存下一版（filmed.js），能就地改的都是没出片的，直接盖。用过的批注：出过片那一版的收进历史记录，没出片的送回收站 */
  async function dropNote(name, rel, filmedVer) {
    if (filmedVer) return archive(name, rel);
    const p = pj(name, ...rel), r = recycle ? await recycle([p]).catch(() => null) : null;   // recycle：本机服务传进来的 recycle.js；测试不传，直接删
    if (!r || r.没送走.length) await fsp.unlink(p).catch(e => { if (e.code !== 'ENOENT') throw e; });
  }
  /* 稿子改过以后：参考素材映射里这份稿的校验值跟着换（页面核对过校验值才肯显示 @图片 对的是哪张）。
     正文指纹和 通用工具/核对参考素材.py 同一算法：去掉开头的 BOM、换行统一成 LF 再算（11-19：以前照原样字节算，CRLF 的稿 Codex 一核就对不上）。
     text：算指纹用的正文（出片任务书照它写的那一份），不给就现读文件。改了登记返回 true，本来就对的一个字不动 */
  const promptSha = t => sha256(Buffer.from(unbom(unbom(t)).replace(/\r\n?/g, '\n'), 'utf8'));   // 读文件时去一个 BOM、算之前再去一个：和 核对参考素材.py 一样
  async function resha(name, rel, refs, more, text) {   // more：新挂的几样，接在原来登记的后面（按批注改新挂图，11-18）
    const mp = pj(name, '资产', '参考素材映射.json');
    return withFileLocks([mp], async () => {   // 页面写登记（挪编号、用新图）也走这把锁
      let map = null;
      try { map = JSON.parse(unbom(await fsp.readFile(mp, 'utf8'))); } catch (e) { map = null; }
      if (!map && !refs && !more) return false;
      map = map && typeof map === 'object' ? map : { schema_version: 1, prompts: {} };
      map.prompts = map.prompts && typeof map.prompts === 'object' ? map.prompts : {};
      const key = rel.join('/'), cur = map.prompts[key];
      if (!cur && !refs && !more) return false;
      const next = { ...(cur || {}), prompt_sha256: promptSha(typeof text === 'string' ? text : await fsp.readFile(pj(name, ...rel), 'utf8')), references: refs || [...((cur && cur.references) || []), ...(more || [])] };
      if (cur && JSON.stringify(next) === JSON.stringify(cur)) return false;
      map.prompts[key] = next;
      await writeFile(mp, JSON.stringify(map, null, 2) + '\n');
      return true;
    });
  }
  /* AI 估的每镜秒数（回复里的【秒数】）：记进参考素材映射这一条的「秒数」，带着估的那一刻整份稿的记号。
     没估就不动：旧的记号对不上新稿，出片弹窗会提醒「估完以后改过」 */
  async function putSecs(name, rel, reply) {
    if (!Secs) return null;
    const text = unbom(await fsp.readFile(pj(name, ...rel), 'utf8'));
    const got = Tai.kindOf(text) ? await Tai.secsGot(name, rel, text, nowText()) : Secs.make(Secs.parse(reply), text, nowText());   // 台词写法（11-30）：不让 AI 估，整条自己算
    if (!got.rec) return got;
    const mp = pj(name, '资产', '参考素材映射.json');
    return withFileLocks([mp], async () => {   // 和 resha、页面写登记同一把锁（12-02：后台自动核对和人同时动登记，不盖掉别人刚写的）
      let map = null;
      try { map = JSON.parse(unbom(await fsp.readFile(mp, 'utf8'))); } catch (e) { return got; }
      const cur = map && map.prompts && map.prompts[rel.join('/')];
      if (!cur) return got;
      cur.秒数 = got.rec;
      await writeFile(mp, JSON.stringify(map, null, 2) + '\n');
      return got;
    });
  }
  const secsSay = g => !g ? '' : g.whole ? Tai.say(g) : !g.rec ? '；AI 没估每镜秒数，出片时自己填时长' : '；每镜秒数估好了，共 ' + Secs.total(g.rec) + ' 秒' + (g.missing.length ? '（镜头' + g.missing.join('、') + ' 没估）' : '');
  /* 这一场能挂的图：出场的人物、道具各自引用的图，这一段当人物、道具用的图，和这一场的场景图。一样一项 { 行：任务书里那一行, f：文件 }。
     写提示词、按批注改提示词（新挂图，11-18）共用 */
  const sceneImgs = (flow, s) => [
    ...['人物', '道具'].flatMap(k => Array.from(s[k] || []).flatMap(n => imgsOf((flow[k] || []).find(x => x && x.名 === n)).map(f => ({ 行: k + '「' + n + '」：' + f, f })))),
    ...segRefs(s).map(x => ({ 行: x.k + '参考「' + x.n + '」（这一段的图）：' + x.f, f: x.f })),
    ...Array.from(s.场景图 || []).map(f => ({ 行: '场景图：' + f, f })),
  ];
  /* 只用文字写、不出图的几样（11-17）：照它们的文字描写写（还是出图提示词的不算，照全片设定）。写提示词、交给 AI 写完共用 */
  async function txtsOf(j, flow, s) {
    const out = [];
    if (TxtWord) for (const x of TxtWord.itemsOf(flow, s, { noImg: core('noImg'), sceneStem, skip: isNarr })) {
      const p = pj(j.项目, ...x.rel), t = (await exists(p)) ? unbom(await fsp.readFile(p, 'utf8')) : '';
      out.push({ ...x, 字: t && TxtWord.isTxt(t) ? TxtWord.bodyOf(t) : '' });
    }
    return out;
  }
  const ADD_IMG = '要新挂图的（批注要你挂，或者说这一条该挂上）：人物照「提示词格式」第 3 条写短句。其他素材写法照 sd25-pe，写清图里要照的东西，装着东西的写上里面的；编号接着往后编，只挂下面「能挂的图」里的。JSON 后面另起一块【素材登记】，只写新挂的，path 照「能挂的图」里的写，像这样：';
  /* 这一场的场景描述（12-05 起照 scene-desc 写；老的 GEO 底稿照认，公用/核心.js 的 isSceneDoc）：先找这一段文件夹里的，再找 提示词/全局资产/场景 里的；
     都没有，再看别的段里的（一张场景图几场共用时，常放在头一场的文件夹里）。同一处新的、老的都在：只要新的 */
  const sceneStems = s => s ? [...new Set([...(Array.isArray(s.场景图) ? s.场景图 : []).map(g => stemOf(g)), ...(Array.isArray(s.场景文字) ? s.场景文字 : []).map(sceneStem).filter(Boolean)])] : [];   // 这一场用到的几处地方
  async function geoOf(name, seg, s) {   // s：这一场。全局资产/场景 里「图名_场景描述.md」（一个场景一份）只要这一场用到的那几处；标了不写的（不要GEO，11-17）不算
    const all = sceneStems(s), want = all.filter(st => !core('noGeo')(s, st)), out = [], stems = s ? new Set(want) : null, stemIn = core('sceneDocStem');
    const take = async (rel, ok) => { try { for (const g of (await fsp.readdir(pj(name, ...rel))).sort()) if (core('isSceneDoc')(g) && (!ok || ok(g))) out.push({ rel: [...rel, g].join('/'), at: rel.join('/') + '/' + stemIn(g), old: core('sceneDocOld')(g), text: unbom(await fsp.readFile(pj(name, ...rel, g), 'utf8')).trim() }); } catch (e) { /* 没有这个文件夹 */ } };
    await take(['提示词', segDir(seg)]);
    await take(['提示词', '全局资产', '场景'], g => { const st = stemIn(g); return !st || !stems || stems.has(st); });   // 老的（战场GEO底稿.md 这类）照旧都要
    if (!out.length && (!all.length || want.length)) { try { for (const d of (await fsp.readdir(pj(name, '提示词'))).sort()) if (/^第.+段$/.test(d) && d !== segDir(seg)) await take(['提示词', d]); } catch (e) { /* 没有提示词文件夹 */ } }
    const got = out.filter(x => x.text), fresh = new Set(got.filter(x => !x.old).map(x => x.at));
    return got.filter(x => !x.old || !fresh.has(x.at));   // 同一处新的场景描述、老的 GEO 底稿都在：只要新的
  }
  /* 写视频提示词怎么讲场景（12-05 他定：照 scene-desc；技能很短，用得上时整份贴在任务书最后）：
     有场景描述：照它写；没有、有场景图：AI 看图先写一份（存下来给人审），再照它写；两样都没有、人定了不写的：只照剧本和全片的场景描写。
     按条裁（11-27 他定）：这一条拍不到的场地不点名。起因：李云龙 3-4 镜头11（镜头在敌群里、背对我军阵地）把「沙袋墙、重机枪架在墙后」整句抄进了提示词 */
  const SCENE_TRIM = '这一条各镜拍不到的场地不点名，也不写它「在镜头身后」「不入画」；镜头朝哪拍，拿这一镜看得到的东西说（写镜头正对什么），不写镜头「背对××」。';
  const SCENE_SEEN = '场景话只写这一条各镜拍得到的地方和东西；拍不到的不点名，也不写它「不入画」。';
  /* 12-05 他定：场景只写一处——【主体与关系】最前面三行；素材里的场景句只说那张图管什么、不要什么（方位话程序查：公用/素材职责.js 的 scene） */
  const SCENE_USE = '写进【主体与关系】的开头，只写这一处，照「方向：」「锚点：」「要用的场地：」三行：方向一句（「场景图」换成它的 @图片N；这一条没挂场景图的，照描述里的方向直接说哪边是什么）、锚点一句、这一条用到的场地逐个点名说在哪；人和会动的道具另起，写在后面。素材里的场景句只说那张图管什么、不要什么，方向、锚点、场地不在那里再写一遍。' + SCENE_TRIM + '各镜照这套方向写机位、朝哪拍；画面里谁在左、谁在右，每一镜照机位重算。';
  async function geoPart(j, sceneImgs, s) {
    const all = sceneStems(s), off = all.length > 0 && all.every(st => core('noGeo')(s, st));   // 人定的不写场景描述（不要GEO，11-17）：这一段的场景都标了
    if (off) return { make: false, images: [], text: '', ref: '', rule: '这一段的场景不用场景描述（人定的）：场景照全片的场景描写、剧本写，挂了场景图的照图，不要编图上才有的细节。' + SCENE_SEEN };
    const geo = await geoOf(j.项目, j.段, s), imgs = await imgsAt(j.项目, (Array.isArray(sceneImgs) ? sceneImgs : []).filter(g => !s || !core('noGeo')(s, stemOf(g))));   // 标了不写的场景图不拿来写描述
    const make = !geo.length && imgs.length > 0, old = geo.some(x => x.old);   // make：没有场景描述、有场景图，让 AI 看图先写一份
    return {
      make, images: make ? imgs : [],
      rule: geo.length ? '场景照 scene-desc（技能在最后）：下面给了这一段的场景描述，方向、锚点、场地在哪都照它，不许改、不许另编；它没写的地方不要自己添。' + (old ? '标着「老的 GEO 底稿」的是以前的格式：只取里面的方向、固定的东西、各场地在哪，记号和表格不用管' + (geo.some(x => !x.old) ? '；和场景描述说的不一样的，照场景描述' : '') + '。' : '') + SCENE_USE
        : make ? '场景照 scene-desc（技能在最后）：这一段还没有场景描述。你已经看过这一段的场景图了，先照技能里「写出来的样子」给它写一份（方向、锚点、要用的场地；只写图上看得到的和剧本点了名的，一张场景图一份，图和剧本对不上的地方单列出来），放在回复最前面的【场景描述】一块里，给人审；再照它' + SCENE_USE
          : '这一段没有场景图也没有场景描述：场景只照全片的场景描写和剧本写，不要编图上才有的细节。' + SCENE_SEEN,
      text: geo.length ? geo.map(x => {   // 老的 GEO 底稿：给人核对的几节（依据、来源、只给人看的）不贴，点名的工程、数据、脚本写提示词用不上（11-23）
        const t = x.old ? PeMap.geoForBook(x.text) : x.text;
        return '\n## ' + (x.old ? '老的 GEO 底稿' : '场景描述') + '（' + x.rel + (t !== x.text ? '；依据、来源这类给人核对的几节没贴，用不上，不用去翻原文' : '') + '）\n' + t;
      }).join('\n') : make ? '\n## 这一段的场景图（已经让你看过）\n' + imgs.join('\n') : '',
      ref: geo.length || make ? '## scene-desc 技能（场景照它写）\n' + await sceneSkill() : '',
    };
  }
  async function saveGeo(j, text) {   // AI 看图新写的场景描述：存到这一段的文件夹里给人审；那里已经有就不动
    const t = (text || '').trim(), rel = ['提示词', segDir(j.段), SCENE_DOC_SEG];
    if (t.length < 40 || await exists(pj(j.项目, ...rel))) return '';
    await writeFile(pj(j.项目, ...rel), '# 第' + j.段 + '段 场景描述\n\n' + nowText() + ' ' + chLabel(j) + ' 看着场景图、照 scene-desc 写的，还没人审过：看完哪里不对，改这一份，再写批注让 AI 照它改提示词。\n\n' + t + '\n');
    return rel.join('/');
  }
  /* 这个项目定下来的全片光影总基调：写提示词的时候带上 */
  async function toneOf(name) { const p = pj(name, '提示词', '全局资产', '全片_光影总基调.txt'); return (await exists(p)) ? unbom(await fsp.readFile(p, 'utf8')).trim() : ''; }
  /* 交给 AI 的「拍摄风格」那一段（11-14 加）：这一场另选的先算，没有就照全片的（s 不给：只看全片的，资产图是各场共用的）。
     风格库里的一种：带上它的写法；「本项目自己的」：照光影总基调；没定风格：照旧只带光影总基调（有的话），小标题用 toneHead。
     use：写（写提示词）、批、改、图（出图提示词），各带哪几行见 公用/风格库.js */
  const styleLib = async () => Style.parse(unbom(await fsp.readFile(path.join(TOOLS, Style.DIR[1], Style.FILE), 'utf8')));
  async function lookPart(name, flow, s, use, toneHead) {
    if (flow === null) flow = await readFlow(name).catch(() => null);
    const film = flow && flow.风格 && typeof flow.风格 === 'object' ? str(flow.风格.名).trim() : '';
    const mine = s ? str(s.风格).trim() : '', n = mine || film, tone = await toneOf(name);
    const plain = tone ? '\n## ' + toneHead + '\n' + tone : '';
    if (!n || !Style) return plain;
    let card = null;
    if (n !== Style.OWN) {
      try { card = Style.find(await styleLib(), n); } catch (e) { log('读不了风格库：' + e.message); }
      if (!card) return '\n## 这部片子的拍摄风格：' + n + '\n（风格库里没找到这一种的写法，照这个名字的意思写）' + plain;
    }
    return Style.bookPart({ 名: n, card, tone, scene: !!mine }, use);
  }
  /* 写、批提示词带的教训只有公用的这一份（11-18 晚他定：各项目都用得上的，两百字内，11-26 放到两百五十字，11-27 加「拍不到的不写」一条、放到两百六十五字，同一天他删了两条有歧义的、把白模那条写明白；项目自己的「历史教训」留给人看、出问题再查，不进任务书）。
     在 annotate-live/公用教训.md：人能改，每回现读，去掉标题那一行；没有这份就不带 */
  async function lessonsOf() {
    try { return unbom(await fsp.readFile(path.join(__dirname, '公用教训.md'), 'utf8')).replace(/\r\n/g, '\n').replace(/^#[^\n]*\n+/, '').trim(); } catch (e) { return ''; }
  }
  /* 出场人物的音色（录音在 资产/人物和道具；流水线人物表里挑给谁的，没挑照「叫法_音色.wav」认，认法在 公用/音色.js；2026-11-15 加）：写提示词时当能用的素材，这一条里他有台词才挂 */
  /* narr：这一段有旁白（剧本里有「旁白：」的台词行，或人物里手加了「旁白」；11-17）：旁白的录音也挂，排在人物后面 */
  async function voiceAssets(name, s, flow, narr) {
    if (!Voice || !s) return [];
    const names = await fsp.readdir(pj(name, ...Voice.DIR.split('/'))).catch(() => []), rows = flow && flow.人物;
    const out = Voice.ofPeople((s.人物 || []).filter(n => !isNarr(n)), names, rows).map(v => ({ 名: v.名, path: v.path, 音色: true, line: '人物「' + v.名 + '」的音色（录音）：' + v.path }));
    const nv = narr ? Voice.ofPeople([Voice.NARRATOR], names, rows)[0] : null;
    if (nv) out.push({ 名: nv.名, path: nv.path, 音色: true, 旁白: true, line: '旁白（画外音，不出镜）的音色（录音）：' + nv.path });
    return out;
  }
  /* 挂音色的规矩照 sd25-pe：有台词才挂、一人一段一行；台词照文字，人物录音只给音色和口音；说话那一镜写明谁说、别人闭口听。旁白另一句（公用/音色.js 的 narrRule） */
  const voiceRule = vo => {
    const ppl = vo.filter(v => !v.旁白), nv = vo.find(v => v.旁白);
    return [ppl.length ? '人物' + ppl.map(v => '「' + v.名 + '」').join('') + '指定了音色（「能用的」里写着「的音色」那几行）：这一条里他有台词才挂，不说话就不挂；挂成 @音频1、@音频2……（从 1 连着编，一个人一段），素材里一人一行「' + Voice.line(ppl[0].名, '@音频1') + '」（写法二放【动作与声音】），【素材登记】里也登记（{"ref": "@音频1", "name": "' + ppl[0].名 + '", "path": "' + ppl[0].path + '"}）。事件脚本里他说话那一句写明是他说的（叫法和素材里一样，不用再写 @音频），同一镜别的人自然闭口听；台词照文字，录音不定台词；没写说哪种话就别补普通话、方言。' : '',
      nv ? Voice.narrRule(nv.path, ppl.length > 0) : ''].filter(Boolean).join('');
  };
  async function refsIn(j, text, allowed) {   // AI 回的【素材登记】：只认这一场能挂的、文件还在的
    let refs = [];
    try { const m = /\[[\s\S]*\]/.exec(text); refs = m ? JSON.parse(m[0]) : []; } catch (e) { refs = []; }
    const list = [];
    for (const r of Array.isArray(refs) ? refs : []) {
      const p0 = str(r && r.path).replace(/\\/g, '/'), base = pj(j.项目).replace(/\\/g, '/').replace(/\/?$/, '/'), p = p0.toLowerCase().startsWith(base.toLowerCase()) ? p0.slice(base.length) : p0;   // AI 抄了 E:\… 的整条路径也认（11-18）
      if (!/^@(图片|视频|音频)\d+$/.test(str(r && r.ref)) || !allowed.includes(p) || !(await exists(pj(j.项目, ...p.split('/'))))) continue;
      list.push({ ref: r.ref, name: str(r.name), path: p, sha256: sha256(await fsp.readFile(pj(j.项目, ...p.split('/')))) });
    }
    return list;
  }
  /* 按批注改新挂的图（11-18）：改好的稿里新出现的 @图片N 这些，要在 AI 回的【素材登记】里登记、是这一场能挂的图；已经登记过的编号不许换成别的文件。
     登记不全就不改（不然要到出片才拦下）。回新登记的几样（登记了、稿子里没写到的不记） */
  async function newRefs(j, before, after, reg) {
    const tags = t => new Set(String(t).match(/@(图片|视频|音频)\d+/g) || []), had = tags(before), now = tags(after);
    if (![...now].some(t => !had.has(t)) && !str(reg)) return [];
    const flow = (await readFlow(j.项目).catch(() => null)) || {}, s = sceneOf(flow, j.段), regs = new Map((await regOf(j)).map(r => [r.ref, r.path])), add = [];
    for (const r of await refsIn(j, reg, s ? sceneImgs(flow, s).map(x => x.f) : [])) {
      if (regs.has(r.ref) && regs.get(r.ref) !== r.path) throw fail('AI 登记的 ' + r.ref + ' 是 ' + r.path + '，可这一条的 ' + r.ref + ' 已经是 ' + regs.get(r.ref) + '，这回没改');
      if (!regs.has(r.ref) && now.has(r.ref) && !add.some(x => x.ref === r.ref)) add.push(r);
    }
    const lost = [...now].filter(t => !had.has(t) && !regs.has(t) && !add.some(r => r.ref === t));
    if (lost.length) throw fail('AI 新挂了 ' + lost.join('、') + '，可没在【素材登记】里写是哪张图（只能挂这一场能挂的图），这回没改');
    return add;
  }
  async function sideOf(j) {
    try {
      const value = JSON.parse(unbom(await fsp.readFile(vpPath(j).replace(/\.txt$/, '_写稿.json'), 'utf8')));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('不是对象');
      return value;
    } catch (e) { if (e.code === 'ENOENT') return {}; throw fail('写稿资料读不了，为保护现有内容没有改动：' + e.message); }
  }
  /* ---------- 白模视频（2026-11-13 起，见 通用工具/流水线/白模与分段_讨论.md）：挂在某一条提示词上的 @视频N ----------
     你来写的稿记在写稿过程文件的「挂图」里，AI 写的稿记在参考素材映射里；同一个编号以挂图为准 */
  const VIDEO_RE = /\.(mp4|mov|m4v|webm)$/i;
  const FFMPEG = process.env.ANTOU_FFMPEG || (() => {   // 这台电脑上的 ffmpeg 是剪映带的
    try { const d = 'D:/Apps/JianyingPro'; for (const v of fs.readdirSync(d).sort().reverse()) { const p = path.join(d, v, 'ffmpeg.exe'); if (fs.existsSync(p)) return p; } } catch (e) { /* 没装剪映 */ }
    return '';
  })();
  async function vidSecs(abs) {   // 视频多长（秒）：ffmpeg -i 打出来的 Duration；没有 ffmpeg、读不出就是 0（不拦）
    if (!FFMPEG) return 0;
    try { const r = await run(FFMPEG, ['-hide_banner', '-i', abs], { timeout: 30e3 }); const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(r.err + r.out); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0; } catch (e) { return 0; }
  }
  async function regOf(j) {   // 这份稿登记了哪些素材：映射里的，加上挂图里的
    const rel = ['提示词', segDir(j.段), str(j.名)].join('/'), out = new Map();
    let map = {};
    try { map = JSON.parse(unbom(await fsp.readFile(pj(j.项目, '资产', '参考素材映射.json'), 'utf8'))); } catch (e) { /* 还没有 */ }
    for (const r of (((map.prompts || {})[rel] || {}).references || [])) if (r && /^@(图片|视频|音频)\d+$/.test(str(r.ref))) out.set(r.ref, { ref: r.ref, path: str(r.path).replace(/\\/g, '/'), name: str(r.name), from: '映射' });
    try { const side = JSON.parse(unbom(await fsp.readFile(vpPath(j).replace(/\.txt$/, '_写稿.json'), 'utf8'))); for (const [ref, f] of Object.entries((side && side.挂图) || {})) if (/^@(图片|视频|音频)\d+$/.test(ref)) out.set(ref, { ref, path: String(f).replace(/\\/g, '/'), name: '', from: '挂图' }); } catch (e) { /* 没有过程文件 */ }
    return [...out.values()];
  }
  const vidsOf = regs => regs.filter(r => /^@视频\d+$/.test(r.ref) && VIDEO_RE.test(r.path));
  /* 这一条挂的关键帧（11-13 夜加，流水线资产那一步「关键帧」一块里的图）：这一段文件夹里的图，名字带首帧、尾帧、关键帧的，或者这一场挑进「关键帧」的 */
  const FRAME_RE = /首帧|尾帧|关键帧/;
  const framesOf = (j, regs, s) => regs.filter(r => /^@图片\d+$/.test(r.ref) && AP.inSeg(r.path, j.段) && (FRAME_RE.test(path.basename(r.path)) || (!!s && Array.isArray(s.关键帧) && s.关键帧.includes(r.path))));
  const frameImgs = (j, frames) => frames.map(f => pj(j.项目, ...(f.path || f).split('/'))).filter(p => IMG_RE.test(p));
  const FRAME_HOW = '写法照 sd25-pe「关键帧锚点」：一张的写「@图片N作为首帧。」，另起一句「该首帧定义……。」（绑在结尾的、名字带「尾帧」的当尾帧）；几张的照上面的先后，先写「以@图片A至@图片B的顺序作为关键帧。」（编号不连着就用顿号一个个列），第一张当首帧，中间的写「@图片N定义第二个关键帧：……。」，最后一张绑在结尾、名字带「尾帧」的当尾帧。写法二放【场景】最前面，写法一放【参考素材职责】最前面。';
  const FRAME_HOW_SHOT = '这一条的关键帧是一镜一镜写参考哪张的（「@图片…是各镜头的关键帧」那一句，和每一镜开头的「参考@图片N」）：照这个写法留着、接着写，不换成 sd25-pe 的锚点句。';
  const FRAME_BIND = '每张后面括号里写着它绑在镜头表哪一镜的哪一刻（人在资产那一步绑的）：开头的是那一镜开场的画面，中间的是那一镜当中的一刻，结尾的是那一镜收尾的画面。事件脚本里演到镜头表那一镜的戏时照它对上，关键帧那几句（「该首帧定义……」「定义第二个关键帧：……」）也照那一镜那一刻写，不要挪去别的镜头。';
  /* 任务书里讲关键帧的那一段。text：现在的稿（一镜一镜写参考哪张的老稿，照它的写法留着）；s：这一场（有就写明每张绑在哪一镜哪一刻）；shots：这一条拍的镜头号 */
  function framePart(frames, how, text, s, shots) {
    if (!frames.length) return '';
    const shot = !!text && !!BmKey && BmKey.isBmk(text), binds = s && SB ? SB.bindsOf(s) : {}, paras = s && Array.isArray(s.段落) ? s.段落 : [];
    const line = (f, i) => { const p = f.path || f, b = binds[p];
      return (f.ref ? f.ref : '第 ' + (i + 1) + ' 张') + '：' + p + (b ? '（镜头表' + SB.say(b, paras) + (b.备选 ? '；备选的一版' : '') + (shots && !shots.includes(b.镜) ? '；不在这一条拍的镜头里' : '') + '）' : s ? '（没绑镜头表）' : ''); };
    return ['', '## 这一条挂的关键帧（按先后）', ...frames.map(line), ...(frames.some(f => binds[f.path || f]) ? [FRAME_BIND] : []), shot ? FRAME_HOW_SHOT : FRAME_HOW, how].join('\n');
  }
  /* 白模旁边同名的「_说明.md」：人写的（几何体各是什么、几个镜头），切点一镜一行「镜头1：0-4秒」 */
  async function bmNote(j, v) {
    const abs = pj(j.项目, ...v.path.split('/')), note = abs.replace(/\.[^.]+$/, '') + '_说明.md';
    const text = (await exists(note)) ? unbom(await fsp.readFile(note, 'utf8')).trim() : '';
    return { abs, note, text, cuts: BmKey && text ? BmKey.cutsOf(text) : [] };
  }
  /* 任务书里讲白模的那一段：挂了哪段、多长；白模旁边有同名的「_说明.md」（人写的：几何体各是什么、管成片哪几秒）就带上。
     2026-11-15 起白模是普通素材，可以只管其中几秒 */
  async function bmPart(j, vids) {
    if (!vids.length) return '';
    const out = ['', '## 这一条挂的白模视频'];
    for (const v of vids) {
      const n = await bmNote(j, v), secs = await vidSecs(n.abs);
      out.push(v.ref + '：' + v.path + (secs ? '，时长 ' + secs.toFixed(1) + ' 秒' : ''));
      if (n.text) out.push('白模说明（' + path.basename(n.note) + '）：', n.text.slice(0, 4000));
    }
    out.push('写法照 sd25-pe「白模参考与渲染」：白模是生成参考，不是编辑母版；先判断粗粒度还是细粒度；写明只采用它的什么（动作路径、站位、机位、运镜、切镜……），不采用白模外观、材质和场景；几何体逐个对应到最终的人物或道具。',
      '白模和别的素材一样，可以只管其中几秒：白模那一句写清它用在第几秒到第几秒（整秒；整条都用就写整条；白模说明里写了管成片哪几秒就照写），别的秒数不参考它；它管的那几镜，事件脚本里也写「机位和运镜照' + vids[0].ref + '」。',
      '几何体各对应谁：照上面的白模说明写；没有说明、或说明里没写到的，写成「' + vids[0].ref + '中的〔哪个白模几何体〕对应〔哪个人物或道具〕。」留给人填，不要猜。');
    return out.join('\n');
  }
  Object.assign(KINDS, {
    /* AI 批注：只批不改。写成写稿页认的格式（总评一行，一条一节），最多 8 条 */
    批注提示词: {
      title: j => 'AI 批注 · 第' + j.段 + '段 ' + vpLabel(j), need: ['段'], key: j => j.段 + '/' + j.名, file: j => j.段 + '/' + j.名,
      prep: vpNeed,
      async book(j) {
        const flow = await readFlow(j.项目).catch(() => null), s = flow && sceneOf(flow, j.段), sp = srcPath(j.项目, s, j.段), hp = shotsPath(j.项目, j.段);
        const side = await sideOf(j), lessons = await lessonsOf();
        const raw = unbom(await fsp.readFile(vpPath(j), 'utf8')), pe = isPeText(raw), regs = await regOf(j), vids = vidsOf(regs), frames = framesOf(j, regs, s);
        const perShot = !!BmKey && BmKey.isBmk(raw);   // 一镜一镜写参考哪张的老稿：关键帧照它的写法批（11-15）
        const pm = await pePart(j, { voice: /@音频\d/.test(raw) || regs.some(r => /^@音频\d+$/.test(r.ref)), bm: vids.length > 0, frame: frames.length > 0 && !perShot }, s);   // 旧格式稿也只给地图和 sd25-pe 的路径（11-18 晚）
        const bm = await bmPart(j, vids) + framePart(frames, '图已经让你看过。', raw, s, shotsOf(s, j.名));
        j.images = frameImgs(j, frames);
        return ['# 任务：给一份视频提示词写批注（只批不改）', '', '今天 ' + today() + '。这是一个 AI 短视频项目。下面是一段戏的 Seedance 视频提示词（' + (pe ? '生成目标和事件脚本' : '本段事件和分镜') + '多半是人自己写的），和这一段的剧本（老项目有镜头表的也带上）。请你当一个懂 Seedance 的编辑，给它写批注。',
          '', '## 怎么批', '1. 最多 8 条，要紧的排在前面。只批不改：稿子一个字都不动，你只写批注。写得好的地方不用夸，没问题就少写。',
          '2. 看这几样：和剧本对不对得上（漏戏、加戏、顺序）；人物想干什么、为什么这么反应写清楚没有（前因后果连不连得上）；一镜是不是只讲一两件事；有没有写一直不变的表情姿势、画面里没有的东西、总时长（说清某一段在第几秒的整秒不算）；' + (pe ? '人物素材是不是一句写清年龄、外貌、性格和开口时的音色，有没有套话或重复描写，人数、站位、动作接在后面的要提醒挪走；' : '') + '有没有和现在挂的素材、现在的镜头对不上的旧话。' + (side.写法 === '自由' ? '用户只把分镜写成自由文本，不因分镜未逐镜分栏、缺少编号或作用字段批评格式。素材等公共区仍然共用，照实际内容核对。' : '镜头数量、顺序、标题和作用由用户决定，不要求镜头和镜头表一一对应。') + '人物的戏照「写戏规矩」看。',
          ...(vids.length ? ['   这一条挂了白模（见下面「这一条挂的白模视频」）：白模和别的素材一样，可以只管其中几秒。看素材里有没有照 sd25-pe 写白模那几句（用在哪几秒、只采用什么、不采用白模外观材质场景、几何体各对应谁），还留着〔〕没填的要提醒；没写清它管哪几秒的，提醒补上。'] : []),
          ...(frames.length ? [perShot ? '   这一条挂了关键帧，是一镜一镜写参考哪张的（见下面「这一条挂的关键帧」）：看每一镜参考的那张和这一镜的戏对不对得上，每一镜开头的秒数是不是整数、一镜接着一镜；不要提醒改成 sd25-pe 的锚点句；图里画了爆炸、烟、火这类会动的东西，挂上会被钉住不动，也要提醒。'
            : '   这一条挂了关键帧（见下面「这一条挂的关键帧」）：看关键帧那几句照 sd25-pe 写了没有（顺序句、首帧尾帧的角色句、第几个关键帧），定义的状态和图、和事件脚本那一镜的开场对不对得上，还留着〔〕没填的要提醒；每张绑在镜头表哪一镜哪一刻（括号里写着），看它用的位置对不对得上那一镜那一刻，绑的是别的镜头、没绑的也提醒；图里画了爆炸、烟、火这类会动的东西，挂上会被钉住不动，也要提醒。'] : []),
          '3. 每条要具体、能照着改，用大白话，批注和原因各一句。能给出替换的句子就写「改成」（只写一行：替换「原文」那句话的新句子，照抄就能用）；只是提醒就不写「改成」这一行。',
          ...(pe ? ['4. 「原文」要从稿子里一字不差地抄一句：【生成目标】下面的话、某一镜「镜头N：」后面的一句、或者素材、主体与关系、保持一致里的一整行，好让页面找到它在哪。不要抄「镜头N：」这几个字，不要抄【】段名那一行。',
            '   这一处还空着、没有原文可抄的（比如某一镜还没写、生成目标没写）：不写「原文」和「改成」，在「批注」里直接给一句建议的写法。是对整份的意见，位置写「整体」，不写原文。',
            '5. 回复照这个样子，别的都不要：', '总评：一句话', '## 1', '- 位置：镜头1（或者 生成目标、素材、基础设定、主体与关系、保持一致、整体）']
          : ['4. 「原文」要从稿子里一字不差地抄：「本段事件：」后面的话、某一镜标题下面正文里的一句、或者素材、基础设定、本段、保持一致里的一整行，好让页面找到它在哪。不要抄镜头标题那一行（「镜头 01｜……」），不要抄「本段事件：」这几个字。',
            '   这一处还空着、没有原文可抄的（比如某一镜只有标题、本段事件没写）：不写「原文」和「改成」，在「批注」里直接给一句建议的写法。是对整份的意见，位置写「整体」，不写原文。',
            '5. 回复照这个样子，别的都不要：', '总评：一句话', '## 1', '- 位置：镜头 01（或者 本段事件、素材、基础设定、本段、保持一致、整体）']), '- 级别：要改（或者 提醒）', '- 类别：对剧本（或者 写法、格式、资产、合理性）', '- 原文：稿子里的原话', '- 批注：一句', '- 原因：一句', '- 改成：整句替换的话', '## 2', '……',
          '', pm.text,
          '', '## 提示词（文件：' + j.名 + '）', raw, bm, await lookPart(j.项目, flow, s, '批', '全片的光影总基调（【基础设定】的影像风格、光色基调照它写）'),
          s ? '\n## 这一段出场的和镜头表\n' + sceneText(flow, s) : '', (await exists(sp)) ? '\n## 剧本\n' + await docText(sp) : '', (await exists(hp)) ? '\n## 老的镜头表（Word 文件）\n' + await docText(hp) : '', lessons ? '\n## 公用教训（批的时候记着）\n' + lessons : '',
          '', ...(pe ? [castText(flow, s), PE_FORMAT, Speech.part(j, flow, Tai.kindOf(raw, side)), ''] : []), PE_DRAMA, Styles.sceneCheck('批注'), ...Tai.partFor(raw), TAIL].join('\n');
      },
      async apply(j, text) {
        const t = body(text).replace(/\r\n/g, '\n'), sum = (/^总评[：:][ \t]*(.+)$/m.exec(t) || [])[1] || '';
        /* 一条一条理成页面认的样子：每项一行（AI 把「改成」写成了两行的，并成一行）；原文抄的是镜头标题、或者「本段事件：」这几个字的，页面找不到，
           当成「这一处还空着」：不留原文和改成，把建议的写法并进批注 */
        const KEYS = ['位置', '级别', '类别', '原文', '批注', '原因', '改成'];
        const parts = t.split(/^##[ \t]+/m).slice(1).map(p => {
          const g = {}; let cur = '';
          for (const line of p.split('\n').slice(1)) {
            const m = /^-[ \t]*(位置|级别|类别|原文|批注|原因|改成)[：:][ \t]*(.*)$/.exec(line.trim());
            if (m) { cur = m[1]; g[cur] = m[2].trim(); }
            else if (cur && line.trim() && !/^[（(]/.test(line.trim())) g[cur] += (cur === '改成' || cur === '原文' ? '\n' : '') + line.trim();
          }
          const title = /^镜头\s*[0-9０-９]+\s*[｜|]/, peShot = /^镜头\s*[0-9０-９]+\s*[：:]\s*/;
          if (g.原文 && peShot.test(g.原文)) { g.原文 = g.原文.replace(peShot, ''); if (g.改成) g.改成 = g.改成.replace(peShot, ''); }   // PE 稿的一镜：页面的框里没有「镜头N：」，抄进来的去掉
          if (g.原文 && (title.test(g.原文) || /^本段事件[：:]\s*$/.test(g.原文) || /^【[^】]+】$/.test(g.原文.trim()) || g.原文.includes('\n'))) {
            const say = (g.改成 || '').split('\n').filter(l => l && !title.test(l)).join('').replace(/^本段事件[：:]\s*/, '');
            if (say && g.批注) g.批注 += ' 建议写：' + say;
            delete g.原文; delete g.改成;
          }
          if (g.改成) g.改成 = g.改成.split('\n').join('');
          return g.批注 ? KEYS.filter(k => g[k]).map(k => '- ' + k + '：' + g[k]).join('\n') : '';
        }).filter(Boolean).slice(0, 8);
        if (!sum && !parts.length) throw fail('AI 没按要的格式回（要「总评」和一条一节的批注）');
        const rel = ['提示词', segDir(j.段), j.名.replace(/\.txt$/, '') + '_AI批注.md'];   // 上一轮的批注直接盖（12-08 他定：没出片之前不存历史记录；出过片的不让请 AI 批）
        await writeFile(pj(j.项目, ...rel), '总评：' + (sum || '见下面几条。') + '\n\n' + parts.map((p, i) => '## ' + (i + 1) + '\n' + p).join('\n\n') + '\n\n（' + nowText() + '　' + chLabel(j) + ' 批的）\n');
        await resha(j.项目, ['提示词', segDir(j.段), j.名]);
        return { 结果: 'AI 批了 ' + parts.length + ' 条，稿子没动', 产出: [rel.join('/')] };
      },
    },
    /* 按批注改提示词：人在页面上写的批注（原文件名_批注.md）。AI 只回「哪一行换成什么」，这里就地换，别的一个字不动 */
    按批注改提示词: {
      title: j => '按批注改 · ' + path.basename(str(j.批注)).replace(/_批注\.md$/, ''), key: j => str(j.批注), file: j => j.段 + '/' + j.名,
      async prep(j) {
        const parts = str(j.批注).split('/').filter(Boolean);
        if (parts[0] === '项目') parts.shift();
        if (parts.length !== 4 || parts[0] !== j.项目 || parts[1] !== '提示词' || !/^第[0-9-]+段$/.test(parts[2]) || !/_批注\.md$/.test(parts[3]) || parts.some(x => !nameOk(x))) throw fail('这份批注不在这个项目的 提示词/第N段 里');
        j.段 = parts[2].slice(1, -1); j.名 = parts[3].replace(/_批注\.md$/, '.txt'); j.rel = parts.slice(1);
        if (!(await exists(pj(j.项目, ...j.rel)))) throw fail('批注文件不在了');
        if (!(await exists(vpPath(j)))) throw fail('要改的那份提示词不在了');
        const f = await filmedOf(j);   // 出过片的照改，改好另存成下一版（11-22）：另存不了的现在就说
        if (f && f.出过片 && f.不能另存) throw fail(f.在出 ? '这一版正在出片：出完再交给 AI 改（改好另存成新的一版，原稿不动）' : '这一版出过片，原稿不能改，也另存不了：' + f.不能另存);
      },
      async book(j, opt = {}) {   // opt：照审片批注另存（review-fork.js）给的 { head：开头几行, note：拼好的批注 }
        const regs = await regOf(j), vids = vidsOf(regs), vpText = unbom(await fsp.readFile(vpPath(j), 'utf8'));
        const flow = (await readFlow(j.项目).catch(() => null)) || {}, s = sceneOf(flow, j.段), sp = srcPath(j.项目, s, j.段), frames = framesOf(j, regs, s), imgs = s ? sceneImgs(flow, s) : [];
        const note = opt.note != null ? opt.note : unbom(await fsp.readFile(pj(j.项目, ...j.rel), 'utf8'));   // 地图点名哪几行：稿里挂了的，加上批注说到的；旧格式稿也只给路径（11-18 晚）
        const pm = await pePart(j, { voice: /@音频\d|音色/.test(vpText + note) || regs.some(r => /^@音频\d+$/.test(r.ref)), bm: vids.length > 0 || /白模/.test(note), frame: (frames.length > 0 || /关键帧|首帧|尾帧/.test(note)) && !(BmKey && BmKey.isBmk(vpText)) }, s);
        return [...(opt.head || ['# 任务：按批注改视频提示词', '', '今天 ' + today() + '。下面是一份 Seedance 视频提示词的原文，和人写的批注。请照批注改。']),
          '', '## 要求', '1. 只改批注说到的地方，别的一个字都不动。批注里的「原文」照抄了要改的那一行；「原文（第N处）」指全文第 N 处一样的文字；「整体」是对整份的意见。',
          '2. 批注要是把原文抄下来改过的，就是要这一行改成批注里写的样子，照抄批注，不要再润色；批注里那句话末尾没打标点的，沿用原句末尾的标点。',
          '3. 批注是提要求的（比如「这句太夸张」「素材写多了」），就照要求改，改动尽量小；写法照 sd25-pe 和下面的「提示词格式」「写戏规矩」，稿子是旧格式（「本段事件：」开头的）就照它原来的格式改。要加的话照「提示词格式」第 11 条放进它该在的那一块，不接在素材句后面；稿里还没有【主体与关系】要用到的，加在【事件脚本】前面。',
          '4. 回复一段 JSON：一处改动一项。「原文」是要换掉的那一整行，从原文里一字不差地抄；「第几处」是全文第几处一样的行（只有一处就写 1）；「改成」是新的一整行，要拆成几行就用 \\n 隔开，要删掉这一行就写空字符串。像这样：',
          '[{"原文": "要换掉的那一整行", "第几处": 1, "改成": "新的一整行"}]',
          '5. ' + ADD_IMG, '【素材登记】', '[{"ref": "@图片2", "name": "叫法", "path": "资产/……png"}]',
          ...(Secs && !Tai.kindOf(vpText) ? ['6. ' + Secs.ASK.replace('回复最后', 'JSON 后面'), ...Secs.ASK_EG] : []),
          '', pm.text,
          '', '## 原文（文件：' + j.名 + '）', vpText, ...await Styles.fixPart(j, vpText), await bmPart(j, vids),
          framePart(frames, '关键帧那几句的编号和先后、每一镜开头的秒数和参考哪张，批注没说到的不动。', vpText, s, shotsOf(s, j.名)), await lookPart(j.项目, null, s, '改', '全片的光影总基调（批注说到画面味道时照它改）'), '', '## 能挂的图（这一场的）', imgs.map(x => x.行).join('\n') || '（没有）', '', '## 批注', note,
          (await exists(sp)) ? '\n## 这一段的剧本（对照用）\n' + await docText(sp) : '', castText(flow, s), '', PE_FORMAT, Speech.part(j, flow, Tai.kindOf(vpText), '改稿'), '', PE_DRAMA, Styles.sceneCheck('改稿'), ...Tai.partFor(vpText), TAIL].join('\n');
      },
      async apply(j, text, opt = {}) {   // opt.must：一定要改出新东西（review-fork.js）；opt.baseRaw、note、noFork：资产改了自动核对（asset-sync.js）
        const alt = Styles.takeBlocks(text, ['另一种']);   // 另一种写法跟着改的几镜（shot-styles.js）：先掐出来，别混进 JSON、素材登记
        text = alt.rest;
        const z = text.indexOf('【素材登记】'), q = text.indexOf('【秒数】'), reg = z >= 0 ? text.slice(z, q > z ? q : undefined) : '';   // 新挂的图（11-18）登记在 JSON 后面的【素材登记】
        const ops = opsOf(z >= 0 ? text.slice(0, z) : text), rel = ['提示词', segDir(j.段), j.名], vpAbs = vpPath(j);
        const MOVED = '核对的时候稿子又改过了：这回没动它，照你改的为准';   // 自动核对交出去的是 opt.baseRaw 那一版，落盘前在锁里比一遍（12-02）
        const notep = j.rel ? pj(j.项目, ...j.rel) : '', noteOf = async () => opt.note != null ? opt.note : notep && (await exists(notep)) ? unbom(await fsp.readFile(notep, 'utf8')) : '';   // 自动核对不写批注文件，批注直接给
        if (!ops.length && opt.must) throw fail(opt.must);
        if (!ops.length) {   // 照新资产改（11-17，公用/资产改过.js）：AI 对过说都对得上。稿子一字不动，只把时间更新（不再标「资产改了」），批注照旧收走
          if (!AssetEdit || !AssetEdit.onlyAuto(await noteOf())) throw fail('AI 说没有要改的地方');
          await withFileLocks([vpAbs], async () => {   // 和写稿页存稿同一把锁
            const buf = await fsp.readFile(vpAbs);
            if (opt.baseRaw != null && buf.toString('utf8') !== opt.baseRaw) throw fail(MOVED);
            await writeFile(vpAbs, buf);
          });
          if (j.rel) await dropNote(j.项目, j.rel, false);   // 自动写的批注，用过就删
          const secs = await putSecs(j.项目, rel, text);   // 回的【秒数】照样记（11-17 晚他要）：不记的话，稿子估完以后改过的，出片弹窗一直说「估完以后改过」
          return { 结果: '对过改了的资产：这一条没有要改的，提示词一字没动，不再标待核对' + secsSay(secs), 产出: [rel.join('/')], 改了: 0 };
        }
        const change = async () => {   // 自动核对的整段在稿子的锁里做（人那头存稿同一把锁）；别的照旧不锁：出过片的要另存，filmed.fork 自己取这把锁
          const raw = await fsp.readFile(vpAbs, 'utf8'), bom = raw.charCodeAt(0) === 0xFEFF, eol = /\r\n/.test(raw) ? '\r\n' : '\n';
          if (opt.baseRaw != null && raw !== opt.baseRaw) throw fail(MOVED);
          const lines = (bom ? raw.slice(1) : raw).split(/\r\n|\n|\r/), miss = [];
          for (const o of ops) {
            const want = o.原文.trim(), nth = Math.max(1, Number(o.第几处) || 1), put = o.改成.split(/\r?\n/).map(l => l.trim()).filter((l, i, arr) => l || arr.length === 1);
            let hit = -1, seen = 0;
            for (let i = 0; i < lines.length; i++) if (lines[i] !== null && lines[i].trim() === want && ++seen === nth) { hit = i; break; }
            if (hit < 0) {   // 没有一模一样的整行：AI 可能只抄了一行里的半句。全文只有一处含着它，就换那半句
              const idx = lines.map((l, i) => l !== null && l.includes(want) ? i : -1).filter(i => i >= 0);
              if (idx.length === 1 && lines[idx[0]].split(want).length === 2) { lines[idx[0]] = lines[idx[0]].replace(want, () => o.改成.replace(/\r?\n/g, '')); continue; }   // 用函数换：AI 的话里有 $& 这类记号也照原样放
              miss.push(want.slice(0, 20)); continue;
            }
            lines.splice(hit, 1, ...(put.length === 1 && !put[0] ? [null] : put));   // 删掉的先占着位，下面一起拿掉：不影响后面几处数第几处
          }
          if (miss.length) throw fail('有 ' + miss.length + ' 处在稿子里没找到原话（「' + miss[0] + '…」），这回没改。稿子可能刚改过，再交一次');
          const out = (bom ? BOMCH : '') + lines.filter(l => l !== null).join(eol), add = await newRefs(j, raw, out, reg);   // 新挂的图登记不全就不改（11-18）
          dutyOk(j, out, raw, await noteOf());   // 只查本次修改，保留原有写法和人指定的原句
          Styles.lenOk(out, raw);   // 这一回新写的机位、构图超字数的打回去（12-05），原来就有的不算
          if (Tai.kindOf(raw)) Tai.mustOk(out, raw);   // 台词写法（11-30）：改坏了格式的打回去，原来就有的毛病不算
          Speech.mustOk(j, out, raw);
          if (j.另一种 && alt.got.另一种) Speech.mustOk(j, '【事件脚本】\n' + alt.got.另一种, raw, { skipVoice: true });
          const f = await filmedOf(j), was = f && f.出过片 ? j.名 : '';   // 出过片的（11-22 他定）：原稿不动，先另存成下一版，改的是新的这一版
          if (was && opt.noFork) throw fail('这一版出过片了：自动核对不另存，要改到提示词页点「照审片批注交给 AI 改」');
          if ((was || opt.must) && sameText(out, raw)) throw fail(opt.must || '改出来和原稿一字不差：出过片的要改出新的一版，原样照抄不算（11-23 他定），这回没另存');
          if (was) {
            if (f.不能另存) throw fail(f.在出 ? '这一版正在出片：出完再交给 AI 改' : '这一版出过片，原稿不能改，也另存不了：' + f.不能另存);
            try { j.名 = (await filmed.fork(j.项目, j.段, j.名, { text: out })).名; } catch (e) { throw fail('这一版出过片，要另存成新的一版，没存成：' + e.message); }   // 带着改好的字另存（filmed.js 再比一遍，和原稿一样的不另存）
            rel[2] = j.名;
          }   // 没出片的就地改，不留历史记录（12-08）
          await writeFile(vpPath(j), out);
          return { raw, out, add, was };
        };
        const { raw, out, add, was } = opt.baseRaw != null ? await withFileLocks([vpAbs], change) : await change();
        const side = await sideOf(j).catch(() => ({}));   // 写稿资料里的分镜稿跟着换（11-30）：不换的话一打开写稿页就得先对齐、多存一回
        if (side.写法 !== '自由' && typeof side.分镜稿 === 'string' && side.分镜稿 !== unbom(out)) await Styles.putSide(j, { 分镜稿: unbom(out) }).catch(e => log('分镜稿没跟着换：' + e.message));
        if (j.rel) await dropNote(j.项目, j.rel, was);   // 照审片批注另存的：这一版提示词上没写批注就没有（审片批注留在样片旁边）
        await resha(j.项目, rel, undefined, add.length ? add : undefined);
        const secs = await putSecs(j.项目, rel, text), altSay = await Styles.fixApply(j, alt.got.另一种, out);
        const grew = plainText(out).length - plainText(raw).length, grewSay = grew > 0 ? '（比原来多 ' + grew + ' 字）' : grew < 0 ? '（比原来少 ' + -grew + ' 字）' : '';   // 越改越长要看得见（11-26）
        return { 结果: (was ? '「' + was + '」出过片，原稿没动；改好的另存成「' + j.名 + '」，' : '提示词按批注改好了，') + '改了 ' + ops.length + ' 处' + grewSay + (add.length ? '，新挂了 ' + add.map(r => r.ref + '（' + (r.name || stemOf(r.path)) + '）').join('、') : '') + secsSay(secs) + altSay, 产出: [rel.join('/')],
          改了: sameText(out, raw) ? 0 : ops.length, 改动: ops.map(o => ({ 原文: o.原文.trim(), 改成: o.改成.trim() })) };   // 自动核对记下改了哪几处（asset-sync.js）
      },
    },
  });
  /* AI 回的改动清单（一段 JSON 列表，一处一项）：读不了就是格式不对；缺原文、改成的项不要 */
  const opsOf = t => {
    const a = t.indexOf('['), z = t.lastIndexOf(']');
    let ops;
    try { ops = JSON.parse(t.slice(a, z + 1)); } catch (e) { throw fail('AI 没按要的格式回（要一段 JSON 列表）'); }
    return (Array.isArray(ops) ? ops : []).filter(o => o && typeof o.原文 === 'string' && o.原文.trim() && typeof o.改成 === 'string');
  };
  /* 两份稿的字一样不一样：开头的 BOM、换行的写法、行尾的空格、头尾的空行不算 */
  const plainText = t => unbom(String(t)).split(/\r\n|\n|\r/).map(l => l.trimEnd()).join('\n').trim();
  const sameText = (a, b) => plainText(a) === plainText(b);
  /* ---------- 分镜两种写法（11-20 他定；11-21 分区为主、合并备选）：另写一种，写提示词、按批注改提示词、交给 AI 写完里的几处钩子。都在 shot-styles.js ---------- */
  const Styles = require('./shot-styles.js')({ Speech, Taici, fsp, str, fail, segDir, unbom, today, TAIL, PromptDraft, exists, vpNeed, vpPath, vpLabel, withFileLocks, sideOf, writeFile, isPeText });
  const Tai = require('./taici.js')({ fsp, pj, fail, unbom, str, Secs, Taici });   // 台词写法接进写提示词、交给 AI 写完、按批注改、批注、秒数（11-30）
  Object.assign(KINDS, Styles.KINDS);
  /* ---------- 出过片的提示词（11-22 他定：「已经出片的提示词不能改，只能新增提示词」）：认法、另存都在 filmed.js ---------- */
  async function filmedOf(j) { return filmed && nameOk(str(j.名)) && RE_VP.test(j.名) ? filmed.state(j.项目, j.段, j.名) : null; }
  async function noFilmed(j) { const f = await filmedOf(j); if (f && f.出过片) throw fail(filmed.say(f)); }   // 交给 AI 写完：出过片的不写
  /* 照审片批注另存（11-23 他定：「另存成改N」不许原样照抄，交给 AI 照审片批注改出新的一版）。都在 review-fork.js；怎么改、怎么落盘借「按批注改提示词」（要在下面 PF.wrap 以前登记） */
  Object.assign(KINDS, require('./review-fork.js')({ fsp, pj, str, fail, exists, unbom, today, nameOk, RE_VP, vpPath, filmed, edit: KINDS.按批注改提示词 }).KINDS);
  /* 照对话改提示词（11-28 他定：Codex 对话里接着改，每回都自己交回流水线）和交给 AI 的话末尾那一句。都在 chat-edit.js；落盘借「按批注改提示词」（PF.wrap 以前登记） */
  const Chat = require('./chat-edit.js')({ str, fail, exists, today, nameOk, RE_VP, vpPath, pj, segDir, filmed, edit: KINDS.按批注改提示词 });
  Object.assign(KINDS, Chat.KINDS);
  /* ---------- 交给 AI 写完（11-21 他定：没有「AI 铺底」，人写好事件脚本，剩下的 AI 一次写完；以前的直接铺底、整理分镜并进来了）。都在 pe-finish.js ---------- */
  Object.assign(KINDS, require('./pe-finish.js')({ Speech, fsp, pj, str, fail, segDir, exists, unbom, oneLine, today, TAIL, PromptDraft, Secs, Taici, Tai, Voice, BmKey, isNarr,
    readFlow, sceneOf, scriptPath, srcPath, isPF: PF.isPF, finalOk, isPeText, vpNeed, vpPath, vpLabel, regOf, vidsOf, framesOf, frameImgs, framePart, bmPart,
    geoPart, saveGeo, lookPart, lessonsOf, pePart, PE_FORMAT, PE_DRAMA, sceneImgs, txtsOf, TxtWord, voiceAssets, voiceRule, settingText, sceneText, docText, shotsOf,
    refsIn, withFileLocks, sideOf, writeFile, resha, putSecs, secsSay, Styles, noFilmed, dutyOk }).KINDS);
  /* 11-16 加的「对剧本」（审片、定稿后项目自己调 Codex 拿片子对剧本、写剧本批注）11-22 删了：他定以后都先写提示词，不再对剧本 */
  /* ---------- 与AI沟通剧本（11-17 他定）：剧本页「与AI继续沟通」，先和人商量，他说「定稿」才写回来。都在 script-talk.js ---------- */
  Object.assign(KINDS, require('./script-talk.js')({ fsp, pj, str, fail, exists, unbom, nameOk, docText, writeDoc, archive, body, today, mmdd }).KINDS);
  /* 资产改了自动核对（12-02）：本机服务盯着资产，后台静默问 DeepSeek（silentAsk）。都在 asset-sync.js；落盘借「按批注改提示词」（PF.wrap 以前登记） */
  Object.assign(KINDS, require('./asset-sync.js').kinds({ fsp, pj, str, fail, exists, nameOk, RE_VP, vpPath, filmed, withFileLocks, today, nowText, edit: KINDS.按批注改提示词, ask: silentAsk, log }).KINDS);
  PF.wrap(KINDS);   // 写初步剧本的段（11-21 起）：各样事的任务书开头说一句「剧本」指的是初步剧本、成片可以二次创作

  /* ---------- 任务：排队、一个一个做 ---------- */
  const jobs = [], byId = new Map();
  let seq = 0;
  const lockOf = j => j.项目 + '｜' + j.事 + '｜' + (KINDS[j.事].key ? KINDS[j.事].key(j) : j.段 || '');
  const live = j => j.状态 === '排队' || j.状态 === '在做';
  const usesCodex = j => j.渠道 === 'codex' || (!!KINDS[j.事].codex && j.渠道 !== SELF);   // 给我提示词的：人贴进自己的 Codex，不经 codex-chat
  /* 这会儿只是在等人、等看得见的 AI 回话（给我提示词、Claude 桌面版），不占那三个位子、不占 Codex。DeepSeek 的窗口是真在算，照旧占位子（免得一下弹十个窗口） */
  const idle = x => (!!x.交给 && !!x.交给.等 && x.交给.方式 !== 'deepseek') || !!x.等Claude || !!x.等即梦;   // 等即梦：流水线自己出片、在等即梦出完（11-21）
  const fileOf = j => KINDS[j.事].file ? j.项目 + '｜' + KINDS[j.事].file(j) : '';
  /* 旧：服务重开前了结的，照存下的那份给（job-store.js） */
  const pub = j => j.旧 || ({ id: j.id, 事: j.事, 渠道: j.渠道, 渠道名: chLabel(j), 深度: depthOf(j), 模型: modelOf(j), 项目: j.项目, 段: j.段 || '', 标题: j.标题, 状态: j.状态, 步骤: j.步骤, 建: j.建, 开始: j.开始, 结束: j.结束, 错误: j.错误, 结果: j.结果, 产出: j.产出, 缺积分: j.缺积分,   // 缺积分：出片报完价、这个号的积分不够（jm-video.js 记的，页面照它问换不换号）
    出片等起: j.出片等起,   // 只在等即梦时有，后台任务照它每 10 分钟提醒一次
    记录: j.dir ? path.relative(ROOT, j.dir).split(path.sep).join('/') : '', 人物: j.人物, 道具: j.道具, 音色描述: j.音色描述, 批注: j.批注, 类别: j.类别, 名: j.名, 状态名: j.状态名, 视频: j.视频, 文件名: j.文件名, 只名: j.只名, 只: (j.只 || []).map(x => x.类别 + '/' + (x.图 ? stemOf(x.图) : x.状态名 ? x.名称 + '_' + x.状态名 : x.名称)), 只提示词: (j.只 || []).map(x => x.提示词 || ''), 本机: !!KINDS[j.事].local,
    交给: j.交给 && j.交给.等 ? { 方式: j.交给.方式, 等: j.交给.等, ...(j.交给.会话 ? { 会话: j.交给.会话 } : {}) } : null });   // 在等交给 AI 的回复：怎么交的（self 给我提示词 / claude / deepseek / codex）、等什么（你 / 发送 / 做）；会话：Codex 里是哪个对话
  function pump() {
    for (const j of jobs) {
      if (j.状态 !== '排队') continue;
      const busy = jobs.filter(x => x.状态 === '在做'), heavy = busy.filter(x => !idle(x));
      const light = ['self', 'claude'].includes((CHANNELS[j.渠道] || {}).hand) && !KINDS[j.事].run;   // 交给人、交给 Claude 桌面版的一步事：开起来就是等，不占位子
      if ((!light && heavy.length >= 3) || busy.some(x => lockOf(x) === lockOf(j)) || (usesCodex(j) && busy.some(x => usesCodex(x) && !idle(x)))) continue;   // Codex 桌面版一次只能做一件
      if (fileOf(j) && busy.some(x => fileOf(x) === fileOf(j))) continue;   // 同一份稿一次只做一件
      work(j);
    }
  }
  /* 每个任务一个自己的文件夹（11-27：一次勾 8 样出图，7 样同一秒开工、挤进同一个文件夹，交给 AI 的话一个盖一个，7 个 Codex 对话全出了集市）。
     名字照旧「时间_事_第N段」（resumeSelf、planOf、资产详情.js 都照这个样子认），撞了往后挪一秒；不带 recursive 的 mkdir 撞名就报 EEXIST，同一刻开工的也分得开。
     测试：通用工具/测试/同一秒出图_测试.cjs */
  async function newDir(j) {
    const base = pj(j.项目, '历史记录', 'AI任务'), tail = '_' + j.事 + (j.段 ? '_第' + j.段 + '段' : '');
    await fsp.mkdir(base, { recursive: true });
    for (let t = Date.now(), n = 0; ; t += 1000, n++) {
      const dir = path.join(base, stampOf(new Date(t)) + tail);
      try { await fsp.mkdir(dir); return dir; } catch (e) { if (e.code !== 'EEXIST' || n >= 3600) throw e; }
    }
  }
  async function work(j) {
    const K = KINDS[j.事], ch = CHANNELS[j.渠道];
    j.状态 = '在做'; j.开始 = j.开始0 || Date.now(); j.步骤 = '在备材料';
    try {
      if (!j.dir) j.dir = await newDir(j);   // 服务重开后接着等回复的：还是原来那个文件夹
      await fsp.mkdir(j.dir, { recursive: true });
      if (K.run) {   // 不止一步的事（出图、出片、生成任务书）：自己管自己
        const r0 = await K.run(j);
        Object.assign(j, { 状态: '做完', 结果: r0.结果, 产出: r0.产出 || [] });
        log('AI 任务做完：' + j.标题 + '（' + Math.round((Date.now() - j.开始) / 1000) + ' 秒）');
        return;
      }
      const book = await K.book(j);
      const files = { book: path.join(j.dir, '任务书.md'), answer: path.join(j.dir, '答卷.md'), raw: path.join(j.dir, '答卷_原样.md'), msg: path.join(j.dir, '发给Codex的话.txt') };
      if (!j.续) await writeFile(files.book, book);   // 接着等的：任务书 AI 已经照着做了，不重写
      if (j.停) throw fail('停掉了');
      j.步骤 = chLabel(j) + ' 在写';
      let r;
      for (;;) {
        const text = await (K.ask || ch.ask)(j, book, files, j.images || []);   // K.ask：自己定怎么问 AI 的事（资产改了自动核对：后台静默问 DeepSeek，asset-sync.js）
        await writeFile(files.answer, text);
        if (j.停) throw fail('停掉了');
        j.步骤 = '在存盘';
        try { r = await K.apply(j, text); break; }
        catch (e) {   // 交给人、交给 Claude 桌面版的：回复格式不对，接着等 AI 改好回复文件（别的照旧算没成；DeepSeek 的窗口做完就关了，也算没成）
          if (!j.交给 || j.交给.方式 === 'deepseek' || !e.plain || !/没按要的格式|JSON 读不了/.test(e.message)) throw e;
          j.格式错 = e.message; j.格式错时 = Date.now();
        }
      }
      Object.assign(j, { 状态: '做完', 结果: j.摘不到 ? (r.结果 || '') + j.摘不到 : r.结果, 产出: r.产出 || [] });   // sd25-pe 地图对不上的，结果里报一句（pePart）
      log('AI 任务做完：' + j.标题 + '（' + chLabel(j) + '，' + Math.round((Date.now() - j.开始) / 1000) + ' 秒）');
    } catch (e) {
      if (e.别处 && !j.停) Object.assign(j, { 状态: '做完', 结果: '不用做了：' + e.别处, 产出: [] });   // 要做的事在别处做完了（11-17，done-elsewhere.js）：不算没成
      else { j.状态 = j.停 ? '停了' : '没成'; j.错误 = j.停 ? '你点了停' : (e.plain ? e.message : '出错了：' + e.message); }
      log('AI 任务' + j.状态 + '：' + j.标题 + '　' + (j.错误 || j.结果));
    } finally { j.结束 = Date.now(); j.步骤 = ''; j.child = null; j.等Claude = false; j.等即梦 = false; if (j.dir && (j.交给 || j.续 || j.本机交)) selfDone(j); pump(); }   // 本机交：流水线自己出片的（重开后接着做靠 自己交.json）
  }
  /* resume：服务重开后接着等回复的（resumeSelf 给的，网页上来的请求没有这一样） */
  async function create(b, resume) {
    const K = KINDS[str(b.事)];
    if (!K) throw fail('不认识这件事：' + b.事);
    /* 11-15 起流水线只给提示词；11-24 他定（开发规范第 18 条）：页面「AI 用」选的那个开得起来就开看得见的新对话，
       这台电脑上开不了（没装、不在 SHOWN 里）的改成给我提示词。服务重开后接着等的，照原来交给谁 */
    const want = str(b.渠道);
    b.渠道 = (resume ? !!CHANNELS[want] && CHANNELS[want].ok() : shownOk(want)) ? want : SELF;
    const ch = CHANNELS[b.渠道];
    if (!nameOk(str(b.项目)) || !(await exists(pj(b.项目)))) throw fail('没有这个项目：' + b.项目);
    /* 推理深度、模型：只认这个 AI 能定的那几样；空＝照它的默认。这里定不了的（Codex、Claude 桌面版、DeepSeek 窗口、给我提示词），页面传了也不用 */
    const dp = K.local || !(ch.深度 || []).length ? '' : str(b.深度).trim();
    if (dp && !ch.深度.includes(dp)) throw fail(ch.名 + ' 的推理深度只能是 ' + ch.深度.map(depthName).join('、'));
    const md = K.local || !(ch.模型 || []).length ? '' : str(b.模型).trim();
    if (md && !ch.模型.includes(md)) throw fail(ch.名 + ' 的模型只能是 ' + ch.模型.map(modelName).join('、'));
    const j = { id: Date.now().toString(36) + (++seq).toString(36), 事: b.事, 渠道: b.渠道, 项目: b.项目, 段: str(b.段), 状态: '排队', 步骤: '', 建: Date.now(), 开始: 0, 结束: 0, 错误: '', 结果: '', 产出: [], dir: '', child: null, 停: false };
    if (dp) j.深度 = dp;
    if (md) j.模型 = md;
    j.请求 = Object.fromEntries(Object.entries(b).filter(([k]) => k !== '项目' && k !== '渠道'));   // 记下当初的请求：交给 AI 等回复的，服务重开以后照它接着等
    if (resume) Object.assign(j, { id: resume.id, dir: resume.dir, 建: resume.建 || j.建, 开始0: resume.开始 || 0, 开0: resume.开 || 0, 续: true, ...(resume.接着 ? { 接着: resume.接着 } : {}), ...(resume.会话 ? { 会话0: resume.会话 } : {}) });   // 接着：不止一步的事交出去时记下的；会话0：自动发进 Codex 的是哪个对话
    if ((K.need || []).includes('段') && !segOk(j.段)) throw fail('要说清是第几段');
    for (const k of ['人物', '道具']) if (Array.isArray(b[k])) j[k] = b[k].map(str).filter(Boolean);
    if (b.批注) j.批注 = str(b.批注);
    for (const k of ['类别', '名', '状态名', '要求', '视频', '批准', '重写', '白模', '跳过核验', '台词']) if (b[k] != null) j[k] = str(b[k]);
    if (b.写什么 != null) j.写什么 = str(b.写什么).trim().slice(0, 500);   // 写提示词：这一条写哪段戏（人写的一句话，可以不写）
    if (b.关键帧 != null) j.关键帧 = Array.isArray(b.关键帧) ? b.关键帧.map(str) : str(b.关键帧);   // 写提示词：这一条挂的关键帧（是不是这一段的图，prep 里查）
    if (Array.isArray(b.镜头)) j.镜头 = b.镜头.map(Number).filter(n => n > 0);
    if (Array.isArray(b.段落)) j.段落 = b.段落.map(Number).filter(n => n > 0);
    if (b.参数 && typeof b.参数 === 'object') j.参数 = b.参数;
    if (K.prep) await K.prep(j);
    j.标题 = K.title(j);
    const same = jobs.find(x => live(x) && lockOf(x) === lockOf(j));
    if (same) return same;   // 同一件事已经在做：不重开
    jobs.push(j); byId.set(j.id, j);
    Store.trim();   // 最多留 200 件：丢最早了结的，在做的不丢
    log('开了一个 AI 任务：' + j.标题 + '（' + chLabel(j) + '）');
    pump();
    return j;
  }
  function cancel(j) {
    if (!live(j)) return;
    j.停 = true;
    if (j.状态 === '排队') { j.状态 = '停了'; j.错误 = '你点了停'; j.结束 = Date.now(); }
    else {
      kill(j.child);
      if (j.交给 && j.交给.方式 === 'deepseek' && j.dir) HAND.dsStop(j.dir);   // DeepSeek 的窗口连它跑的一起关掉
      if (j.醒) j.醒();   // 在等回复的：叫醒它，马上停
    }
  }
  /* 资产页「用新图」（take）、「用旧图 / 不要新图」：和在 Codex 里定稿、说不出了是同一套（codex-draw.js）。Codex 那边还在聊这一张的不动 */
  async function pick(b, take) {
    const j = { 项目: str(b.项目), 段: str(b.段), 类别: str(b.类别), 名: str(b.名), 状态名: str(b.状态名), 参数: { 图: str(b.图) } };
    if (!nameOk(j.项目) || !(await exists(pj(j.项目)))) throw fail('没有这个项目：' + j.项目);
    if (j.类别 === '关键帧' && !segOk(j.段)) throw fail('要说清是第几段');
    await wordPrep(j);
    if (jobs.some(x => live(x) && (x.事 === '出图' || x.事 === '改图') && x.项目 === j.项目 && x.类别 === j.类别 && x.文件名 === j.文件名)) throw fail('Codex 那边还在聊这一张：在那个对话里说「定稿」或者「不出了」，或者先停掉那个任务');
    return take ? Draw.take(j.项目, j.files, false) : Draw.drop(j.项目, j.files);   // 确认可用页面自己记
  }

  /* ---------- 交给 AI（11-14 他定：用 AI 的地方都有两种——给我提示词、项目直接调；直接调一律看得见）----------
     三种交法，等回复是同一套：
       self      给我提示词：不调 AI，人把「交给 AI 的话」贴进自己开的对话（Codex、Claude、DeepSeek 都行；出图、改图要贴进 Codex。11-21 起出片由流水线自己做）
       claude    在 Claude 桌面版新开一个对话，话填好，人按一下发送（Claude 的规矩：外面带进来的话要人按，这边不替人按）
       deepseek  开一个窗口跑 DeepSeek Harness（只读），窗口把它的回答写进回复文件、告诉这边
       doubao    话放进剪贴板、把豆包工作叫到前面，人点「新工作任务」、按 Ctrl+V、回车（它不让外面的程序替人发；11-24 他定半自动）
     AI 做完把回复写进这一回文件夹里的 回复.md：这边两秒看一眼，文件停住三秒不动就接着落盘；
     AI 能跑命令的，再跑一句 node server.js reply <任务号> 告诉这边，不用等那三秒；
     AI 写不了文件，人把它的回复贴回页面也行（POST /api/job/<号>?reply）。回复格式不对就接着等它改好（DeepSeek 的窗口做完就关了，格式不对算没成）。
     一个任务里交几回的（核图这类）：每回带个名，文件叫 回复_<名>.md、交给AI的话_<名>.txt。
     服务重开过：三天内没了结的，开起来接着等（文件夹里的 自己交.json 记着当初的请求；出图这类不止一步的接不上，要重点一次） */
  const SERVER_JS = path.join(__dirname, 'server.js').replace(/\\/g, '/');
  const Gone = require('./done-elsewhere.js')({ fsp, pj, vpPath });   // 等回复时看要做的事是不是在别处做完了（11-17）
  const PORT = Number(process.env.ANTOU_PORT) || 8766;   // 和 server.js 一样算：DeepSeek 的窗口做完照它告诉这边
  const tellLines = j => ['写完跑下面这一句，告诉项目做完了（跑不了也没关系，项目自己会看到这个文件）：', 'node "' + SERVER_JS + '" reply ' + j.id];
  /* 对话名（11-18 他嫌 Codex 侧栏的对话名太长：默认取第一句话前 60 个字）：话的头一行写短名，叫 Codex 先用自带的 set_thread_title 改成它（实测不用给对话号）。
     短名＝项目简称 · 任务标题（和后台任务抽屉里一样），一个任务交几回的带上 tag。11-23 他说要简明扼要、一看就懂：
     项目简称是「--」前面那截，四个字以内照写；再长的在「大战」「配方」「没」这类词前面断开（李云龙、药膳鸡、面试被拒），断不开取前四个字，别截成半个词 */
  const shortProject = name => {
    const a = [...str(name).split('--')[0]];
    if (a.length <= 4) return a.join('');
    const m = /大战|配方|没|的|和|与/.exec(a.slice(2, 5).join(''));   // 断在第三到第五个字前面（项目名都是一个字一个码的汉字）
    return a.slice(0, m ? 2 + m.index : 4).join('');
  };
  const chatName = (j, tag) => [shortProject((KINDS[j.事] || {}).简称 ? KINDS[j.事].简称(j) : j.项目), j.标题, tag].filter(Boolean).join(' · ');   // 12-14：事自己说简称的用它（小说改编的「改编」：书名，R7）
  const nameLine = (j, tag) => '【' + chatName(j, tag) + '】先给这个对话改名，改成【】里的字：调 mcp__codex_app__set_thread_title，参数只填 title（不在 Codex 里就跳过这一步）。';
  const seeLines = imgs => imgs.length ? ['动笔前先把这几张图各看一遍：', ...imgs] : [];
  function selfMsg(j, files, imgs) {   // 给我提示词、Claude 桌面版：读任务书、写回复文件、跑一句告诉项目
    if (KINDS[j.事].selfMsg) return KINDS[j.事].selfMsg(j, files, tellLines(j));   // 要先和人商量的（与AI沟通剧本）：这段话它自己说
    return ['请读这份任务书，照里面的要求做：', files.book, ...seeLines(imgs),
      '读文件用命令行或者读文件的工具，要用的材料任务书里都带齐了。不要用 Computer Use，不要打开别的软件、窗口。',
      '做完把回复（照任务书里「回复的格式」，只要那几块）一次写进下面这个文件，用 UTF-8。除了它，别的文件一律不改、不新建：', files.reply,
      ...tellLines(j), ...[Chat.more(j)].filter(Boolean)].join('\n');   // 写、改视频提示词的：之后每回改都自己交回来（11-28，chat-edit.js）
  }
  function dsMsg(j, files, imgs) {   // DeepSeek 的窗口：它只读，回答由窗口写进回复文件，所以不叫它写文件、跑命令
    return ['请读这份任务书，照里面的要求做：', files.book, ...seeLines(imgs),
      '只读：用读文件的工具读，要用的材料任务书里都带齐了；不要改、不要新建任何文件，不要跑命令。',
      '读完直接回复：照任务书里「回复的格式」，只要那几块，前后不加别的话。你的回复会原样交给项目。'].join('\n');
  }
  function codexMsg(j, files) {   // 给我提示词时要用 Codex 做的事（11-21 以前交出去的出片）：照原来交给 Codex 的话，再写清做完写回复、告诉项目
    return [files.codex, '',
      '做完把回复（任务书里要你回复的那几样）写进下面这个文件，用 UTF-8；任务书说别的文件都不动，这一个除外：', files.reply,
      ...tellLines(j)].join('\n');
  }
  const nap = (j, ms) => new Promise(r => { j.醒 = r; setTimeout(r, ms); });
  const sayOf = j => j.格式错 ? '还差一点，等 AI 改好再告诉项目：' + j.格式错
    : j.交给.方式 === 'claude' ? (j.交给.等 === '发送' ? '等你在 Claude 里按发送' : 'Claude 在做（在 Claude 窗口里看）')
    : j.交给.方式 === 'deepseek' ? 'DeepSeek 在做（在它的窗口里看）'
    : j.交给.方式 === 'doubao' ? '话复制好了：在豆包工作里点「新工作任务」，按 Ctrl+V、回车，等它做完'
    : j.交给.方式 === 'codex' ? (j.交给.等 === '发送' ? '在往 Codex 里发' : '在 Codex 里聊着：满意了在那个对话里说「定稿」')
    : KINDS[j.事] && KINDS[j.事].aiOwn ? 'AI 在对话里照你说的改，改好它自己交回来'   // 照对话改提示词（11-28）：AI 自己开的
    : j.交给.没发出 ? '没自动发进 Codex（' + j.交给.没发出 + '）：点「交给 AI 的话」复制，贴进 Codex 新对话'
    : j.换成 ? j.换成 + '：点「交给 AI 的话」复制，贴进你自己开的对话' : '等你交给 AI';
  /* 交出去，等回复。how：self / claude / deepseek / codex（自动发进 Codex 新对话，人在里面聊；发不出去改成 self，codex-draw.js）。
     check：回复到了先查一遍（图存到了没有），查出 retry 的接着等，不算没成 */
  async function handoff(j, files, how, images, check) {
    const tag = files.tag ? '_' + files.tag : '', imgs = images || [];
    files.reply = path.join(j.dir, '回复' + tag + '.md');
    const msgFile = path.join(j.dir, '交给AI的话' + tag + '.txt');
    const own = !!KINDS[j.事].aiOwn;   // AI 自己开、自己交的（照对话改提示词，11-28）：等的是 AI，页面不催人去交
    const you = !own && (how === 'self' || how === 'codex' || how === 'doubao') ? '你' : '做';   // 交出去以后等谁：给我提示词、在 Codex 里聊的、要你在豆包工作里贴的等你，别的等 AI 做
    if (j.交给 && j.交给.回复 === files.reply) j.交给.等 = you;   // 回复格式不对、接着等的：不重开
    else {
      if (how === 'claude' && !j.续) {   // Claude 桌面版一次只摆一个等人按发送的新对话：再开一个会把前一个盖掉
        j.等Claude = true; j.步骤 = '等前一个 Claude 对话按了发送，再开这一个';
        try {
          while (jobs.some(x => x !== j && live(x) && x.交给 && x.交给.方式 === 'claude' && x.交给.等 === '发送')) {
            if (j.停) throw fail('停掉了');
            await nap(j, 2000);
          }
        } finally { j.等Claude = false; }
      }
      const said = how === 'codex' ? KINDS[j.事].codexMsg(j, files, tellLines(j)) : files.codex ? codexMsg(j, files) : how === 'deepseek' ? dsMsg(j, files, imgs) : selfMsg(j, files, imgs);
      const text = (how === 'deepseek' ? chatName(j, files.tag) : how === 'doubao' ? '【' + chatName(j, files.tag) + '】' : nameLine(j, files.tag)) + '\n' + said;   // DeepSeek：头一行就是对话名，ds-window.js 让它照这一行起名；豆包工作改不了自己的名，人改
      const 开 = j.续 ? (j.开0 || j.开始 || Date.now()) : Date.now();
      Object.assign(j, { 交代: text, 读过: '', 格式错: '', 格式错时: 0 });
      j.交给 = { 方式: how, 等: own ? '做' : how === 'self' || how === 'doubao' ? '你' : how === 'claude' || how === 'codex' ? '发送' : '做', 回复: files.reply, 开, 名: chatName(j, files.tag), 要Codex: !!files.codex || how === 'codex' };   // 先占上（同步）：别的任务看得到这一个在等发送
      pump();   // 这一个开始等了、不占位子：排着的接着开（一次勾几样出图的，后面几样不用等前面的聊完）
      if (j.续 && how === 'claude' && HAND.claudeStarted(j.id, 开)) j.交给.等 = '做';
      j.步骤 = sayOf(j);
      await writeFile(msgFile, text + '\n');
      await writeFile(path.join(j.dir, '自己交.json'), JSON.stringify({ id: j.id, 项目: j.项目, 建: j.建, 开始: j.开始, 请求: j.请求, 渠道: j.渠道, 方式: how, 开, 回复: files.reply, run: !!KINDS[j.事].run, ...(j.接着 ? { 接着: j.接着 } : {}) }, null, 1) + '\n');
      if (how === 'codex') { await Draw.link(j, msgFile); j.步骤 = sayOf(j); }   // 发不出去改成给我提示词（不算没成）；服务重开后接着等的，认出原来那个对话
      else if (!j.续) {
        try {
          if (how === 'claude') await HAND.openClaude(text, pj(j.项目));
          else if (how === 'deepseek') await HAND.openDeepSeek({ dir: j.dir, cwd: pj(j.项目), title: chatName(j, files.tag), msgFile, replyFile: files.reply, id: j.id, port: PORT });
          else if (how === 'doubao') await HAND.openDoubao(text, { raise: Date.now() - (j.建 || 0) < 60e3 });   // 刚点的才抢前台：排了一阵才轮到的，人可能正在别处打字
        } catch (e) {   // 开不起来：改成给我提示词（开发规范第 18 条）
          j.换成 = (how === 'claude' ? 'Claude 桌面版的新对话' : how === 'doubao' ? '豆包工作' : 'DeepSeek 的窗口') + '没开起来（' + oneLine(e.message).slice(0, 80) + '），改成给我提示词';
          log(j.标题 + '：' + j.换成);
          j.交给 = null;
          return handoff(j, files, 'self', images, check);
        }
      }
      j.续 = false;
    }
    for (;;) {
      const text = await waitReply(j, files);
      j.格式错 = '';
      if (check) {
        try { await check(text); }
        catch (e) {
          if (!e.retry || how === 'deepseek') throw e;
          Object.assign(j, { 格式错: e.message, 格式错时: Date.now(), 读过: '' });   // 回复留着，过一会儿再看一回（图存好了就接着走）
          j.交给.等 = you;
          await nap(j, 3000);
          continue;
        }
      }
      j.交给.等 = '';
      return text;
    }
  }
  function tick(j) {   // 等回复时顺便看：Claude 那边按了发送没有、DeepSeek 的窗口还在不在
    const g = j.交给;
    if (g.方式 === 'claude' && g.等 === '发送') {
      const s = HAND.claudeStarted(j.id, g.开);
      if (s) { g.等 = '做'; g.会话 = s.session; j.步骤 = sayOf(j); }
    } else if (g.方式 === 'deepseek') {
      const s = HAND.dsState(j.dir);
      if (s && s.状态 === '出错') throw fail('DeepSeek 没做成：' + (s.错误 || '在它的窗口里看'));
      if (!s && Date.now() - g.开 > 90e3) throw fail('DeepSeek Harness 的窗口没开起来');
    }
  }
  async function readReply(file) {   // AI 写的回复：UTF-8；PowerShell 写成 UTF-16 的也认；别的编码读出乱码的不收
    const buf = await fsp.readFile(file);
    const t = buf[0] === 0xFF && buf[1] === 0xFE ? buf.slice(2).toString('utf16le') : unbom(buf.toString('utf8'));
    return t.includes('\uFFFD') ? null : t;
  }
  async function waitReply(j, files) {
    const say = () => sayOf(j);
    j.步骤 = say();
    let sig = '', since = 0;
    for (;;) {
      if (j.停) throw fail('停掉了');
      if (j.贴的 != null) {   // 页面贴回来的：也存成 回复.md（存下的这一版算读过，格式不对时不再收它）
        const t = j.贴的; j.贴的 = null;
        await writeFile(files.reply, t);
        const s2 = await fsp.stat(files.reply).catch(() => null);
        j.读过 = s2 ? s2.size + ':' + s2.mtimeMs : '';
        return t;
      }
      const st = await fsp.stat(files.reply).catch(() => null), now = st && st.isFile() && st.size > 0 ? st.size + ':' + st.mtimeMs : '';
      if (now && now !== j.读过) {   // 读过的那一版（格式不对的）不再收，等它改
        if (now !== sig) { sig = now; since = Date.now(); j.步骤 = j.格式错 ? say() : 'AI 在写回复'; }
        if (j.催 || Date.now() - since >= 3000) {
          j.催 = false;
          const t = await readReply(files.reply);
          j.读过 = now;
          if (t != null && t.trim()) return t;
          j.格式错 = path.basename(files.reply) + ' 读出来是乱码，要用 UTF-8 写'; j.格式错时 = Date.now(); j.步骤 = say();
        }
      } else {
        j.催 = false; if (!now) j.步骤 = say();
        const why = await Gone.check(j);   // 没有新回复：要做的事在别处做完了，就不等了
        if (why) throw Object.assign(fail(why), { 别处: why });
      }
      tick(j);
      await nap(j, 2000);
    }
  }
  /* AI 跑了 node server.js reply（不带回复：去看回复文件），DeepSeek 的窗口做完了，或者页面把回复贴回来了：等这边落完盘再回话 */
  async function takeReply(j, text) {
    if (!j.交给) throw fail('这个任务不是交给 AI 等回复的');
    if (!live(j)) return pub(j);   // 已经接上了（这边自己看到了回复文件），或者停了
    const t0 = Date.now(), file = j.交给.回复;
    if (text.trim()) {
      if (!j.交给.等) throw fail('这一回的回复已经收到了，在接着做');
      j.贴的 = text;
    } else {
      const st = await fsp.stat(file).catch(() => null);
      if (!st || !st.size) throw fail('没看到回复文件：' + file + '。先把回复写进这个文件，再跑这一句');
      if (j.读过 && st.size + ':' + st.mtimeMs === j.读过) return { ...pub(j), 格式错: j.格式错 || '回复文件还是上回收过的那一版' };   // 没改过：照上回说
      j.催 = true;
    }
    if (j.醒) j.醒();
    for (let i = 0; i < 480 && live(j) && !(j.格式错时 > t0) && j.交给.回复 === file; i++) await sleep(250);   // 换到下一回交给 AI 了（核图这类不止交一回的）：先回话
    return { ...pub(j), 格式错: j.格式错时 > t0 ? j.格式错 : '' };
  }
  function selfDone(j) {   // 这一回了结了（做完、没成、停了）：服务再重开也不接着等
    const meta = path.join(j.dir, '自己交.json');
    fsp.readFile(meta, 'utf8').then(t => writeFile(meta, JSON.stringify({ ...JSON.parse(unbom(t)), 结束: nowText(), 状态: j.状态 }, null, 1) + '\n')).catch(() => {});
  }
  async function resumeSelf() {
    const old = Date.now() - 3 * 864e5;
    for (const p of await fsp.readdir(HOME).catch(() => [])) {
      const base = pj(p, '历史记录', 'AI任务');
      for (const d of await fsp.readdir(base).catch(() => [])) {
        const t = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})_/.exec(d);
        if (!t || new Date(+t[1], t[2] - 1, +t[3], +t[4], +t[5], +t[6]).getTime() < old) continue;
        const dir = path.join(base, d), meta = path.join(dir, '自己交.json');
        if (!(await exists(meta))) continue;
        try {
          const m = JSON.parse(unbom(await fsp.readFile(meta, 'utf8')));
          if (m.结束 || !m.id || byId.has(m.id) || !m.请求) continue;
          const K = KINDS[str(m.请求.事)], can = !!K && (typeof K.接得上 === 'function' ? K.接得上(m) : !!K.接得上);
          if (m.run && !(can && await Store.wasLive(p, str(m.id)))) continue;   // 不止一步的事：标了接得上（出片、出图、改图）、任务清单里记着重开那会儿还在等的才接，别的要重点一次
          const chId = str(m.渠道) || SELF, ch = CHANNELS[chId], how = str(m.方式) || 'self';   // 11-14 头一版的 自己交.json 没写渠道：都是给我提示词
          if (!ch || (how !== 'codex' && (ch.hand || '') !== how)) continue;   // 这台电脑上那种交法没了（比如卸了 Claude 桌面版）：不接。自动发进 Codex 的（出图）不管「AI 用」选的谁都接
          const j = await create({ ...m.请求, 项目: p, 渠道: chId }, { id: str(m.id), dir, 建: m.建, 开始: m.开始, 开: m.开, 接着: m.接着, 会话: str(m.会话) });
          log('服务重开前没等到回复的，接着等：' + j.标题);
        } catch (e) { log('交给 AI 等回复的没接上：' + d + '　' + (e.message || e)); }
      }
    }
  }
  /* 任务存盘（11-18 他说：后台任务不能刷新就丢）：先接回在等回复的，再把清单里别的摆回去，然后开始存。都在 job-store.js */
  const Store = require('./job-store.js')({ fsp, path, ROOT, HOME, pj, writeFile, log, pub, live, jobs, byId });
  setTimeout(() => resumeSelf().catch(e => log('接着等回复时出错：' + e.message)).then(() => Store.start()), 300);

  /* ---------- 即梦授权：看登没登录、是哪个号；要登录就拿一个授权链接，用户自己在浏览器里点同意 ---------- */
  const JM = process.env.ANTOU_JIMENG || path.join(os.homedir(), 'bin', 'dreamina-canvas.exe');
  // 即梦命令行一律直连：服务从 Git Bash 起会带上 18778 代理，11-21 实测走代理一条 3.4 秒、直连 1.8 秒（传图也是直连稳）
  const jmRun = (cmd, args, opt = {}) => run(cmd, args, { ...opt, env: { ...Object.fromEntries(Object.keys(process.env).filter(k => /^(https?|all)_proxy$/i.test(k)).map(k => [k, undefined])), ...opt.env } });
  async function jm(args, timeout) {
    if (!fs.existsSync(JM)) return { ok: false, error: '这台电脑上没找到即梦命令行（' + JM + '）' };
    try {
      const r = await jmRun(JM, ['--non-interactive', ...args], { timeout: timeout || 40e3 });
      let data = null;
      try { data = JSON.parse(r.out); } catch (e) { /* 不是 JSON 就原样给 */ }
      return { ok: r.code === 0, code: r.code, data, raw: (r.out || r.err).trim().slice(0, 4000) };
    } catch (e) { return { ok: false, error: '即梦命令行调不起来：' + e.message }; }
  }
  const jmCheck = require('./jm-check.js')({ jm, fail, str });   // 出片前核对即梦账号和画布（三条命令一起查，10 分钟内同号同画布不重查；11-16 挪出去）
  const canvas = require('./canvas.js')({ HOME, JM, run: jmRun, log, AP });   // 资产页看画布上的图（只读画布，11-14 加）；它只跑即梦命令行，一样直连
  const jmCmds = require('./jm-cmds.js')({ JM, run: jmRun, log });   // 即梦命令行还认不认流水线的命令（11-26：命令行升级后「node find」改叫「node ls」，出片回回停在「没查成」）
  const cmdsOk = async () => { const gap = await jmCmds.check(); if (gap) throw fail(gap + '。没出片、没花积分'); };   // 排任务书、出片前先对一遍：对不上就停，不往下撞
  const jmModels = require('./jm-models.js')({ jm, file: path.join(TOOLS, '公用', '即梦视频模型.json'), fsp, writeFile, Models: JmModels || { parse: () => null } });   // 即梦视频模型清单：读、照即梦现在的拉新的（12-11，出片弹窗「更新」）
  const JV = require('./jm-video.js')({ JM, run: jmRun, HOME, log, canvas, cmds: jmCmds, withFileLocks, marks: HardMark, ...(JmModels ? { Models: JmModels } : {}) });   // 流水线自己出片（11-21）：传素材、建节点、报价、提交、等出完、下载
  /* 出片计划：出片任务书写在它那一回的任务文件夹（出片计划.json），照任务书的 SHA-256 认是哪一回排的（新的在前，最多看 60 个） */
  async function planOf(name, seg, bookSha) {
    const base = pj(name, '历史记录', 'AI任务'), tail = '_出片任务书_第' + seg + '段';
    const ds = (await fsp.readdir(base).catch(() => [])).filter(d => /^\d{8}-\d{6}_/.test(d) && d.endsWith(tail)).sort().reverse().slice(0, 60);
    for (const d of ds) {
      try { const p = JSON.parse(unbom(await fsp.readFile(path.join(base, d, '出片计划.json'), 'utf8'))); if (p && p.任务书SHA === bookSha) return p; } catch (e) { /* 这一回没写出片计划（11-21 以前排的） */ }
    }
    return null;
  }
  /* 换个号出片（11-26 他要：原来的号没积分了，弹窗问要不要换到别的号；挑那个号名下的一张画布，没有就新建一张，素材出片时在新画布上重新传）。
     只改 资产/出片设置.json 的「画布」「登录位」：这个项目以后都用新的这一对。换下来的那一对记在「换下的」里（新的在后），要换回去照样在页面上换。
     cid：那个号名下的画布编号；空着就新建一张，名字写项目名（不花积分） */
  async function switchCanvas(name, profile, cid) {
    if (!name || /[<>:"\\/|?*\u0000-\u001f]/.test(name) || /^\.+$/.test(name) || !(await exists(pj(name)))) throw fail('没有这个项目');
    if (cid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cid)) throw fail('画布编号不对');
    await cmdsOk();
    const f = pj(name, '资产', '出片设置.json');
    return withFileLocks([f], async () => {
      let set = {};
      try { set = JSON.parse(unbom(await fsp.readFile(f, 'utf8'))); } catch (e) { /* 没有就空着 */ }
      const made = cid ? null : await jmCheck.create(name, profile), url = made ? made.url : jmCheck.urlOf(cid);
      const ok = await jmCheck(url, profile);   // 这个号登着、画布在它名下才换
      const was = { 画布: str(set.画布).trim(), 登录位: str(set.登录位).trim() };
      if (was.画布.toLowerCase() !== url.toLowerCase() || was.登录位 !== profile) {
        const same = (x, y) => str(x.画布).toLowerCase() === str(y.画布).toLowerCase() && str(x.登录位) === str(y.登录位);
        const old = (Array.isArray(set.换下的) ? set.换下的 : []).filter(x => x && !same(x, was) && !same(x, { 画布: url, 登录位: profile }));
        if (was.画布) old.push({ ...was, 换于: nowText() });
        set = { ...set, 画布: url, 登录位: profile, 任务书目录: set.任务书目录 || '项目/' + name + '/提示词', 下载目录: set.下载目录 || '项目/' + name + '/资产', 换下的: old };
        await writeFile(f, JSON.stringify(set, null, 2) + '\n');
        log('换了出片用的即梦号和画布：' + name + ' → ' + (profile ? '「' + profile + '」号' : '默认号') + '「' + ok.nick + '」的画布「' + ok.name + '」' + (made ? '（新建的）' : ''));
      }
      return { ok: true, 画布: url, 登录位: profile, 账号: ok.nick, 画布名: ok.name, 新建: !!made };
    });
  }
  async function jimeng(req, res, q, { json, httpErr }) {
    if (req.method === 'GET' && (q.has('canvas') || q.has('img'))) return canvas.handle(req, res, q, { json, httpErr });
    const profile = q.get('profile') || '';
    if (!/^[A-Za-z0-9_-]{0,40}$/.test(profile)) throw httpErr(400, '登录位的名字只能是字母、数字、横线');
    const pf = profile ? ['--profile', profile] : [];
    const say = p => p.catch(e => { if (!e.plain) throw e; return { ok: false, error: e.message }; });   // 说得清的错照实给页面，页面写在弹窗里
    if (req.method === 'GET' && q.has('canvases')) return json(res, await say(jmCheck.list(profile).then(items => ({ ok: true, items }))));   // 这个号名下的画布（换号出片时挑）
    if (req.method === 'POST' && q.has('switch')) return json(res, await say(switchCanvas(q.get('p') || '', profile, q.get('to') || '')));
    if (req.method === 'POST' && q.has('models')) return json(res, JmModels ? await say(jmModels.update(profile)) : { ok: false, error: '流水线没装上 公用/即梦模型.js' });   // 照即梦现在的重拉模型清单（12-11，出片弹窗「更新」；jm-models.js）
    if (req.method === 'GET') {
      const status = await jm([...pf, 'auth', 'status']);
      const account = status.ok ? await jm([...pf, 'auth', 'account']) : null;
      return json(res, { profile, status, account });
    }
    if (req.method === 'POST' && q.has('login')) return json(res, await jm([...pf, 'auth', 'login']));
    if (req.method === 'POST' && q.has('wait')) {
      const code = q.get('code') || '';
      if (!/^[A-Za-z0-9_.~-]{6,200}$/.test(code)) throw httpErr(400, '授权码不对');
      return json(res, await jm([...pf, 'auth', 'wait', '--device-code', code, '--timeout', '50s'], 70e3));
    }
    throw httpErr(405, '不支持');
  }

  async function handle(req, res, url, { json, readBody, httpErr }) {
    const p = url.pathname, q = url.searchParams;
    try {
      if (p === '/api/jimeng') return await jimeng(req, res, q, { json, httpErr });
      if (req.method === 'GET' && p === '/api/job') {
        if (q.has('channels')) return json(res, { channels: SHOWN.filter(id => CHANNELS[id]).map(id => [id, CHANNELS[id]]).map(([id, c]) => {   // 照 SHOWN 的顺序（试验服务多一个假通道）
          const d = c.默认深度 ? c.默认深度() : '';   // 推理深度：能选哪几档、不选时用哪档（空＝照那个 AI 自己的默认，说不准是哪档）
          const m = c.默认模型 ? c.默认模型() : '';   // 模型：同上
          return { id, 名: c.名, 说明: c.说明, ok: c.ok(), hand: c.hand || '', 模型: (c.模型 || []).map(x => ({ id: x, 名: modelName(x) })), 默认模型: m, 默认模型名: modelName(m), 模型说明: c.模型说明 || '',
            深度: (c.深度 || []).map(x => ({ id: x, 名: depthName(x) })), 默认深度: d, 默认深度名: d ? depthName(d) : '', 深度说明: c.深度说明 || '' };
        }) });
        const name = q.get('p') || '';
        return json(res, { now: Date.now(), jobs: jobs.filter(j => !name || j.项目 === name).slice(-60).map(pub) });
      }
      if (req.method === 'POST' && p === '/api/job') {
        let b;
        try { b = JSON.parse((await readBody(req, 1e6)).toString('utf8')); } catch (e) { throw fail('请求读不了'); }
        if (q.has('take') || q.has('drop')) return json(res, await pick(b || {}, q.has('take')));
        return json(res, pub(await create(b || {})));
      }
      const m = /^\/api\/job\/([a-z0-9]+)$/.exec(p);
      if (m) {
        const j = byId.get(m[1]);
        if (!j) throw httpErr(404, '没有这个任务（每个项目只留最近 60 件）');
        if (req.method === 'POST' && q.has('cancel')) cancel(j);
        if (req.method === 'POST' && q.has('reply')) return json(res, await takeReply(j, (await readBody(req, 4e6)).toString('utf8')));   // 交给 AI 的：回复到了
        if (req.method === 'GET' && q.has('msg')) {   // 交给 AI 的话：页面弹出来给人复制（给我提示词），Claude 没开出来时也能看、能复制
          if (!j.交给 || !j.交代) throw httpErr(409, '要交代的话还没备好，等一两秒');
          return json(res, { 话: j.交代, 方式: j.交给.方式, 等: j.交给.等, 标题: j.标题, 要Codex: !!j.交给.要Codex, 回复: j.交给.回复, 说: KINDS[j.事].handSay || '', 接着: KINDS[j.事].handNext || '', 对话名: j.交给.名 || chatName(j), 会话: j.交给.会话 || '', 没发出: j.交给.没发出 || '' });   // 说：弹窗上那一句，这件事另有说法的（与AI沟通剧本）；对话名：话头一行那个（豆包工作要人照着改）；会话：自动发进 Codex 的
        }
        if (req.method === 'POST' && q.has('codex')) {   // 去 Codex 看：切到自动发进去的那个对话
          if (!j.交给 || !j.交给.会话) throw fail('这一个没有自动发进 Codex 的对话');
          await Draw.openThread(j.交给.会话);
          return json(res, pub(j));
        }
        if (req.method === 'POST' && q.has('reopen')) {   // Claude 里没看到新开的对话：再开一次（还没按发送的才行）；豆包工作：再复制一遍、再叫出来
          if (live(j) && j.交给 && j.交给.方式 === 'doubao' && j.交给.等) {
            try { await HAND.openDoubao(j.交代, { raise: true }); } catch (e) { throw fail('豆包工作没叫出来：' + e.message); }
            return json(res, pub(j));
          }
          if (!live(j) || !j.交给 || j.交给.方式 !== 'claude' || j.交给.等 !== '发送') throw fail('这一个不用再开了');
          try { await HAND.openClaude(j.交代, pj(j.项目)); } catch (e) { throw fail('Claude 桌面版的新对话没开起来：' + e.message); }
          return json(res, pub(j));
        }
        return json(res, pub(j));
      }
      throw httpErr(404, '没有这个接口');
    } catch (e) {
      if (e.plain) throw httpErr(400, e.message);
      throw e;
    }
  }
  const liveJobs = () => jobs.filter(live).map(j => ({ 事: j.事, 项目: j.项目, 段: j.段 || '', 名: str(j.名) }));   // 在做、排着的（filmed.js 看哪一版正在出片）
  return { handle, KINDS, liveJobs, create: b => create(b), silentOk };   // create、silentOk：资产改了自动核对（asset-sync.js）自己开任务、看能不能后台问 AI
};

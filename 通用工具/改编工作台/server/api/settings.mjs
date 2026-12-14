// 全局设置和健康检查：/api/settings、/api/health
// 12-14 起（R1）：AI 一律交给软件的 AI 任务，用哪个 AI 照页面「AI 用」选的（开任务时带上），这里不再有 AI 的设置——
//   没有了 engine、model、concurrency、claudePath，也不再找本机的 Claude、不再查版本。设置只剩字号。
// 规格 17.2：health 多回 app: "gaibian-gongzuotai" 和这次启动的 token（启动时认亲用）；linked：接没接上软件的本机服务（没接上叫不了 AI）。
import { httpError } from '../lib/http.mjs';

export const APP_VERSION = '1.0.0';
export const APP_NAME = 'gaibian-gongzuotai';

// 深浅颜色不在这里设：页面跟着软件的皮肤走（公用/皮肤.css）
const ALLOWED = {
  fontSize: (v) => ['小', '中', '大'].includes(v),
};
const MESSAGES = {
  fontSize: '字号只能是小、中、大。',
};

// 给页面看的设置：只有界面上有的那几样
const shown = (s) => Object.fromEntries(Object.keys(ALLOWED).map((k) => [k, s?.[k]]));

export default function register(router, ctx) {
  router.get('/api/health', async () => {
    // closing：正在收尾、马上退（后开的那个认锁时看它：收尾中的等一下就能接手）
    return { ok: true, app: APP_NAME, token: ctx.token || null, version: APP_VERSION, closing: !!ctx.closing, linked: !!ctx.service };
  });

  router.get('/api/settings', async () => shown(ctx.settings.get()));

  router.put('/api/settings', async (req, res, { body }) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'badBody', '发过来的设置不完整。');
    const patch = {};
    for (const [k, v] of Object.entries(body)) {
      if (!(k in ALLOWED)) continue;
      if (!ALLOWED[k](v)) throw httpError(400, 'badSetting', MESSAGES[k]);
      patch[k] = typeof v === 'string' ? v.trim() : v;
    }
    return shown(await ctx.settings.set(patch));
  });
}

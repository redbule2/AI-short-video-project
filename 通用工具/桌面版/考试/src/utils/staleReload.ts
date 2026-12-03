// 壳子自己的（不是照搬的）：考试页重打以后，开着的旧页面点菜单打不开（2026-12-02 他碰上过）。
// 各页打出来的文件名带哈希，重打时旧的被清掉；旧页面再去拿，就报「Failed to fetch dynamically imported module」。
// 这时整页刷新一回、直接进要去的那一页，就是新版了。10 秒内刷过还打不开（新版自己坏了、本机服务停了）就不再刷，照常报错。
// 页里有没存的字时，刷新前壳子照常问「离开／留下」（main.js 的 will-prevent-unload）。

const STALE = /Failed to fetch dynamically imported module|Unable to preload CSS/;
const KEY = "exam:reload-for-new-version";
const QUIET_MS = 10_000;

/** 是不是「旧页面拿不到重打后的新文件」这种错 */
export function isStaleChunkError(error: unknown) {
  return STALE.test(error instanceof Error ? error.message : String(error));
}

type Env = {
  storage: Pick<Storage, "getItem" | "setItem">;
  history: Pick<History, "replaceState">;
  reload: () => void;
  now: () => number;
  log: (text: string) => void;
};

const browser = (): Env => ({
  storage: sessionStorage,
  history,
  reload: () => location.reload(),
  now: () => Date.now(),
  log: text => console.error(text) // 壳子只把页面的 error 记进日志
});

/** 刷新一回进 path（hash 路由里的那一段）；10 秒内刷过就不刷，回 false。 */
export function reloadInto(path: string, env: Env = browser()) {
  const last = Number(env.storage.getItem(KEY)) || 0;
  if (Math.abs(env.now() - last) < QUIET_MS) return false;
  env.storage.setItem(KEY, String(env.now()));
  env.log(`考试页换了新版，旧页面打不开「${path}」，刷新一回进新版`);
  env.history.replaceState(null, "", "#" + path);
  env.reload();
  return true;
}

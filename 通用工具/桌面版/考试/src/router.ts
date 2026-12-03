// 壳子自己的（不是照搬的）：把路由建起来。有哪几页在 pages.ts。
import { createRouter, createWebHashHistory } from "vue-router";
import { allowed, homeOf, routes } from "./pages";
import { useUserStoreHook } from "@/store/modules/user";
import { isStaleChunkError, reloadInto } from "@/utils/staleReload";

const router = createRouter({ history: createWebHashHistory(), routes });

router.beforeEach(to =>
  allowed(to.meta.roles, useUserStoreHook().roles) ? true : homeOf(to.path)
);
router.afterEach(to => {
  document.title = String(to.meta.title || "考试");
});
// 考试页重打以后，开着的旧页面拿不到新文件：刷新一回进要去的那一页（见 utils/staleReload.ts）
router.onError((error, to) => {
  if (isStaleChunkError(error) && reloadInto(to.fullPath)) return;
  console.error(error); // 挂了 onError，vue-router 就不自己报了：照旧报，壳子记进日志
});

export default router;

// 壳子自己那几样的测试（照搬来的考试逻辑，测试在 features/exam 里，也是照搬的）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { reactive } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALL_MENU,
  CHAT_HOME,
  HOME,
  MENU,
  REAL_PERSON_HOME,
  REAL_PERSON_PICK,
  TEAM_HOME,
  TEAM_MENU,
  allowed,
  cachedPages,
  homeOf,
  isTeamPath,
  menuOf as menuAt,
  routes,
  setTeamMenuSplit
} from "./pages";
import { rolesOf, useUserStoreHook } from "@/store/modules/user";
import { http, toDeskOptions, toHttpError } from "@/utils/http";
import { isStaleChunkError, reloadInto } from "@/utils/staleReload";

const pages = routes.filter(route => route.component);
/** 这个人在这一排里看得到哪几项 */
const seen = (menu: string[], accountType: string) =>
  menu.filter(path =>
    allowed(routes.find(route => route.path === path)?.meta?.roles, rolesOf(accountType))
  );
const menuOf = (accountType: string) => seen(MENU, accountType);

afterEach(() => vi.unstubAllGlobals());

describe("有哪几页", () => {
  it("十六页都在，名字和页里写的一样（缓存靠这个名字认）", () => {
    expect(pages.map(route => route.path)).toEqual([
      "/exam/papers",
      "/exam/trainings",
      "/exam/results",
      "/exam/manual-grading-tasks",
      "/exam/video-grading",
      "/exam/my",
      "/exam/paper-edit",
      "/exam/take",
      "/exam/review",
      "/exam/manual-grading-assignments",
      "/exam/manual-grading",
      "/team",
      "/real-person",
      "/real-person/pick",
      "/collaboration",
      "/chat"
    ]);
    for (const route of pages) {
      const file = fileURLToPath(new URL(`./views${route.path}/index.vue`, import.meta.url));
      expect(readFileSync(file, "utf8")).toContain(`defineOptions({ name: "${String(route.name)}" })`);
    }
  });

  it("答题、阅卷安排、人工阅卷每回重来，别的切走不重来", () => {
    expect(cachedPages).toEqual([
      "ExamPapers",
      "ExamTrainings",
      "ExamResults",
      "ExamManualGradingTasks",
      "ExamMy",
      "ExamPaperEdit",
      "ExamReview",
      "MyTeam",
      "RealPersonLibrary",
      "CollaborationCenter",
      "TeamChat"
    ]);
  });

  it("「消息」：人人能进；只有它一页，顶上不摆那一排；老壳子并成一排时不往里并（老壳子不在后台收新消息）", () => {
    const chat = routes.find(route => route.path === CHAT_HOME);
    expect([chat?.meta?.title, chat?.meta?.bare, allowed(chat?.meta?.roles, [])]).toEqual(["消息", true, true]);
    expect(routes.filter(route => route.meta?.bare).map(route => route.path)).toEqual([REAL_PERSON_PICK, CHAT_HOME]);
    expect([...ALL_MENU, ...MENU, ...TEAM_MENU]).not.toContain(CHAT_HOME);
  });

  it("考试那一排：团队负责人看不到「我的阅卷」，成员看不到「试卷管理」；团队不在这一排了", () => {
    expect(menuOf("owner")).toEqual(["/exam/papers", "/exam/trainings", "/exam/results", "/exam/video-grading", "/exam/my"]);
    expect(menuOf("sub")).toEqual(["/exam/trainings", "/exam/results", "/exam/manual-grading-tasks", "/exam/video-grading", "/exam/my"]);
    expect(allowed(routes.find(route => route.path === HOME)?.meta?.roles, [])).toBe(true);
  });

  it("视频阅卷供已登录考官进入，离开页面卸载播放器", () => {
    const video = routes.find(route => route.path === "/exam/video-grading");
    expect(video?.meta?.keepAlive).toBe(false);
    expect(allowed(video?.meta?.roles, ["owner"])).toBe(true);
    expect(allowed(video?.meta?.roles, ["sub"])).toBe(true);
    expect(allowed(video?.meta?.roles, [])).toBe(false);
  });

  it("「培训」：排在试卷管理后面，人人能进（排名大家都能看，新建、修改、删除由后台只认负责人）", () => {
    const training = routes.find(route => route.path === "/exam/trainings");
    expect([training?.meta?.title, training?.meta?.keepAlive, allowed(training?.meta?.roles, [])]).toEqual(["培训", true, true]);
    expect(MENU.indexOf("/exam/trainings")).toBe(MENU.indexOf("/exam/papers") + 1);
    expect(menuAt("/exam/trainings")).toBe(ALL_MENU);
  });

  it("我的团队那一排：人人有「我的团队」「真人库」，「账号管理」只有团队负责人有", () => {
    expect(seen(TEAM_MENU, "owner")).toEqual(["/team", "/real-person", "/collaboration"]);
    expect(seen(TEAM_MENU, "sub")).toEqual(["/team", "/real-person"]);
    expect(allowed(routes.find(route => route.path === TEAM_HOME)?.meta?.roles, [])).toBe(true);
    const titleOf = (path: string) => routes.find(route => route.path === path)?.meta?.title;
    expect([titleOf("/team"), titleOf(REAL_PERSON_HOME), titleOf("/collaboration")]).toEqual(["我的团队", "真人库", "账号管理"]);
  });

  it("「真人库」人人能进（能做什么看后台给的那一档）；「挑真人」是流水线开的小窗：顶上不摆那一排，不进哪一排菜单", () => {
    const library = routes.find(route => route.path === REAL_PERSON_HOME);
    const pick = routes.find(route => route.path === REAL_PERSON_PICK);
    expect([library?.meta?.keepAlive, allowed(library?.meta?.roles, [])]).toEqual([true, true]);
    expect([pick?.meta?.bare, pick?.meta?.keepAlive, allowed(pick?.meta?.roles, [])]).toEqual([true, false, true]);
    expect([...ALL_MENU, ...MENU, ...TEAM_MENU]).not.toContain(REAL_PERSON_PICK);
  });

  it("壳子菜单里有「我的团队」一项：在哪一项里就摆哪一排；进不去的页退回这一项自己的首页", () => {
    setTeamMenuSplit(true);
    try {
      expect([isTeamPath("/team"), isTeamPath("/real-person"), isTeamPath("/collaboration"), isTeamPath("/exam/my")]).toEqual([true, true, true, false]);
      expect(menuAt("/real-person")).toBe(TEAM_MENU);
      expect(menuAt("/team")).toBe(TEAM_MENU);
      expect(menuAt("/collaboration")).toBe(TEAM_MENU);
      expect(menuAt("/exam/results")).toBe(MENU);
      expect(homeOf("/collaboration")).toBe(TEAM_HOME); // 成员进不了账号管理：回我的团队，不是掉到考试去
      expect(homeOf("/exam/papers")).toBe(HOME);
    } finally {
      setTeamMenuSplit(false);
    }
  });

  it("老壳子（菜单里没有「我的团队」一项）配上新页面：两排并成一排，团队那两页不会没处进", () => {
    expect(ALL_MENU).toEqual([...MENU, "/team", "/real-person", "/collaboration"]);
    expect(menuAt("/exam/my")).toBe(ALL_MENU);
    expect(menuAt("/team")).toBe(ALL_MENU);
    expect(seen(menuAt("/exam/my"), "owner")).toEqual(["/exam/papers", "/exam/trainings", "/exam/results", "/exam/video-grading", "/exam/my", "/team", "/real-person", "/collaboration"]);
    expect(seen(menuAt("/exam/my"), "sub")).toEqual(["/exam/trainings", "/exam/results", "/exam/manual-grading-tasks", "/exam/video-grading", "/exam/my", "/team", "/real-person"]);
    expect(homeOf("/collaboration")).toBe(HOME); // 只有一排、一个首页
  });
});

describe("登录的人", () => {
  it("角色照旧后台：主账号 admin + owner，别的都算成员", () => {
    expect(rolesOf("owner")).toEqual(["admin", "owner"]);
    expect(rolesOf("sub")).toEqual(["sub"]);
    expect(rolesOf("")).toEqual(["sub"]);
    const user = useUserStoreHook();
    user.fill({ username: "boss", nickname: "老板", accountType: "owner" });
    expect([user.username, user.nickname, user.roles]).toEqual(["boss", "老板", ["admin", "owner"]]);
    user.fill(null);
    expect([user.username, user.roles]).toEqual(["", []]);
  });
});

describe("问服务器", () => {
  it("带的东西转成纯数据；一张图单独带", async () => {
    const data = reactive({ answers: { q1: { answer: "A", skip: undefined } } });
    const sent = await toDeskOptions({ params: { pageIndex: 1 }, data });
    expect(sent).toEqual({ query: { pageIndex: 1 }, body: { answers: { q1: { answer: "A" } } } });
    expect(sent.body).not.toBe(data);
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3])], "图.png", { type: "image/png" }));
    const file = (await toDeskOptions({ data: form })).file as { name: string; type: string; bytes: ArrayBuffer };
    expect([file.name, file.type, [...new Uint8Array(file.bytes)]]).toEqual(["图.png", "image/png", [1, 2, 3]]);
    expect(await toDeskOptions()).toEqual({});
    expect(await toDeskOptions({ binary: true })).toEqual({ binary: true }); // 要一张图（聊天里的）：壳子回图本身
  });

  it("连不上说看看网络；状态码不对带着服务器的话抛出去", () => {
    expect(toHttpError({ ok: false, status: 0, data: null }).message).toBe("连不上服务器，看看网络");
    const error = toHttpError({ ok: false, status: 500, data: { message: "坏了" } }) as Error & { response: unknown };
    expect(error.response).toEqual({ status: 500, data: { message: "坏了" } });
  });

  it("经桌面软件去问：回的是服务器给的那一整份", async () => {
    const api = vi.fn(async () => ({ ok: true, status: 200, data: { success: true, data: 1 } }));
    vi.stubGlobal("window", { desk: { api } });
    expect(await http.request("get", "/api/exam/my", { params: { a: 1 } })).toEqual({ success: true, data: 1 });
    expect(api).toHaveBeenCalledWith("get", "/api/exam/my", { query: { a: 1 } });
    api.mockResolvedValueOnce({ ok: false, status: 0, data: null } as never);
    await expect(http.post("/api/exam/papers", { data: {} })).rejects.toThrow("连不上服务器");
  });

  it("不在桌面软件里：说清楚", async () => {
    vi.stubGlobal("window", {});
    await expect(http.request("get", "/api/exam/my")).rejects.toThrow("这一页要在桌面软件里打开");
  });
});

describe("考试页重打以后，开着的旧页面点菜单", () => {
  /** 假的浏览器：存的、地址、刷新、钟、日志 */
  const fakeEnv = () => {
    const saved = new Map<string, string>();
    let clock = 1_000_000;
    const env = {
      storage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => void saved.set(key, value)
      },
      history: { replaceState: vi.fn() },
      reload: vi.fn(),
      now: () => clock,
      log: vi.fn()
    };
    return { env, wait: (ms: number) => void (clock += ms) };
  };

  it("认得出「拿不到新文件」：页面的 js、css 都算；别的错不算", () => {
    expect(
      isStaleChunkError(
        new TypeError(
          "Failed to fetch dynamically imported module: http://127.0.0.1:8766/通用工具/桌面版/页面/考试/assets/results-ZGqG1lJf.js"
        )
      )
    ).toBe(true);
    expect(isStaleChunkError(new Error("Unable to preload CSS for ./assets/results-BVNkMHaZ.css"))).toBe(true);
    expect(isStaleChunkError(new Error("这个地址不许问"))).toBe(false);
    expect(isStaleChunkError(undefined)).toBe(false);
  });

  it("刷新一回，直接进要去的那一页（带着查询），日志里记一句", () => {
    const { env } = fakeEnv();
    expect(reloadInto("/exam/results?paperId=p1", env)).toBe(true);
    expect(env.history.replaceState).toHaveBeenCalledWith(null, "", "#/exam/results?paperId=p1");
    expect(env.reload).toHaveBeenCalledTimes(1);
    expect(env.log).toHaveBeenCalledWith(expect.stringContaining("/exam/results?paperId=p1"));
  });

  it("10 秒内刷过还打不开就不再刷（免得来回刷）；过了 10 秒又能刷", () => {
    const { env, wait } = fakeEnv();
    reloadInto("/exam/results", env);
    wait(3_000);
    expect(reloadInto("/exam/results", env)).toBe(false);
    expect(env.reload).toHaveBeenCalledTimes(1);
    wait(10_000);
    expect(reloadInto("/exam/trainings", env)).toBe(true);
    expect(env.reload).toHaveBeenCalledTimes(2);
  });

  it("路由打不开时走这条：拿不到新文件就刷新进要去的那一页，别的错照旧报", () => {
    const source = readFileSync(fileURLToPath(new URL("./router.ts", import.meta.url)), "utf8");
    expect(source).toMatch(/router\.onError\(\(error, to\) => \{\s*if \(isStaleChunkError\(error\) && reloadInto\(to\.fullPath\)\) return;\s*console\.error\(error\);/);
  });
});

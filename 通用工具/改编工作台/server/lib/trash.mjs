// 进回收站：给了 trashDir 就移进那个目录（测试用），否则送进 Windows 回收站。
// 送回收站用软件共用的那一份（.agents\skills\annotate-live\recycle.js 的 send），这里不另写一套。
// 从不彻底删除任何东西。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { stamp, randomId } from './ids.mjs';

const require = createRequire(import.meta.url);
// recycle.js 在软件目录的 .agents\skills\annotate-live\ 里：从这个文件往上数（lib → server → 改编工作台 → 通用工具 → 软件目录）
export const RECYCLE_JS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '.agents', 'skills', 'annotate-live', 'recycle.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function exists(p) {
  try { await fs.lstat(p); return true; } catch { return false; }
}

// Windows 上文件刚被别人读着时 rename 会报 EPERM/EBUSY，稍等重试几次
async function renameRetry(from, to) {
  let last;
  for (let i = 0; i < 8; i++) {
    try { await fs.rename(from, to); return; } catch (e) {
      last = e;
      if (e.code === 'EXDEV') throw e;
      if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(e.code)) throw e;
      await sleep(40 * (i + 1));
    }
  }
  throw last;
}

async function moveInto(absPath, trashDir) {
  await fs.mkdir(trashDir, { recursive: true });
  const base = path.basename(absPath);
  let target = path.join(trashDir, `${stamp()}_${base}`);
  if (await exists(target)) target = path.join(trashDir, `${stamp()}_${randomId(4)}_${base}`);
  try {
    await renameRetry(absPath, target);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // 跨盘：先复制过去，再把原处移走（复制成功后才动原处）
    await fs.cp(absPath, target, { recursive: true });
    await fs.rm(absPath, { recursive: true, force: true });
  }
  return target;
}

function notRecycled(cause) {
  const e = new Error('没能把文件放进回收站，可能正被别的程序打开着。关掉它再试一次。');
  e.cause = cause;
  return e;
}

// 交给 recycle.js 的 send 送；它送完看原处没了才算送走，没送走就照原来的话报错。
// run：send 的第二个参数（真去送的那一步），只给测试换成假的；平时不给，用 recycle.js 自己的
async function recycle(absPath, run) {
  let r;
  try {
    r = await require(RECYCLE_JS).send([absPath], run);
  } catch (err) {
    throw notRecycled(err);
  }
  if (r.没送走.length || !r.送走.length) throw notRecycled(r.没送走[0]?.why);
}

// 一批一起交给 recycle.js 送：只起一回 PowerShell。整批出错（PowerShell 没开起来、超时）时看原处还在不在，不在的算送走了
async function recycleMany(list, run) {
  try {
    const r = await require(RECYCLE_JS).send(list, run);
    return { sent: r.送走, failed: r.没送走.map((x) => ({ path: x.path, why: x.why })) };
  } catch (err) {
    const sent = []; const failed = [];
    for (const p of list) {
      if (await exists(p)) failed.push({ path: p, why: (err && err.message) || '没送成' });
      else sent.push(p);
    }
    return { sent, failed };
  }
}

// 建一个回收站函数：trash(absPath) → 送去哪儿了（替身目录时返回新路径，真回收站返回 null）
// trash.many(paths) → { sent: [完整路径], failed: [{ path, why }] }：一批一起送（导出时换掉几百个旧文件，一个一个送要起几百回 PowerShell）。
//   本来就不在的算送走了；送不走的不抛错，交给调用的一方说
export function createTrash({ trashDir, recycleRun } = {}) {
  async function trash(absPath) {
    const p = path.resolve(absPath);
    if (!(await exists(p))) return null;
    if (trashDir) return moveInto(p, path.resolve(trashDir));
    await recycle(p, recycleRun);
    return null;
  }
  trash.many = async function many(paths) {
    const list = [...new Set((paths || []).map((x) => path.resolve(x)))];
    const sent = []; const here = [];
    for (const p of list) ((await exists(p)) ? here : sent).push(p);
    if (!here.length) return { sent, failed: [] };
    if (!trashDir) {
      const r = await recycleMany(here, recycleRun);
      return { sent: [...sent, ...r.sent], failed: r.failed };
    }
    const failed = [];
    for (const p of here) {
      try { await moveInto(p, path.resolve(trashDir)); sent.push(p); } catch (e) { failed.push({ path: p, why: (e && (e.code || e.message)) || '没挪走' }); }
    }
    return { sent, failed };
  };
  return trash;
}

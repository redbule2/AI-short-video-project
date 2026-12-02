/* 把教程视频锁上（小样，2026-12-02）：node scripts/lock-video.mjs <视频.mp4> [更多视频…]
   每个视频旁边出一份同名的「.加密视频」，只有我们的软件放得出来（格式见 lib/lessons.js）；原来的 mp4 不动。
   钥匙记进这台电脑的钥匙本：软件的设置文件夹（%APPDATA%\Liushuixian；ANTOU_DESK_DATA 能换）里的 教程钥匙.json。正式版钥匙放服务器。
   锁完整份开一遍、和原片比对，对上了才换上；同一个视频再锁一回，旧钥匙从钥匙本里删掉。 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../lib/lessons.js');
const { writeAtomic } = require('../lib/settings.js');

const files = process.argv.slice(2);
if (!files.length) { console.error('用法：node scripts/lock-video.mjs <视频.mp4> [更多视频…]'); process.exit(1); }
const data = process.env.ANTOU_DESK_DATA ? path.resolve(process.env.ANTOU_DESK_DATA) : path.join(process.env.APPDATA || '', 'Liushuixian');
const keysFile = path.join(data, L.KEYS_FILE);

const sha256 = file => new Promise((ok, bad) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', bad);
});

for (const src of files.map(f => path.resolve(f))) {
  if (!/\.mp4$/i.test(src) || !fs.existsSync(src)) { console.error('没锁（只锁存在的 mp4）：' + src); process.exitCode = 1; continue; }
  const dst = src.replace(/\.mp4$/i, L.EXT), part = dst + '.part';
  const key = crypto.randomBytes(32);
  const t0 = Date.now();
  try {
    const head = await L.lockFile(src, part, { key });
    if (await L.digest(part, key) !== await sha256(src)) throw new Error('锁完开出来和原片对不上');
    const keys = L.readKeys(keysFile);
    try { delete keys[(await L.headOf(dst)).id]; } catch (e) { /* 以前没锁过 */ }
    keys[head.id] = { 钥匙: key.toString('base64'), 课: path.basename(path.dirname(src)), 时间: new Date().toISOString() };
    writeAtomic(keysFile, JSON.stringify(keys, null, 2));
    fs.renameSync(part, dst);
    console.log(`锁好了（${((Date.now() - t0) / 1000).toFixed(1)} 秒，${(head.size / 1048576).toFixed(1)} MB）：${dst}`);
  } catch (e) {
    fs.rmSync(part, { force: true });
    console.error('没锁成：' + src + '\n　' + e.message);
    process.exitCode = 1;
  }
}
console.log('钥匙本：' + keysFile);

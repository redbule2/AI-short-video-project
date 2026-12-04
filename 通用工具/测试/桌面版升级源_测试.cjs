'use strict';
/* 桌面版/scripts/feed.cjs：升级包放网盘（2026-12-04）。传上去的 latest.yml 把安装包地址写成网盘的完整地址，
   装着老版本、还在问服务器的软件照样去网盘下；别的字（版本、sha512、签名）一个不动。 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const http = require('node:http');
const path = require('node:path');
const { NETDISK, SERVER, ymlGet, farFeed, packageOf, checkPublishedFeed } = require('../桌面版/scripts/feed.cjs');

const DESK = path.join(__dirname, '..', '桌面版');
const local = [
  'version: 0.1.11',
  'files:',
  '  - url: Liushuixian-0.1.11-x64.exe',
  '    sha512: abc+/=',
  '    size: 155473018',
  'path: Liushuixian-0.1.11-x64.exe',
  'sha512: abc+/=',
  "releaseDate: '2026-12-04T11:01:35.656Z'",
  "signature: 'c2lnbmF0dXJl'",
  '',
].join('\n');

test('安装包地址写成网盘的完整地址，别的字一个不动', () => {
  const far = farFeed(local);
  const exe = NETDISK.feed + 'Liushuixian-0.1.11-x64.exe';
  assert.equal(ymlGet(far, 'path'), exe);
  assert.match(far, new RegExp(`^  - url: ${exe.replace(/[.]/g, '\\.')}$`, 'm'));
  for (const k of ['version', 'sha512', 'releaseDate', 'signature']) assert.equal(ymlGet(far, k), ymlGet(local, k));
  assert.equal(far.split('\n').length, local.split('\n').length);
  assert.equal(farFeed(far), far, '已经是完整地址的不再改');
});

test('Windows 换行照样认、照样留着', () => {
  const crlf = local.replace(/\n/g, '\r\n');
  const far = farFeed(crlf);
  assert.ok(!/[^\r]\n/.test(far), '换行还是 CRLF');
  assert.equal(far.replace(/\r\n/g, '\n'), farFeed(local));
});

test('认得出安装包的地址和文件名：文件名、完整地址两种写法', () => {
  assert.deepEqual(packageOf(local, SERVER.feed), { url: SERVER.feed + 'Liushuixian-0.1.11-x64.exe', name: 'Liushuixian-0.1.11-x64.exe' });
  assert.deepEqual(packageOf(farFeed(local), SERVER.feed), { url: NETDISK.feed + 'Liushuixian-0.1.11-x64.exe', name: 'Liushuixian-0.1.11-x64.exe' });
});

test('老软件（electron-updater）问服务器拿到这份 latest.yml，下安装包、blockmap 都去网盘', () => {
  const pkgDir = path.dirname(require.resolve('electron-updater/package.json', { paths: [DESK] }));
  const { newUrlFromBase } = require(path.join(pkgDir, 'out', 'util.js'));
  const far = farFeed(local);
  const exe = newUrlFromBase(ymlGet(far, 'path'), new URL(SERVER.feed));
  assert.equal(exe.href, NETDISK.feed + 'Liushuixian-0.1.11-x64.exe');
  // 差量下载：新版的 blockmap 跟着安装包的地址走，旧版的照新版地址把版本号换掉
  assert.equal(newUrlFromBase(`${exe.pathname}.blockmap`, exe).href, NETDISK.feed + 'Liushuixian-0.1.11-x64.exe.blockmap');
});

test('核对两个更新源的版本，允许补发相同清单，读不清或版本倒退时停下', async t => {
  const next = farFeed(local);
  const replies = new Map([
    ['/new/latest.yml', [200, next]],
    ['/old/latest.yml', [200, local.replace('version: 0.1.11', 'version: 0.1.9')]],
    ['/higher/latest.yml', [200, local.replace('version: 0.1.11', 'version: 0.2.0')]],
    ['/conflict/latest.yml', [200, next.replace('c2lnbmF0dXJl', 'conflicting-signature')]],
    ['/invalid/latest.yml', [200, 'version: ???']],
    ['/unavailable/latest.yml', [503, '']],
    ['/website/latest.yml', [200, '<!doctype html><html></html>']],
  ]);
  const server = http.createServer((req, res) => {
    const [status, text] = replies.get(req.url) || [404, ''];
    res.writeHead(status).end(text);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const check = (dir, options) => checkPublishedFeed('试更新源', `${base}${dir}/`, next, options);

  assert.deepEqual(await Promise.all([check('new'), check('old')]), ['0.1.11', '0.1.9']);
  assert.equal(await check('missing'), '');
  assert.equal(await check('website', { servesWebsite: true }), '');
  await assert.rejects(check('website'), /有效版本号/);
  await assert.rejects(check('invalid'), /有效版本号/);
  await assert.rejects(check('unavailable'), /HTTP 503/);
  await assert.rejects(check('higher'), /必须比它新/);
  await assert.rejects(check('conflict'), /同版本只可补发相同清单/);
});

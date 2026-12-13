'use strict';
/* ============================================================
   送回收站（2026-12-08 他定：「没有出片之前，不要存到历史记录，出片了，不满意，才能算历史记录」）。
   没出过片的提示词删掉时不进历史记录，送回收站：点错了还能到回收站里还原。
   Windows 的 SHFileOperationW（FO_DELETE，带 FOF_ALLOWUNDO），不弹窗、不问；送完看原处没了才算送走。
   PowerShell 跑一段 C#；路径从标准输入传（UTF-8 再 base64：中文路径不乱，几样一起送也不怕命令行太长）。
   用法：await send([完整路径, ...]) → { 送走: [完整路径], 没送走: [{ path, why }] }；run 能换成假的（测试用）
   接口在 server.js：POST /api/fs/<文件夹>?recycle  {"names": [这一层里的名字]}
   测试：node --test 通用工具/测试/送回收站_测试.cjs
   ============================================================ */
const fsp = require('fs').promises;
const { spawn } = require('child_process');

const PS = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class AntouBin {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
  '  struct Op { public IntPtr hwnd; public uint func; public string from; public string to; public ushort flags; public int aborted; public IntPtr map; public string title; }',
  '  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperationW(ref Op op);',
  '  public static int Send(string p) { var o = new Op(); o.func = 3; o.from = p + "\\0\\0"; o.flags = 0x0454; return SHFileOperationW(ref o); }',   // 3 = FO_DELETE；0x0454 = 不弹窗、不问、能还原、出错不弹框
  '}',
  '"@',
  '$raw = [Console]::In.ReadToEnd()',
  '$list = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($raw.Trim())) | ConvertFrom-Json',
  'foreach ($p in $list) { [Console]::Out.WriteLine([AntouBin]::Send([string]$p)) }',
].join('\n');

/* 交给 PowerShell 送，回每一样的返回码（0 是送成了） */
function runPs(list) {
  if (process.platform !== 'win32') return Promise.reject(new Error('只有 Windows 能送回收站'));
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS, 'utf16le').toString('base64')], { windowsHide: true });
    let out = '', err = '';
    const t = setTimeout(() => { ps.kill(); reject(new Error('送回收站一分钟还没完')); }, 60e3);
    ps.stdout.on('data', d => { out += d; });
    ps.stderr.on('data', d => { err += d; });
    ps.on('error', e => { clearTimeout(t); reject(e); });
    ps.on('close', code => {
      clearTimeout(t);
      if (code !== 0) return reject(new Error('送回收站没成：' + (err.trim().slice(0, 300) || '退出码 ' + code)));
      resolve(out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(Number));
    });
    ps.stdin.end(Buffer.from(JSON.stringify(list), 'utf8').toString('base64'));
  });
}

const there = p => fsp.lstat(p).then(() => true, () => false);

async function send(paths, run = runPs) {
  const list = [...new Set((paths || []).map(String).filter(Boolean))];
  const r = { 送走: [], 没送走: [] };
  if (!list.length) return r;
  const codes = await run(list);
  for (const [i, p] of list.entries()) {
    if (!(await there(p))) r.送走.push(p);
    else r.没送走.push({ path: p, why: codes[i] ? '回收站没收下（' + codes[i] + '）' : '原处还在' });
  }
  return r;
}

module.exports = { send, runPs };

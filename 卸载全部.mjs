/**
 * 彻底卸载：把插件在这台电脑上留下的一切都清掉。
 *
 *   node 卸载全部.mjs            卸掉功能，保留 data/（用量历史，想留作纪念）
 *   node 卸载全部.mjs --purge    连 data/ 一起删，一点不留
 *
 * 做的事：
 *   1. 从 App 里移除悬浮窗
 *   2. 结束后台看护进程（watch.mjs）
 *   3. 还原被接管的快捷方式
 *   4. 删掉开机自启项（如果装过）
 *   5. --purge 时删除 data/ config.json 隐藏启动.vbs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PURGE = process.argv.includes('--purge');
const ok = (s) => console.log('  \u2713 ' + s);
const warn = (s) => console.log('  ! ' + s);
const step = (s) => console.log('\n' + s);

function runPS(script) {
  try {
    return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 30000, encoding: 'utf8' });
  } catch (e) { return null; }
}

console.log('');
console.log('  Cancri 用量悬浮窗 · 彻底卸载');
console.log('  ' + '-'.repeat(44));

// 1) 移除悬浮窗
step('[1/5] 移除悬浮窗');
try {
  execFileSync(process.execPath, [path.join(ROOT, 'inject.mjs'), '--remove'],
    { cwd: ROOT, windowsHide: true, timeout: 30000, stdio: 'pipe' });
  ok('已从 App 页面移除');
} catch { warn('App 没开或已移除，跳过'); }

// 2) 结束看护进程
step('[2/5] 结束后台看护进程');
const killed = runPS(
  "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" -ErrorAction SilentlyContinue | " +
  "Where-Object { $_.CommandLine -like '*watch.mjs*' } | " +
  "ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Output $_.ProcessId } catch {} }"
);
if (killed && killed.trim()) ok('已结束 PID: ' + killed.trim().split(/\s+/).join(', '));
else warn('没有在跑的看护进程');

// 3) 还原快捷方式
step('[3/5] 还原快捷方式');
const ps1 = path.join(ROOT, '还原快捷方式.ps1');
if (fs.existsSync(ps1)) {
  const out = runPS('& \'' + ps1.replace(/'/g, "''") + '\'');
  if (out && out.includes('[OK]')) ok('桌面 / 开始菜单快捷方式已还原');
  else if (out && out.includes('没有备份')) warn('没有备份，无需还原');
  else warn('还原时遇到问题，可手动双击 还原快捷方式.bat');
} else warn('缺少 还原快捷方式.ps1');

// 4) 开机自启
step('[4/5] 清理开机自启');
const su = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
let removed = 0;
try {
  for (const f of fs.readdirSync(su)) {
    const full = path.join(su, f);
    let txt = '';
    try { txt = fs.readFileSync(full, 'utf8'); } catch {}
    if (/cancri|car用量|watch\.mjs|隐藏启动/i.test(f) || /cancri|car用量|watch\.mjs|隐藏启动/i.test(txt)) {
      fs.unlinkSync(full); removed++;
    }
  }
} catch {}
if (removed) ok('已删除 ' + removed + ' 个自启项');
else ok('没有自启项（本来就没装）');

// 5) 数据
step('[5/5] 数据文件');
const dataDir = path.join(ROOT, 'data');
const cfgFile = path.join(ROOT, 'config.json');
const vbsFile = path.join(ROOT, '隐藏启动.vbs');
if (PURGE) {
  for (const p of [dataDir, cfgFile, vbsFile]) {
    try { if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); ok('已删除 ' + path.basename(p)); } } catch (e) { warn('删不掉 ' + path.basename(p)); }
  }
} else {
  ok('保留 data/（用量历史）与 config.json');
  console.log('    想连这些一起删：node 卸载全部.mjs --purge');
}

console.log('');
console.log('  ' + '-'.repeat(44));
console.log('  卸载完成。源码文件还在这个文件夹里，直接删掉整个文件夹即可。');
console.log('  你的 Cancri Code 本身没有被动过任何设置。');
console.log('');

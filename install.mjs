/**
 * 一条命令装完：node install.mjs
 *
 * 给 AI 助手用的一步式安装器。它会：
 *   1. 检查 Node 版本
 *   2. 找到 Cancri Code 在哪（找不到就报错并给出手动办法）
 *   3. 生成隐藏启动器 + 写 config.json
 *   4. 接管桌面 / 开始菜单快捷方式（先备份，可还原）
 *   5. 自检：确认备份、确认快捷方式指向
 *
 *   node install.mjs          交互式（会先问一句）
 *   node install.mjs --yes    非交互，AI 直接用这个
 *   node install.mjs --check  只体检，不改任何东西
 *
 * 装完只需用户做一件事：把 Cancri Code 关掉，再从图标重新打开。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findCancriExe, readConfig, PORT } from './config.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ARGS = process.argv.slice(2);
const YES = ARGS.includes('--yes') || ARGS.includes('-y');
const CHECK_ONLY = ARGS.includes('--check');

const ok = (s) => console.log('  [OK] ' + s);
const bad = (s) => console.log('  [X ] ' + s);
const info = (s) => console.log('       ' + s);
const step = (n, s) => console.log('\n[' + n + '] ' + s);

const PS_PREFIX = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;';

function psRun(command, opts) {
  const o = opts || {};
  return execFileSync('powershell', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-Command', PS_PREFIX + command,
  ], { cwd: ROOT, windowsHide: true, timeout: o.timeout || 60000, encoding: 'utf8' });
}

function psFile(script, timeoutMs) {
  const full = path.join(ROOT, script).replace(/'/g, "''");
  return psRun("& '" + full + "'", { timeout: timeoutMs });
}

function readShortcuts() {
  const cmd = [
    '$sh=New-Object -ComObject WScript.Shell;',
    '$ps=@((Join-Path ([Environment]::GetFolderPath(\'Desktop\')) \'Cancri Code.lnk\'),',
    '(Join-Path $env:APPDATA \'Microsoft\\Windows\\Start Menu\\Programs\\Cancri Code.lnk\'));',
    'foreach($p in $ps){if(Test-Path $p){$l=$sh.CreateShortcut($p);',
    'Write-Output ($p + \'||\' + $l.TargetPath + \'||\' + $l.Arguments)}}',
  ].join(' ');
  try {
    const out = psRun(cmd, { timeout: 20000 }).trim();
    return out.split(/\r?\n/).filter(Boolean).map((l) => {
      const parts = l.split('||');
      return { path: parts[0], target: parts[1], args: parts[2] };
    });
  } catch { return []; }
}

console.log('');
console.log('  Cancri 用量悬浮窗 · 安装器');
console.log('  ' + '-'.repeat(46));

// 1) Node
step(1, '检查 Node.js');
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) { bad('Node ' + process.version + ' 太旧，需要 18+'); process.exit(3); }
ok('Node ' + process.version);

// 2) 找 App
step(2, '定位 Cancri Code');
const exe = findCancriExe();
if (!exe) {
  bad('没找到 cancri-code.exe');
  info('任选一种，然后重新运行本命令：');
  info('  a) 设置环境变量 CANCRI_EXE 指向 cancri-code.exe');
  info('  b) 在本目录建 config.json：{"exe":"D:/路径/cancri-code.exe"}');
  process.exit(4);
}
ok(exe);

if (CHECK_ONLY) {
  step(3, '体检结果');
  const cfg = readConfig();
  const bak = path.join(ROOT, 'data', 'shortcut-backup.json');
  info('config.json   : ' + (cfg.exe ? '有' : '无'));
  info('快捷方式备份  : ' + (fs.existsSync(bak) ? '有' : '无'));
  info('启动器 vbs    : ' + (fs.existsSync(path.join(ROOT, '隐藏启动.vbs')) ? '有' : '无'));
  const sc = readShortcuts();
  for (const s of sc) info(path.basename(s.path) + ' -> ' + path.basename(s.target) + ' ' + s.args);
  info('调试端口      : ' + PORT);
  console.log('');
  process.exit(0);
}

// 3) 接管快捷方式（幂等：只有还指向 cancri-code.exe 的才改写）
step(3, '生成启动器并接管快捷方式');
if (!YES) {
  console.log('      回车继续，Ctrl+C 取消 ...');
  try { execFileSync('powershell', ['-NoProfile', '-Command', 'Read-Host'], { stdio: 'inherit' }); } catch {}
}
let psOut = '';
try { psOut = psFile('接管快捷方式.ps1'); }
catch (e) { bad('执行失败：' + (e && e.message)); process.exit(5); }
for (const line of psOut.split(/\r?\n/)) {
  const t = line.trim();
  if (t) console.log('      ' + t);
}

// 4) 自检
step(4, '自检');
let fail = 0;
const cfg = readConfig();
if (cfg.exe && fs.existsSync(cfg.exe)) ok('config.json 指向正确'); else { bad('config.json 异常'); fail++; }
const bak = path.join(ROOT, 'data', 'shortcut-backup.json');
if (fs.existsSync(bak)) ok('快捷方式已备份（可还原）'); else { bad('没有备份文件'); fail++; }
if (fs.existsSync(path.join(ROOT, '隐藏启动.vbs'))) ok('隐藏启动器已生成'); else { bad('缺 隐藏启动.vbs'); fail++; }

const sc = readShortcuts();
const taken = sc.filter((s) => /wscript\.exe$/i.test(s.target || '') && /隐藏启动\.vbs/.test(s.args || ''));
if (taken.length) ok('快捷方式已接管（' + taken.length + ' 个）');
else { bad('快捷方式未接管 —— App 启动时不会挂悬浮窗'); fail++; info('若提示"未改写任何快捷方式"，说明之前已装过，属正常'); }

console.log('');
console.log('  ' + '-'.repeat(46));
if (fail === 0) {
  console.log('  安装完成。');
  console.log('');
  console.log('  请用户做最后一件事：');
  console.log('    把 Cancri Code 完全关掉，再从桌面图标重新打开。');
  console.log('  约 1-2 秒后右下角会出现悬浮窗，以后每次启动都自动挂上。');
  console.log('');
  console.log('  卸载：双击 完全卸载.bat');
} else {
  console.log('  有 ' + fail + ' 项没通过，请把上面的输出发给 AI 看。');
  process.exit(6);
}
console.log('');

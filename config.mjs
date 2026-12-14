/**
 * 路径与端口配置：让插件能装在任何人的机器上，而不是写死某台电脑的路径。
 *
 * 查找顺序（先到先得）：
 *   1. config.json          —— 安装脚本自动写入（推荐，双击安装就有）
 *   2. 环境变量 CANCRI_EXE
 *   3. 常见安装位置
 *   4. 从桌面 / 开始菜单快捷方式反查
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(ROOT, 'config.json');
const EXE_NAME = 'cancri-code.exe';

export function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}

export function writeConfig(patch) {
  const cur = readConfig();
  const next = Object.assign({}, cur, patch);
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** 从快捷方式里反查 exe 路径（仅 Windows，失败返回 null） */
function fromShortcuts() {
  if (process.platform !== 'win32') return null;
  const ps = [
    '$sh=New-Object -ComObject WScript.Shell;',
    '$roots=@([Environment]::GetFolderPath(\'Desktop\'),[Environment]::GetFolderPath(\'Programs\'),',
    '  (Join-Path $env:ProgramData \'Microsoft\\Windows\\Start Menu\\Programs\'));',
    'foreach($r in $roots){if(-not(Test-Path $r)){continue}',
    ' Get-ChildItem $r -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object{',
    '  try{$l=$sh.CreateShortcut($_.FullName);',
    '  if($l.TargetPath -like \'*cancri-code.exe\'){Write-Output $l.TargetPath;exit 0}}catch{}}}',
  ].join(' ');
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true, timeout: 15000, encoding: 'utf8',
    }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch {}
  return null;
}

/** 在常见目录里找一找 */
function fromCommonPlaces() {
  const cands = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Cancri Code', EXE_NAME),
    path.join(process.env.PROGRAMFILES || '', 'Cancri Code', EXE_NAME),
    path.join(process.env['PROGRAMFILES(X86)'] || '', 'Cancri Code', EXE_NAME),
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Cancri Code', EXE_NAME),
  ];
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch {} }
  return null;
}

let cached = null;
/** 解析 Cancri Code 的 exe 绝对路径；找不到返回 null */
export function findCancriExe() {
  if (cached !== null) return cached || null;
  const cfgExe = readConfig().exe;
  const tries = [
    cfgExe,
    process.env.CANCRI_EXE,
    fromCommonPlaces(),
    fromShortcuts(),
  ];
  for (const t of tries) {
    if (t && typeof t === 'string' && fs.existsSync(t)) { cached = t; return t; }
  }
  cached = '';
  return null;
}

export const PORT = Number(readConfig().port || process.env.CDP_PORT || 9222);

/** 调试端口对应的环境变量值 */
export const DEBUG_ENV = '--remote-debugging-port=' + PORT + ' --remote-allow-origins=*';

/** 给人看的诊断信息 */
export function describeEnv() {
  const exe = findCancriExe();
  return {
    exe: exe || '(未找到，请运行 接管快捷方式.bat 或设置 CANCRI_EXE)',
    exeOk: !!exe,
    port: PORT,
    node: process.version,
    platform: process.platform + ' ' + process.arch,
  };
}

// CLI：node config.mjs  —— 打印环境诊断
const isMain = (() => { try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (isMain) {
  const d = describeEnv();
  console.log('Cancri 用量悬浮窗 · 环境诊断');
  console.log('  平台      ' + d.platform);
  console.log('  Node      ' + d.node);
  console.log('  App 路径  ' + d.exe);
  console.log('  调试端口  ' + d.port);
  console.log('  配置文件  ' + (fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : '(无，运行安装脚本会自动生成)'));
  if (!d.exeOk) {
    console.log('');
    console.log('  没找到 App。请任选其一：');
    console.log('    a) 双击 接管快捷方式.bat（推荐，自动探测并写入 config.json）');
    console.log('    b) 设置环境变量 CANCRI_EXE 指向 cancri-code.exe');
    console.log('    c) 手动在同目录建 config.json: {"exe":"D:/.../cancri-code.exe"}');
  }
}

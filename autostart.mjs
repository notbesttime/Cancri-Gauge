#!/usr/bin/env node
/**
 * 开机自启管理（往「启动」文件夹放一个隐藏运行的 .vbs，不写注册表）
 *
 *   node autostart.mjs install    开机自启：登录后自动带调试端口启动 App 并挂悬浮窗
 *   node autostart.mjs remove     取消自启
 *   node autostart.mjs status     查看状态
 *
 * 自启脚本会以隐藏窗口运行 boot.mjs（--takeover 不会默认开启）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VBS_NAME = 'Cancri用量悬浮窗.vbs';
const STARTUP = path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const VBS_PATH = path.join(STARTUP, VBS_NAME);
const LOG = path.join(ROOT, 'data', 'autostart.log');

const cmd = (process.argv[2] || 'status').toLowerCase();

function vbsBody() {
  const nodePath = process.execPath;
  const bootPath = path.join(ROOT, 'boot.mjs');
  // 用 WScript.Shell 隐藏运行，输出追加到日志
  return [
    "' Cancri 用量悬浮窗 · 开机自启（由 autostart.mjs 生成）",
    'Set sh = CreateObject("WScript.Shell")',
    'sh.CurrentDirectory = "' + ROOT + '"',
    'cmd = """' + nodePath + '"" ""' + bootPath + '"" >> ""' + LOG + '"" 2>&1"',
    'sh.Run "cmd /c " & cmd, 0, False',
    ''
  ].join('\r\n');
}

if (cmd === 'install') {
  if (!fs.existsSync(STARTUP)) { console.error('x 找不到启动文件夹: ' + STARTUP); process.exit(1); }
  fs.writeFileSync(VBS_PATH, vbsBody(), { encoding: 'utf8' });
  console.log('√ 已设为开机自启');
  console.log('  自启脚本: ' + VBS_PATH);
  console.log('  行为: 登录后隐藏运行 boot.mjs —— 若 App 没开则带调试端口启动它，并挂上悬浮窗');
  console.log('  日志: ' + LOG);
  console.log('  取消: 双击「开机自启-取消.bat」');
} else if (cmd === 'remove') {
  if (fs.existsSync(VBS_PATH)) { fs.unlinkSync(VBS_PATH); console.log('√ 已取消开机自启'); }
  else console.log('· 本来就没设置自启');
} else {
  console.log((fs.existsSync(VBS_PATH) ? '√ 已开启' : '· 未开启') + ' 开机自启');
  console.log('  路径: ' + VBS_PATH);
}

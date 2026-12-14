#!/usr/bin/env node
/**
 * Cancri 用量插件 · 一键启动
 *
 *   node boot.mjs              挂悬浮窗（默认）：确保 App → 采集 → 注入 → 看护
 *   node boot.mjs --serve      额外启动本地网页面板（http://127.0.0.1:8791/）
 *   node boot.mjs --takeover   App 在跑但没调试端口时，优雅关闭并重开一次（需你授权）
 *
 * 安全承诺：默认模式下绝不杀进程、绝不重启你正在用的 App。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectOnce, probe } from './collect.mjs';
import { ensureOverlay } from './inject.mjs';
import { watchLoop } from './watch.mjs';
import { findCancriExe, PORT as CFG_PORT, DEBUG_ENV } from './config.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EXE = findCancriExe();
const PORT = CFG_PORT;

const argv = process.argv.slice(2);
const SERVE = argv.includes('--serve');
const TAKEOVER = argv.includes('--takeover');

const C = {
  gray: (s) => '\x1b[90m' + s + '\x1b[0m',
  green: (s) => '\x1b[32m' + s + '\x1b[0m',
  yellow: (s) => '\x1b[33m' + s + '\x1b[0m',
  red: (s) => '\x1b[31m' + s + '\x1b[0m',
  cyan: (s) => '\x1b[36m' + s + '\x1b[0m',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function appRunning() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq cancri-code.exe', '/NH'], { windowsHide: true }).toString();
    return /cancri-code\.exe/i.test(out);
  } catch { return false; }
}

async function startAppWithDebug() {
  if (!EXE || !fs.existsSync(EXE)) {
    console.log(C.red('x 找不到 Cancri Code'));
    console.log(C.gray('  装在别处的话，设置环境变量 CANCRI_EXE 指向 cancri-code.exe'));
    return false;
  }
  const env = Object.assign({}, process.env, {
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + PORT + ' --remote-allow-origins=*',
  });
  try { spawn(EXE, [], { cwd: path.dirname(EXE), env, detached: true, stdio: 'ignore' }).unref(); }
  catch (e) { console.log(C.red('x 启动失败: ' + (e && e.message))); return false; }
  for (let i = 0; i < 40; i++) {
    await sleep(600);
    if ((await probe()).up) return true;
  }
  return false;
}

async function gracefulRestart() {
  console.log(C.yellow('! 按 --takeover：优雅关闭 App 后带调试端口重开'));
  try { execFileSync('taskkill', ['/IM', 'cancri-code.exe'], { windowsHide: true }); } catch {}
  for (let i = 0; i < 20; i++) { await sleep(400); if (!appRunning()) break; }
  if (appRunning()) { console.log(C.red('x 关闭失败，已放弃（不会强杀你的 App）')); return false; }
  return await startAppWithDebug();
}

async function main() {
  console.log('');
  console.log(C.cyan('  Cancri 用量插件 ') + C.gray('· 悬浮窗'));
  console.log(C.gray('  ────────────────────────────────────────────'));

  // 1) App 与调试端口
  if ((await probe()).up) {
    console.log(C.green('√ 调试端口已就绪 ' + PORT));
  } else if (appRunning()) {
    if (TAKEOVER) {
      if (!(await gracefulRestart())) process.exit(1);
      console.log(C.green('√ 已带调试端口重开'));
    } else {
      console.log(C.yellow('! Cancri Code 正在运行，但不是调试端口启动的。'));
      console.log(C.gray('  悬浮窗挂不上去。两个选择：'));
      console.log(C.gray('    1) 关掉 App 后重新双击 启动.bat（推荐，不会动你的会话）'));
      console.log(C.gray('    2) 双击「自动挂载(会重启一次).bat」，让它帮你优雅重开'));
      console.log(C.gray('  本窗口会继续等，你随时重开 App 就会自动挂上。'));
    }
  } else {
    console.log(C.cyan('· 启动 Cancri Code（调试端口 ' + PORT + '）...'));
    if (await startAppWithDebug()) console.log(C.green('√ 调试端口就绪'));
    else console.log(C.yellow('! 没等到调试端口，继续等待...'));
  }

  // 2) 采集
  console.log(C.cyan('· 采集用量与额度...'));
  const r = await collectOnce({ quiet: true });
  if (r.ok) {
    const t = r.summary.totals;
    console.log(C.green('√ 累计 ' + (t.total / 1e6).toFixed(2) + 'M token / ' + t.calls + ' 次调用 / ' + r.summary.models.length + ' 个模型'));
    console.log(C.gray('  套餐 ' + (r.summary.account.plan_name || '-') + ' 已用 ' + r.summary.quota.plan.usedCny.toFixed(2) + ' / ' + r.summary.quota.plan.allowanceCny.toFixed(2) + ' 元'));
  } else {
    console.log(C.yellow('! 采集暂不可用：' + r.message));
  }

  // 3) 注入悬浮窗
  try {
    const s = await ensureOverlay({});
    if (s === 'injected') console.log(C.green('√ 悬浮窗已挂到 App 界面（右下角，可拖动/收起）'));
    else if (s === 'present') console.log(C.green('√ 悬浮窗已在'));
    else console.log(C.yellow('! 暂时没找到 App 页面，交给看护进程继续尝试'));
  } catch (e) {
    console.log(C.yellow('! 注入失败：' + (e && e.message)));
  }

  // 4) 可选网页面板
  if (SERVE) {
    const { startServer } = await import('./server.mjs');
    await startServer({ port: Number(process.env.DASH_PORT || 8791), noOpen: true });
    console.log(C.gray('  网页面板: http://127.0.0.1:' + (process.env.DASH_PORT || 8791) + '/'));
  }

  console.log('');
  console.log(C.gray('  看护中：App 重开/刷新后悬浮窗会自动回来。Ctrl+C 结束。'));
  await watchLoop({ interval: 2000 });
}

main().catch((e) => { console.error('ERR ' + (e && e.message)); process.exit(1); });

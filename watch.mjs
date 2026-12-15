#!/usr/bin/env node
/**
 * 悬浮窗看护进程：App 一起来就自动把用量悬浮窗挂上去
 *
 *   node watch.mjs               只挂载，不碰你的 App（默认，最安全）
 *   node watch.mjs --takeover    如果 App 已经开着但没调试端口，优雅关闭并重开一次（需要你主动授权）
 *   node watch.mjs --once        只检查并挂载一次就退出
 *
 * 行为：
 *   - 每 5 秒探测一次 App 进程与调试端口
 *   - 端口在、悬浮窗不在 → 自动注入（幂等）
 *   - 注册持久注入，App 内刷新/切页后悬浮窗自动回来
 *   - App 关闭 → 进入等待，不报错
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { findCancriExe, PORT as CFG_PORT, DEBUG_ENV } from './config.mjs';
import { buildPushExpression } from './dataset.mjs';
import { collectOnce } from './collect.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = CFG_PORT;
const EXE = findCancriExe();
const OVERLAY = path.join(ROOT, 'overlay.js');

const argv = process.argv.slice(2);
const TAKEOVER = argv.includes('--takeover');
const ONCE = argv.includes('--once');

const C = {
  gray: (s) => '\x1b[90m' + s + '\x1b[0m',
  green: (s) => '\x1b[32m' + s + '\x1b[0m',
  yellow: (s) => '\x1b[33m' + s + '\x1b[0m',
  red: (s) => '\x1b[31m' + s + '\x1b[0m',
  cyan: (s) => '\x1b[36m' + s + '\x1b[0m',
};
const now = () => new Date().toLocaleTimeString('zh-CN');
const log = (...a) => console.log(C.gray('[' + now() + ']'), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP_TIMEOUT')), 6000);
      this.ws.onopen = () => { clearTimeout(t); res(); };
      this.ws.onerror = () => { clearTimeout(t); rej(new Error('CDP_REFUSED')); };
    });
    this.ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      }
    };
  }
  send(method, params = {}, timeoutMs = 20000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, timeoutMs);
      this.pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr, timeoutMs = 20000) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function pickPage() {
  const r = await fetch('http://127.0.0.1:' + PORT + '/json/list', { signal: AbortSignal.timeout(3000) });
  const list = await r.json();
  return list.find((t) => t.type === 'page' && String(t.url).includes('tauri.localhost')) || null;
}

function appRunning() {
  // 返回 true / false，无法判定时返回 null（不影响主流程，主判据是调试端口）
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq cancri-code.exe', '/NH'], { windowsHide: true }).toString();
    return /cancri-code\.exe/i.test(out);
  } catch { return null; }
}

async function startAppWithDebug() {
  if (!EXE || !fs.existsSync(EXE)) return false;
  const env = Object.assign({}, process.env, {
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: DEBUG_ENV,
  });
  try { spawn(EXE, [], { cwd: path.dirname(EXE), env, detached: true, stdio: 'ignore' }).unref(); return true; }
  catch { return false; }
}

/** 优雅关闭（不带 /F），只在 --takeover 时调用 */
async function gracefulClose() {
  try { execFileSync('taskkill', ['/IM', 'cancri-code.exe'], { windowsHide: true }); } catch {}
  for (let i = 0; i < 20; i++) { await sleep(400); if (!appRunning()) return true; }
  return false;
}

const STATUS_EXPR = "(function(){var h=document.getElementById('car-usage-overlay-host');if(!(h&&h.shadowRoot))return {present:false};var o=window.__CAR_USAGE_OVERLAY__;return {present:true,version:o?o.version:null,n:o&&o.state&&o.state.bundle?Object.keys(o.state.bundle.ranges).length:0,askedAt:o&&o.state?o.state.askedAt:0,updated:o&&o.state?o.state.updated:0,reportAt:o&&o.state?o.state.reportAt:0,reportDone:o&&o.state?o.state.reportDone:0,ua:navigator.userAgent};})()";

let lastPushAt = 0;
let lastCollectAt = 0;
let lastNamesAt = 0;
const NAMES_INTERVAL = 300000;  // 5 分钟刷新一次模型名映射
const COLLECT_INTERVAL = 60000;  // 每分钟采集一次官方额度/用量，保证推送数据新鲜
const PUSH_INTERVAL = 12000;  // 12 秒推一次，够快又不浪费
// App 关掉后看护进程不该永远挂着：连续这么久没见到 App 就自己退出
const IDLE_EXIT_MS = Number(process.env.CANCRI_IDLE_EXIT_MS || 10 * 60 * 1000);
let idleSince = 0;

let lastReportAt = 0;

/** 把文字放进剪贴板（走 PowerShell，中文不会乱码） */
function copyToClipboard(text) {
  // 注意：不能 detached —— 独立进程组的 PowerShell 无法访问剪贴板（会静默失败且退出码为 0）
  return new Promise((resolve) => {
    try {
      const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value $env:CAR_DIAG_TEXT'], {
        windowsHide: true, env: Object.assign({}, process.env, { CAR_DIAG_TEXT: text }), stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      p.stderr.on('data', (d) => { err += d.toString(); });
      p.on('error', () => resolve(false));
      p.on('exit', (code) => {
        if (code !== 0 && err) log(C.gray('  剪贴板写入提示: ' + err.trim().slice(0, 120)));
        resolve(code === 0);
      });
    } catch { resolve(false); }
  });
}

/** 打开浏览器到预填好的 Issue 页面 */
function openIssue(url) {
  try {
    spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
    return true;
  } catch { return false; }
}

/** 用户点了「报告问题」：生成诊断 -> 复制到剪贴板 -> 打开 Issue 页 */
async function handleReport(c, st) {
  if (!st || !st.reportAt || st.reportAt <= lastReportAt) return;
  lastReportAt = st.reportAt;
  log(C.gray('· 正在生成诊断信息…'));
  let diag;
  try {
    const { buildDiagnostics } = await import('./diagnostics.mjs');
    const { archiveStatusSafe } = await import('./dataset.mjs');
    diag = buildDiagnostics({ version: st.version, ua: st.ua, archive: archiveStatusSafe() });
  } catch (e) {
    log(C.red('x 诊断生成失败: ' + (e && e.message)));
    try { await c.eval("(function(){var o=window.__CAR_USAGE_OVERLAY__;o.state.reportDone=Date.now();o.state.reportOk=false;o.render();return 1;})()"); } catch {}
    return;
  }
  const copied = await copyToClipboard(diag.body);
  const opened = openIssue(diag.issueUrl);
  log(C.green('√ 诊断已' + (copied ? '复制' : '生成') + '，' + (opened ? '已打开 Issue 页面' : '请手动访问 ' + diag.repo)));
  try {
    await c.eval("(function(){var o=window.__CAR_USAGE_OVERLAY__;o.state.reportDone=Date.now();o.state.reportOk=" + (copied ? 'true' : 'false') + ";o.render();return 1;})()");
  } catch {}
}

let lastState = '';
function setState(s, msg) {
  if (lastState === s) return;
  lastState = s;
  if (msg) log(msg);
}

async function ensureOverlay() {
  const page = await pickPage();
  if (!page) return 'no-page';
  const source = fs.readFileSync(OVERLAY, 'utf8');
  const c = new CDP(page.webSocketDebuggerUrl);
  await c.connect();
  try {
    const st = await c.eval(STATUS_EXPR);
    if (st && st.present && st.reportAt) {
      try { await handleReport(c, st); } catch (e) { log(C.red('x ' + (e && e.message))); }
    }
    if (st && st.present) {
      const needPush = !st.n || (Date.now() - lastPushAt > PUSH_INTERVAL) || (st.askedAt && st.askedAt > lastPushAt);
      if (needPush) {
        try { await c.eval(buildPushExpression(), 30000); lastPushAt = Date.now(); } catch {}
      }
      return 'present';
    }
    await c.eval(source, 20000);
    try { await c.eval(buildPushExpression(), 30000); lastPushAt = Date.now(); } catch {}
    // 持久化：App 内重载后自动回来
    try {
      await c.send('Page.enable', {});
      await c.send('Page.addScriptToEvaluateOnNewDocument', { source });
    } catch {}
    return 'injected';
  } finally { c.close(); }
}

/** 从 App 页面读出外接模型配置（localStorage），缓存成 data/model-names.json */
const NAMES_EXPR = "(function(){try{var out={};" +
  "var a=JSON.parse(localStorage.getItem('cancri.custom-models')||'[]');" +
  "var b=JSON.parse(localStorage.getItem('cancri.media.custom-models.v1')||'[]');" +
  "var all=[].concat(a||[],b||[]);" +
  "for(var i=0;i<all.length;i++){var m=all[i];if(!m||!m.id)continue;" +
  "out[m.id]={displayName:m.displayName||'',model:m.model||'',endpoint:m.endpoint||'',kind:m.kind||'text'};}" +
  "return JSON.stringify(out);}catch(e){return '{}';}})()";

async function syncModelNames() {
  const page = await pickPage();
  if (!page) return false;
  const c = new CDP(page.webSocketDebuggerUrl);
  await c.connect();
  try {
    const txt = await c.eval(NAMES_EXPR);
    if (!txt) return false;
    const map = JSON.parse(txt);
    if (!map || !Object.keys(map).length) return false;
    fs.writeFileSync(path.join(ROOT, 'data', 'model-names.json'), JSON.stringify(map, null, 1));
    return true;
  } finally { c.close(); }
}

async function tick() {
  // 主判据：能否拿到 App 页面（调试端口）
  let page = null;
  try { page = await pickPage(); } catch {}

  if (page) {
    idleSince = 0;
    // 定期同步「外接模型 id -> 真名」映射（存在 App 的 localStorage 里）
    if (!lastNamesAt || Date.now() - lastNamesAt > NAMES_INTERVAL) {
      lastNamesAt = Date.now();
      try { await syncModelNames(); } catch {}
    }
    // 定期采集官方聚合（额度、用量、模型），保证推送出去的是新鲜数据
    if (!lastCollectAt || Date.now() - lastCollectAt > COLLECT_INTERVAL) {
      lastCollectAt = Date.now();
      try { await collectOnce({ quiet: true }); } catch {}
    }
    const r = await ensureOverlay();
    if (r === 'injected') setState('injected', C.green('√ 悬浮窗已挂上'));
    else if (r === 'present') setState('ok', C.gray('· 悬浮窗在，保持监视'));
    return true;
  }

  // 端口不在：区分「App 没开」与「App 开了但没端口」
  const running = appRunning();
  if (running === true) {
    if (TAKEOVER && !globalThis.__tookOver) {
      globalThis.__tookOver = true;
      log(C.yellow('! App 在跑但没有调试端口，按 --takeover 优雅重启一次'));
      const ok = await gracefulClose();
      if (ok) { await startAppWithDebug(); await sleep(3000); }
      else log(C.red('x 优雅关闭失败，已放弃（不会强杀你的 App）'));
      return true;
    }
    setState('no-port', C.yellow('! App 在运行但没有调试端口 —— 关掉 App 后用 启动.bat 重开即可挂上'));
    return false;
  }

  // App 确实没在跑：计时，超时就退出，不留后台进程
  if (running === false) {
    if (!idleSince) idleSince = Date.now();
    if (Date.now() - idleSince > IDLE_EXIT_MS) {
      log(C.gray('App 已关闭超过 ' + Math.round(IDLE_EXIT_MS / 60000) + ' 分钟，看护退出（不留后台进程）'));
      process.exit(0);
    }
  } else {
    idleSince = 0;
  }

  if (running === null) setState('unknown', C.gray('· 未检测到调试端口，等待中...（App 用 启动.bat 启动后会自动挂上）'));
  else setState('idle', C.gray('· 等待 Cancri Code 启动...'));
  return false;
}

/** 单实例：同一时间只保留一个看护进程 */
const SINGLETON = new Promise((resolve) => {
  const srv = net.createServer();
  srv.once('error', (e) => resolve({ ok: false, code: e && e.code }));
  srv.listen(8792, '127.0.0.1', () => resolve({ ok: true, srv }));
});

async function main() {
  const lock = await SINGLETON;
  if (!lock.ok) process.exit(0);
  console.log('');
  console.log(C.cyan('  Cancri Gauge ') + C.gray('· 看护进程'));
  console.log(C.gray('  ────────────────────────────────────────────'));
  if (!fs.existsSync(OVERLAY)) { console.log(C.red('x 缺少 overlay.js')); process.exit(1); }
  log(C.gray('模式: ') + (TAKEOVER ? C.yellow('takeover（允许优雅重启 App）') : C.green('只挂载（绝不碰你的 App）')));

  if (ONCE) { await tick(); return; }

  for (;;) {
    try { await tick(); }
    catch (e) { setState('err', C.red('x ' + (e && e.message))); }
    await sleep(2000);
  }
}

/** 看护循环（可被 boot.mjs 直接调用） */
export async function watchLoop(opts) {
  const interval = (opts && opts.interval) || 2000;
  for (;;) {
    try { await tick(); }
    catch (e) { setState('err', C.red('x ' + (e && e.message))); }
    await sleep(interval);
  }
}

const isMain = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
})();
if (isMain) {
  const arg = process.argv[2];
  if (arg === '--names') {
    syncModelNames().then((ok) => {
      if (!ok) { console.error('x 没读到外接模型配置（App 没开或没有自定义模型）'); process.exit(2); }
      const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model-names.json'), 'utf8'));
      console.log('v 已同步 ' + Object.keys(map).length + ' 个外接模型：');
      for (const [k, v] of Object.entries(map)) console.log('   ' + k + ' -> ' + (v.displayName || v.model || '?') + '  (' + (v.model || '') + ')');
      process.exit(0);
    }).catch((e) => { console.error('ERR ' + e.message); process.exit(1); });
  } else {
    main().catch((e) => { console.error('ERR ' + (e && e.message)); process.exit(1); });
  }
}

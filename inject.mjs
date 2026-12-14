#!/usr/bin/env node
/**
 * 把悬浮窗注入到运行中的 Cancri Code 页面里（只读数据，不改 App 自身 DOM/CSS）
 *
 *   node inject.mjs              注入（幂等，重复执行等于刷新悬浮窗）
 *   node inject.mjs --persist    一并注册「页面重载后自动注入」（App 内刷新/切换都不丢）
 *   node inject.mjs --remove     卸载悬浮窗
 *   node inject.mjs --status     只查询悬浮窗是否存在
 *   node inject.mjs --shot x.png 注入后截图（用于验收）
 *
 * 原理：WebView2 调试端口 + CDP。悬浮窗挂在 Shadow DOM 里，与 App 样式完全隔离。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPushExpression } from './dataset.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.CDP_PORT || 9222);
const BASE = 'http://127.0.0.1:' + PORT;
const OVERLAY = path.join(ROOT, 'overlay.js');

const argv = process.argv.slice(2);
const DO_PERSIST = argv.includes('--persist');
const DO_REMOVE = argv.includes('--remove');
const DO_STATUS = argv.includes('--status');
const shotIdx = argv.indexOf('--shot');
const SHOT = shotIdx >= 0 ? argv[shotIdx + 1] : null;

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP_TIMEOUT')), 8000);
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
  send(method, params = {}, timeoutMs = 30000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, timeoutMs);
      this.pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr, timeoutMs = 30000) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

export async function pickPage() {
  const r = await fetch(BASE + '/json/list', { signal: AbortSignal.timeout(4000) });
  const list = await r.json();
  const page = list.find((t) => t.type === 'page' && String(t.url).includes('tauri.localhost'));
  if (!page) throw new Error('APP_NO_PAGE');
  return page;
}

const STATUS_EXPR = "(function(){var h=document.getElementById('car-usage-overlay-host');if(!h)return{present:false};var o=window.__CAR_USAGE_OVERLAY__;var r=h.getBoundingClientRect();var s=o?o.state:null;return{present:true,version:o?o.version:null,rect:{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)},open:s?!!s.open:null,range:s?s.range:null,ranges:(s&&s.bundle)?Object.keys(s.bundle.ranges).length:0,err:s?s.err:null,updated:s?s.updated:null};})()";

/** 幂等挂载；返回 'present' | 'injected' | 'no-page' */
export async function ensureOverlay(opts) {
  const persist = !(opts && opts.noPersist);
  let page;
  try { page = await pickPage(); } catch { return 'no-page'; }
  if (!page) return 'no-page';
  const source = fs.readFileSync(OVERLAY, 'utf8');
  const c = new CDP(page.webSocketDebuggerUrl);
  await c.connect();
  try {
    const st = await c.eval(STATUS_EXPR);
    if (st && st.present) {
      // 已在：顺手推一次最新数据
      try { await c.eval(buildPushExpression(), 30000); } catch {}
      return 'present';
    }
    await c.eval(source, 30000);
    // 注入后立刻把五个范围的数据推进去（页面零网络请求）
    try { await c.eval(buildPushExpression(), 30000); } catch (e) { /* 数据推送失败不影响 UI */ }
    if (persist) {
      try {
        await c.send('Page.enable', {});
        await c.send('Page.addScriptToEvaluateOnNewDocument', { source });
      } catch {}
    }
    return 'injected';
  } finally { c.close(); }
}

/** 卸载悬浮窗 */
export async function removeOverlay() {
  const page = await pickPage();
  const c = new CDP(page.webSocketDebuggerUrl);
  await c.connect();
  try {
    await c.eval("(function(){var h=document.getElementById('car-usage-overlay-host');if(h)h.remove();delete window.__CAR_USAGE_OVERLAY__;return true;})()");
    return true;
  } finally { c.close(); }
}

async function main() {
  if (!fs.existsSync(OVERLAY)) { console.error('x 缺少 overlay.js'); process.exit(1); }
  const source = fs.readFileSync(OVERLAY, 'utf8');

  let page;
  try { page = await pickPage(); }
  catch (e) {
    console.error('x 连不上 App 调试端口 ' + PORT + '（' + e.message + '）');
    console.error('  App 需要以调试端口启动（双击 启动.bat 会自动处理）');
    process.exit(2);
  }

  const c = new CDP(page.webSocketDebuggerUrl);
  await c.connect();
  try {
    if (DO_STATUS) {
      console.log(JSON.stringify(await c.eval(STATUS_EXPR)));
      return;
    }

    if (DO_REMOVE) {
      await c.eval("(function(){var h=document.getElementById('car-usage-overlay-host');if(h)h.remove();delete window.__CAR_USAGE_OVERLAY__;return true;})()");
      try { await c.send('Page.removeScriptToEvaluateOnNewDocument', {}); } catch {}
      console.log('v 已卸载悬浮窗');
      return;
    }

    // 注入
    await c.eval(source, 30000);
    await c.eval(buildPushExpression(), 30000);

    if (DO_PERSIST) {
      // 页面重载后自动再注入（同一个 App 内切页/刷新生效）
      const r = await c.send('Page.enable', {});
      const reg = await c.send('Page.addScriptToEvaluateOnNewDocument', { source });
      console.log('v 已注册持久注入 identifier=' + (reg && reg.identifier));
    }

    await new Promise((r) => setTimeout(r, 1200));
    const st = await c.eval(STATUS_EXPR);
    console.log('v 注入结果: ' + JSON.stringify(st));

    if (SHOT) {
      await c.send('Page.enable', {});
      const cap = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 30000);
      fs.mkdirSync(path.dirname(path.resolve(SHOT)), { recursive: true });
      fs.writeFileSync(SHOT, Buffer.from(cap.data, 'base64'));
      console.log('v 截图已保存: ' + SHOT + ' (' + fs.statSync(SHOT).size + ' bytes)');
    }
  } finally {
    c.close();
  }
}

const isMain = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
})();
if (isMain) main().catch((e) => { console.error('ERR ' + (e && e.message)); process.exit(1); });

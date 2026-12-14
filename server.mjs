#!/usr/bin/env node
/**
 * 本地仪表盘服务器（只读 App，不重启、不打断）
 *   node server.mjs [--port 8791] [--no-open]
 *
 * 路由：
 *   GET  /                 -> dashboard.html
 *   GET  /api/summary      -> data/summary.json
 *   POST /api/refresh      -> 进程内跑一次采集，返回最新 summary（不 spawn 子进程）
 *   GET  /api/state        -> 服务与数据状态
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectOnce } from './collect.mjs';
import { buildOverlay, RANGES } from './dataset.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const SUMMARY = path.join(DATA, 'summary.json');
const CALLS = path.join(DATA, 'calls.jsonl');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/plain; charset=utf-8',
};

const CORS = {
  // 悬浮窗运行在 tauri.localhost 页面里，需要跨域访问本地 API
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) }, CORS));
  res.end(body);
}

/* 范围聚合逻辑见 dataset.mjs */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const p = decodeURIComponent(url.pathname);

  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }

  if (p === '/api/overlay') {
    try { return sendJSON(res, 200, buildOverlay(url.searchParams.get('range') || 'all')); }
    catch (e) { return sendJSON(res, 500, { ok: false, message: String((e && e.message) || e) }); }
  }

  if (req.method === 'POST' && p === '/api/refresh') {
    let r;
    try { r = await refreshOnce(); }
    catch (e) { return sendJSON(res, 500, { ok: false, message: String((e && e.message) || e) }); }
    if (!r.ok) {
      return sendJSON(res, 502, { ok: false, reason: r.reason, message: r.message + '（页面会继续显示上次采集的数据）' });
    }
    return sendJSON(res, 200, { ok: true, added: r.added, summary: r.summary });
  }

  if (p === '/api/summary') {
    const s = readSummary();
    if (!s) return sendJSON(res, 404, { ok: false, message: '还没有采集数据，请先双击 启动.bat' });
    return sendJSON(res, 200, s);
  }

  if (p === '/api/state') {
    const s = readSummary();
    return sendJSON(res, 200, {
      ok: true, hasSummary: !!s,
      generatedAt: s ? s.generatedAt : null,
      calls: s ? (s.calls || []).length : 0,
      ledger: s ? ((s.ledger && s.ledger.count) || 0) : 0,
      collecting: !!collecting,
      root: ROOT,
    });
  }

  if (p === '/' || p === '') return serveFile(res, path.join(ROOT, 'dashboard.html'));

  const target = path.join(ROOT, p.replace(/^\/+/, ''));
  if (!target.startsWith(ROOT)) { res.writeHead(403); res.end('403'); return; }
  return serveFile(res, target);
});

function openBrowser(url) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* 打不开浏览器不影响服务 */ }
}

/** 启动服务；返回 http.Server */
export function startServer(opts) {
  const port = Number((opts && opts.port) || process.env.DASH_PORT || 8791);
  const open = !(opts && opts.noOpen);

  return new Promise((resolve) => {
    server.on('error', (e) => {
      if (e && e.code === 'EADDRINUSE') {
        console.error('x 端口 ' + port + ' 被占用，换一个：node server.mjs --port ' + (port + 1));
        process.exit(1);
      }
      console.error('server error: ' + (e && e.message));
      process.exit(1);
    });
    server.listen(port, '127.0.0.1', () => {
      const url = 'http://127.0.0.1:' + port + '/';
      const s = readSummary();
      console.log(' 仪表盘已启动: ' + url);
      if (s) console.log('   上次采集: ' + new Date(s.generatedAt).toLocaleString('zh-CN'));
      else console.log('   还没有数据，点页面上的「刷新」按钮采集一次');
      console.log('   这个窗口保持打开即可；关掉窗口 = 关闭仪表盘');
      if (open) openBrowser(url);
      resolve({ server, port, url });
    });
  });
}

/* ---------- CLI ---------- */
const isMain = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
})();

if (isMain) {
  const argv = process.argv.slice(2);
  const iPort = argv.indexOf('--port');
  const port = iPort >= 0 ? Number(argv[iPort + 1]) : undefined;
  startServer({ port, noOpen: argv.includes('--no-open') });
}

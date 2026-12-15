/**
 * 生成问题诊断信息：只包含结构化的环境与状态，绝不含个人信息。
 *
 * 原则：
 *   - 不含邮箱 / user_id / token / 额度金额 / 用量数字
 *   - 路径里的用户名替换成 ~
 *   - 只回答"为什么读不到数据"这类技术问题需要的信息
 */
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import { collectTurns, collectCalls } from './history.mjs';

const REPO = 'https://github.com/notbesttime/Cancri-Gauge';

function readJSON(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

/** 把用户主目录换掉，避免暴露 Windows 用户名 */
export function redactPath(p) {
  if (!p) return '';
  const home = os.homedir();
  let s = String(p);
  if (home && s.toLowerCase().startsWith(home.toLowerCase())) s = '~' + s.slice(home.length);
  return s.split(path.sep).join('/');
}

function appVersion(ua) {
  // 只判断内核类型，绝不输出 UA 中的任何片段：
  // 这个 App 的 UA 里出现过非版本号内容（会被识别为 IP 之类的敏感串），
  // 而"内核是 Chromium/Edge"已经足够用来判断 WebView2 能力。
  const s = String(ua || '');
  if (/Edg\//i.test(s)) return 'Chromium/Edge（版本号已隐去）';
  if (/Chrome\//i.test(s)) return 'Chromium（版本号已隐去）';
  return '(未识别)';
}


/** 列出 App 数据目录的结构（只看名字和数量，不读内容）——格式变化时这是最有用的线索 */
function describeStore() {
  const out = [];
  const roots = [
    path.join(os.homedir(), 'AppData', 'Roaming', 'com.cancri.code', 'store'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'cancri-code', 'store'),
  ];
  for (const r of roots) {
    let ents = null;
    try { ents = fs.readdirSync(r, { withFileTypes: true }); } catch { continue; }
    out.push('store/');
    const rows = [];
    const ctxFiles = [];
    for (const e of ents) {
      if (/^model-context\./i.test(e.name)) { ctxFiles.push(e.name); continue; }
      if (e.name.startsWith('.')) continue;
      const p = path.join(r, e.name);
      try {
        if (e.isDirectory()) {
          let n = 0;
          try { n = fs.readdirSync(p).length; } catch {}
          rows.push('    ' + e.name + '/  (' + n + ' 项)');
        } else {
          const kb = Math.round(fs.statSync(p).size / 1024);
          rows.push('    ' + e.name + '  (' + kb + ' KB)');
        }
      } catch {}
    }
    if (ctxFiles.length) rows.push('  model-context.*.json  (' + ctxFiles.length + ' 个文件，会话上下文快照)');
    // 最多 14 行，避免 issue 过长
    for (const line of rows.slice(0, 14)) out.push(line);
    if (rows.length > 14) out.push('    …还有 ' + (rows.length - 14) + ' 项');
    break;
  }
  if (!out.length) out.push('(读不到 store 目录)');
  return out.join('\n');
}

/**
 * @param {{ version?: string, ua?: string, archive: object, summaryFile?: string }} ctx
 */
export function buildDiagnostics(ctx) {
  const c = ctx || {};
  const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const dataDir = path.join(root, 'data');

  let turns = null, calls = null;
  try { turns = collectTurns(); } catch (e) { turns = { ok: false, reason: 'THROW:' + e.message, turns: [] }; }
  try { calls = collectCalls(); } catch { calls = []; }

  let pkg = { version: '?' };
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch {}

  const summaryPath = path.join(dataDir, 'summary.json');
  const summary = readJSON(summaryPath);
  let summaryAge = null;
  try { summaryAge = Math.round((Date.now() - fs.statSync(summaryPath).mtimeMs) / 60000); } catch {}

  const nodever = process.versions.node;
  const nodeMajor = Number(nodever.split('.')[0]);
  const nodeMinor = Number(nodever.split('.')[1] || 0);

  const zstdOk = typeof zlib.zstdDecompressSync === 'function';
  const L = [];
  L.push('## 环境');
  L.push('- 插件版本: ' + (c.version || pkg.version || '?'));
  L.push('- 系统: ' + process.platform + ' ' + process.arch + ' / ' + (os.release() || '?'));
  L.push('- Node: ' + nodever + (zstdOk ? '（支持 zstd）' : '（不支持 zstd，需 22.15+）'));
  L.push('- WebView2: ' + appVersion(c.ua));

  L.push('');
  L.push('## 数据读取');
  const a = c.archive || {};
  L.push('- 归档状态: ' + (a.ok ? '正常' : '读不到（' + (a.reason || '未知') + '）'));
  L.push('- 归档格式: ' + (a.format || '(未识别)'));
  if (turns && turns.turns) L.push('- 解析出的轮次: ' + turns.turns.length);
  if (turns && turns.files != null) L.push('- 归档分片: ' + turns.files + (turns.filesTotal ? '/' + turns.filesTotal : ''));
  if (turns && turns.filesScanned) L.push('- 兜底扫描文件数: ' + turns.filesScanned);
  L.push('- 官方明细条数: ' + (Array.isArray(calls) ? calls.length : 0));
  L.push('- 官方聚合快照: ' + (summary ? '有（' + (summaryAge != null ? summaryAge : '?') + ' 分钟前）' : '无'));

  L.push('');
  L.push('## App 数据目录结构');
  L.push('' + describeStore());
  L.push('');
  L.push('## 复现');
  L.push('（请描述你看到的异常，比如：今天/7天 显示 0，但全部正常）');

  L.push('');
  L.push('---');
  L.push('生成时间: ' + new Date().toLocaleString('zh-CN'));
  L.push('');
  L.push('> 以上由插件自动生成，不含账号、邮箱、金额或用量数据。');

  let body = L.join('\n');
  // 兜底清洗：万一别处漏进了 IP 或长随机串，也不让它们进公开 issue
  body = body
    .replace(/\b\d{1,3}(?:\.\d{1,4}){3}\b/g, '<已隐去>')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '<已隐去>');
  const reason = (a && !a.ok) ? (a.reason || 'unknown') : ((turns && !turns.ok) ? (turns.reason || 'unknown') : '');
  const title = '[Bug] ' + (reason ? '数据读取异常: ' + reason : '问题反馈') + ' (v' + (c.version || pkg.version) + ')';

  const issueUrl = REPO + '/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body);
  return { title, body, issueUrl, repo: REPO };
}

#!/usr/bin/env node
/**
 * 把 App 自己的对话归档（chat-archives.json）聚合成逐轮历史，供速率与时间范围统计使用。
 *
 *   node history.mjs            重建 data/turns.json
 *   node history.mjs --quiet    静默
 *
 * 数据来源：%APPDATA%\com.cancri.code\store\chat-archives.json
 *   messages[].turnStats = { steps, promptTokens, completionTokens, cachedPromptTokens,
 *                            requests[], sawUsage, speedTokens, genMs, ttftMs }
 *   messages[].modelId / turnStartedAt / turnId / turnBilling
 *
 * 速率口径（与 App 一致）：
 *   单轮 tok/s = speedTokens / (genMs / 1000)
 *   平均 tok/s = Σ speedTokens / Σ genMs * 1000   （只统计 genMs > 0 的轮次）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const OUT = path.join(DATA, 'turns.json');
const QUIET = process.argv.includes('--quiet');

const ARCHIVE_CANDIDATES = [
  path.join(os.homedir(), 'AppData', 'Roaming', 'com.cancri.code', 'store', 'chat-archives.json'),
  path.join(os.homedir(), 'AppData', 'Roaming', 'cancri-code', 'store', 'chat-archives.json'),
];

function findArchive() {
  for (const p of ARCHIVE_CANDIDATES) { try { if (fs.existsSync(p)) return p; } catch {} }
  return null;
}

/** App 新版（v2）把归档拆成 zstd 压缩的独立文件，放在 store/chat-archives-v2 */
const ARCHIVE_V2_DIRS = [
  path.join(os.homedir(), 'AppData', 'Roaming', 'com.cancri.code', 'store', 'chat-archives-v2'),
  path.join(os.homedir(), 'AppData', 'Roaming', 'cancri-code', 'store', 'chat-archives-v2'),
];

function findArchiveV2() {
  for (const d of ARCHIVE_V2_DIRS) {
    try { if (fs.existsSync(path.join(d, 'index.json'))) return d; } catch {}
    try { if (fs.existsSync(path.join(d, 'items'))) return d; } catch {}
  }
  return null;
}

const STORE_DIRS = [
  path.join(os.homedir(), 'AppData', 'Roaming', 'com.cancri.code', 'store'),
  path.join(os.homedir(), 'AppData', 'Roaming', 'cancri-code', 'store'),
  path.join(os.homedir(), 'AppData', 'Local', 'com.cancri.code'),
];

/**
 * 兜底：在 App 的数据目录里"找"归档，不管它叫什么名字、放在哪、用什么压缩。
 * 只要某个文件里能解析出带 turnStats 的 messages，就当归档用。
 */
function scanForArchives(limitFiles) {
  const max = limitFiles || 400;
  const files = [];
  const walk = (dir, depth) => {
    if (depth < 0 || files.length >= max) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (files.length >= max) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (/^(Cache|Code Cache|GPUCache|ShaderCache|GrShaderCache|GraphiteDawnCache|BrowserMetrics|EBWebView\\Cache)/i.test(e.name)) continue;
        walk(p, depth - 1);
        continue;
      }
      // 只挑可能是 JSON / 压缩 JSON 的
      if (/^model-context\./i.test(e.name)) continue;   // 上下文快照，不是归档
      if (/\.(json|zst|zstd|json\.zst|gz|br)$/i.test(e.name) || !/\.[a-z0-9]+$/i.test(e.name)) {
        let st = null; try { st = fs.statSync(p); } catch {}
        if (!st || st.size === 0 || st.size > 80 * 1024 * 1024) continue;
        files.push({ path: p, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  for (const d of STORE_DIRS) { try { if (fs.existsSync(d)) walk(d, 3); } catch {} }
  // 优先新文件
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, max);
}

/** 按文件头魔数自动解压：zstd / gzip / brotli / 明文 */
function maybeDecompress(buf) {
  if (!buf || buf.length < 2) return buf;
  const b = buf;
  // zstd: 28 B5 2F FD
  if (b.length > 4 && b[0] === 0x28 && b[1] === 0xB5 && b[2] === 0x2F && b[3] === 0xFD) {
    if (typeof zlib.zstdDecompressSync !== 'function') throw new Error('NO_ZSTD_SUPPORT');
    return zlib.zstdDecompressSync(b);
  }
  // gzip: 1F 8B
  if (b[0] === 0x1F && b[1] === 0x8B) { try { return zlib.gunzipSync(b); } catch {} }
  // xz: FD 37 7A 58 5A 00
  if (b.length > 6 && b[0] === 0xFD && b[1] === 0x37 && b[2] === 0x7A) { try { return zlib.unzipSync(b); } catch {} }
  // 明文 JSON：以 { 或 [ 开头
  if (b[0] === 0x7B || b[0] === 0x5B) return b;
  // 其它：当作可能被压缩过，逐个试
  for (const fn of ['brotliDecompressSync', 'gunzipSync', 'inflateSync']) {
    try { if (typeof zlib[fn] === 'function') return zlib[fn](b); } catch {}
  }
  return b;
}

/** 读取并展平所有归档里的轮次（按 turnId 去重，保留最新） */
/** 官方逐次调用明细（data/calls.jsonl）：完全不依赖本地对话归档的第二数据源 */
export function collectCalls() {
  const byId = new Map();
  let text = '';
  try { text = fs.readFileSync(path.join(path.dirname(OUT), 'calls.jsonl'), 'utf8'); } catch { return []; }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let c; try { c = JSON.parse(line); } catch { continue; }
    const at = Number(c.ts) || (c.at ? Date.parse(c.at) : null);
    if (!at) continue;
    const id = c.call_id || (at + '|' + (c.model_id || ''));
    if (byId.has(id)) continue;
    byId.set(id, {
      id, at,
      model: c.model_id || c.model || null,
      tin: Number(c.tokens_in || 0),
      tout: Number(c.tokens_out || 0),
      cached: Number(c.tokens_cached || 0),
      cny: Number(c.cost_cny || 0),
    });
  }
  return [...byId.values()].sort((a, b) => a.at - b.at);
}

export function collectTurns() {
  // 自检开关：模拟归档不可用，用来验证兜底路径
  if (process.env.CANCRI_FORCE_NO_ARCHIVE === '1') return { ok: false, reason: 'NO_ARCHIVE', turns: [] };
  const byId = new Map();
  const walkArchive = (arc) => {
    const msgs = (arc && Array.isArray(arc.messages)) ? arc.messages : [];
    for (const m of msgs) {
      if (!m || !m.turnStats) continue;
      const s = m.turnStats;
      const at = Number(m.turnStartedAt) || null;
      const id = m.turnId || (at ? 'at-' + at + '-' + (m.modelId || '') : null);
      if (!id) continue;
      const genMs = Number(s.genMs || 0);
      const speedTokens = Number(s.speedTokens || 0);
      const outTokens = Number(s.completionTokens || 0);
      const inTokens = Number(s.promptTokens || 0);
      const cached = Number(s.cachedPromptTokens || 0);
      const bill = m.turnBilling || {};
      const t = {
        id,
        at,
        model: m.modelId || null,
        tokensIn: inTokens,
        tokensOut: outTokens,
        tokensCached: cached,
        genMs,
        ttftMs: Number(s.ttftMs || 0),
        speedTokens: speedTokens || outTokens,
        tokps: genMs > 0 ? (speedTokens || outTokens) / (genMs / 1000) : null,
        requests: Array.isArray(s.requests) ? s.requests.length : 0,
        free: !!bill.free,
        paid: !!bill.paid,
        viaApiKey: !!bill.viaApiKey,
      };
      const prev = byId.get(id);
      // 同一 turnId 多份（不同归档副本）时，取信息更全的一份
      if (!prev || (t.tokensOut + t.tokensIn) >= (prev.tokensOut + prev.tokensIn)) byId.set(id, t);
    }
  };

  const finish = (src, extra) => {
    const turns = [...byId.values()].filter((t) => t.at).sort((a, b) => a.at - b.at);
    return Object.assign({ ok: true, file: src, turns }, extra || {});
  };

  // 优先读新版（v2）：index.json + items/*.json.zst
  const v2dir = findArchiveV2();
  if (v2dir) {
    let files = [];
    try {
      const idx = JSON.parse(fs.readFileSync(path.join(v2dir, 'index.json'), 'utf8'));
      if (idx && Array.isArray(idx.entries)) {
        files = idx.entries.map((e) => path.join(v2dir, 'items', String(e.file || '')))
          .filter((p) => { try { return p && fs.existsSync(p); } catch { return false; } });
      }
    } catch {}
    // 索引缺失或全失效时，直接扫 items 目录兜底
    if (!files.length) {
      try {
        files = fs.readdirSync(path.join(v2dir, 'items'))
          .filter((f) => f.endsWith('.json.zst'))
          .map((f) => path.join(v2dir, 'items', f));
      } catch {}
    }
    let readOk = 0, firstErr = null;
    for (const f of files) {
      try {
        const json = JSON.parse(maybeDecompress(fs.readFileSync(f)).toString('utf8'));
        walkArchive(json);
        readOk++;
      } catch (e) { if (!firstErr) firstErr = String(e && e.message || e); }
    }
    if (readOk > 0) return finish(v2dir, { format: 'v2', files: readOk, filesTotal: files.length });
    if (firstErr === 'NO_ZSTD_SUPPORT') return { ok: false, reason: 'NO_ZSTD_SUPPORT', turns: [] };
    // 读不出来就继续往下试 v1
  }

  // 兼容旧版（v1）：单个 chat-archives.json
  const file = findArchive();
  if (file) {
    try {
      const raw = JSON.parse(maybeDecompress(fs.readFileSync(file)).toString('utf8'));
      if (Array.isArray(raw)) { for (const a of raw) walkArchive(a); }
      else { for (const k of Object.keys(raw)) walkArchive(raw[k]); }
      if (byId.size) return finish(file, { format: 'v1' });
    } catch {}
  }

  // 最后兜底：不认识格式也没关系，满目录找一遍能解析出 turnStats 的文件
  let scanned = 0, hit = 0;
  for (const f of scanForArchives()) {
    scanned++;
    try {
      const json = JSON.parse(maybeDecompress(fs.readFileSync(f.path)).toString('utf8'));
      const before = byId.size;
      walkArchive(json);
      if (byId.size > before) hit++;
    } catch {}
  }
  if (byId.size && hit) return finish('scan', { format: 'scan', files: hit, filesScanned: scanned });

  return { ok: false, reason: 'NO_ARCHIVE', turns: [], filesScanned: scanned };
}

/** 速率汇总 */
export function speedStats(turns) {
  const usable = turns.filter((t) => t.genMs > 0 && t.speedTokens > 0);
  let sumTok = 0, sumMs = 0;
  for (const t of usable) { sumTok += t.speedTokens; sumMs += t.genMs; }
  const last = usable.length ? usable[usable.length - 1] : null;
  return {
    lastTokps: last ? last.tokps : null,
    lastAt: last ? last.at : null,
    lastModel: last ? last.model : null,
    lastTokensOut: last ? last.speedTokens : null,
    lastGenMs: last ? last.genMs : null,
    avgTokps: sumMs > 0 ? (sumTok / (sumMs / 1000)) : null,
    totalSpeedTokens: sumTok,
    totalGenMs: sumMs,
    samples: usable.length,
  };
}

/** 按范围聚合（range: today | 24h | 7d | 30d | all） */
export function aggregate(turns, range, nowMs) {
  const now = nowMs || Date.now();
  const startOfDay = (() => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  let from = 0;
  if (range === 'today') from = startOfDay;
  else if (range === '24h') from = now - 24 * 3600e3;
  else if (range === '7d') from = now - 7 * 24 * 3600e3;
  else if (range === '30d') from = now - 30 * 24 * 3600e3;
  else from = 0;

  const sel = turns.filter((t) => t.at >= from);
  let inTok = 0, outTok = 0, cached = 0;
  const byModel = new Map();
  for (const t of sel) {
    inTok += t.tokensIn; outTok += t.tokensOut; cached += t.tokensCached;
    const k = t.model || '(unknown)';
    const e = byModel.get(k) || { id: k, tokens: 0, turns: 0, byok: 0 };
    e.tokens += t.tokensIn + t.tokensOut;
    e.turns += 1;
    if (t.viaApiKey) e.byok += 1;   // 走用户自己的 key，不计入官方账单
    byModel.set(k, e);
  }
  const total = inTok + outTok;
  const models = [...byModel.values()].sort((a, b) => b.tokens - a.tokens);
  for (const m of models) m.share = total > 0 ? m.tokens / total : 0;

  // 每日
  const byDay = new Map();
  for (const t of sel) {
    const d = new Date(t.at);
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    byDay.set(key, (byDay.get(key) || 0) + t.tokensIn + t.tokensOut);
  }
  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, tokens]) => ({ day, tokens }));

  return {
    from, to: now,
    totals: { in: inTok, out: outTok, cached, total, turns: sel.length, cacheRate: inTok > 0 ? cached / inTok : 0,
      byokTurns: sel.filter((t) => t.viaApiKey).length },
    models,
    days,
    speed: speedStats(sel),
  };
}

const isMain = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
})();

if (isMain) {
  const r = collectTurns();
  if (!r.ok) { console.error('x 读不到对话归档：' + r.reason); process.exit(2); }
  const sp = speedStats(r.turns);
  fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), archive: r.file, speed: sp, turns: r.turns }, null, 1));
  if (!QUIET) {
    console.log('v 轮次历史已重建：' + r.turns.length + ' 轮');
    console.log('  最近一次速度 ' + (sp.lastTokps ? sp.lastTokps.toFixed(1) : '-') + ' tok/s（' + (sp.lastModel || '-') + '）');
    console.log('  平均速度 ' + (sp.avgTokps ? sp.avgTokps.toFixed(1) : '-') + ' tok/s（' + sp.samples + ' 轮样本）');
    console.log('  写入 ' + OUT);
  }
}

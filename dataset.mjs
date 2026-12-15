/**
 * 数据集构建：把「官方聚合 + 对话归档 + 本地账本」合成悬浮窗与面板要的指标。
 * 被 server.mjs（HTTP）与 watch.mjs（CDP 推送）共用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectTurns, collectCalls, speedStats, aggregate } from './history.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const SUMMARY = path.join(DATA, 'summary.json');
const CALLS = path.join(DATA, 'calls.jsonl');

export const RANGES = ['today', '24h', '7d', '30d', 'all'];
const NAMES_FILE = path.join(DATA, 'model-names.json');

/** 外接模型的 id -> 真名（由 watch/inject 从 App 的 localStorage 抓取后缓存） */
export function loadModelNames() {
  try { return JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8')); } catch { return {}; }
}

/** 把 custom:<uuid> 之类的内部 id 翻译成人看的名字 */
function resolveModel(id, names) {
  if (!id) return { id: '(unknown)', label: '(unknown)', custom: false };
  const hit = names[id];
  if (hit) return { id: id, label: hit.displayName || hit.model || id, model: hit.model, endpoint: hit.endpoint, custom: id.startsWith('custom:') };
  if (id.startsWith('custom:')) {
    const short = id.slice(7, 15);
    return { id: id, label: '外接模型 ' + short, custom: true };
  }
  return { id: id, label: id, custom: false };
}
const NL = String.fromCharCode(10);

let cache = { at: 0, turns: null, ok: true, reason: null, format: null };
function getTurns(force) {
  const now = Date.now();
  if (!force && cache.turns && now - cache.at < 10000) return cache.turns;
  const r = collectTurns();
  cache = { at: now, turns: r.ok ? r.turns : [], ok: !!r.ok, reason: r.reason || null, format: r.format || null };
  return cache.turns;
}
/** 归档读取是否正常（读不到时界面要明说，而不是静静显示 0） */
function archiveStatus() {
  getTurns(false);
  return { ok: cache.ok, reason: cache.reason, format: cache.format };
}

/** 供诊断使用：拿归档状态，永不抛异常 */
export function archiveStatusSafe() {
  try { return archiveStatus(); } catch (e) { return { ok: false, reason: 'THROW:' + (e && e.message) }; }
}

/** 用官方逐次明细聚合某个时间范围（归档读不到时的兜底） */
function aggregateCalls(calls, range, nowMs) {
  const now = nowMs || Date.now();
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  let from = 0;
  if (range === 'today') from = d0.getTime();
  else if (range === '24h') from = now - 24 * 3600e3;
  else if (range === '7d') from = now - 7 * 24 * 3600e3;
  else if (range === '30d') from = now - 30 * 24 * 3600e3;
  const sel = calls.filter((c) => c.at >= from);
  let tin = 0, tout = 0, cached = 0, cny = 0;
  const byModel = new Map();
  const byDay = new Map();
  for (const c of sel) {
    tin += c.tin; tout += c.tout; cached += c.cached; cny += c.cny;
    const k = c.model || '(unknown)';
    const e = byModel.get(k) || { id: k, tokens: 0, calls: 0 };
    e.tokens += c.tin + c.tout; e.calls += 1;
    byModel.set(k, e);
    const dt = new Date(c.at);
    const day = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    byDay.set(day, (byDay.get(day) || 0) + c.tin + c.tout);
  }
  const total = tin + tout;
  const models = [...byModel.values()].sort((a, b) => b.tokens - a.tokens);
  for (const m of models) m.share = total > 0 ? m.tokens / total : 0;
  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, tokens]) => ({ day, tokens }));
  return {
    totals: { in: tin, out: tout, cached, total, calls: sel.length, cacheRate: tin > 0 ? cached / tin : 0 },
    models, days, cny,
  };
}

function readSummary() {
  try { return JSON.parse(fs.readFileSync(SUMMARY, 'utf8')); } catch { return null; }
}

/** 本地账本按时间窗过滤的费用 */
function ledgerCost(from, to) {
  let cny = 0, calls = 0, minAt = null, maxAt = null;
  let text = '';
  try { text = fs.readFileSync(CALLS, 'utf8'); } catch { return { cny: 0, calls: 0, from: null, to: null }; }
  for (const line of text.split(NL)) {
    if (!line.trim()) continue;
    let c; try { c = JSON.parse(line); } catch { continue; }
    const ts = c.ts || (c.created_at ? Date.parse(c.created_at) : null);
    if (!ts || ts < from || ts > to) continue;
    cny += Number(c.cost_cny || 0); calls++;
    if (!minAt || ts < minAt) minAt = ts;
    if (!maxAt || ts > maxAt) maxAt = ts;
  }
  return { cny, calls, from: minAt, to: maxAt };
}

/** 单个范围 */
export function buildOverlay(range) {
  const rg = RANGES.includes(range) ? range : 'all';
  const names = loadModelNames();
  const turns = getTurns(false);
  let agg = aggregate(turns, rg, Date.now());
  const arch = archiveStatus();
  let rangeSource = arch.ok ? 'archive' : null;
  let countLabel = null;
  // 归档读不到（或该范围本来就没抓到时），改用官方逐次明细兜底
  if (!arch.ok || agg.totals.total === 0) {
    const c = aggregateCalls(collectCalls(), rg, Date.now());
    if (c.totals.total > 0) {
      agg = {
        from: agg.from, to: agg.to,
        totals: { in: c.totals.in, out: c.totals.out, cached: c.totals.cached, total: c.totals.total,
                  turns: c.totals.calls, calls: c.totals.calls, cacheRate: c.totals.cacheRate, byokTurns: 0 },
        models: c.models, days: c.days, speed: agg.speed,
      };
      rangeSource = 'calls';
      countLabel = '次';
    }
  }
  const summary = readSummary();

  let cost = ledgerCost(agg.from, agg.to);

  let totals = agg.totals, models = agg.models, source = 'local', localOnly = [];
  if (rg === 'all' && summary && summary.totals) {
    totals = {
      in: summary.totals.in, out: summary.totals.out, cached: summary.totals.cached,
      total: summary.totals.total, turns: summary.totals.calls, calls: summary.totals.calls,
      cacheRate: summary.totals.cacheRate,
    };
    const localById = new Map(agg.models.map((m) => [m.id, m]));
    const officialIds = new Set();
    models = (summary.models || []).map((m) => {
      officialIds.add(m.id);
      const lc = localById.get(m.id);
      return { id: m.id, tokens: m.tokens, turns: m.calls, calls: m.calls, share: m.share,
               src: 'official', byok: lc ? lc.byok : 0 };
    });
    // 官方账单里没有、但本地有记录的模型（自建 key / 免费通道 / 未上报）
    // 这类不能参与占比计算（官方口径与本地口径量级不同），单独列出
    localOnly = agg.models
      .filter((m) => !officialIds.has(m.id) && m.id !== '(unknown)')
      .map((m) => ({ id: m.id, tokens: m.tokens, turns: m.turns, byok: m.byok }));
    source = 'official';
  }

  const sp = speedStats(turns);
  const q = summary || {};

  // 内外部 id 翻译成可读名字
  models = models.map((m) => {
    const r = resolveModel(m.id, names);
    return Object.assign({}, m, { id: r.label, rawId: m.id, custom: r.custom, byok: m.byok || 0 });
  });
  localOnly = localOnly.map((m) => {
    const r = resolveModel(m.id, names);
    return Object.assign({}, m, { id: r.label, rawId: m.id, custom: r.custom, byok: m.byok || 0 });
  });
  const lastR = resolveModel(sp.lastModel, names);

  return {
    ok: true,
    range: rg,
    source,
    archive: arch,
    rangeSource,
    countLabel,
    totals,
    models,
    localOnly,
    byokTurns: agg.totals.byokTurns || 0,
    days: agg.days.slice(-14),
    speed: {
      last: sp.lastTokps,
      lastAt: sp.lastAt,
      lastModel: lastR.label,
      lastModelRaw: sp.lastModel,
      lastModelCustom: lastR.custom,
      lastTokensOut: sp.lastTokensOut,
      lastGenMs: sp.lastGenMs,
      avg: agg.speed.avgTokps,
      samples: agg.speed.samples,
    },
    cost: { cny: cost.cny, calls: cost.calls, from: cost.from, to: cost.to },
    quota: {
      planName: (q.account && (q.account.plan_name || q.account.plan_code)) || '—',
      allowance: Number((q.quota && q.quota.plan && q.quota.plan.allowanceCny) || 0),
      used: Number((q.quota && q.quota.plan && q.quota.plan.usedCny) || 0),
      remaining: Number((q.quota && q.quota.plan && q.quota.plan.remainingCny) || 0),
      daysLeft: (q.account && q.account.days_remaining != null) ? Number(q.account.days_remaining) : null,
      expiresAt: (q.account && q.account.expires_at) || null,
      wallet: Number((q.quota && q.quota.wallet && q.quota.wallet.balanceCny) || 0),
      tier: (q.account && q.account.tier) || null,
    },
  };
}

/** 五个范围一次打全（悬浮窗本地切换，零网络） */
export function buildBundle() {
  const ranges = {};
  for (const r of RANGES) ranges[r] = buildOverlay(r);
  return { v: 1, generatedAt: new Date().toISOString(), ranges };
}

/** 生成可直接 CDP 求值的推送表达式 */
export function buildPushExpression() {
  const b = buildBundle();
  const json = JSON.stringify(b);
  return 'window.__CAR_USAGE_OVERLAY__ && window.__CAR_USAGE_OVERLAY__.setData(' + json + ');true;';
}

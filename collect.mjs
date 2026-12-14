#!/usr/bin/env node
/**
 * Cancri 用量采集器（只读，不重启、不打断 App）
 *
 *   node collect.mjs            采集一次：额度 + 累计用量 + 最近调用明细
 *   node collect.mjs --quiet    静默（只写文件）
 *   node collect.mjs --probe    只检查 App 调试端口是否可用
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });

const PORT = process.env.CDP_PORT || 9222;
const BASE = 'http://127.0.0.1:' + PORT;
const OUT_SUMMARY = path.join(DATA, 'summary.json');
const OUT_CALLS = path.join(DATA, 'calls.jsonl');
const OUT_QUOTA = path.join(DATA, 'quota-history.jsonl');
const QUIET = process.argv.includes('--quiet');
const PROBE = process.argv.includes('--probe');
const log = (...a) => { if (!QUIET) console.log(...a); };

async function pickPage() {
  const r = await fetch(BASE + '/json/list', { signal: AbortSignal.timeout(4000) });
  const ts = await r.json();
  const p = ts.find((t) => t.type === 'page' && String(t.url).includes('tauri.localhost'));
  if (!p) throw new Error('APP_NO_PAGE');
  return p;
}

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
  send(method, params = {}, timeoutMs = 60000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, timeoutMs);
      this.pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr, timeoutMs = 60000) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

/** 页面内脚本：复用 App 的登录态调用网关（只读） */
function inPageScript(limit) {
  return [
    '(async () => {',
    '  const out = { ok: false };',
    '  let s = null;',
    "  try { s = await window.__TAURI_INTERNALS__.invoke('cancri_auth_get_session', {}); } catch (e) {}",
    "  if (!s || !s.access_token) { out.error = 'NO_SESSION'; return out; }",
    '  const tok = s.access_token;',
    '  out.session = { user_id: s.user_id || null, email: s.user_email || null, expires_at_ms: s.expires_at_ms || null };',
    "  const B = ['https://cn.nexusvai.xyz', 'https://chat.nexusvai.xyz'];",
    '  const call = async (endpoint, extra) => {',
    '    for (const b of B) {',
    '      try {',
    "        const r = await fetch(b + '/functions/v1/chat-gateway', {",
    "          method: 'POST',",
    "          headers: { 'Content-Type': 'application/json', apikey: 'neon-auth-via-cf-shim', Authorization: 'Bearer ' + tok, 'x-cancri-desktop': '1' },",
    '          body: JSON.stringify(Object.assign({ endpoint: endpoint, __auth_token: tok }, extra || {}))',
    '        });',
    '        const t = await r.text();',
    '        let j = null; try { j = JSON.parse(t); } catch (e) {}',
    '        if (j) return j;',
    '      } catch (e) {}',
    '    }',
    '    return null;',
    '  };',
    "  out.quota = await call('get_quota_status', {});",
    "  out.usage = await call('get_my_chat_usage', {});",
    '  out.detail = await call(\'get_my_chat_usage_detail\', { limit: ' + limit + ' });',
    "  out.freePlan = await call('free_plan_status', {});",
    '  let pricing = null;',
    "  try { pricing = localStorage.getItem('cancri.model-pricing.v1'); } catch (e) {}",
    '  try { out.pricing = pricing ? JSON.parse(pricing) : null; } catch (e) { out.pricing = null; }',
    '  out.ok = !!(out.usage && out.usage.ok);',
    '  return out;',
    '})()'
  ].join('\n');
}

function parseWhen(s) {
  if (!s) return null;
  if (typeof s === 'number') return s;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function loadLedger() {
  const seen = new Map();
  if (!fs.existsSync(OUT_CALLS)) return seen;
  for (const line of fs.readFileSync(OUT_CALLS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const j = JSON.parse(line); if (j && j.call_id) seen.set(j.call_id, j); } catch {}
  }
  return seen;
}

function normalizeCall(c) {
  const at = parseWhen(c.created_at);
  const planC = Number(c.plan_charged_micro || 0);
  const walletC = Number(c.wallet_charged_micro || 0);
  return {
    call_id: c.call_id,
    model_id: c.model_id || '(unknown)',
    cost_tier: c.cost_tier || null,
    tokens_in: Number(c.tokens_in || 0),
    tokens_out: Number(c.tokens_out || 0),
    tokens_cached: Number(c.tokens_cached || 0),
    cost_cny: (planC + walletC) / 1e6,
    plan_charged_cny: planC / 1e6,
    wallet_charged_cny: walletC / 1e6,
    status_code: c.status_code == null ? null : c.status_code,
    ok: !c.counted_as_failure && (c.status_code == null || (c.status_code >= 200 && c.status_code < 400)),
    failure: !!c.counted_as_failure,
    bucket: c.source_bucket || null,
    at: at ? new Date(at).toISOString() : null,
    ts: at,
  };
}

function pricingMap(list) {
  const m = new Map();
  if (!Array.isArray(list)) return m;
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const id = row[0], p = row[1];
    if (!p || typeof p !== 'object') continue;
    m.set(id, {
      input: Number(p.input || 0),
      output: Number(p.output || 0),
      cachedRatio: p.cachedInputRatio != null ? Number(p.cachedInputRatio) : 0.1,
      display: p.priceDisplay || '',
      longContext: p.longContextRates || null,
    });
  }
  return m;
}

function buildSummary(raw, ledger) {
  const q = raw.quota || {};
  const u = raw.usage || {};
  const fp = raw.freePlan && raw.freePlan.free_plan ? raw.freePlan.free_plan : null;
  const price = pricingMap(raw.pricing);

  const calls = [...ledger.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const totals = {
    in: Number(u.total_tokens_in || 0),
    out: Number(u.total_tokens_out || 0),
    cached: Number(u.total_tokens_cached || 0),
    calls: Number(u.total_calls || 0),
  };
  totals.total = totals.in + totals.out;
  totals.cacheRate = totals.in > 0 ? totals.cached / totals.in : 0;

  const models = (Array.isArray(u.per_model) ? u.per_model : []).map((m) => ({
    id: m.model_id || '(unknown)',
    calls: Number(m.calls || 0),
    tokens: Number(m.tokens || 0),
    price: price.get(m.model_id || '') || null,
  })).sort((a, b) => b.tokens - a.tokens);
  const sumTokens = models.reduce((s, m) => s + m.tokens, 0) || 1;
  const sumCalls = models.reduce((s, m) => s + m.calls, 0) || 1;
  for (const m of models) { m.share = m.tokens / sumTokens; m.callShare = m.calls / sumCalls; }

  const byModelLedger = new Map();
  let ledgerCost = 0;
  for (const c of calls) {
    const k = c.model_id;
    const e = byModelLedger.get(k) || { model_id: k, calls: 0, tokens: 0, cost_cny: 0, failures: 0 };
    e.calls += 1;
    e.tokens += c.tokens_in + c.tokens_out;
    e.cost_cny += c.cost_cny;
    if (c.failure) e.failures += 1;
    byModelLedger.set(k, e);
    ledgerCost += c.cost_cny;
  }
  const ledgerModels = [...byModelLedger.values()].sort((a, b) => b.cost_cny - a.cost_cny);
  const ledgerTokens = ledgerModels.reduce((s, m) => s + m.tokens, 0) || 1;
  for (const m of ledgerModels) {
    m.tokenShare = m.tokens / ledgerTokens;
    m.costShare = ledgerCost > 0 ? m.cost_cny / ledgerCost : 0;
    m.price = price.get(m.model_id) || null;
  }

  const days = (Array.isArray(u.per_day) ? u.per_day : [])
    .map((d) => ({ day: d.day, tokens: Number(d.tokens || 0) }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const dayCost = new Map();
  for (const c of calls) {
    if (!c.at) continue;
    const d = c.at.slice(0, 10);
    dayCost.set(d, (dayCost.get(d) || 0) + c.cost_cny);
  }
  for (const d of days) d.costCny = dayCost.get(d.day) || 0;

  const planV4 = q.plan_v4 || {};
  const wallet = q.wallet || {};
  const freePool = q.free_pool || {};
  const dailyPaid = q.daily_paid || {};
  const allowance = planV4.allowance_cny != null ? planV4.allowance_cny : (q.monthly_quota || 0) / 5e5;
  const used = planV4.used_cny != null ? planV4.used_cny : (q.monthly_consumed || 0) / 5e5;
  const remaining = planV4.remaining_cny != null ? planV4.remaining_cny : (q.monthly_remaining || 0) / 5e5;

  return {
    generatedAt: new Date().toISOString(),
    source: {
      engine: 'cancri-gateway',
      endpoints: ['get_quota_status', 'get_my_chat_usage', 'get_my_chat_usage_detail', 'free_plan_status'],
    },
    session: raw.session || null,
    account: {
      user_id: (raw.session && raw.session.user_id) || null,
      email: (raw.session && raw.session.email) || null,
      token_expires_at: (raw.session && raw.session.expires_at_ms) ? new Date(raw.session.expires_at_ms).toISOString() : null,
      tier: q.tier || null,
      plan_code: q.plan_code || null,
      plan_name: planV4.display_name || q.plan_code || null,
      billing_mode: q.billing_mode || null,
      expires_at: q.expires_at || null,
      days_remaining: q.days_remaining != null ? q.days_remaining : null,
      plan_active: !!planV4.active,
    },
    quota: {
      plan: {
        allowanceCny: Number(allowance || 0),
        usedCny: Number(used || 0),
        remainingCny: Number(remaining || 0),
        periodEnd: planV4.period_end || q.expires_at || null,
        percent: allowance > 0 ? Number(used) / Number(allowance) : Number(q.monthly_percent || 0) / 100,
      },
      wallet: {
        balanceCny: Number(wallet.balance_cny || 0),
        debtCny: Number(wallet.debt_cny || 0),
        rechargeCny: Number(wallet.cumulative_recharge_cny || 0),
      },
      freePool: {
        budget: Number(freePool.budget || 0),
        consumed: Number(freePool.consumed || 0),
        remaining: Number(freePool.remaining || 0),
        percent: Number(freePool.percent || 0) / 100,
        start: freePool.period_start || null,
        end: freePool.period_end || null,
      },
      dailyPaid: {
        day: dailyPaid.day || null,
        used: Number(dailyPaid.used || 0),
        limit: Number(dailyPaid.limit || 0),
        remaining: Number(dailyPaid.remaining || 0),
      },
      freeTier: fp ? {
        exempt: !!fp.exempt, tier: fp.tier || null,
        usedTokens: fp.used_tokens == null ? null : fp.used_tokens,
        limitTokens: fp.limit_tokens == null ? null : fp.limit_tokens,
        remainingTokens: fp.remaining_tokens == null ? null : fp.remaining_tokens,
        resetsAt: fp.resets_at || null, windowHours: fp.window_hours == null ? null : fp.window_hours,
      } : null,
      monthly: {
        quota: Number(q.monthly_quota || 0),
        consumed: Number(q.monthly_consumed || 0),
        remaining: Number(q.monthly_remaining || 0),
        percent: Number(q.monthly_percent || 0) / 100,
      },
    },
    totals,
    models,
    days,
    ledger: {
      count: calls.length,
      failures: calls.filter((c) => c.failure).length,
      costCny: ledgerCost,
      firstAt: calls.length ? calls[calls.length - 1].at : null,
      lastAt: calls.length ? calls[0].at : null,
      models: ledgerModels,
    },
    calls: calls.slice(0, 500),
  };
}

/** 采集一次（可被 server.mjs / boot.mjs 直接 import，避免子进程） */
export async function collectOnce(opts) {
  const quiet = !!(opts && opts.quiet);
  const say = (...a) => { if (!quiet) console.log(...a); };

  let page;
  try { page = await pickPage(); }
  catch (e) {
    return { ok: false, reason: 'NO_PORT', message: 'App 未以调试端口运行（' + String((e && e.message) || e) + '）' };
  }

  const c = new CDP(page.webSocketDebuggerUrl);
  await c.connect();
  let raw;
  try { raw = await c.eval(inPageScript(99), 90000); }
  catch (e) {
    return { ok: false, reason: 'EVAL_FAIL', message: String((e && e.message) || e) };
  }
  finally { c.close(); }

  if (!raw || !raw.ok) {
    return { ok: false, reason: (raw && raw.error) ? String(raw.error) : 'GATEWAY_EMPTY', message: '网关无响应或登录态失效' };
  }

  const ledger = loadLedger();
  const incoming = (raw.detail && Array.isArray(raw.detail.calls)) ? raw.detail.calls : [];
  let added = 0;
  for (const c0 of incoming) {
    if (!c0 || !c0.call_id) continue;
    if (ledger.has(c0.call_id)) continue;
    ledger.set(c0.call_id, normalizeCall(c0));
    added++;
  }
  const sorted = [...ledger.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  fs.writeFileSync(OUT_CALLS, sorted.map((x) => JSON.stringify(x)).join('\n') + (sorted.length ? '\n' : ''));

  fs.appendFileSync(OUT_QUOTA, JSON.stringify({
    ts: Date.now(), at: new Date().toISOString(),
    plan: (raw.quota && raw.quota.plan_v4) || null,
    wallet: (raw.quota && raw.quota.wallet) || null,
    freePool: (raw.quota && raw.quota.free_pool) || null,
    dailyPaid: (raw.quota && raw.quota.daily_paid) || null,
  }) + '\n');

  const summary = buildSummary(raw, ledger);
  summary.ledger.added = added;
  fs.writeFileSync(OUT_SUMMARY, JSON.stringify(summary, null, 1));

  const t = summary.totals;
  say('v 采集完成 ' + new Date().toLocaleTimeString('zh-CN'));
  say('  累计 ' + (t.total / 1e6).toFixed(2) + 'M token / ' + t.calls + ' 次调用 / ' + summary.models.length + ' 个模型');
  say('  套餐 ' + (summary.account.plan_name || '-') + ' 已用 ' + summary.quota.plan.usedCny.toFixed(2) + ' / ' + summary.quota.plan.allowanceCny.toFixed(2) + ' 元');
  say('  明细账本 ' + summary.ledger.count + ' 条（本次新增 ' + added + '）');
  return { ok: true, summary, added };
}

/** 调试端口是否可用 */
export async function probe() {
  try { const p = await pickPage(); return { up: true, page: p.url }; }
  catch (e) { return { up: false, reason: String((e && e.message) || e) }; }
}

/* ---------- CLI ---------- */
const isMain = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
})();

if (isMain) {
  (async () => {
    if (PROBE) { console.log(JSON.stringify(await probe())); process.exit(0); }
    const r = await collectOnce({ quiet: QUIET });
    if (!r.ok) {
      log('x 采集失败：' + r.message);
      if (r.reason === 'NO_PORT') {
        log('  -> App 未启动，或不是用「启动.bat」的调试端口方式启动的。');
        log('  -> 已保留上一次采集的数据，仪表盘仍可打开。');
      } else if (r.reason === 'NO_SESSION') {
        log('  -> 登录态失效：在 App 里随便发一条消息即可续期。');
      }
      setTimeout(() => process.exit(2), 60);
      return;
    }
    setTimeout(() => process.exit(0), 60);
  })();
}

/* Cancri 用量悬浮窗 v2 —— 时间范围 + 真实速率。Shadow DOM 隔离，不改 App 的 DOM/CSS */
(function () {
  'use strict';
  var HOST_ID = 'car-usage-overlay-host';
  var STATE_KEY = 'carUsageOverlay.v3';
  var API = (typeof window !== 'undefined' && window.__CAR_USAGE_API__) ? window.__CAR_USAGE_API__ : 'http://127.0.0.1:8791';
  var RANGES = [
    { id: 'today', label: '今天' },
    { id: '24h', label: '24h' },
    { id: '7d', label: '7天' },
    { id: '30d', label: '30天' },
    { id: 'all', label: '全部' }
  ];

  var old = document.getElementById(HOST_ID);
  if (old) { try { old.remove(); } catch (e) {} }

  var C = {
    bg: '#15181e', bg2: '#1b1f27', line: '#2a3040', text: '#e8ecf3', sub: '#98a2b6',
    dim: '#66707f', green: '#4ade80', blue: '#38bdf8', amber: '#fbbf24', red: '#f87171',
    violet: '#a78bfa', pink: '#f472b6'
  };
  var PALETTE = [C.green, C.blue, C.violet, C.amber, C.pink, '#2dd4bf', '#fb923c', '#818cf8', '#a3e635'];

  var st = { open: false, x: null, y: null, range: 'all', bundle: null, live: null, spinning: false, err: null, loading: false, updated: 0, askedAt: 0, liveTokps: null, liveTokpsSeenAt: 0, liveTokpsChangedAt: 0 };
  try {
    var saved = JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
    if (typeof saved.open === 'boolean') st.open = saved.open;
    if (typeof saved.x === 'number') st.x = saved.x;
    if (typeof saved.y === 'number') st.y = saved.y;
    if (saved.range) st.range = saved.range;
  } catch (e) {}
  function save() {
    try { localStorage.setItem(STATE_KEY, JSON.stringify({ open: st.open, x: st.x, y: st.y, range: st.range })); } catch (e) {}
  }

  /* ---------------- 数据（由 Node 侧通过 CDP 推送，页面不发任何网络请求） ---------------- */
  /** 直连官方网关拉实时数据（CSP 允许该域名，秒级响应，不依赖后台进程） */
  function gw(endpoint, extra) {
    return window.__TAURI_INTERNALS__.invoke('cancri_auth_get_session', {}).then(function (s) {
      if (!s || !s.access_token) throw new Error('无登录态');
      var tok = s.access_token;
      var bases = ['https://cn.nexusvai.xyz', 'https://chat.nexusvai.xyz'];
      var body = Object.assign({ endpoint: endpoint, __auth_token: tok }, extra || {});
      var tryNext = function (i) {
        if (i >= bases.length) throw new Error('网关不可达');
        return fetch(bases[i] + '/functions/v1/chat-gateway', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json', apikey: 'neon-auth-via-cf-shim',
            Authorization: 'Bearer ' + tok, 'x-cancri-desktop': '1'
          },
          body: JSON.stringify(body)
        }).then(function (r) { return r.json(); }).catch(function () { return tryNext(i + 1); });
      };
      return tryNext(0);
    });
  }

  function applyLive(q, u, d) {
    var pv = (q && q.plan_v4) || {}, w = (q && q.wallet) || {};
    var totIn = Number(u.total_tokens_in || 0), totOut = Number(u.total_tokens_out || 0), totCached = Number(u.total_tokens_cached || 0);
    var total = totIn + totOut;
    var models = (u.per_model || []).map(function (m) {
      return { id: m.model_id, tokens: Number(m.tokens || 0), share: total > 0 ? Number(m.tokens || 0) / total : 0 };
    }).sort(function (a, b) { return b.tokens - a.tokens; });

    // 今日费用：从明细（最多 99 条）里按本地日期聚合
    var todayKey = new Date().toDateString();
    var todayCost = null, todayCalls = 0, counted = 0;
    var calls = (d && d.calls) || [];
    for (var i = 0; i < calls.length; i++) {
      var c = calls[i];
      if (!c.created_at) continue;
      if (new Date(c.created_at).toDateString() !== todayKey) continue;
      todayCalls++;
      todayCost = (todayCost || 0) + (Number(c.plan_charged_micro || 0) + Number(c.wallet_charged_micro || 0)) / 1e6;
      counted++;
    }
    if (counted === 0) { todayCost = 0; }
    var capped = (calls.length >= 99); // 明细接口上限 99 条，命中上限说明真实值可能更大

    st.live = {
      at: Date.now(),
      quota: {
        planName: pv.display_name || q.plan_code || null,
        allowance: Number(pv.allowance_cny || 0),
        used: Number(pv.used_cny || 0),
        remaining: Number(pv.remaining_cny || 0),
        daysLeft: (q.days_remaining == null ? null : Number(q.days_remaining)),
        wallet: Number(w.balance_cny || 0)
      },
      totals: { total: total, in: totIn, out: totOut, cached: totCached, cacheRate: totIn > 0 ? totCached / totIn : 0, calls: Number(u.total_calls || 0) },
      models: models,
      todayCost: todayCost, todayCalls: todayCalls, todayCapped: capped
    };
  }

  /** 点 ⟳：立即拉实时数据；顺带请求后台推一次范围数据 */
  function liveRefresh() {
    if (st.spinning) return;
    st.spinning = true;
    st.err = null;
    render();
    st.askedAt = Date.now();
    Promise.all([
      gw('get_quota_status', {}),
      gw('get_my_chat_usage', {}),
      gw('get_my_chat_usage_detail', { limit: 99 }).catch(function () { return {}; })
    ]).then(function (rs) {
      if (!rs[1] || !rs[1].ok) throw new Error('用量接口未返回数据');
      applyLive(rs[0] || {}, rs[1] || {}, rs[2] || {});
    }).catch(function (e) {
      st.err = '实时刷新失败：' + String((e && e.message) || e);
    }).then(function () {
      st.spinning = false;
      render();
    });
  }

  /* ---------- 实时速度：直接读 App 自己渲染的 "xxx tok/s" ---------- */
  var SPEED_RE = /(\d+(?:\.\d+)?)\s*tok\s*\/\s*s/i;
  function scrapeSpeed() {
    try {
      var host = document.getElementById('car-usage-overlay-host');
      if (!host) return;
      var txt = document.body ? document.body.innerText : '';
      if (!txt) return;
      var m = SPEED_RE.exec(txt);
      if (!m) return;
      var v = Number(m[1]);
      if (!v || v <= 0 || v > 100000) return;
      var now = Date.now();
      if (v !== st.liveTokps) { st.liveTokps = v; st.liveTokpsChangedAt = now; }
      st.liveTokpsSeenAt = now;
      scheduleRepaint();
    } catch (e) {}
  }

  /** 当前是否处于「正在生成」：刚看到速度且在变化中 */
  function liveSpeed() {
    if (!st.liveTokps) return null;
    var now = Date.now();
    if (now - st.liveTokpsSeenAt > 5000) return null;          // 5 秒没再出现 => 已结束
    if (now - st.liveTokpsChangedAt > 25000) return null;      // 25 秒没变过 => 视为残留文本
    return st.liveTokps;
  }

  var repaintTimer = null;
  /** 保证悬浮窗完整可见（按实际宽高夹紧；用 right/bottom 定位时不动） */
  function ensureVisible() {
    try {
      if (!host.style.left) return;                       // 右下角锚定，无需处理
      var r = host.getBoundingClientRect();
      var vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
      // 窗口最小化时视口会缩到 100 多像素，此时不要挪动，否则会毁掉用户摆好的位置
      if (vw < 320 || vh < 240) return;
      var nx = Math.min(r.left, vw - r.width - 6);
      var ny = Math.min(r.top, vh - r.height - 6);
      nx = Math.max(6, nx); ny = Math.max(6, ny);
      if (Math.abs(nx - r.left) > 1 || Math.abs(ny - r.top) > 1) {
        host.style.left = nx + 'px';
        host.style.top = ny + 'px';
        st.x = Math.round(nx); st.y = Math.round(ny);
      }
    } catch (e) {}
  }

  function scheduleRepaint() {
    if (repaintTimer) return;
    repaintTimer = setTimeout(function () { repaintTimer = null; try { render(); } catch (e) {} }, 300);
  }

  function setData(bundle) {
    if (!bundle || !bundle.ranges) return false;
    st.bundle = bundle;
    st.err = null;
    st.updated = Date.now();
    render();
    return true;
  }

  /** 把 dataset.buildOverlay 的输出映射成渲染层用的扁平结构 */
  function flatten(r) {
    if (!r) return null;
    var q = r.quota || {};
    var t = r.totals || {};
    return {
      source: r.source,
      range: r.range,
      planName: q.planName || '—',
      allowance: Number(q.allowance || 0),
      used: Number(q.used || 0),
      remaining: Number(q.remaining || 0),
      daysLeft: (q.daysLeft == null ? null : Number(q.daysLeft)),
      wallet: Number(q.wallet || 0),
      total: Number(t.total || 0),
      tokIn: Number(t.in || 0),
      tokOut: Number(t.out || 0),
      cached: Number(t.cached || 0),
      cacheRate: Number(t.cacheRate || 0),
      count: Number(t.turns || 0),
      countLabel: r.countLabel || (r.source === 'official' ? '次' : '轮'),
      rangeSource: r.rangeSource || null,
      models: (r.models || []).map(function (m) {
        return { id: m.id, tokens: Number(m.tokens || 0), share: Number(m.share || 0), byok: Number(m.byok || 0), custom: !!m.custom };
      }),
      localOnly: (r.localOnly || []).map(function (m) {
        return { id: m.id, tokens: Number(m.tokens || 0), turns: Number(m.turns || 0), byok: Number(m.byok || 0), custom: !!m.custom };
      }),
      byokTurns: Number(r.byokTurns || 0),
      days: r.days || [],
      archive: r.archive || { ok: true },
      speed: r.speed || {},
      costCny: (r.cost && r.cost.cny != null) ? Number(r.cost.cny) : null,
      costCalls: (r.cost && r.cost.calls) ? Number(r.cost.calls) : 0
    };
  }

  function cur() {
    var base = null;
    if (st.bundle && st.bundle.ranges) {
      base = flatten(st.bundle.ranges[st.range] || st.bundle.ranges.all || null);
    }
    var live = st.live;
    if (!base && !live) return null;
    if (!base) {
      base = {
        source: 'live', range: st.range, planName: '—', allowance: 0, used: 0, remaining: 0,
        daysLeft: null, wallet: 0, total: 0, tokIn: 0, tokOut: 0, cached: 0, cacheRate: 0,
        count: 0, countLabel: '次', models: [], localOnly: [], byokTurns: 0, days: [], speed: {}, costCny: null, costCalls: 0
      };
    }
    if (live) {
      // 额度永远取最新（官方实时）
      if (live.quota.planName) base.planName = live.quota.planName;
      base.allowance = live.quota.allowance || base.allowance;
      base.used = live.quota.used;
      base.remaining = live.quota.remaining;
      if (live.quota.daysLeft != null) base.daysLeft = live.quota.daysLeft;
      if (live.quota.wallet) base.wallet = live.quota.wallet;
      // 「全部」用官方实时聚合（更权威、更新更快）
      if (st.range === 'all' && live.totals) {
        base.total = live.totals.total;
        base.tokIn = live.totals.in;
        base.tokOut = live.totals.out;
        base.cached = live.totals.cached;
        base.cacheRate = live.totals.cacheRate;
        base.count = live.totals.calls;
        base.countLabel = '次';
        if (live.models && live.models.length) base.models = live.models;
        base.source = 'official';
      }
      // 今日费用用明细口径（比推送更新）
      if (st.range === 'today' && live.todayCost != null) {
        base.costCny = live.todayCost;
        base.costCalls = live.todayCalls;
        base.costCapped = !!live.todayCapped;
      }
      base.liveAt = live.at;
    }
    return base;
  }

  /** 点 ⟳ 时置位请求标记，Node 侧下一轮推送会带上最新数据 */
  function requestRefresh() {
    st.askedAt = Date.now();
    render();
  }
  /* ---------------- 格式化 ---------------- */
  function fmtTok(n) {
    n = Number(n || 0);
    if (n >= 1e8) return (n / 1e8).toFixed(2) + '亿';
    if (n >= 1e4) return (n / 1e4).toFixed(n >= 1e6 ? 0 : 1) + '万';
    return String(Math.round(n));
  }
  function fmtMoney(n) { n = Number(n || 0); return '¥' + (n >= 0.01 ? n.toFixed(2) : n.toFixed(4)); }
  function pct(n) { return (Number(n || 0) * 100).toFixed(1) + '%'; }
  function fmtSpeed(n) { return n ? Number(n).toFixed(1) : '—'; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (m) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m];
    });
  }

  /* ---------------- DOM ---------------- */
  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483000;right:18px;bottom:18px;';
  var sh = host.attachShadow({ mode: 'open' });
  var styleEl = document.createElement('style');
  styleEl.textContent = [
    ':host{all:initial}',
    '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",system-ui,sans-serif}',
    '.pill{display:flex;align-items:center;gap:9px;padding:9px 13px;border-radius:999px;background:' + C.bg + ';border:1px solid ' + C.line + ';box-shadow:0 8px 28px rgba(0,0,0,.45);cursor:grab;transition:.16s}',
    '.pill:hover{border-color:#3b4557}'
    , '.pill:active{cursor:grabbing}',
    '.ring{position:relative;width:26px;height:26px;flex:0 0 auto}',
    '.ring svg{transform:rotate(-90deg)}',
    '.ring span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:8.5px;font-weight:700;color:' + C.text + '}',
    '.pill-main{display:flex;flex-direction:column;line-height:1.3}',
    '.pill-t1{font-size:12px;font-weight:650;color:' + C.text + '}',
    '.pill-t2{font-size:10px;color:' + C.sub + '}',
    '.pill-spd{display:flex;align-items:baseline;gap:1px;padding:3px 7px;border-radius:7px;background:rgba(56,189,248,.12);color:' + C.blue + ';font-size:12px;font-weight:700;letter-spacing:-.2px}',
    '.pill-spd i{font-style:normal;font-size:8.5px;font-weight:600;opacity:.8}',
    '.pill-spd.hot{background:rgba(74,222,128,.16);color:' + C.green + '}',
    '.card{width:330px;background:' + C.bg + ';border:1px solid ' + C.line + ';border-radius:14px;box-shadow:0 14px 44px rgba(0,0,0,.55);overflow:hidden}',
    '.hd{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid ' + C.line + ';cursor:grab;background:linear-gradient(180deg,#1a1e26,#15181e)}',
    '.hd:active{cursor:grabbing}',
    '.dot{width:7px;height:7px;border-radius:50%;background:' + C.green + ';box-shadow:0 0 8px ' + C.green + '}',
    '.hd-t{font-size:12.5px;font-weight:650;color:' + C.text + ';flex:1}',
    '.badge{font-size:9.5px;padding:2px 6px;border-radius:5px;background:rgba(74,222,128,.14);color:' + C.green + ';font-weight:600}',
    '.icon{width:22px;height:22px;border-radius:6px;display:flex;align-items:center;justify-content:center;color:' + C.sub + ';cursor:pointer;font-size:14px;line-height:1}',
    '.icon:hover{background:#252a35;color:' + C.text + '}',
    '.icon.spin{animation:careSpin .8s linear infinite;color:' + C.blue + '}',
    '@keyframes careSpin{from{transform:rotate(0)}to{transform:rotate(360deg)}}',
    '.tabs{display:flex;gap:4px;padding:8px 10px;border-bottom:1px solid ' + C.line + ';background:#171b22}',
    '.tab{flex:1;text-align:center;font-size:10.5px;padding:4px 0;border-radius:6px;color:' + C.sub + ';cursor:pointer;transition:.14s;font-weight:550}',
    '.tab:hover{background:#222833;color:' + C.text + '}',
    '.tab.on{background:rgba(74,222,128,.16);color:' + C.green + ';font-weight:650}',
    '.bd{padding:11px 12px}',
    '.sec{margin-bottom:11px}',
    '.sec:last-child{margin-bottom:0}',
    '.lbl{display:flex;justify-content:space-between;align-items:baseline;font-size:10.5px;color:' + C.sub + ';margin-bottom:5px}',
    '.lbl b{color:' + C.text + ';font-size:11.5px;font-weight:650}',
    '.bar{height:6px;border-radius:999px;background:#242a35;overflow:hidden}',
    '.bar>i{display:block;height:100%;border-radius:999px;transition:width .35s}',
    '.kv{display:flex;gap:7px;margin-top:8px}',
    '.kv>div{flex:1;background:' + C.bg2 + ';border-radius:9px;padding:7px 8px}',
    '.kv .k{font-size:9.5px;color:' + C.dim + ';display:block;margin-bottom:2px}',
    '.kv .v{font-size:12.5px;font-weight:650;color:' + C.text + '}',
    '.speed{display:flex;gap:7px}',
    '.speed>div{flex:1;background:linear-gradient(180deg,#1d2330,#1a1f29);border:1px solid #232a36;border-radius:9px;padding:7px 9px}',
    '.speed .k{font-size:9px;color:' + C.dim + ';display:block;margin-bottom:3px}',
    '.speed .v{font-size:15px;font-weight:700;color:' + C.blue + ';line-height:1.1}',
    '.speed .v small{font-size:9px;color:' + C.sub + ';font-weight:500;margin-left:2px}',
    '.speed .u{font-size:8.5px;color:' + C.dim + ';display:block;margin-top:2px}',
    '.speed em.hot{font-style:normal;color:' + C.green + ';font-size:8px;vertical-align:middle}',
    '.mrow{display:flex;align-items:center;gap:7px;margin-bottom:6px;font-size:10.5px}',
    '.mrow .nm{width:92px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:' + C.sub + '}',
    '.mrow .tr{flex:1;height:5px;border-radius:999px;background:#242a35;overflow:hidden}',
    '.mrow .tr>i{display:block;height:100%;border-radius:999px}',
    '.mrow .pc{width:33px;text-align:right;color:' + C.text + ';font-weight:600;font-size:10px}',
    '.mrow .tk{width:52px;text-align:right;color:' + C.dim + ';font-size:9.5px}',
    '.repbtn{display:inline-block;margin-left:6px;padding:2px 8px;border-radius:5px;background:rgba(251,191,36,.16);color:#fbbf24;cursor:pointer;font-weight:600}',
    '.repbtn:hover{background:rgba(251,191,36,.28)}',
    '.ft a{cursor:pointer}',
    '.mrow em.ext{font-style:normal;font-size:8px;padding:0 3px;margin-left:3px;border-radius:3px;background:rgba(56,189,248,.16);color:' + C.blue + ';vertical-align:middle}',
    '.mrow em.byok{font-style:normal;font-size:8px;padding:0 3px;margin-left:3px;border-radius:3px;background:rgba(251,191,36,.16);color:#fbbf24;vertical-align:middle}',
    '.lo{display:flex;align-items:center;justify-content:space-between;padding:4px 0;border-top:1px dashed ' + C.line + ';margin-top:5px;font-size:10px;color:' + C.sub + '}',
    '.lo b{color:' + C.text + ';font-weight:600}',
    '.lo i{font-style:normal;color:' + C.dim + ';font-size:9px}',
    '.spark{display:flex;align-items:flex-end;justify-content:center;gap:2px;height:26px;margin-top:6px}',
    '.spark>i{flex:0 0 auto;background:' + C.blue + ';border-radius:2px 2px 0 0;min-height:2px}',
    '.spark>i:last-child{opacity:1}',
    '.ft{display:flex;align-items:center;justify-content:space-between;padding:7px 12px;border-top:1px solid ' + C.line + ';font-size:9.5px;color:' + C.dim + '}',
    '.ft a{color:' + C.blue + ';cursor:pointer;text-decoration:none}',
    '.err{padding:9px 12px;font-size:10.5px;color:' + C.amber + ';background:rgba(251,191,36,.08);line-height:1.5}'
  ].join(String.fromCharCode(10));
  sh.appendChild(styleEl);

  var wrap = document.createElement('div');
  sh.appendChild(wrap);

  /* ---------- 拖动（胶囊与卡片标题栏都可拖）+ 点击展开 ---------- */
  var DRAG_THRESHOLD = 4; // 移动超过这个像素才算「拖动」，否则算「点击」
  var drag = { on: false, moved: false, mode: null, sx: 0, sy: 0, ox: 0, oy: 0 };

  function placeAt(x, y) {
    var maxX = Math.max(4, (window.innerWidth || 1200) - 60);
    var maxY = Math.max(4, (window.innerHeight || 800) - 40);
    var nx = Math.max(4, Math.min(x, maxX));
    var ny = Math.max(4, Math.min(y, maxY));
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    host.style.left = nx + 'px';
    host.style.top = ny + 'px';
    st.x = nx; st.y = ny;
  }

  sh.addEventListener('mousedown', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('.icon') || t.closest('.tab')) return; // 按钮/范围标签不触发拖动
    var isPill = !!t.closest('.pill');
    var isHd = !!t.closest('.hd');
    if (!isPill && !isHd) return;
    var r = host.getBoundingClientRect();
    drag.on = true; drag.moved = false; drag.mode = isPill ? 'pill' : 'card';
    drag.sx = e.clientX; drag.sy = e.clientY; drag.ox = r.left; drag.oy = r.top;
    placeAt(r.left, r.top);
    e.preventDefault();
  });

  window.addEventListener('mousemove', function (e) {
    if (!drag.on) return;
    var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD) drag.moved = true;
    placeAt(drag.ox + dx, drag.oy + dy);
  });

  window.addEventListener('mouseup', function () {
    if (!drag.on) return;
    var mode = drag.mode, moved = drag.moved;
    drag.on = false; drag.moved = false; drag.mode = null;
    if (moved) { save(); return; }          // 拖动结束：记住位置
    if (mode === 'pill') {
      st.open = true; save(); render();
      var fresh = Math.max(st.updated || 0, (st.live && st.live.at) || 0);
      if (Date.now() - fresh > 60000) liveRefresh();
    }
  });

  function ringSvg(ratio) {
    var r = 9, cir = 2 * Math.PI * r;
    var bez = cir * Math.min(Math.max(ratio, 0), 1);
    var color = ratio >= 0.85 ? C.red : (ratio >= 0.6 ? C.amber : C.green);
    return '<svg width="26" height="26" viewBox="0 0 26 26">' +
      '<circle cx="13" cy="13" r="' + r + '" fill="none" stroke="#2a3040" stroke-width="3.2"/>' +
      '<circle cx="13" cy="13" r="' + r + '" fill="none" stroke="' + color + '" stroke-width="3.2" stroke-dasharray="' +
      bez.toFixed(2) + ' ' + (cir - bez).toFixed(2) + '" stroke-linecap="round"/></svg>';
  }

  function modelRows(models) {
    var top = models.filter(function (m) { return m.tokens > 0; }).slice(0, 5);
    if (!top.length) return '<div style="font-size:10px;color:' + C.dim + '">该范围内暂无数据</div>';
    var h = '';
    for (var i = 0; i < top.length; i++) {
      var m = top[i];
      var tag = '';
      if (m.custom) tag += '<em class="ext" title="外接模型（自定义接入点）">外接</em>';
      if (m.byok > 0) tag += '<em class="byok" title="有 ' + m.byok + ' 轮走你自己的 API Key，不计入官方账单">自建</em>';
      h += '<div class="mrow"><span class="nm" title="' + esc(m.id) + '">' + esc(m.id) + tag + '</span>' +
        '<span class="tr"><i style="width:' + (m.share * 100).toFixed(1) + '%;background:' + PALETTE[i % PALETTE.length] + '"></i></span>' +
        '<span class="pc">' + (m.share * 100).toFixed(1) + '%</span>' +
        '<span class="tk" title="' + m.tokens.toLocaleString('zh-CN') + ' token">' + fmtTok(m.tokens) + '</span></div>';
    }
    return h;
  }

  /** 补齐缺失日期，避免只有几天数据时柱子被撑成大色块 */
  function fillDays(days) {
    if (!days || !days.length) return [];
    var byDay = {};
    for (var i = 0; i < days.length; i++) byDay[days[i].day] = Number(days[i].tokens || 0);
    var keys = days.map(function (x) { return x.day; }).sort();
    var start = new Date(keys[0] + 'T00:00:00');
    var end = new Date(keys[keys.length - 1] + 'T00:00:00');
    var span = Math.round((end - start) / 86400000) + 1;
    if (span > 40) return days;                       // 太稀疏就保持原样
    var out = [];
    for (var k = 0; k < span; k++) {
      var dt = new Date(start.getTime() + k * 86400000);
      var key = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
      out.push({ day: key, tokens: byDay[key] || 0 });
    }
    return out;
  }

  function sparkline(rawDays) {
    var days = fillDays(rawDays);
    if (!days || days.length < 3) return '';  // 少于 3 天不画，避免一根孤零零的柱子
    var max = 0;
    for (var i = 0; i < days.length; i++) max = Math.max(max, Number(days[i].tokens || 0));
    if (max <= 0) return '';
    var n = days.length;
    var GAP = 2, AVAIL = 300;
    var barW = Math.max(3, Math.min(16, Math.floor((AVAIL - (n - 1) * GAP) / n)));
    var h = '';
    for (var j = 0; j < n; j++) {
      var t = Number(days[j].tokens || 0);
      var pctH = t <= 0 ? 2 : Math.max(2.5, (t / max) * 26);
      h += '<i style="width:' + barW + 'px;height:' + pctH.toFixed(1) + 'px;opacity:' + (t <= 0 ? 0.18 : (j === n - 1 ? 1 : 0.55)) + '" title="' + esc(days[j].day) + ' · ' + (t <= 0 ? '无记录' : fmtTok(t)) + '"></i>';
    }
    return '<div class="spark">' + h + '</div>';
  }

  function render() {
    var d = cur();
    var __r = renderInner(d);
    ensureVisible();
    return __r;
  }

  function renderInner(d) {
    if (!st.open) {
      var ratio = d && d.allowance > 0 ? d.used / d.allowance : 0;
      var l1 = d ? fmtMoney(d.remaining) + ' 可用' : '用量';
      var l2 = d ? (st.range === 'all' ? '全部 ' : '') + fmtTok(d.total) + ' token' : '点击加载';
      var lv = liveSpeed();
      var spd = lv ? lv : (d && d.speed && d.speed.last ? d.speed.last : null);
      var chip = spd ? '<span class="pill-spd' + (lv ? ' hot' : '') + '">' + fmtSpeed(spd) + '<i>tok/s</i></span>' : '';
      wrap.innerHTML = '<div class="pill" id="pill"><div class="ring">' + ringSvg(ratio) + '<span>' + (ratio * 100).toFixed(0) + '</span></div>' +
        '<div class="pill-main"><span class="pill-t1">' + esc(l1) + '</span><span class="pill-t2">' + esc(l2) + '</span></div>' + chip + '</div>';
      return;
    }

    var h = '<div class="card">';
    h += '<div class="hd" id="hd"><span class="dot"></span><span class="hd-t">Cancri 用量</span>' +
      '<span class="badge">' + (d ? esc(d.planName) : '—') + '</span>' +
      '<span class="icon' + (st.spinning ? ' spin' : '') + '" id="refresh" title="刷新">⟳</span>' +
      '<span class="icon" id="min" title="收起">–</span></div>';

    // 时间范围
    h += '<div class="tabs" id="tabs">';
    for (var i = 0; i < RANGES.length; i++) {
      h += '<span class="tab' + (st.range === RANGES[i].id ? ' on' : '') + '" data-r="' + RANGES[i].id + '">' + RANGES[i].label + '</span>';
    }
    h += '</div>';

    if (st.err) h += '<div class="err">取数失败：' + esc(st.err) + '</div>';
    if (!d) h += '<div class="err">等待数据推送…（若一直空，双击 启动.bat 重新挂载）</div>';
    

    if (d) {
      h += '<div class="bd">';
      // 套餐额度
      var pr = d.allowance > 0 ? d.used / d.allowance : 0;
      var pc = pr >= 0.85 ? C.red : (pr >= 0.6 ? C.amber : C.green);
      h += '<div class="sec"><div class="lbl"><span>套餐额度</span><span><b>' + fmtMoney(d.remaining) + '</b> / ' + fmtMoney(d.allowance) + '</span></div>' +
        '<div class="bar"><i style="width:' + (pr * 100).toFixed(1) + '%;background:' + pc + '"></i></div>' +
        '<div class="lbl" style="margin:5px 0 0"><span>已用 ' + fmtMoney(d.used) + ' · ' + pct(pr) + '</span><span>' +
        (d.daysLeft == null ? '' : '剩 ' + d.daysLeft + ' 天') + '</span></div></div>';

      // 速率（用户点名要的两行）
      if (d.speed && (d.speed.last || d.speed.avg)) {
        h += '<div class="sec"><div class="lbl"><span>对话速度</span><span>' + (d.speed.samples ? d.speed.samples + ' 轮样本' : '') + '</span></div>' +
          '<div class="speed">' +
          (function(){
            var lv = liveSpeed();
            var val = lv ? lv : d.speed.last;
            var label = lv ? '当前对话速度' : '最近一次对话速度';
            var sub = lv ? '正在生成…' : ((d.speed.lastModel ? esc(d.speed.lastModel) + (d.speed.lastModelCustom ? '（外接）' : '') : '—') + (d.speed.lastTokensOut ? ' · ' + fmtTok(d.speed.lastTokensOut) + ' tok' : ''));
            return '<div><span class="k">' + label + (lv ? ' <em class="hot">●</em>' : '') + '</span><span class="v">' + fmtSpeed(val) + '<small>tok/s</small></span>' +
              '<span class="u">' + sub + '</span></div>';
          })() +
          '<div><span class="k">平均对话速度</span><span class="v">' + fmtSpeed(d.speed.avg) + '<small>tok/s</small></span>' +
          '<span class="u">' + (st.range === 'all' ? '全部轮次均值' : '所选范围均值') + '</span></div>' +
          '</div></div>';
      }

      // 归档读取失败时明说，避免误以为"这个范围真的没用量"
      var arc = d.archive || { ok: true };
      if (!arc.ok && source !== 'official' && d.rangeSource !== 'calls') {
        var why = arc.reason === 'NO_ARCHIVE' ? '没找到 App 的对话归档'
                : arc.reason === 'NO_ZSTD_SUPPORT' ? '当前 Node 不支持 zstd 解压（需 22.15+）'
                : arc.reason === 'PARSE_FAIL' ? '归档解析失败'
                : (arc.reason || '未知原因');
        h += '<div class="sec" style="border-color:rgba(251,191,36,.45)"><div class="lbl" style="color:#fbbf24"><span>⚠ 本地归档读不到</span></div>' +
          '<div style="font-size:10px;color:' + C.sub + ';line-height:1.6">' + esc(why) +
          '<br>时间范围统计需要读本地对话记录；额度与费用不受影响。' +
          '<br>App 可能升级了存储格式。<a id="report" class="repbtn">报告问题</a>' +
          '<span style="color:' + C.dim + '">（自动附上诊断信息，不含账号/金额）</span></div></div>';
      }

      // 范围用量
      var useLabel = (st.range === 'all' ? '累计用量' : '范围用量') + (d.rangeSource === 'calls' ? '<i style="font-style:normal;font-size:9px;color:' + C.dim + '">（据官方明细）</i>' : '');
      h += '<div class="sec"><div class="lbl"><span>' + useLabel + '</span>' +
        '<span><b>' + fmtTok(d.total) + '</b> token · ' + d.count + ' ' + d.countLabel + '</span></div>' +
        '<div class="kv">' +
        '<div><span class="k">输入</span><span class="v">' + fmtTok(d.tokIn) + '</span></div>' +
        '<div><span class="k">输出</span><span class="v">' + fmtTok(d.tokOut) + '</span></div>' +
        '<div><span class="k">缓存率</span><span class="v">' + pct(d.cacheRate) + '</span></div>' +
        '</div>' + sparkline(d.days) + '</div>';

      // 模型占比
      var loHtml = '';
      if (d.localOnly && d.localOnly.length) {
        var loSum = 0;
        for (var li = 0; li < d.localOnly.length; li++) loSum += d.localOnly[li].tokens;
        loHtml += '<div class="lo" title="这些模型官方账单里没有，只有本地对话记录，不参与上面的占比计算"><span>官方未计 <i>' + d.localOnly.length + ' 个</i></span><span><b>' + fmtTok(loSum) + '</b></span></div>';
        for (var lj = 0; lj < d.localOnly.length && lj < 4; lj++) {
          var lm = d.localOnly[lj];
          var ltag = (lm.custom ? '<em class="ext">外接</em>' : '') + (lm.byok > 0 ? '<em class="byok">自建</em>' : '');
          loHtml += '<div class="lo" style="border:0;margin:0;padding:1px 0"><span>' + esc(lm.id) + ltag + '</span><span><b>' + fmtTok(lm.tokens) + '</b> <i>· ' + lm.turns + ' 轮</i></span></div>';
        }
      }
      if (d.byokTurns > 0) loHtml += '<div class="lo" style="border:0;margin:0;padding:1px 0;color:#fbbf24"><span>含自建 key</span><span><b>' + d.byokTurns + '</b> 轮 · 不计入官方账单</span></div>';
      h += '<div class="sec"><div class="lbl"><span>各模型占比</span><span>' + d.models.length + ' 个' + (d.localOnly && d.localOnly.length ? ' +' + d.localOnly.length : '') + '</span></div>' + modelRows(d.models) + loHtml + '</div>';

      // 费用 + 钱包
      h += '<div class="kv">' +
        '<div><span class="k">' + (st.range === 'all' ? '今日' : '范围扣费') + (d.costCapped ? '（≥）' : '') + '</span><span class="v">' +
        (d.costCny == null ? '—' : (d.costCapped ? '≥' : '') + fmtMoney(d.costCny) + (d.costCalls ? ' · ' + d.costCalls + ' 次' : '')) + '</span></div>' +
        '<div><span class="k">钱包</span><span class="v">' + fmtMoney(d.wallet) + '</span></div>' +
        '</div>';
      h += '</div>';
    }

    var syncTxt = st.spinning ? '请求中…'
      : (st.reportAt && !st.reportDone) ? '正在准备诊断…'
      : (st.reportDone ? '✅ 诊断已复制，Issue 页已打开'
      : (function(){var t=Math.max(st.updated||0, (st.live&&st.live.at)||0);return t?'同步于 '+new Date(t).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'等待同步';})());
    h += '<div class="ft"><span>' + syncTxt + '</span>' +
      '<span><a id="report">反馈</a> · <a id="openDash">完整面板</a></span></div></div>';
    wrap.innerHTML = h;
    bind();
  }

  function bind() {
    var min = sh.getElementById('min');
    if (min) min.addEventListener('click', function () { st.open = false; save(); render(); });
    var rf = sh.getElementById('refresh');
    if (rf) rf.addEventListener('click', function (e) { e.stopPropagation(); liveRefresh(); });
    var rp = sh.getElementById('report');
    if (rp) rp.addEventListener('click', function (e) {
      e.stopPropagation(); e.preventDefault();
      st.reportAt = Date.now(); st.reportDone = 0;
      save(); render();
    });
    var od = sh.getElementById('openDash');
    if (od) od.addEventListener('click', function () { window.open(API + '/', '_blank'); });

    var tabs = sh.getElementById('tabs');
    if (tabs) {
      tabs.addEventListener('click', function (e) {
        var t = e.target;
        if (!t || !t.getAttribute) return;
        var r = t.getAttribute('data-r');
        if (!r || r === st.range) return;
        st.range = r; save(); render();
      });
    }

  }

  render();
  document.body.appendChild(host);
  // 只在位置合理时恢复，否则用右下角默认位（避免记住一个越界坐标）
  var vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
  var okPos = st.x != null && st.y != null && st.x >= 0 && st.y >= 0 && st.x < vw - 60 && st.y < vh - 40;
  if (okPos) {
    host.style.right = 'auto'; host.style.bottom = 'auto';
    host.style.left = st.x + 'px'; host.style.top = st.y + 'px';
  } else {
    st.x = null; st.y = null;
    host.style.right = '18px'; host.style.bottom = '18px';
  }
  render();
  // 实时速度抓取（1 秒一次，仅读 App 已渲染的文本）
  setInterval(function () {
    scrapeSpeed();
    // 生成开始/结束的瞬间要重绘，否则胶囊会卡在绿色的「当前速度」上
    var isLive = !!liveSpeed();
    if (isLive !== st.__isLive) { st.__isLive = isLive; scheduleRepaint(); }
  }, 1000);
  // 自动刷新：30 秒一次，保证卡片的额度/用量是新的（后台推送仍在跑，这里只是加一层保险）
  setInterval(function () {
    try {
      if (document.hidden) return;
      if (liveSpeed()) return; // 正在生成时先不打断
      if (!st.spinning) liveRefresh();
    } catch (e) {}
  }, 30000);
  // 数据由 Node 侧推送；这里只负责在窗口尺寸变化时保持可见
  window.addEventListener('resize', function () { try { render(); } catch (e) {} });
  window.__CAR_USAGE_OVERLAY__ = { version: '2.8.0', setData: setData, render: render, liveRefresh: liveRefresh, requestRefresh: requestRefresh, state: st };
})();

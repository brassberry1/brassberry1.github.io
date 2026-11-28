/* Family Portfolio - UI */
(function () {
  'use strict';
  var C = window.Core;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  var STATE_KEY = 'fp_state_v1', CACHE_KEY = 'fp_cache_v1';
  var Bridge = window.AndroidBridge || null;
  // Web build: no native bridge, so HTTP goes through js/net.js (CORS relays, queue, cache)
  var WEB = !(Bridge && Bridge.httpGet) && !!window.WebNet;

  function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function cls(n) { return n > 0 ? 'gain' : (n < 0 ? 'loss' : ''); }
  function sgn(n, f) { return (n > 0 ? '+' : '') + f(n); }

  // ---------------- storage ----------------
  var S, CACHE;
  function load() {
    try { S = JSON.parse(localStorage.getItem(STATE_KEY)); } catch (e) { S = null; }
    if (!S || !S.members) S = C.emptyState();
    S.settings = Object.assign(C.emptyState().settings, S.settings || {});
    // give every portfolio its own colour (older imports reused an 8-colour palette)
    var usedC = {};
    S.members.forEach(function (m, i) {
      if (!m.color || usedC[m.color]) { var free = Charts.PALETTE.filter(function (c) { return !usedC[c]; }); m.color = free[0] || Charts.PALETTE[i % Charts.PALETTE.length]; }
      usedC[m.color] = 1;
    });
    try { CACHE = JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch (e) { CACHE = {}; }
    CACHE.quotes = CACHE.quotes || {}; CACHE.navs = CACHE.navs || {}; CACHE.news = CACHE.news || {};
  }
  function save() { localStorage.setItem(STATE_KEY, JSON.stringify(S)); }
  var cacheTimer;
  function saveCache() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(function () {
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(CACHE)); }
      catch (e) { CACHE.news = {}; try { localStorage.setItem(CACHE_KEY, JSON.stringify(CACHE)); } catch (e2) { } }
    }, 300);
  }

  // ---------------- network (native bridge = no CORS) ----------------
  var pending = {}, reqN = 0;
  window.__nativeHttp = function (id, ok, status, b64) {
    var p = pending[id]; if (!p) return; delete pending[id];
    var text = '';
    try {
      var bin = atob(b64 || ''), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      text = new TextDecoder('utf-8').decode(bytes);
    } catch (e) { text = ''; }
    if (ok && status >= 200 && status < 300) p.res(text); else p.rej(new Error('HTTP ' + status + (text && status ? '' : ' ' + text.slice(0, 120))));
  };
  function httpGet(url, headers) {
    headers = Object.assign({ 'User-Agent': UA, 'Accept': 'application/json,text/plain,application/xml,*/*', 'Accept-Language': 'en-IN,en;q=0.9' }, headers || {});
    if (Bridge && Bridge.httpGet) {
      return new Promise(function (res, rej) {
        var id = 'r' + (++reqN);
        pending[id] = { res: res, rej: rej };
        Bridge.httpGet(id, url, JSON.stringify(headers));
        setTimeout(function () { if (pending[id]) { delete pending[id]; rej(new Error('Timeout')); } }, 35000);
      });
    }
    if (WEB) return window.WebNet.get(url, { ttl: webTtl(url) });
    return fetch(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
  }
  // in-memory response cache lifetimes for the web network layer
  function quoteTtl() { return C.isMarketOpen() ? (WEB ? 5 * 60000 : 60000) : 15 * 60000; }
  function webTtl(url) {
    if (/news\.google\.com/.test(url)) return 3 * 3600000;
    if (/\/v[78]\/finance\/(chart|spark)/.test(url)) return /range=1d&/.test(url) ? Math.min(quoteTtl(), 60000) : 30 * 60000;
    if (/\/finance\/search|mfapi\.in\/mf\/search/.test(url)) return 10 * 60000;
    if (/mfapi\.in|amfiindia/.test(url)) return 30 * 60000;
    return 0;
  }
  function yahoo(path) {
    return httpGet('https://query1.finance.yahoo.com' + path).catch(function () {
      return httpGet('https://query2.finance.yahoo.com' + path);
    });
  }
  function pool(items, n, fn) {
    var i = 0, out = [];
    function next() { if (i >= items.length) return Promise.resolve(); var k = i++; return Promise.resolve(fn(items[k], k)).then(function (r) { out[k] = r; }, function (e) { out[k] = e; }).then(next); }
    var runners = []; for (var j = 0; j < Math.min(n, items.length); j++) runners.push(next());
    return Promise.all(runners).then(function () { return out; });
  }

  // ---------------- data refresh ----------------
  var refreshing = false;
  function stockSymbols() {
    var set = {};
    S.holdings.forEach(function (h) { if (h.type === 'stock' && h.symbol) set[C.yahooSymbol(h.symbol, h.exchange)] = 1; });
    return Object.keys(set);
  }
  function fetchQuote(ys) {
    return yahoo('/v8/finance/chart/' + encodeURIComponent(ys) + '?range=1d&interval=1d').then(function (t) {
      var q = C.parseYahooChart(t); delete q.series; q.ts = Date.now(); CACHE.quotes[ys] = q; return q;
    });
  }
  // Web: batch quotes through Yahoo spark (20 symbols per request = Yahoo's max) to stay inside relay rate limits.
  // v7 spark returns full chart meta per symbol (price, prev close, day high/low, volume, 52-week range).
  // Failed batches are retried (2 more rounds); symbols still missing fall back to one chart call each.
  // Symbols that could not be refreshed keep their last known price, flagged stale; never-priced ones count at cost.
  var quoteProgress = null; // {done, total} while a web quote refresh runs
  function applySparkQuote(s, q) {
    var old = CACHE.quotes[s] || {};
    var np = Object.assign({}, q, { ts: Date.now() });
    if (np.prevClose === undefined || np.prevClose === null) np.prevClose = old.prevClose;
    delete np.stale; delete np.series;
    CACHE.quotes[s] = np;
  }
  function sparkBatch(b) {
    var qs = 'symbols=' + b.map(encodeURIComponent).join(',') + '&range=1d&interval=1d';
    return yahoo('/v7/finance/spark?' + qs).then(function (t) { return C.parseYahooSpark(t); }).catch(function () {
      return yahoo('/v8/finance/spark?' + qs).then(function (t) { return C.parseYahooSpark(t); });
    });
  }
  function fetchQuotesWeb(syms, onProgress) {
    var batches = []; for (var i = 0; i < syms.length; i += 20) batches.push(syms.slice(i, i + 20));
    var got = {}, done = 0;
    quoteProgress = { done: 0, total: syms.length };
    function tick() { quoteProgress = { done: Object.keys(got).length, total: syms.length }; if (onProgress) onProgress(quoteProgress); }
    function round(list) {
      var failed = [];
      return pool(list, 2, function (b) {
        return sparkBatch(b).then(function (m) {
          b.forEach(function (s) { if (m[s]) { applySparkQuote(s, m[s]); got[s] = 1; } });
          tick();
        }, function () { failed.push(b); });
      }).then(function () { return failed; });
    }
    return round(batches).then(function (f) { return f.length ? round(f) : f; }).then(function (f) { return f.length ? round(f) : f; }).then(function () {
      var missing = syms.filter(function (s) { return !got[s]; });
      var errs = 0;
      return pool(missing.slice(0, 25), 2, function (s) {
        return fetchQuote(s).then(function () { got[s] = 1; delete CACHE.quotes[s].stale; tick(); }, function () { errs++; });
      }).then(function () {
        var still = syms.filter(function (s) { return !got[s]; });
        still.forEach(function (s) { if (CACHE.quotes[s]) CACHE.quotes[s].stale = true; });
        CACHE.quoteStatus = { t: Date.now(), total: syms.length, ok: syms.length - still.length, failed: still };
        quoteProgress = null;
        return still.length;
      });
    });
  }
  function fetchNav(code) {
    return httpGet('https://api.mfapi.in/mf/' + encodeURIComponent(code) + '/latest').then(function (t) {
      var n = C.parseMfLatest(t); n.ts = Date.now(); CACHE.navs[code] = n; return n;
    });
  }
  function fetchAmfi(codes) {
    return httpGet('https://www.amfiindia.com/spages/NAVAll.txt').then(function (t) {
      var m = C.parseAmfiNav(t, codes);
      Object.keys(m).forEach(function (c) { m[c].ts = Date.now(); m[c].prevNav = CACHE.navs[c] && CACHE.navs[c].date !== m[c].date ? CACHE.navs[c].nav : (CACHE.navs[c] ? CACHE.navs[c].prevNav : NaN); CACHE.navs[c] = m[c]; });
      return m;
    });
  }
  function refreshAll(opts) {
    opts = opts || {};
    if (refreshing) return Promise.resolve();
    var syms = stockSymbols();
    if (WEB) {
      // respect cache lifetimes: 5 min in market hours, 15 min otherwise; a manual refresh still skips quotes < 20 s old
      var ttl = opts.force ? 20000 : quoteTtl();
      syms = syms.filter(function (s) { var q = CACHE.quotes[s]; return !q || !q.ts || Date.now() - q.ts > ttl; });
    }
    var codes = {}; S.holdings.forEach(function (h) { if (h.type === 'mf' && h.schemeCode) codes[h.schemeCode] = 1; });
    codes = Object.keys(codes);
    var navCodes = codes.filter(function (c) { var n = CACHE.navs[c]; return opts.force || !n || Date.now() - n.ts > 3 * 3600000; });
    if (!syms.length && !navCodes.length) { if (opts.force) toast('Nothing to refresh'); return Promise.resolve(); }
    refreshing = true; $('#btnRefresh').classList.add('spin');
    var errs = 0;
    var onProg = function () { var hs = $('.hero-status'); if (hs && tab === 'dashboard') { hs.innerHTML = priceStatusHtml(C.summarize(S, ctx(), { memberId: memberFilter })); $$('[data-act="unpriced"]', hs).forEach(function (n) { n.onclick = showUnpriced; }); } };
    if (WEB) loadIndices(opts.force);
    var p1 = WEB ? fetchQuotesWeb(syms, onProg).then(function (n) { errs += n; }, function () { errs += syms.length; })
      : pool(syms, 4, function (s) { return fetchQuote(s).catch(function () { errs++; }); });
    var p2 = pool(navCodes, 4, function (c) { return fetchNav(c).catch(function () { return 'fail:' + c; }); }).then(function (res) {
      var failed = res.filter(function (r) { return typeof r === 'string'; }).map(function (r) { return r.slice(5); });
      if (failed.length) return fetchAmfi(failed).catch(function () { errs++; });
    });
    return Promise.all([p1, p2]).then(function () {
      CACHE.lastRefresh = Date.now(); saveCache();
      refreshing = false; $('#btnRefresh').classList.remove('spin');
      if (opts.force) toast(errs ? ('Updated (' + errs + ' failed' + (WEB ? ', price relay busy – try again in a minute' : '') + ')') : 'Prices updated');
      else if (errs && WEB && !refreshAll._warned) { refreshAll._warned = 1; toast('Some prices could not be loaded (relay busy). Showing last known values.'); }
      render(true);
    });
  }

  // ---------------- UI shell ----------------
  var tab = 'dashboard';
  var memberFilter = '';
  var holdFilter = { cls: 'all', q: '', pnl: '', position: '' };
  var sheetStack = [];

  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }
  function applyTheme() {
    var th = S.settings.theme;
    var dark = th === 'dark' || (th === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    if (Bridge && Bridge.setStatusBar) try { Bridge.setStatusBar(dark); } catch (e) { }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
    meta.setAttribute('content', dark ? '#0d1017' : '#f4f6fb');
  }
  function ctx() { return { quotes: CACHE.quotes, navs: CACHE.navs }; }
  function member(id) { return S.members.filter(function (m) { return m.id === id; })[0]; }
  function memberColor(id, i) { var m = member(id); return (m && m.color) || Charts.PALETTE[(i || 0) % Charts.PALETTE.length]; }
  function initials(n) { return String(n || '?').split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase(); }
  var CLASS_COLOR = { stock: '#3d6bff', mf: '#00b894', fd: '#fdcb6e', ppf: '#e17055', epf: '#a685ff', nps: '#00cec9', gold: '#f1c40f', bond: '#636e72', realestate: '#fd79a8', crypto: '#ff9f43', other: '#95a5a6' };
  var CLASS_ICON = { stock: '📈', mf: '🧺', fd: '🏦', ppf: '🛡️', epf: '🏢', nps: '👴', gold: '🪙', bond: '📜', realestate: '🏠', crypto: '₿', other: '💼' };

  function updateHeader() {
    var titles = { dashboard: 'Dashboard', holdings: 'Holdings', reports: 'Reports', news: 'News', import: 'Import', settings: 'Settings' };
    $('#tbTitle').textContent = titles[tab];
    var m = member(memberFilter);
    $('#memberChipLabel').textContent = m ? m.name : 'Whole family';
    $('#memberChip').style.display = (tab === 'dashboard' || tab === 'holdings' || tab === 'reports' || tab === 'news') ? '' : 'none';
    var open = C.isMarketOpen();
    var ms = $('#mktStatus'); ms.textContent = open ? '● Market open' : 'Market closed'; ms.classList.toggle('open', open);
  }

  function render(keepScroll) {
    updateHeader();
    var y = window.scrollY;
    var main = $('#main');
    if (tab === 'dashboard') renderDashboard(main);
    else if (tab === 'holdings') renderHoldings(main);
    else if (tab === 'reports') renderReports(main);
    else if (tab === 'news') renderNews(main);
    else if (tab === 'import') renderImport(main);
    else renderSettings(main);
    if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
    var top = sheetStack[sheetStack.length - 1];
    if (top && top.refresh) top.refresh();
  }

  function setTab(t) {
    tab = t;
    $$('#tabbar button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === t); });
    render();
  }

  // ---------------- shared UI helpers (tables, bars, treemap, heat) ----------------
  var A = window.Analytics;
  function isWide() { return !!(window.matchMedia && window.matchMedia('(min-width: 1000px)').matches); }
  function isDark() { return document.documentElement.classList.contains('dark'); }
  function heatBg(pct, cap) {
    if (pct === null || pct === undefined || isNaN(pct) || !pct) return '';
    var a = Math.min(1, Math.abs(pct) / (cap || 5)); a = 0.08 + a * 0.32;
    return 'background:' + (pct > 0 ? 'rgba(16,163,94,' : 'rgba(224,56,74,') + a.toFixed(2) + ')';
  }
  function fmtPctCell(v, cap) { return '<td class="num" style="' + heatBg(v, cap) + '"><span class="' + cls(v) + '">' + C.fmtPct(v) + '</span></td>'; }
  function money(v) { return C.fmtINR(v, 0); }
  function moneyS(v) { return sgn(v, function (x) { return C.fmtINR(x, 0); }); }
  function istDayKey(ms) { return new Date((ms || Date.now()) + 5.5 * 3600000).toISOString().slice(0, 10); }
  function fmtDay(ms) { return ms ? new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—'; }
  function fmtTime(ms) { return ms ? new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—'; }
  function memberDot(id) { var m = member(id); return '<i class="dot" style="background:' + esc((m && m.color) || '#999') + '"></i>'; }
  function priceTag(src) { return src === 'cost' ? ' <span class="badge warn" title="No price loaded: valued at cost">AT COST</span>' : (src === 'stale' ? ' <span class="badge" title="Latest refresh failed: last known price">LAST KNOWN</span>' : ''); }

  // Sortable table. cols: [{k, label, v(item) -> sort value, td(item) -> '<td>..</td>', hideSm}]
  var TSORT = {};
  function tableHtml(id, cols, items, opts) {
    opts = opts || {};
    var st = TSORT[id] || (TSORT[id] = { k: opts.sort || cols[0].k, dir: opts.dir || 'desc' });
    var col = cols.filter(function (c) { return c.k === st.k; })[0] || cols[0];
    var list = items.slice();
    if (col.v) list.sort(function (a, b) {
      var x = col.v(a), y = col.v(b);
      var xn = x === null || x === undefined || (typeof x === 'number' && isNaN(x)), yn = y === null || y === undefined || (typeof y === 'number' && isNaN(y));
      if (xn && yn) return 0; if (xn) return 1; if (yn) return -1;
      if (typeof x === 'string') return st.dir === 'asc' ? x.localeCompare(y) : y.localeCompare(x);
      return st.dir === 'asc' ? x - y : y - x;
    });
    if (opts.limit) list = list.slice(0, opts.limit);
    var h = '<div class="tbl-wrap"><table class="tbl" data-tbl="' + esc(id) + '"><thead><tr>';
    cols.forEach(function (c) { h += '<th class="' + (c.num ? 'num ' : '') + (c.hideSm ? 'hide-sm ' : '') + (c.v ? 'sortable' : '') + (st.k === c.k ? ' on' : '') + '"' + (c.v ? ' data-sort="' + c.k + '"' : '') + '>' + c.label + (st.k === c.k ? (st.dir === 'asc' ? ' ▲' : ' ▼') : '') + '</th>'; });
    h += '</tr></thead><tbody>';
    if (!list.length) h += '<tr><td colspan="' + cols.length + '" class="muted" style="text-align:center;padding:18px">' + esc(opts.empty || 'Nothing to show') + '</td></tr>';
    list.forEach(function (it) {
      var attr = opts.rowAttr ? opts.rowAttr(it) : '';
      h += '<tr' + attr + '>' + cols.map(function (c) { var td = c.td(it); return c.hideSm ? td.replace(/^<td( class=")?/, function (m0, q) { return q ? '<td class="hide-sm ' : '<td class="hide-sm"'; }) : td; }).join('') + '</tr>';
    });
    if (opts.foot) h += '<tr class="tfoot">' + opts.foot + '</tr>';
    return h + '</tbody></table></div>';
  }
  function bindTables(el, rerender) {
    $$('th[data-sort]', el).forEach(function (th) {
      th.onclick = function () {
        var id = th.closest('table').getAttribute('data-tbl'), k = th.getAttribute('data-sort'), st = TSORT[id];
        if (st.k === k) st.dir = st.dir === 'asc' ? 'desc' : 'asc'; else { st.k = k; st.dir = 'desc'; }
        rerender();
      };
    });
    $$('tr[data-sym]', el).forEach(function (tr) { tr.onclick = function () { openStockBySym(tr.getAttribute('data-sym')); }; });
    $$('tr[data-pf]', el).forEach(function (tr) { tr.onclick = function () { openPortfolioReport(tr.getAttribute('data-pf')); }; });
    $$('tr[data-id]', el).forEach(function (tr) { tr.onclick = function () { openHolding(tr.getAttribute('data-id')); }; });
  }
  function openStockBySym(ys) {
    var h = S.holdings.filter(function (x) { return x.type === 'stock' && C.yahooSymbol(x.symbol, x.exchange) === ys && (!memberFilter || x.memberId === memberFilter); })[0] ||
      S.holdings.filter(function (x) { return x.type === 'stock' && C.yahooSymbol(x.symbol, x.exchange) === ys; })[0];
    if (h) openStockDetail(h);
  }
  function stockNameTd(a) {
    return '<td class="nm"><b>' + esc(a.symbol) + '</b>' + priceTag(a.priceSource) + '<small>' + esc(a.name) + (a.memberIds && a.memberIds.length && !memberFilter ? ' · ' + a.memberIds.map(memberDot).join('') : '') + '</small></td>';
  }
  function barsHtml(items, fmt) {
    var max = Math.max.apply(null, items.map(function (i) { return Math.abs(i.value); }).concat([1]));
    return '<div class="bars">' + items.map(function (i) {
      return '<div class="bar-row"' + (i.attr || '') + '><div class="bar-lbl" title="' + esc(i.label) + '">' + (i.dot || '') + esc(i.label) + '</div><div class="bar-track"><div class="bar-fill" style="width:' + Math.max(1, Math.abs(i.value) / max * 100).toFixed(1) + '%;background:' + esc(i.color || 'var(--accent)') + '"></div></div><div class="bar-v">' + (fmt || C.fmtShort)(i.value) + (i.sub ? '<small>' + i.sub + '</small>' : '') + '</div></div>';
    }).join('') + '</div>';
  }
  // Treemap: tile size = value, colour = today's % change
  function drawTreemap(box, items) {
    if (!box) return;
    var W = box.clientWidth || 320, big = box.classList.contains('big'), H = Math.max(big ? 320 : 220, Math.min(big ? 640 : 460, Math.round(W * (big ? 0.6 : 0.55))));
    box.style.height = H + 'px';
    var rects = A.squarify(items, W, H), dark = isDark();
    box.innerHTML = rects.map(function (r) {
      var it = r.item, big = r.w > 64 && r.h > 34;
      return '<div class="tm-cell" data-sym="' + esc(it.ys) + '" title="' + esc(it.label + ' ' + C.fmtPct(it.pct) + ' · ' + C.fmtShort(it.value)) + '" style="left:' + r.x.toFixed(1) + 'px;top:' + r.y.toFixed(1) + 'px;width:' + Math.max(0, r.w - 2).toFixed(1) + 'px;height:' + Math.max(0, r.h - 2).toFixed(1) + 'px;background:' + A.heatColor(it.pct, 4, dark) + '">' +
        (big ? '<b>' + esc(it.label) + '</b><span>' + C.fmtPct(it.pct) + '</span>' : (r.w > 34 && r.h > 16 ? '<b class="s">' + esc(it.label) + '</b>' : '')) + '</div>';
    }).join('');
    $$('.tm-cell', box).forEach(function (c) { c.onclick = function () { openStockBySym(c.getAttribute('data-sym')); }; });
  }
  function treemapItems(rows, n) {
    var agg = A.aggregateStocks(rows, CACHE.quotes, CACHE.stats);
    return agg.filter(function (a) { return a.value > 0; }).sort(function (a, b) { return b.value - a.value; }).slice(0, n || 60)
      .map(function (a) { return { ys: a.ys, label: a.symbol, value: a.value, pct: a.priceSource === 'cost' ? NaN : a.dayPct }; });
  }
  function priceStatusHtml(t, compact) {
    var x = '';
    if (quoteProgress) x += '<div class="pstat">⏳ Loading prices ' + quoteProgress.done + ' / ' + quoteProgress.total + '<div class="prog"><i style="width:' + (quoteProgress.total ? quoteProgress.done / quoteProgress.total * 100 : 0).toFixed(0) + '%"></i></div></div>';
    if (t.unpriced) x += '<button class="pstat warn" data-act="unpriced" type="button">⚠️ ' + t.unpriced + ' holding' + (t.unpriced > 1 ? 's' : '') + ' without live price · counted at cost (' + C.fmtShort(t.unpricedValue) + ')</button>';
    if (t.stale) x += '<button class="pstat" data-act="unpriced" type="button">🕘 ' + t.stale + ' at last known price (latest refresh failed)</button>';
    if (!compact) x += '<div class="pstat muted">Prices: Yahoo Finance, may be delayed ~15 min' + (CACHE.lastRefresh ? ' · updated ' + fmtTime(CACHE.lastRefresh) : '') + '</div>';
    return x;
  }
  function showUnpriced() {
    var t = C.summarize(S, ctx(), { memberId: memberFilter });
    var rows = t.rows.filter(function (r) { return r.type === 'stock' && r.m.priceSource !== 'live'; });
    openSheet('Holdings without live price', function (body) {
      var x = '<div class="card"><p class="hint">These are counted in net worth at <b>cost</b> (no price ever loaded) or at their <b>last known price</b> (latest refresh failed). Pull to refresh or tap ⟳ to retry; check the symbol if one never loads.</p>';
      x += tableHtml('unp', [
        { k: 'n', label: 'Holding', v: function (r) { return r.name; }, td: function (r) { return '<td class="nm"><b>' + esc(r.h.symbol) + '</b>' + priceTag(r.m.priceSource) + '<small>' + esc(r.member) + '</small></td>'; } },
        { k: 'v', label: 'Counted at', num: 1, v: function (r) { return r.value; }, td: function (r) { return '<td class="num">' + money(r.value) + '</td>'; } },
        { k: 't', label: 'Price time', v: function (r) { return r.m.priceTime || 0; }, td: function (r) { return '<td>' + (r.m.priceTime ? fmtTime(r.m.priceTime) : '—') + '</td>'; } }
      ], rows, { rowAttr: function (r) { return ' data-id="' + esc(r.id) + '"'; }, empty: 'All holdings have live prices.' });
      body.innerHTML = x + '</div>'; bindTables(body, function () { closeTop(); showUnpriced(); });
    });
  }

  // ---------------- dashboard ----------------
  function renderDashboard(el) {
    var t = C.summarize(S, ctx(), { memberId: memberFilter });
    var mem = member(memberFilter);
    var h = '<div class="dgrid">';
    h += '<div class="card hero span2" style="' + (mem && mem.color ? 'background:linear-gradient(135deg,' + esc(mem.color) + ',var(--accent2))' : '') + '"><div class="lbl">' + esc(mem ? mem.name + ' · net worth' : 'Family net worth') + '</div>';
    h += '<div class="big">' + C.fmtINR(t.value, 0) + '</div>';
    h += '<div class="grid3"><div><small>Invested</small><b>' + C.fmtShort(t.invested) + '</b></div>';
    h += '<div><small>Total P&amp;L</small><b>' + sgn(t.pnl, C.fmtShort) + '</b><small>' + C.fmtPct(t.pnlPct) + '</small></div>';
    h += '<div><small>Today</small><b>' + sgn(t.dayChange, C.fmtShort) + '</b><small>' + C.fmtPct(t.dayChangePct) + '</small></div></div>';
    h += '<div class="hero-status">' + priceStatusHtml(t) + '</div></div>';

    if (!S.holdings.length) {
      h += '<div class="card empty span2"><div class="em">👋</div><b>Welcome to Family Portfolio</b><p>Add family members in Settings, then add holdings manually or import from Excel, CSV, PDF statements or plain text.</p>';
      h += '<button class="btn" data-act="add">+ Add investment</button> <button class="btn ghost" data-act="goimport">Import</button></div></div>';
      el.innerHTML = h; bindCommon(el); return;
    }
    // KPI tiles
    var stocks = t.rows.filter(function (r) { return r.type === 'stock' && r.m.priceSource !== 'cost'; });
    var agg = A.aggregateStocks(t.rows, CACHE.quotes, CACHE.stats).sort(function (a, b) { return b.value - a.value; });
    var pricedAgg = agg.filter(function (a) { return a.priceSource !== 'cost'; });
    var up = pricedAgg.filter(function (a) { return a.dayPct > 0; }).length, dn = pricedAgg.filter(function (a) { return a.dayPct < 0; }).length;
    var inProfit = t.rows.filter(function (r) { return r.pnl > 0; }).length;
    h += '<div class="kpis span2">';
    h += '<div class="kpi k1"><small>Holdings</small><b>' + t.rows.length + '</b><span>' + (memberFilter ? 'in this portfolio' : S.members.length + ' portfolios') + '</span></div>';
    h += '<div class="kpi k2"><small>In profit</small><b>' + inProfit + ' / ' + t.rows.length + '</b><span>' + (t.rows.length ? Math.round(inProfit / t.rows.length * 100) : 0) + '% of holdings</span></div>';
    h += '<div class="kpi k3"><small>Advances / declines</small><b><span class="up">' + up + '</span> / <span class="dn">' + dn + '</span></b><span>stocks today</span></div>';
    var dv = divIncome();
    h += '<div class="kpi k4"><small>Dividends (12 m)</small><b>' + (dv ? C.fmtShort(memberFilter ? (dv.byMember[memberFilter] || 0) : dv.total) : '—') + '</b><span>' + (dv ? 'estimated, NSE ex-dates' : 'open Reports to load') + '</span></div>';
    h += '</div>';

    h += indicesCard('span2');
    // allocation by portfolio / class
    var clsItems = Object.keys(t.byClass).map(function (k) { return { label: C.CLASS_LABEL[k] || k, value: t.byClass[k], color: CLASS_COLOR[k] || '#999' }; }).sort(function (a, b) { return b.value - a.value; });
    if (!memberFilter) {
      var memItems = S.members.map(function (m, i) { return { label: m.name, value: t.byMember[m.name] || 0, color: m.color || Charts.PALETTE[i % Charts.PALETTE.length], id: m.id }; }).filter(function (x) { return x.value > 0; }).sort(function (a, b) { return b.value - a.value; });
      if (t.byMember.Unassigned) memItems.push({ label: 'Unassigned', value: t.byMember.Unassigned, color: '#999' });
      h += '<div class="card"><h3>Allocation by portfolio</h3><div class="donut-wrap"><canvas id="dMem"></canvas>' + legend(memItems) + '</div></div>';
    }
    if (clsItems.length > 1 || memberFilter) h += '<div class="card"><h3>Asset allocation</h3><div class="donut-wrap"><canvas id="dClass"></canvas>' + legend(clsItems) + '</div></div>';
    // by stock
    var topStocks = agg.slice(0, 10).map(function (a, i) { return { label: a.symbol, value: a.value, color: Charts.PALETTE[i % Charts.PALETTE.length], sub: (a.value / (t.value || 1) * 100).toFixed(1) + '%', attr: ' data-sym="' + esc(a.ys) + '"' }; });
    if (topStocks.length) h += '<div class="card"><h3>Top holdings by value</h3>' + barsHtml(topStocks) + '</div>';
    // heatmap
    if (agg.length > 1) h += '<div class="card span2"><h3>Heatmap · today\'s change <span class="muted small">(size = value, top 60)</span></h3><div class="treemap" id="tmap"></div><div class="heat-legend"><span>-4%</span><i></i><span>+4%</span></div></div>';
    // portfolios
    if (!memberFilter) {
      h += '<div class="card"><h3>Portfolios</h3>';
      S.members.map(function (m) { return { m: m, t: C.summarize(S, ctx(), { memberId: m.id }) }; }).sort(function (a, b) { return b.t.value - a.t.value; }).forEach(function (x) {
        var m = x.m, mt = x.t;
        h += '<div class="list-item" data-report="' + esc(m.id) + '"><div class="avatar" style="background:' + esc(m.color || '#999') + '">' + esc(initials(m.name)) + '</div>';
        h += '<div class="grow"><div class="li-title">' + esc(m.name) + '</div><div class="li-sub">' + mt.rows.length + ' holdings · <span class="' + cls(mt.dayChange) + '">' + sgn(mt.dayChange, C.fmtShort) + ' today</span>' + (mt.unpriced ? ' · <span class="warn-t">' + mt.unpriced + ' at cost</span>' : '') + '</div>';
        h += '<div class="mini-bar"><i style="width:' + (mt.value / (t.value || 1) * 100).toFixed(1) + '%;background:' + esc(m.color || '#999') + '"></i></div></div>';
        h += '<div class="li-right"><b>' + C.fmtShort(mt.value) + '</b><span class="' + cls(mt.pnl) + '">' + sgn(mt.pnl, C.fmtShort) + ' (' + C.fmtPct(mt.pnlPct) + ')</span></div></div>';
      });
      h += '</div>';
    }
    // movers
    if (stocks.length) {
      var movers = agg.filter(function (a) { return a.hasPrice && a.priceSource !== 'cost' && isFinite(a.dayPct); }).sort(function (a, b) { return b.dayPct - a.dayPct; });
      h += '<div class="card"><h3>Today\'s movers</h3><div class="movers">';
      movers.slice(0, 5).concat(movers.slice(-5).reverse()).forEach(function (a, i) {
        if (i === 5) h += '<div class="mv-sep"></div>';
        h += '<div class="mv" data-sym="' + esc(a.ys) + '" style="' + heatBg(a.dayPct, 6) + '"><b>' + esc(a.symbol) + '</b><span>' + C.fmtINR(a.price) + '</span><span class="' + cls(a.dayPct) + '">' + C.fmtPct(a.dayPct) + '</span></div>';
      });
      h += '</div><button class="btn ghost sm" data-act="reports">All reports ›</button></div>';
    }
    // insights
    var ins = A.insights(S, ctxFull(), { memberId: memberFilter, events: evList(), dividends: dv }).slice(0, 6);
    if (ins.length) {
      h += '<div class="card"><h3>Insights <span class="badge">not investment advice</span></h3>' + ins.map(insightHtml).join('') + '</div>';
    }
    // events
    var up2 = upcomingEvents(t.rows, 21);
    h += '<div class="card"><h3>Upcoming events</h3>' + (CACHE.events ? (up2.length ? up2.slice(0, 8).map(eventHtml).join('') : '<div class="muted small">No results, dividends or corporate actions for your stocks in the next 3 weeks.</div>') : '<div class="muted small">Loading NSE corporate calendar…</div>') + '</div>';
    // FDs
    var fds = t.rows.filter(function (r) { return r.type === 'fd' && r.m.fd && !r.m.fd.matured; }).sort(function (a, b) { return a.m.fd.daysLeft - b.m.fd.daysLeft; }).slice(0, 4);
    var maturedFds = t.rows.filter(function (r) { return r.type === 'fd' && r.m.fd && r.m.fd.matured; });
    if (fds.length || maturedFds.length) {
      h += '<div class="card"><h3>Fixed deposits</h3>';
      maturedFds.forEach(function (r) { h += '<div class="list-item" data-id="' + r.id + '"><div class="grow"><div class="li-title">' + esc(r.name) + ' <span class="badge">MATURED</span></div><div class="li-sub">' + esc(r.member) + ' · ' + C.fmtDate(r.m.fd.maturityDate) + '</div></div><div class="li-right"><b>' + C.fmtINR(r.m.fd.maturity, 0) + '</b></div></div>'; });
      fds.forEach(function (r) { h += '<div class="list-item" data-id="' + r.id + '"><div class="grow"><div class="li-title">' + esc(r.name) + '</div><div class="li-sub">' + esc(r.member) + ' · matures in ' + r.m.fd.daysLeft + ' days</div></div><div class="li-right"><b>' + C.fmtINR(r.m.fd.maturity, 0) + '</b><span class="muted">' + C.fmtDate(r.m.fd.maturityDate) + '</span></div></div>'; });
      h += '</div>';
    }
    h += '</div>';
    el.innerHTML = h;
    if ($('#dClass')) Charts.donut($('#dClass'), clsItems, { size: 120 });
    if ($('#dMem')) Charts.donut($('#dMem'), memItems, { size: 130 });
    drawTreemap($('#tmap'), treemapItems(t.rows, 60));
    bindCommon(el);
    $$('[data-report]', el).forEach(function (n) { n.onclick = function () { openPortfolioReport(n.getAttribute('data-report')); }; });
    $$('[data-sym]', el).forEach(function (n) { if (!n.classList.contains('tm-cell')) n.onclick = function () { openStockBySym(n.getAttribute('data-sym')); }; });
    $$('[data-act="unpriced"]', el).forEach(function (n) { n.onclick = showUnpriced; });
    $$('[data-act="reports"]', el).forEach(function (n) { n.onclick = function () { setTab('reports'); }; });
    ensureEvents(); loadIndices();
  }

  // ---------------- report data loaders (cached in localStorage via CACHE) ----------------
  function ctxFull() { return { quotes: CACHE.quotes, navs: CACHE.navs, stats: CACHE.stats || {} }; }
  function nseSymSet() { var s = {}; S.holdings.forEach(function (h) { if (h.type === 'stock' && h.symbol && (h.exchange || 'NSE') === 'NSE') s[String(h.symbol).toUpperCase()] = 1; }); return s; }
  function evList() { return (CACHE.events && CACHE.events.list) || []; }
  var divMemo = { key: '', v: null };
  function divIncome() {
    if (!CACHE.events) return null;
    var key = CACHE.events.t + '|' + S.holdings.length;
    if (divMemo.key !== key) divMemo = { key: key, v: A.dividendIncome(S.holdings, evList(), {}) };
    return divMemo.v;
  }
  function rowSyms(rows) { var s = {}; rows.forEach(function (r) { if (r.type === 'stock') s[String(r.h.symbol).toUpperCase()] = 1; }); return s; }
  function upcomingEvents(rows, days) {
    var syms = rowSyms(rows), now = Date.now() - 86400000;
    return evList().filter(function (e) { return syms[e.sym] && e.date >= now && e.date <= now + (days + 1) * 86400000; });
  }
  var EV_ICON = { results: '📊', board: '🏛️', dividend: '💰', bonus: '🎁', split: '✂️', rights: '📜', buyback: '🔄', demerger: '🧬', other: '📌' };
  function eventHtml(e) {
    return '<div class="ev"><div class="ev-d"><b>' + new Date(e.date).toLocaleDateString('en-IN', { day: 'numeric', timeZone: 'UTC' }) + '</b><span>' + new Date(e.date).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' }) + '</span></div><div class="grow"><div class="li-title">' + (EV_ICON[e.type] || '📌') + ' ' + esc(e.sym) + ' <span class="badge ev-' + esc(e.type) + '">' + esc(e.type === 'results' ? 'RESULTS' : e.type.toUpperCase()) + '</span></div><div class="li-sub">' + esc(e.text) + (e.type !== 'results' && e.type !== 'board' ? ' · ex-date' : '') + '</div></div></div>';
  }
  function insightHtml(i) {
    return '<div class="ins ins-' + esc(i.level) + '"><span class="ins-i">' + i.icon + '</span><div class="grow"><b>' + esc(i.title) + '</b><div class="li-sub">' + esc(i.detail || '') + '</div></div></div>';
  }

  var evJob = null;
  function ensureEvents(force) {
    if (evJob) return evJob;
    if (!force && CACHE.events && CACHE.events.day === istDayKey() && CACHE.events.ok) return Promise.resolve();
    var set = nseSymSet(); if (!Object.keys(set).length) return Promise.resolve();
    var now = Date.now(), D = 86400000, P = A.nseDateParam;
    var evUrl = 'https://www.nseindia.com/api/event-calendar?index=equities&from_date=' + P(now - 60 * D) + '&to_date=' + P(now + 90 * D);
    var caUrl = 'https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=' + P(now - 365 * D) + '&to_date=' + P(now + 90 * D);
    var res = { ev: null, ca: null };
    evJob = Promise.all([
      httpGet(evUrl).then(function (t) { res.ev = A.parseNseEvents(t, set); }).catch(function (e) { res.evErr = e.message; }),
      httpGet(caUrl).then(function (t) { res.ca = A.parseNseActions(t, set); }).catch(function (e) { res.caErr = e.message; })
    ]).then(function () {
      var old = CACHE.events || {};
      var list = (res.ev || (old.list || []).filter(function (e) { return e.src === 'nse-ev'; })).concat(res.ca || (old.list || []).filter(function (e) { return e.src === 'nse-ca'; }));
      CACHE.events = { day: istDayKey(), t: Date.now(), list: A.dedupeEvents(list), ok: !!(res.ev && res.ca), err: [res.evErr, res.caErr].filter(Boolean).join('; ') };
      saveCache(); evJob = null;
      if (tab === 'dashboard' || tab === 'reports') render(true);
    });
    return evJob;
  }

  var statsJob = null, statsProgress = null;
  function ensureStats(force) {
    if (statsJob) return statsJob;
    CACHE.stats = CACHE.stats || {};
    var today = istDayKey();
    var syms = stockSymbols().filter(function (s) { var st = CACHE.stats[s]; return force || !st || istDayKey(st.ts) !== today; });
    if (!syms.length) return Promise.resolve();
    var batches = []; for (var i = 0; i < syms.length; i += 20) batches.push(syms.slice(i, i + 20));
    var done = 0; statsProgress = { done: 0, total: syms.length };
    function upd() { var p = $('#statsProg'); if (p) { p.querySelector('i').style.width = (statsProgress.done / statsProgress.total * 100).toFixed(0) + '%'; p.querySelector('span').textContent = statsProgress.done + ' / ' + statsProgress.total; } }
    function round(list) {
      var failed = [];
      return pool(list, 2, function (b) {
        return yahoo('/v7/finance/spark?symbols=' + b.map(encodeURIComponent).join(',') + '&range=max&interval=1mo').then(function (t) {
          var m = A.parseSparkStats(t);
          b.forEach(function (s) { var st = m[s]; if (st) { CACHE.stats[s] = { ts: Date.now(), ath: st.ath, atl: st.atl, athClose: st.athClose, atlClose: st.atlClose, athDate: st.athDate, atlDate: st.atlDate, high52: st.high52, low52: st.low52 }; } });
          done += b.length; statsProgress.done = Math.min(done, syms.length); upd();
        }, function () { failed.push(b); });
      }).then(function () { return failed; });
    }
    statsJob = round(batches).then(function (f) { return f.length ? round(f) : f; }).then(function () {
      saveCache(); statsJob = null; statsProgress = null;
      if (tab === 'reports') render(true);
    });
    return statsJob;
  }

  // shareholding pattern (screener.in via relay), cached a week per symbol
  var SH_TTL = 7 * 86400000;
  function loadShareholding(sym, force) {
    CACHE.sh = CACHE.sh || {};
    var c = CACHE.sh[sym];
    if (!force && c && Date.now() - c.ts < SH_TTL) return Promise.resolve(c.d);
    return httpGet('https://www.screener.in/company/' + encodeURIComponent(sym) + '/').then(function (t) {
      var d = A.parseScreenerShareholding(t);
      CACHE.sh[sym] = { ts: Date.now(), d: d }; saveCache();
      return d;
    });
  }
  var shJob = null, shProgress = null;
  function loadShareholdingTop(n) {
    if (shJob) return shJob;
    var t = C.summarize(S, ctx(), { memberId: memberFilter });
    var agg = A.aggregateStocks(t.rows, CACHE.quotes, CACHE.stats).filter(function (a) { return a.exchange === 'NSE' || !a.exchange; }).sort(function (a, b) { return b.value - a.value; });
    var list = agg.filter(function (a) { var c = (CACHE.sh || {})[a.symbol]; return !c || Date.now() - c.ts >= SH_TTL; }).slice(0, n || 30);
    if (!list.length) return Promise.resolve();
    shProgress = { done: 0, total: list.length };
    shJob = pool(list, 1, function (a) { return loadShareholding(a.symbol).catch(function () { }).then(function () { shProgress.done++; var p = $('#shProg'); if (p) p.textContent = shProgress.done + ' / ' + shProgress.total; }); }).then(function () {
      shJob = null; shProgress = null; if (tab === 'reports') render(true);
    });
    return shJob;
  }
  function shareholdingCard(sym) {
    return '<div class="card"><h3>Shareholding pattern <span class="muted small">screener.in</span></h3><div id="shBox" data-shsym="' + esc(sym) + '" class="muted small">Loading…</div></div>';
  }
  function fillShareholding(box, sym) {
    if (!box) return;
    loadShareholding(sym).then(function (d) {
      if (!document.body.contains(box)) return;
      if (!d) { box.textContent = 'Shareholding pattern not available for ' + sym + '.'; return; }
      var n = d.quarters.length, from = Math.max(0, n - 6), ch = A.shareholdingChange(d);
      var x = '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Holder</th>' + d.quarters.slice(from).map(function (q) { return '<th class="num">' + esc(q) + '</th>'; }).join('') + '<th class="num">QoQ</th></tr></thead><tbody>';
      [['Promoters', d.promoters], ['FIIs', d.fiis], ['DIIs', d.diis], ['Public', d.public]].forEach(function (r) {
        var a = r[1] || [], dl = a[n - 1] - a[n - 2];
        x += '<tr><td>' + r[0] + '</td>' + a.slice(from).map(function (v) { return '<td class="num">' + (isFinite(v) ? v.toFixed(2) + '%' : '—') + '</td>'; }).join('') + '<td class="num ' + cls(dl) + '">' + (isFinite(dl) ? (dl > 0 ? '+' : '') + dl.toFixed(2) : '—') + '</td></tr>';
      });
      x += '</tbody></table></div>';
      if (ch && ch.flags.length) x += '<div class="flags">' + ch.flags.map(function (f) { return '<span class="badge ' + (f.bad ? 'neg' : 'pos') + '">' + esc(f.t) + '</span>'; }).join(' ') + '</div>';
      x += '<p class="hint">Quarter-end holding % from screener.in. Promoter pledge data is not available from this source.</p>';
      box.classList.remove('muted', 'small'); box.innerHTML = x;
    }).catch(function (e) { if (document.body.contains(box)) box.textContent = 'Shareholding unavailable: ' + e.message; });
  }

  // BSE live quote (on demand, stock detail only): code lookup cached, then header data
  function bseLive(h) {
    CACHE.bse = CACHE.bse || {};
    var key = String(h.symbol).toUpperCase();
    var codeP = /^\d{6}$/.test(key) ? Promise.resolve(key) : (CACHE.bse[key] ? Promise.resolve(CACHE.bse[key]) :
      httpGet('https://api.bseindia.com/Msource/1D/getQouteSearch.aspx?Type=EQ&text=' + encodeURIComponent(key) + '&flag=site').then(function (t) {
        var lines = String(t).replace(/<[^>]+>/g, '\n').split(/\n/).map(function (l) { return l.trim(); }).filter(Boolean), code = null;
        lines.forEach(function (l) { var m = l.match(/^(\S+)\s+(IN[EF]\w{9})\s+(\d{6})$/); if (m && !code && m[1].toUpperCase() === key) code = m[3]; });
        if (!code) throw new Error('BSE code not found');
        CACHE.bse[key] = code; saveCache(); return code;
      }));
    return codeP.then(function (code) {
      return httpGet('https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w?Debtflag=&scripcode=' + code + '&seriesid=').then(function (t) {
        var j = JSON.parse(String(t).slice(String(t).indexOf('{'), String(t).lastIndexOf('}') + 1)), hd = j.Header || {}, cr = j.CurrRate || {};
        var ltp = parseFloat(String(cr.LTP || hd.LTP).replace(/,/g, ''));
        if (!isFinite(ltp)) throw new Error('No BSE price');
        return { code: code, ltp: ltp, chg: parseFloat(cr.Chg), pct: parseFloat(cr.PcChg), prev: parseFloat(hd.PrevClose), open: parseFloat(hd.Open), high: parseFloat(hd.High), low: parseFloat(hd.Low), asOn: hd.Ason || '' };
      });
    });
  }

  // ---------------- market indices heatmap (one Yahoo spark batch) ----------------
  var INDICES = [['^NSEI', 'NIFTY 50'], ['^BSESN', 'SENSEX'], ['^NSEBANK', 'NIFTY BANK'], ['^CNXIT', 'NIFTY IT'], ['^CNXAUTO', 'NIFTY AUTO'], ['^CNXPHARMA', 'NIFTY PHARMA'],
    ['^CNXFMCG', 'NIFTY FMCG'], ['^CNXMETAL', 'NIFTY METAL'], ['^CNXREALTY', 'NIFTY REALTY'], ['^CNXENERGY', 'NIFTY ENERGY'], ['^CNXFIN', 'NIFTY FIN SERVICE'], ['^CNXPSUBANK', 'NIFTY PSU BANK'],
    ['^CNXINFRA', 'NIFTY INFRA'], ['^CNXMEDIA', 'NIFTY MEDIA'], ['^CNX100', 'NIFTY 100'], ['^NSEMDCP50', 'NIFTY MIDCAP 50'], ['NIFTY_MIDCAP_100.NS', 'NIFTY MIDCAP 100'], ['^CNXSC', 'NIFTY SMALLCAP 100'], ['^INDIAVIX', 'INDIA VIX']];
  var idxJob = null;
  function loadIndices(force) {
    if (idxJob) return idxJob;
    var c = CACHE.indices;
    if (!force && c && Date.now() - c.ts < quoteTtl()) return Promise.resolve();
    idxJob = sparkBatch(INDICES.map(function (i) { return i[0]; })).then(function (m) {
      CACHE.indices = { ts: Date.now(), q: m }; saveCache();
    }).catch(function (e) { if (CACHE.indices) CACHE.indices.err = e.message; }).then(function () {
      idxJob = null;
      $$('.idx-box').forEach(function (b) { b.innerHTML = indicesInner(); });
    });
    return idxJob;
  }
  function indicesInner() {
    var c = CACHE.indices;
    if (!c || !c.q) return '<div class="muted small">Loading indices…</div>';
    var dark = isDark();
    return '<div class="idx-grid">' + INDICES.map(function (i) {
      var q = c.q[i[0]]; if (!q) return '';
      var pct = q.prevClose ? (q.price - q.prevClose) / q.prevClose * 100 : NaN;
      var vix = i[0] === '^INDIAVIX';
      return '<div class="idx" style="background:' + A.heatColor(pct, 2, dark) + '" title="' + esc(i[1] + (vix ? ' (volatility: up = more fear)' : '')) + '"><b>' + esc(i[1]) + '</b><span>' + C.fmtNum(q.price, 2) + '</span><span class="p">' + C.fmtPct(pct) + '</span></div>';
    }).join('') + '</div><div class="hint" style="margin-top:6px">Yahoo Finance, may be delayed · ' + fmtTime(c.ts) + (c.err ? ' · last refresh failed' : '') + '</div>';
  }
  function indicesCard(extraCls) { return '<div class="card ' + (extraCls || '') + '"><h3>Market indices · today</h3><div class="idx-box">' + indicesInner() + '</div></div>'; }

  // ---------------- reports tab ----------------
  var rpSec = 'summary';
  var RP_SECTIONS = [['summary', 'Portfolios'], ['heatmaps', 'Heatmaps'], ['movers', 'Gainers / losers'], ['volume', 'Volume'], ['dayrange', 'Day high / low'], ['w52', '52-week'], ['ath', 'All-time high / low'], ['nonperf', 'Non-performers'], ['biggest', 'Biggest holdings'], ['events', 'Events & dividends'], ['share', 'Shareholding'], ['insights', 'Insights']];
  function stockCols(extra, base) {
    var cols = [{ k: 'sym', label: 'Stock', v: function (a) { return a.symbol; }, td: stockNameTd },
      { k: 'ltp', label: 'Price', num: 1, v: function (a) { return a.price; }, td: function (a) { return '<td class="num">' + (a.hasPrice ? C.fmtINR(a.price) : '—') + '</td>'; } },
      { k: 'day', label: 'Today', num: 1, v: function (a) { return a.dayPct; }, td: function (a) { return fmtPctCell(a.dayPct, 5); } }];
    cols = cols.concat(extra || []);
    if (base !== false) cols.push({ k: 'val', label: 'Value', num: 1, hideSm: 1, v: function (a) { return a.value; }, td: function (a) { return '<td class="num">' + money(a.value) + '</td>'; } },
      { k: 'pnlp', label: 'P&amp;L %', num: 1, hideSm: 1, v: function (a) { return a.pnlPct; }, td: function (a) { return fmtPctCell(a.pnlPct, 50); } });
    return cols;
  }
  function symAttr(a) { return ' data-sym="' + esc(a.ys) + '"'; }
  function renderReports(el) {
    var t = C.summarize(S, ctx(), { memberId: memberFilter });
    var R = A.buildReports(t.rows, CACHE.quotes, CACHE.stats || {}, 15);
    var stocksN = R.stocks.length, statsN = R.stocks.filter(function (a) { return CACHE.stats && CACHE.stats[a.ys]; }).length;
    var x = '<div class="chips rp-chips">' + RP_SECTIONS.map(function (s) { return '<button class="chip' + (rpSec === s[0] ? ' on' : '') + '" data-rp="' + s[0] + '">' + s[1] + '</button>'; }).join('') + '</div>';
    x += '<div class="rp-status">' + priceStatusHtml(t, true);
    if (statsProgress) x += '<div class="pstat" id="statsProg">📈 Loading 52-week / all-time data <span>' + statsProgress.done + ' / ' + statsProgress.total + '</span><div class="prog"><i style="width:' + (statsProgress.done / statsProgress.total * 100).toFixed(0) + '%"></i></div></div>';
    x += '<div class="pstat muted">' + stocksN + ' stocks' + (memberFilter ? ' in ' + esc(member(memberFilter).name) : ' across ' + S.members.length + ' portfolios') + ' · prices Yahoo (delayed ~15 min) · ATH/ATL: ' + statsN + '/' + stocksN + ' loaded</div></div>';
    var sec = rpSec, body = '';
    var rr = function () { renderReports(el); };
    if (sec === 'summary') {
      var P = A.portfolioTable(S, ctx());
      var cols = [
        { k: 'n', label: 'Portfolio', v: function (p) { return p.name; }, td: function (p) { return '<td class="nm"><b><i class="dot" style="background:' + esc(p.color || '#999') + '"></i>' + esc(p.name) + '</b>' + (p.unpriced ? '<small class="warn-t">' + p.unpriced + ' at cost</small>' : '') + '</td>'; } },
        { k: 'c', label: 'Holdings', num: 1, hideSm: 1, v: function (p) { return p.count; }, td: function (p) { return '<td class="num">' + p.count + '</td>'; } },
        { k: 'i', label: 'Cost basis', num: 1, hideSm: 1, v: function (p) { return p.invested; }, td: function (p) { return '<td class="num">' + money(p.invested) + '</td>'; } },
        { k: 'v', label: 'Market value', num: 1, v: function (p) { return p.value; }, td: function (p) { return '<td class="num"><b>' + money(p.value) + '</b></td>'; } },
        { k: 'p', label: 'Gain / loss', num: 1, hideSm: 1, v: function (p) { return p.pnl; }, td: function (p) { return '<td class="num ' + cls(p.pnl) + '">' + moneyS(p.pnl) + '</td>'; } },
        { k: 'pp', label: 'G/L %', num: 1, v: function (p) { return p.pnlPct; }, td: function (p) { return fmtPctCell(p.pnlPct, 60); } },
        { k: 'd', label: 'Day change', num: 1, hideSm: 1, v: function (p) { return p.day; }, td: function (p) { return '<td class="num ' + cls(p.day) + '">' + moneyS(p.day) + '</td>'; } },
        { k: 'dp', label: 'Day %', num: 1, v: function (p) { return p.dayPct; }, td: function (p) { return fmtPctCell(p.dayPct, 3); } }
      ];
      var T = P.total;
      var foot = '<td><b>Total</b></td><td class="num hide-sm">' + T.count + '</td><td class="num hide-sm">' + money(T.invested) + '</td><td class="num"><b>' + money(T.value) + '</b></td><td class="num hide-sm ' + cls(T.pnl) + '">' + moneyS(T.pnl) + '</td><td class="num ' + cls(T.pnl) + '">' + C.fmtPct(T.pnlPct) + '</td><td class="num hide-sm ' + cls(T.day) + '">' + moneyS(T.day) + '</td><td class="num ' + cls(T.day) + '">' + C.fmtPct(T.dayPct) + '</td>';
      body = '<div class="card wide"><h3>Portfolio summary <span class="muted small">tap a portfolio for its full report</span></h3>' + tableHtml('pf', cols, P, { sort: 'v', rowAttr: function (p) { return ' data-pf="' + esc(p.id) + '"'; }, foot: foot }) + '</div>';
      body += '<div class="card"><h3>Value by portfolio</h3>' + barsHtml(P.slice().sort(function (a, b) { return b.value - a.value; }).map(function (p) { return { label: p.name, value: p.value, color: p.color, sub: C.fmtPct(p.pnlPct), attr: ' data-pf="' + esc(p.id) + '"' }; })) + '</div>';
    } else if (sec === 'heatmaps') {
      body = '<div class="card wide"><h3>My holdings heatmap <span class="muted small">size = current value · colour = today\'s % change' + (memberFilter ? ' · ' + esc(member(memberFilter).name) : ' · all portfolios (use the portfolio filter above)') + '</span></h3><div class="treemap big" id="rpTmap"></div>' +
        '<div class="heat-legend"><span>-4%</span><i></i><span>+4%</span></div></div>' + indicesCard('wide');
    } else if (sec === 'movers') {
      body = '<div class="rp-2"><div class="card"><h3>🚀 Top gainers today</h3>' + tableHtml('g', stockCols(), R.gainers, { sort: 'day', rowAttr: symAttr, empty: 'No gainers yet' }) + '</div>';
      body += '<div class="card"><h3>🔻 Top losers today</h3>' + tableHtml('l', stockCols(), R.losers, { sort: 'day', dir: 'asc', rowAttr: symAttr, empty: 'No losers yet' }) + '</div></div>';
    } else if (sec === 'volume') {
      var vc = stockCols([{ k: 'vol', label: 'Volume', num: 1, v: function (a) { return a.volume; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.volume, 0) + '</td>'; } },
        { k: 'to', label: 'Turnover', num: 1, hideSm: 1, v: function (a) { return a.turnover; }, td: function (a) { return '<td class="num">' + C.fmtShort(a.turnover) + '</td>'; } }], false);
      body = '<div class="rp-2"><div class="card"><h3>📊 Highest volume today</h3>' + tableHtml('vh', vc, R.topVolume, { sort: 'vol', rowAttr: symAttr }) + '</div>';
      body += '<div class="card"><h3>💤 Lowest volume today</h3>' + tableHtml('vl', vc, R.lowVolume, { sort: 'vol', dir: 'asc', rowAttr: symAttr }) + '</div></div>';
    } else if (sec === 'dayrange') {
      body = '<div class="card wide"><h3>Today\'s high / low <span class="muted small">position of price within the day\'s range</span></h3>' + tableHtml('dr', stockCols([
        { k: 'lo', label: 'Day low', num: 1, v: function (a) { return a.dayLow; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.dayLow) + '</td>'; } },
        { k: 'hi', label: 'Day high', num: 1, v: function (a) { return a.dayHigh; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.dayHigh) + '</td>'; } },
        { k: 'pos', label: 'In range', v: function (a) { return a.dayRangePos; }, td: function (a) { return '<td>' + rangeBar(a.dayRangePos) + '</td>'; } }], false), R.dayRange, { sort: 'pos', rowAttr: symAttr }) + '</div>';
    } else if (sec === 'w52') {
      var wc = stockCols([
        { k: 'l52', label: '52W low', num: 1, hideSm: 1, v: function (a) { return a.low52; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.low52) + '</td>'; } },
        { k: 'h52', label: '52W high', num: 1, hideSm: 1, v: function (a) { return a.high52; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.high52) + '</td>'; } },
        { k: 'fh', label: 'From high', num: 1, v: function (a) { return a.from52h; }, td: function (a) { return fmtPctCell(a.from52h, 40); } },
        { k: 'fl', label: 'From low', num: 1, v: function (a) { return a.from52l; }, td: function (a) { return fmtPctCell(a.from52l, 60); } },
        { k: 'rp', label: '52W range', hideSm: 1, v: function (a) { return a.rangePos; }, td: function (a) { return '<td>' + rangeBar(a.rangePos) + '</td>'; } }], false);
      body = '<div class="rp-2"><div class="card"><h3>🟢 Near 52-week high <span class="muted small">within 5%</span></h3>' + tableHtml('n52h', wc, R.near52h, { sort: 'fh', rowAttr: symAttr, empty: 'None within 5% of the 52-week high' }) + '</div>';
      body += '<div class="card"><h3>🔴 Near 52-week low <span class="muted small">within 5%</span></h3>' + tableHtml('n52l', wc, R.near52l, { sort: 'fl', dir: 'asc', rowAttr: symAttr, empty: 'None within 5% of the 52-week low' }) + '</div></div>';
      body += '<div class="card wide"><h3>All stocks · 52-week range</h3>' + tableHtml('all52', wc, R.stocks.filter(function (a) { return isFinite(a.rangePos); }), { sort: 'rp', rowAttr: symAttr }) + '</div>';
    } else if (sec === 'ath') {
      var ac = stockCols([
        { k: 'ath', label: 'All-time high', num: 1, v: function (a) { return a.ath; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.ath) + '<small>' + (a.athDate ? fmtDay(a.athDate).replace(/^\d+ /, '') : 'last 12 m') + '</small></td>'; } },
        { k: 'fath', label: 'From ATH', num: 1, v: function (a) { return a.fromAth; }, td: function (a) { return fmtPctCell(a.fromAth, 60); } },
        { k: 'atl', label: 'All-time low', num: 1, hideSm: 1, v: function (a) { return a.atl; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.atl) + '</td>'; } },
        { k: 'fatl', label: 'From ATL', num: 1, hideSm: 1, v: function (a) { return a.fromAtl; }, td: function (a) { return fmtPctCell(a.fromAtl, 300); } }], false);
      body = '<div class="rp-2"><div class="card"><h3>🏔️ At / near all-time high <span class="muted small">within 5%</span></h3>' + tableHtml('ath1', ac, R.atAth, { sort: 'fath', rowAttr: symAttr, empty: statsN ? 'None near their all-time high' : 'Loading all-time data…' }) + '</div>';
      body += '<div class="card"><h3>🕳️ At / near all-time low <span class="muted small">within 10%</span></h3>' + tableHtml('atl1', ac, R.atAtl, { sort: 'fatl', dir: 'asc', rowAttr: symAttr, empty: statsN ? 'None near their all-time low' : 'Loading all-time data…' }) + '</div></div>';
      body += '<div class="card wide"><h3>All stocks · % from all-time high</h3>' + tableHtml('athall', ac, R.stocks.filter(function (a) { return isFinite(a.fromAth); }), { sort: 'fath', dir: 'asc', rowAttr: symAttr }) + '<p class="hint">All-time high/low use Yahoo monthly closes (split-adjusted) widened by the 52-week and today\'s range, so an intraday extreme older than a year may be slightly higher/lower.</p></div>';
    } else if (sec === 'nonperf') {
      var nc = [{ k: 'sym', label: 'Stock', v: function (a) { return a.symbol; }, td: stockNameTd },
        { k: 'cost', label: 'Cost', num: 1, hideSm: 1, v: function (a) { return a.cost; }, td: function (a) { return '<td class="num">' + money(a.cost) + '</td>'; } },
        { k: 'val', label: 'Value', num: 1, v: function (a) { return a.value; }, td: function (a) { return '<td class="num">' + money(a.value) + '</td>'; } },
        { k: 'pnl', label: 'Loss', num: 1, v: function (a) { return a.pnl; }, td: function (a) { return '<td class="num ' + cls(a.pnl) + '">' + moneyS(a.pnl) + '</td>'; } },
        { k: 'pnlp', label: 'Loss %', num: 1, v: function (a) { return a.pnlPct; }, td: function (a) { return fmtPctCell(a.pnlPct, 60); } },
        { k: 'fl', label: 'vs 52W low', num: 1, hideSm: 1, v: function (a) { return a.from52l; }, td: function (a) { return fmtPctCell(a.from52l, 60); } }];
      var lossTot = R.nonPerformers.reduce(function (s, a) { return s + a.pnl; }, 0);
      body = '<div class="card wide"><h3>📉 Non-performing shares <span class="muted small">' + R.nonPerformers.length + ' below cost · unrealised ' + C.fmtShort(lossTot) + '</span></h3>' + tableHtml('np', nc, R.nonPerformers, { sort: 'pnlp', dir: 'asc', rowAttr: symAttr, empty: 'Every priced stock is above cost' }) + '</div>';
      body += '<div class="card wide"><h3>⚠️ At or below the 52-week low zone <span class="muted small">within 2% of the 52W low</span></h3>' + tableHtml('b52', nc, R.below52l, { sort: 'fl', dir: 'asc', rowAttr: symAttr, empty: 'None' }) + '</div>';
    } else if (sec === 'biggest') {
      var tv = t.value || 1;
      body = '<div class="rp-2"><div class="card"><h3>Biggest holdings</h3>' + tableHtml('big', stockCols([{ k: 'w', label: 'Weight', num: 1, v: function (a) { return a.value / tv; }, td: function (a) { return '<td class="num">' + (a.value / tv * 100).toFixed(1) + '%</td>'; } }]), R.stocks, { sort: 'val', limit: 25, rowAttr: symAttr }) + '</div>';
      body += '<div class="card"><h3>Allocation by stock</h3><div class="donut-wrap"><canvas id="dStock"></canvas>' + legend(stockAlloc(R.stocks, 10)) + '</div></div></div>';
    } else if (sec === 'events') body = eventsSection(t);
    else if (sec === 'share') body = shareSection(t, R);
    else if (sec === 'insights') {
      var ins = A.insights(S, ctxFull(), { memberId: memberFilter, events: evList(), dividends: divIncome() });
      body = '<div class="card wide"><h3>Insights <span class="badge">rule-based · not investment advice</span></h3>' + (ins.length ? ins.map(insightHtml).join('') : '<div class="muted">No flags right now.</div>') + '</div>';
      if (!memberFilter) S.members.forEach(function (m) {
        var mi = A.insights(S, ctxFull(), { memberId: m.id, events: evList(), dividends: divIncome() });
        if (mi.length) body += '<div class="card"><h3><i class="dot" style="background:' + esc(m.color) + '"></i>' + esc(m.name) + '</h3>' + mi.slice(0, 5).map(insightHtml).join('') + '</div>';
      });
    }
    el.innerHTML = x + '<div class="rp-body">' + body + '</div>';
    $$('[data-rp]', el).forEach(function (b) { b.onclick = function () { rpSec = b.getAttribute('data-rp'); renderReports(el); }; });
    $$('[data-act="unpriced"]', el).forEach(function (n) { n.onclick = showUnpriced; });
    $$('.bar-row[data-pf]', el).forEach(function (n) { n.onclick = function () { openPortfolioReport(n.getAttribute('data-pf')); }; });
    if ($('#dStock', el)) Charts.donut($('#dStock', el), stockAlloc(R.stocks, 10), { size: 140 });
    var shb = $('#shLoad', el); if (shb) shb.onclick = function () { loadShareholdingTop(30); renderReports(el); };
    var evb = $('#evReload', el); if (evb) evb.onclick = function () { ensureEvents(true); toast('Reloading NSE events…'); };
    bindTables(el, rr);
    if ($('#rpTmap', el)) drawTreemap($('#rpTmap', el), treemapItems(t.rows, 150));
    ensureStats(); ensureEvents(); if (sec === 'heatmaps') loadIndices();
  }
  function stockAlloc(list, n) {
    var s = list.slice().sort(function (a, b) { return b.value - a.value; }), out = s.slice(0, n).map(function (a, i) { return { label: a.symbol, value: a.value, color: Charts.PALETTE[i % Charts.PALETTE.length] }; });
    var rest = s.slice(n).reduce(function (x, a) { return x + Math.max(0, a.value); }, 0);
    if (rest > 0) out.push({ label: 'Others (' + (s.length - n) + ')', value: rest, color: '#95a5a6' });
    return out;
  }
  function rangeBar(p) { return isFinite(p) ? '<div class="rbar"><i style="left:' + Math.max(0, Math.min(100, p)).toFixed(0) + '%"></i></div>' : '—'; }
  function eventsSection(t) {
    var syms = rowSyms(t.rows), now = Date.now() - 86400000, list = evList().filter(function (e) { return syms[e.sym]; });
    var upcoming = list.filter(function (e) { return e.date >= now; });
    var recentRes = list.filter(function (e) { return e.type === 'results' && e.date < now; }).reverse();
    var recentDiv = list.filter(function (e) { return e.type === 'dividend' && e.date < now; }).reverse();
    var dv = divIncome();
    var x = '';
    if (!CACHE.events) return '<div class="card wide"><div class="muted">Loading the NSE corporate calendar…</div></div>';
    if (CACHE.events.err) x += '<div class="card wide warn-card">Some NSE data could not be loaded (' + esc(CACHE.events.err) + '). <button class="btn sm ghost" id="evReload">Retry</button></div>';
    x += '<div class="rp-2"><div class="card"><h3>📅 Upcoming events <span class="muted small">next 90 days</span></h3>' + (upcoming.length ? upcoming.map(eventHtml).join('') : '<div class="muted small">None announced for your stocks.</div>') + '</div>';
    x += '<div class="card"><h3>📊 Results announced <span class="muted small">last 60 days</span></h3>' + (recentRes.length ? recentRes.slice(0, 40).map(eventHtml).join('') : '<div class="muted small">None.</div>') + '</div></div>';
    x += '<div class="rp-2"><div class="card"><h3>💰 Recent dividends <span class="muted small">ex-dates, last 12 months</span></h3>' + (recentDiv.length ? recentDiv.slice(0, 60).map(eventHtml).join('') : '<div class="muted small">None.</div>') + '</div>';
    if (dv) {
      var rows = S.members.filter(function (m) { return !memberFilter || m.id === memberFilter; }).map(function (m) { return { id: m.id, name: m.name, color: m.color, v: dv.byMember[m.id] || 0, n: dv.items.filter(function (i) { return i.memberId === m.id; }).length }; });
      x += '<div class="card"><h3>Dividend income by portfolio <span class="muted small">trailing 12 months</span></h3>' + tableHtml('div', [
        { k: 'n', label: 'Portfolio', v: function (r) { return r.name; }, td: function (r) { return '<td class="nm"><b><i class="dot" style="background:' + esc(r.color) + '"></i>' + esc(r.name) + '</b></td>'; } },
        { k: 'c', label: 'Payouts', num: 1, v: function (r) { return r.n; }, td: function (r) { return '<td class="num">' + r.n + '</td>'; } },
        { k: 'v', label: 'Est. income', num: 1, v: function (r) { return r.v; }, td: function (r) { return '<td class="num gain">' + money(r.v) + '</td>'; } }], rows, { sort: 'v', rowAttr: function (r) { return ' data-pf="' + esc(r.id) + '"'; } }) +
        '<p class="hint">Estimate = current quantity × dividend per share for every NSE ex-date in the last 12 months (assumes the shares were held on the ex-date; BSE-only stocks not included).</p></div>';
    }
    x += '</div><p class="hint">Source: NSE corporate actions and board-meeting calendar (nseindia.com), refreshed daily. Last loaded ' + fmtTime(CACHE.events.t) + '.</p>';
    return x;
  }
  function shareSection(t, R) {
    var have = R.stocks.map(function (a) { var c = (CACHE.sh || {})[a.symbol]; return c && c.d ? { a: a, ch: A.shareholdingChange(c.d) } : null; }).filter(function (x) { return x && x.ch; });
    var x = '<div class="card wide"><h3>Shareholding changes <span class="muted small">latest quarter vs previous · screener.in</span></h3>';
    x += shJob ? '<div class="pstat">Loading shareholding… <span id="shProg">' + shProgress.done + ' / ' + shProgress.total + '</span></div>' : '<button class="btn sm" id="shLoad">Load for top 30 holdings by value</button> <span class="hint">One request per stock (relay limits), cached for a week.</span>';
    x += tableHtml('sh', [
      { k: 'sym', label: 'Stock', v: function (r) { return r.a.symbol; }, td: function (r) { return stockNameTd(r.a); } },
      { k: 'q', label: 'Quarter', hideSm: 1, v: function (r) { return r.ch.quarter; }, td: function (r) { return '<td>' + esc(r.ch.quarter) + '</td>'; } },
      { k: 'pr', label: 'Promoter', num: 1, v: function (r) { return r.ch.dPromoter; }, td: function (r) { return shCell(r.ch.promoter, r.ch.dPromoter); } },
      { k: 'fii', label: 'FII', num: 1, v: function (r) { return r.ch.dFii; }, td: function (r) { return shCell(r.ch.fii, r.ch.dFii); } },
      { k: 'dii', label: 'DII', num: 1, v: function (r) { return r.ch.dDii; }, td: function (r) { return shCell(r.ch.dii, r.ch.dDii); } },
      { k: 'pub', label: 'Public', num: 1, hideSm: 1, v: function (r) { return r.ch.dPublic; }, td: function (r) { return shCell(r.ch.public, r.ch.dPublic); } },
      { k: 'f', label: 'Flags', v: function (r) { return r.ch.flags.length; }, td: function (r) { return '<td>' + r.ch.flags.map(function (f) { return '<span class="badge ' + (f.bad ? 'neg' : 'pos') + '">' + esc(f.t) + '</span>'; }).join(' ') + '</td>'; } }
    ], have, { sort: 'f', rowAttr: function (r) { return ' data-sym="' + esc(r.a.ys) + '"'; }, empty: 'No shareholding data loaded yet.' });
    return x + '<p class="hint">Holding % at quarter end; QoQ change in percentage points (flag at ±0.5). Pledge data is not available from this source.</p></div>';
  }
  function shCell(v, d) { return '<td class="num" style="' + heatBg(d, 3) + '">' + (isFinite(v) ? v.toFixed(2) + '%' : '—') + '<small class="' + cls(d) + '">' + (isFinite(d) ? (d > 0 ? '+' : '') + d.toFixed(2) : '') + '</small></td>'; }

  // ---------------- individual portfolio report ----------------
  function openPortfolioReport(mid) {
    var m = member(mid); if (!m) return;
    openSheet(m.name, function (body, entry) {
      function draw() {
        var t = C.summarize(S, ctx(), { memberId: mid });
        var R = A.buildReports(t.rows, CACHE.quotes, CACHE.stats || {}, 6);
        var xr = A.portfolioXirr(t.rows), dv = divIncome();
        var x = '<div class="dgrid">';
        x += '<div class="card hero span2" style="background:linear-gradient(135deg,' + esc(m.color || '#3d6bff') + ',var(--accent2))"><div class="lbl">' + esc(m.name) + ' · ' + t.rows.length + ' holdings</div><div class="big">' + C.fmtINR(t.value, 0) + '</div>';
        x += '<div class="grid3"><div><small>Cost basis</small><b>' + C.fmtShort(t.invested) + '</b></div><div><small>Gain / loss</small><b>' + sgn(t.pnl, C.fmtShort) + '</b><small>' + C.fmtPct(t.pnlPct) + '</small></div><div><small>Today</small><b>' + sgn(t.dayChange, C.fmtShort) + '</b><small>' + C.fmtPct(t.dayChangePct) + '</small></div></div>';
        x += '<div class="grid3" style="margin-top:8px"><div><small>XIRR</small><b>' + (isFinite(xr.rate) ? C.fmtPct(xr.rate * 100) : 'n/a') + '</b><small>' + (isFinite(xr.rate) ? 'per year' : esc(xr.reason || '')) + '</small></div><div><small>Dividends 12 m</small><b>' + (dv ? C.fmtShort(dv.byMember[mid] || 0) : '—') + '</b><small>estimated</small></div><div><small>Unpriced</small><b>' + (t.unpriced || 0) + '</b><small>' + (t.unpriced ? 'counted at cost' : 'all priced') + '</small></div></div></div>';
        x += '<div class="card"><h3>Allocation by stock</h3><div class="donut-wrap"><canvas id="pDonut"></canvas>' + legend(stockAlloc(R.stocks, 8)) + '</div></div>';
        x += '<div class="card"><h3>Heatmap · today</h3><div class="treemap" id="pTmap"></div></div>';
        var sc = stockCols(null, false);
        x += '<div class="card"><h3>🚀 Top gainers today</h3>' + tableHtml('pg' + mid, sc, R.gainers, { sort: 'day', rowAttr: symAttr, empty: 'None' }) + '</div>';
        x += '<div class="card"><h3>🔻 Top losers today</h3>' + tableHtml('pl' + mid, sc, R.losers, { sort: 'day', dir: 'asc', rowAttr: symAttr, empty: 'None' }) + '</div>';
        x += '<div class="card"><h3>📉 Non-performers</h3>' + tableHtml('pn' + mid, stockCols([{ k: 'pnl', label: 'Loss', num: 1, v: function (a) { return a.pnl; }, td: function (a) { return '<td class="num loss">' + moneyS(a.pnl) + '</td>'; } }, { k: 'pnlp', label: 'Loss %', num: 1, v: function (a) { return a.pnlPct; }, td: function (a) { return fmtPctCell(a.pnlPct, 60); } }], false), R.nonPerformers, { sort: 'pnlp', dir: 'asc', limit: 10, rowAttr: symAttr, empty: 'All above cost' }) + '</div>';
        var nh = R.near52h.map(function (a) { return { a: a, k: 'High' }; }).concat(R.near52l.map(function (a) { return { a: a, k: 'Low' }; }));
        x += '<div class="card"><h3>Near 52-week high / low</h3>' + tableHtml('p52' + mid, [{ k: 'sym', label: 'Stock', v: function (r) { return r.a.symbol; }, td: function (r) { return stockNameTd(r.a); } },
          { k: 'k', label: 'Near', v: function (r) { return r.k; }, td: function (r) { return '<td><span class="badge ' + (r.k === 'High' ? 'pos' : 'neg') + '">52W ' + r.k.toUpperCase() + '</span></td>'; } },
          { k: 'p', label: 'From level', num: 1, v: function (r) { return r.k === 'High' ? r.a.from52h : r.a.from52l; }, td: function (r) { return fmtPctCell(r.k === 'High' ? r.a.from52h : r.a.from52l, 10); } }], nh, { sort: 'k', rowAttr: function (r) { return ' data-sym="' + esc(r.a.ys) + '"'; }, empty: 'None within 5%' }) + '</div>';
        var up = upcomingEvents(t.rows, 90);
        x += '<div class="card"><h3>📅 Upcoming events</h3>' + (CACHE.events ? (up.length ? up.slice(0, 12).map(eventHtml).join('') : '<div class="muted small">None announced.</div>') : '<div class="muted small">Loading…</div>') + '</div>';
        var ins = A.insights(S, ctxFull(), { memberId: mid, events: evList(), dividends: dv });
        x += '<div class="card"><h3>Insights <span class="badge">not investment advice</span></h3>' + (ins.length ? ins.map(insightHtml).join('') : '<div class="muted small">No flags.</div>') + '</div>';
        x += '<div class="card span2"><h3>📰 News on this portfolio\'s top holdings</h3><div id="pNews" class="muted small">Loading…</div></div>';
        x += '</div><button class="btn block" id="pHold">Show all holdings of ' + esc(m.name) + '</button>';
        body.innerHTML = x;
        Charts.donut($('#pDonut', body), stockAlloc(R.stocks, 8), { size: 130 });
        drawTreemap($('#pTmap', body), treemapItems(t.rows, 40));
        bindTables(body, draw);
        $('#pHold', body).onclick = function () { memberFilter = mid; while (sheetStack.length) closeTop(); setTab('holdings'); };
        var top = R.stocks.slice().sort(function (a, b) { return b.value - a.value; }).slice(0, 6).map(function (a) { return { symbol: a.symbol, name: a.name }; });
        var nb = $('#pNews', body);
        if (top.length) fetchNews('g:' + top.map(function (h) { return h.symbol; }).join(','), C.groupNewsUrl(top), null, 20).then(function (items) {
          if (!document.body.contains(nb)) return;
          items = items.map(function (n) { return Object.assign({ sym: C.matchNewsSymbol(n.title, top) }, n); });
          nb.classList.remove('muted', 'small'); nb.innerHTML = items.length ? newsHtml(items.slice(0, 12), function (n) { return n.sym; }) : 'No recent news.'; bindLinks(nb);
        }).catch(function (e) { if (document.body.contains(nb)) nb.textContent = 'News unavailable: ' + e.message; });
        else nb.textContent = 'No stocks in this portfolio.';
      }
      entry.refresh = draw;
      draw();
    });
    ensureStats(); ensureEvents();
  }

  function legend(items) {
    var tot = items.reduce(function (a, b) { return a + b.value; }, 0) || 1;
    return '<div class="legend">' + items.map(function (it) {
      return '<div><i style="background:' + esc(it.color) + '"></i><span>' + esc(it.label) + '</span><span class="v">' + (it.value / tot * 100).toFixed(1) + '%</span></div>';
    }).join('') + '</div>';
  }

  function rowHtml(r, mode) {
    var icon = CLASS_ICON[r.cls] || '💼';
    var right;
    if (mode === 'day') right = '<b>' + (r.m.hasPrice ? C.fmtINR(r.m.price) : '—') + '</b><span class="' + cls(r.dayChangePct) + '">' + C.fmtPct(r.dayChangePct) + '</span>';
    else right = '<b>' + C.fmtINR(r.type === 'stock' && r.h.position === 'short' ? r.m.marketValue : r.value, 0) + '</b><span class="' + cls(r.pnl) + '">' + sgn(r.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(r.pnlPct) + ')</span>';
    var badge = r.type === 'stock' && r.h.position === 'short' ? ' <span class="badge short">SHORT</span>' : '';
    if (r.type === 'stock') badge += priceTag(r.m.priceSource);
    var day = (r.type === 'stock' || r.type === 'mf') && r.m.hasPrice && mode !== 'day' ? ' · <span class="' + cls(r.dayChange) + '">' + C.fmtPct(r.dayChangePct) + ' today</span>' : '';
    var price = r.type === 'stock' && r.m.hasPrice ? ' · ' + C.fmtINR(r.m.price) : (r.type === 'mf' && r.m.hasPrice ? ' · NAV ' + C.fmtNum(r.m.price, 4) : '');
    return '<div class="list-item" data-id="' + esc(r.id) + '"><div class="avatar" style="background:' + (CLASS_COLOR[r.cls] || '#999') + '22;font-size:18px">' + icon + '</div>' +
      '<div class="grow"><div class="li-title">' + esc(r.name) + badge + '</div><div class="li-sub">' + esc(memberFilter ? '' : r.member + ' · ') + esc(r.sub) + price + day + '</div></div>' +
      '<div class="li-right">' + right + '</div></div>';
  }

  function bindCommon(el) {
    $$('[data-id]', el).forEach(function (n) { n.onclick = function () { openHolding(n.getAttribute('data-id')); }; });
    $$('[data-member]', el).forEach(function (n) { n.onclick = function () { memberFilter = n.getAttribute('data-member'); render(); }; });
    $$('[data-act="add"]', el).forEach(function (n) { n.onclick = chooseAddType; });
    $$('[data-act="goimport"]', el).forEach(function (n) { n.onclick = function () { setTab('import'); }; });
  }

  // ---------------- holdings ----------------
  var SORTS = [['value', 'Value'], ['name', 'Name'], ['pnl', 'P&L'], ['pnlPct', 'P&L %'], ['day', 'Day change'], ['dayPct', 'Day change %'], ['invested', 'Invested'], ['member', 'Member'], ['type', 'Asset type']];
  var holdLimit = 150;
  function renderHoldings(el) {
    var t = C.summarize(S, ctx(), { memberId: memberFilter });
    var rows = C.filterRows(t.rows, holdFilter);
    rows = C.sortRows(rows, S.settings.sort, S.settings.sortDir);
    var inv = 0, val = 0, pnl = 0, day = 0;
    rows.forEach(function (r) { inv += r.invested; val += r.value; pnl += r.pnl; day += r.dayChange; });
    var h = '<div class="toolbar"><input class="search" id="hq" placeholder="Search holdings" value="' + esc(holdFilter.q) + '">';
    h += '<button class="btn ghost sm" id="sortBtn">⇅ ' + esc((SORTS.filter(function (s) { return s[0] === S.settings.sort; })[0] || SORTS[0])[1]) + (S.settings.sortDir === 'asc' ? ' ↑' : ' ↓') + '</button></div>';
    var chips = [['all', 'All'], ['stock', 'Stocks'], ['mf', 'Mutual funds'], ['fd', 'FDs'], ['others', 'Others']];
    h += '<div class="chips">' + chips.map(function (c) { return '<button class="chip' + (holdFilter.cls === c[0] ? ' on' : '') + '" data-cls="' + c[0] + '">' + c[1] + '</button>'; }).join('');
    h += '<button class="chip' + (holdFilter.position === 'short' ? ' on' : '') + '" data-pos="short">Short only</button>';
    h += '<button class="chip' + (holdFilter.pnl === 'gain' ? ' on' : '') + '" data-pnl="gain">Gainers</button>';
    h += '<button class="chip' + (holdFilter.pnl === 'loss' ? ' on' : '') + '" data-pnl="loss">Losers</button></div>';
    h += '<div class="sum-strip"><div><span class="muted">Value</span><b>' + C.fmtShort(val) + '</b></div><div><span class="muted">Invested</span><b>' + C.fmtShort(inv) + '</b></div><div><span class="muted">P&amp;L</span><b class="' + cls(pnl) + '">' + sgn(pnl, C.fmtShort) + '</b></div><div><span class="muted">Today</span><b class="' + cls(day) + '">' + sgn(day, C.fmtShort) + '</b></div></div>';
    if (!rows.length) h += '<div class="card empty"><div class="em">📭</div>' + (S.holdings.length ? 'No holdings match these filters.' : 'No holdings yet. Tap + to add one, or use Import.') + '</div>';
    else {
      if (isWide()) {
        h += '<div class="card wide">' + tableHtml('hold', [
          { k: 'name', label: 'Holding', v: function (r) { return r.name.toLowerCase(); }, td: function (r) { return '<td class="nm"><b>' + esc(r.type === 'stock' ? r.h.symbol : r.name) + '</b>' + (r.type === 'stock' && r.h.position === 'short' ? ' <span class="badge short">SHORT</span>' : '') + (r.type === 'stock' ? priceTag(r.m.priceSource) : '') + '<small>' + esc(r.type === 'stock' ? r.name : (C.CLASS_LABEL[r.cls] || '')) + '</small></td>'; } },
          { k: 'member', label: 'Portfolio', v: function (r) { return r.member; }, td: function (r) { return '<td class="pf">' + memberDot(r.memberId) + esc(r.member) + '</td>'; } },
          { k: 'qty', label: 'Qty', num: 1, v: function (r) { return +(r.h.qty || r.h.units) || 0; }, td: function (r) { return '<td class="num">' + C.fmtNum(r.h.qty || r.h.units, 3) + '</td>'; } },
          { k: 'avg', label: 'Avg cost', num: 1, v: function (r) { return +r.h.avgPrice || NaN; }, td: function (r) { return '<td class="num">' + (r.h.avgPrice ? C.fmtNum(r.h.avgPrice) : '—') + '</td>'; } },
          { k: 'ltp', label: 'LTP', num: 1, v: function (r) { return r.m.price; }, td: function (r) { return '<td class="num">' + (r.m.hasPrice ? C.fmtNum(r.m.price) : '—') + '</td>'; } },
          { k: 'dayPct', label: 'Today', num: 1, v: function (r) { return r.m.hasPrice ? r.dayChangePct : NaN; }, td: function (r) { return fmtPctCell(r.m.hasPrice ? r.dayChangePct : NaN, 5); } },
          { k: 'day', label: 'Day P&amp;L', num: 1, v: function (r) { return r.dayChange; }, td: function (r) { return '<td class="num ' + cls(r.dayChange) + '">' + moneyS(r.dayChange) + '</td>'; } },
          { k: 'invested', label: 'Invested', num: 1, v: function (r) { return r.invested; }, td: function (r) { return '<td class="num">' + money(r.type === 'stock' ? r.m.exposure : r.invested) + '</td>'; } },
          { k: 'value', label: 'Value', num: 1, v: function (r) { return r.value; }, td: function (r) { return '<td class="num"><b>' + money(r.type === 'stock' && r.h.position === 'short' ? r.m.marketValue : r.value) + '</b></td>'; } },
          { k: 'pnl', label: 'P&amp;L', num: 1, v: function (r) { return r.pnl; }, td: function (r) { return '<td class="num ' + cls(r.pnl) + '">' + moneyS(r.pnl) + '</td>'; } },
          { k: 'pnlPct', label: 'P&amp;L %', num: 1, v: function (r) { return r.pnlPct; }, td: function (r) { return fmtPctCell(r.pnlPct, 60); } }
        ], rows, { sort: 'value', rowAttr: function (r) { return ' data-id="' + esc(r.id) + '"'; } }) + '</div>';
        h += '<p class="hint">Click a column to sort. Short positions add only their unrealised P&amp;L to net worth; the amount shown is market exposure.</p>';
      } else {
      h += '<div class="card" style="padding:4px 14px">';
      var lastGroup = null;
      var shownRows = rows.slice(0, holdLimit);
      shownRows.forEach(function (r) {
        if (S.settings.sort === 'member' && r.member !== lastGroup) { lastGroup = r.member; h += '<div class="section-title" style="margin:12px 0 0">' + esc(r.member) + '</div>'; }
        if (S.settings.sort === 'type' && r.cls !== lastGroup) { lastGroup = r.cls; h += '<div class="section-title" style="margin:12px 0 0">' + esc(C.CLASS_LABEL[r.cls] || r.cls) + '</div>'; }
        h += rowHtml(r);
      });
      h += '</div>';
      if (rows.length > holdLimit) h += '<button class="btn block ghost" id="moreRows">Show more (' + (rows.length - holdLimit) + ' more)</button>';
      h += '<p class="hint">Short positions add only their unrealised P&amp;L to net worth; the amount shown is market exposure.</p>';
      }
    }
    h += '<button class="fab" data-act="add">+</button>';
    el.innerHTML = h;
    bindTables(el, function () { renderHoldings(el); });
    bindCommon(el);
    var mb = $('#moreRows', el); if (mb) mb.onclick = function () { holdLimit += 150; renderHoldings(el); };
    var q = $('#hq', el);
    q.oninput = function () { holdFilter.q = q.value; var pos = q.selectionStart; renderHoldings(el); var nq = $('#hq', el); nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) { } };
    $$('[data-cls]', el).forEach(function (b) { b.onclick = function () { holdFilter.cls = b.getAttribute('data-cls'); holdFilter.position = ''; renderHoldings(el); }; });
    $$('[data-pnl]', el).forEach(function (b) { b.onclick = function () { var v = b.getAttribute('data-pnl'); holdFilter.pnl = holdFilter.pnl === v ? '' : v; renderHoldings(el); }; });
    $$('[data-pos]', el).forEach(function (b) { b.onclick = function () { holdFilter.position = holdFilter.position ? '' : 'short'; if (holdFilter.position) holdFilter.cls = 'all'; renderHoldings(el); }; });
    $('#sortBtn', el).onclick = function () {
      picker('Sort holdings by', SORTS.map(function (s) {
        var on = S.settings.sort === s[0];
        return { label: s[1] + (on ? (S.settings.sortDir === 'asc' ? '  ↑ (tap to flip)' : '  ↓ (tap to flip)') : ''), on: on, value: s[0] };
      }), function (v) {
        if (S.settings.sort === v) S.settings.sortDir = S.settings.sortDir === 'asc' ? 'desc' : 'asc';
        else { S.settings.sort = v; S.settings.sortDir = (v === 'name' || v === 'member' || v === 'type') ? 'asc' : 'desc'; }
        save(); renderHoldings(el);
      });
    };
  }

  // ---------------- modal picker ----------------
  function picker(title, options, cb) {
    var bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal"><h3>' + esc(title) + '</h3>' + options.map(function (o, i) { return '<button class="opt' + (o.on ? ' on' : '') + '" data-i="' + i + '">' + esc(o.label) + '</button>'; }).join('') + '</div>';
    document.body.appendChild(bg);
    var entry = { modal: true, close: function () { bg.remove(); } };
    sheetStack.push(entry);
    function close() { var i = sheetStack.indexOf(entry); if (i >= 0) sheetStack.splice(i, 1); bg.remove(); }
    bg.onclick = function (e) { if (e.target === bg) close(); };
    $$('.opt', bg).forEach(function (b) { b.onclick = function () { close(); cb(options[+b.getAttribute('data-i')].value); }; });
  }
  function confirmBox(msg, cb) { picker(msg, [{ label: 'Yes, continue', value: true }, { label: 'Cancel', value: false }], function (v) { if (v) cb(); }); }

  // ---------------- sheets (full-screen pages with back) ----------------
  function openSheet(title, buildFn, actionsHtml) {
    var el = document.createElement('div'); el.className = 'sheet';
    el.innerHTML = '<div class="sheet-head"><button class="back-btn">←</button><div class="t">' + esc(title) + '</div>' + (actionsHtml || '') + '</div><div class="sheet-body"></div>';
    $('#sheets').appendChild(el);
    var entry = { el: el, close: function () { el.remove(); } };
    sheetStack.push(entry);
    $('.back-btn', el).onclick = function () { closeTop(); };
    entry.body = $('.sheet-body', el);
    buildFn(entry.body, entry);
    return entry;
  }
  function closeTop() {
    var e = sheetStack.pop();
    if (e) { e.close(); if (e.onClose) e.onClose(); return true; }
    return false;
  }
  // Called by native back button. Return true when handled.
  window.__onBack = function () {
    if (sheetStack.length) { closeTop(); return true; }
    if (memberFilter && (tab === 'dashboard' || tab === 'holdings' || tab === 'reports')) { memberFilter = ''; render(); return true; }
    if (tab !== 'dashboard') { setTab('dashboard'); return true; }
    return false;
  };

  function openHolding(id) {
    var h = S.holdings.filter(function (x) { return x.id === id; })[0];
    if (!h) return;
    if (h.type === 'stock') openStockDetail(h);
    else if (h.type === 'mf') openMfDetail(h);
    else openForm(h.type, h);
  }

  // ---------------- stock detail ----------------
  function openStockDetail(h) {
    var ys = C.yahooSymbol(h.symbol, h.exchange);
    var range = '1mo';
    openSheet(h.name || h.symbol, function (body, entry) {
      function draw() {
        var q = CACHE.quotes[ys];
        var r = C.holdingRow(h, { members: S.members, quotes: CACHE.quotes, navs: CACHE.navs });
        var m = r.m;
        var x = '<div class="card"><div class="row between"><div><div class="muted small">' + esc(ys) + ' · ' + esc(h.exchange || 'NSE') + (h.position === 'short' ? ' · <span class="badge short">SHORT</span>' : '') + '</div>';
        x += '<div style="font-size:28px;font-weight:800;margin-top:4px">' + (m.hasPrice ? C.fmtINR(m.price) : '—') + '</div>';
        if (q) x += '<div class="' + cls(q.price - q.prevClose) + '" style="font-weight:600">' + sgn(q.price - q.prevClose, function (v) { return C.fmtNum(v, 2); }) + ' (' + C.fmtPct((q.price - q.prevClose) / q.prevClose * 100) + ') today</div>';
        x += '<div class="psrc">' + (q ? 'Yahoo Finance · ' + fmtTime(q.time) + ' · may be delayed ~15 min' + (q.stale ? ' · <span class="warn-t">last known (refresh failed)</span>' : '') : '<span class="warn-t">No price yet: valued at cost</span>') + '</div>';
        x += '<div class="psrc" id="bseLive">' + (WEB ? '<button class="btn sm ghost" id="bseBtn" type="button">⚡ Check live BSE price</button>' : '') + '</div>';
        x += '</div></div>';
        x += '<div class="chips" style="margin-top:12px">' + [['1d', '1D'], ['5d', '5D'], ['1mo', '1M'], ['6mo', '6M'], ['1y', '1Y'], ['5y', '5Y']].map(function (rg) { return '<button class="chip' + (range === rg[0] ? ' on' : '') + '" data-rg="' + rg[0] + '">' + rg[1] + '</button>'; }).join('') + '</div>';
        x += '<div class="chart-box"><div class="chart-tip" id="ctip"></div><canvas id="pchart"></canvas></div></div>';
        x += '<div class="card"><h3>Your position</h3><div class="stats">';
        x += '<div><small>Quantity</small><b>' + C.fmtNum(h.qty, 4) + '</b></div><div><small>Avg ' + (h.position === 'short' ? 'sell' : 'buy') + ' price</small><b>' + C.fmtINR(h.avgPrice) + '</b></div>';
        x += '<div><small>' + (h.position === 'short' ? 'Exposure at entry' : 'Invested') + '</small><b>' + C.fmtINR(m.exposure, 0) + '</b></div><div><small>Market value</small><b>' + C.fmtINR(m.marketValue, 0) + '</b></div>';
        x += '<div><small>Unrealised P&amp;L</small><b class="' + cls(m.pnl) + '">' + sgn(m.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(m.pnlPct) + ')</b></div><div><small>Today\'s P&amp;L</small><b class="' + cls(m.dayChange) + '">' + sgn(m.dayChange, function (v) { return C.fmtINR(v, 0); }) + '</b></div>';
        x += '<div><small>Member</small><b>' + esc(r.member) + '</b></div><div><small>Buy date</small><b>' + (h.buyDate ? C.fmtDate(h.buyDate) : '—') + '</b></div>';
        x += '</div></div>';
        if (q) {
          x += '<div class="card"><h3>Market data</h3><div class="stats">';
          x += '<div><small>Prev close</small><b>' + C.fmtINR(q.prevClose) + '</b></div><div><small>Day range</small><b>' + C.fmtNum(q.dayLow) + ' – ' + C.fmtNum(q.dayHigh) + '</b></div>';
          x += '<div><small>52W high</small><b>' + C.fmtINR(q.high52) + '</b></div><div><small>52W low</small><b>' + C.fmtINR(q.low52) + '</b></div>';
          x += '<div><small>Volume</small><b>' + C.fmtNum(q.volume, 0) + '</b></div><div><small>Last trade</small><b>' + new Date(q.time).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '</b></div>';
          var st = (CACHE.stats || {})[ys];
          if (st) {
            x += '<div><small>All-time high</small><b>' + C.fmtINR(st.ath) + '</b></div><div><small>From ATH</small><b class="' + cls(q.price - st.ath) + '">' + C.fmtPct((q.price - st.ath) / st.ath * 100) + '</b></div>';
            x += '<div><small>All-time low</small><b>' + C.fmtINR(st.atl) + '</b></div><div><small>From ATL</small><b class="' + cls(q.price - st.atl) + '">' + C.fmtPct((q.price - st.atl) / st.atl * 100) + '</b></div>';
          }
          x += '</div><p class="hint">Source: Yahoo Finance (unofficial), may be delayed ~15 min.' + (st ? ' All-time high/low on monthly closes plus the 52-week range.' : '') + '</p></div>';
        }
        var evs = evList().filter(function (e) { return e.sym === String(h.symbol).toUpperCase() && e.date >= Date.now() - 400 * 86400000; });
        if (evs.length || (h.exchange || 'NSE') === 'NSE') {
          var nowD = Date.now() - 86400000;
          x += '<div class="card"><h3>Corporate events <span class="muted small">NSE</span></h3>' + (evs.length ? evs.filter(function (e) { return e.date >= nowD; }).concat(evs.filter(function (e) { return e.date < nowD; }).reverse()).slice(0, 10).map(eventHtml).join('') : '<div class="muted small">' + (CACHE.events ? 'No events in the last year or the next 90 days.' : 'Loading…') + '</div>') + '</div>';
        }
        if ((h.exchange || 'NSE') === 'NSE' && !/^0P/.test(h.symbol)) x += shareholdingCard(h.symbol);
        x += '<div class="card"><h3>Latest news</h3><div id="snews" class="muted small">Loading…</div></div>';
        x += '<div class="row" style="gap:10px"><button class="btn ghost block" id="edit">Edit</button><button class="btn danger block" id="del">Delete</button></div>';
        body.innerHTML = x;
        $$('[data-rg]', body).forEach(function (b) { b.onclick = function () { range = b.getAttribute('data-rg'); draw(); }; });
        $('#edit', body).onclick = function () { openForm('stock', h); };
        $('#del', body).onclick = function () { deleteHolding(h); };
        loadChart();
        loadNewsInto($('#snews', body), h, 8);
        fillShareholding($('#shBox', body), h.symbol);
        var bb = $('#bseBtn', body);
        if (bb) bb.onclick = function () {
          var box = $('#bseLive', body); box.textContent = 'Checking BSE…';
          bseLive(h).then(function (b) {
            if (!document.body.contains(box)) return;
            box.innerHTML = '⚡ <b>BSE ' + C.fmtINR(b.ltp) + '</b> <span class="' + cls(b.chg) + '">' + C.fmtPct(b.pct) + '</span> · H ' + C.fmtNum(b.high) + ' / L ' + C.fmtNum(b.low) + ' · as on ' + esc(b.asOn) + ' IST (BSE ' + esc(b.code) + ')';
          }).catch(function (e) { if (document.body.contains(box)) box.innerHTML = '<span class="warn-t">BSE live price unavailable: ' + esc(e.message) + '</span>'; });
        };
      }
      function loadChart() {
        var iv = { '1d': '5m', '5d': '15m', '1mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk' }[range];
        var canvas = $('#pchart', body), tip = $('#ctip', body);
        var intraday = range === '1d' || range === '5d';
        yahoo('/v8/finance/chart/' + encodeURIComponent(ys) + '?range=' + range + '&interval=' + iv).then(function (t) {
          var q = C.parseYahooChart(t);
          if (!document.body.contains(canvas)) return;
          var first = q.series.length ? q.series[0][1] : 0, lastV = q.series.length ? q.series[q.series.length - 1][1] : 0;
          var chg = range === '1d' && q.prevClose ? lastV - q.prevClose : lastV - first;
          var base = range === '1d' ? q.prevClose : first;
          Charts.line(canvas, q.series, {
            tip: tip, baseline: range === '1d' ? q.prevClose : undefined,
            defaultTip: (chg >= 0 ? '+' : '') + C.fmtNum(chg) + ' (' + C.fmtPct(base ? chg / base * 100 : 0) + ') in ' + range.toUpperCase(),
            fmtY: function (v) { return C.fmtNum(v, 2); },
            fmtX: function (ts) { return intraday ? new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: range === '5y' || range === '1y' ? '2-digit' : undefined }); },
            fmtTip: function (p) { return C.fmtINR(p[1]) + ' · ' + new Date(p[0]).toLocaleString('en-IN', intraday ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', year: 'numeric' }); }
          });
        }).catch(function (e) { if (document.body.contains(canvas)) Charts.line(canvas, [], { empty: 'Chart unavailable: ' + e.message }); });
      }
      entry.refresh = function () { draw(); };
      draw();
      ensureEvents();
      if (!CACHE.quotes[ys] || (WEB && CACHE.quotes[ys].dayHigh === undefined)) fetchQuote(ys).then(function () { saveCache(); draw(); }).catch(function () { });
    });
  }

  // ---------------- MF detail ----------------
  function openMfDetail(h) {
    openSheet(h.name || 'Mutual fund', function (body, entry) {
      var hist = null, range = 365;
      function draw() {
        var r = C.holdingRow(h, { members: S.members, quotes: CACHE.quotes, navs: CACHE.navs });
        var n = CACHE.navs[h.schemeCode] || {};
        var x = '<div class="card"><div class="muted small">Scheme ' + esc(h.schemeCode) + (n.house ? ' · ' + esc(n.house) : '') + '</div>';
        x += '<div style="font-size:26px;font-weight:800;margin:4px 0">NAV ' + (r.m.hasPrice ? C.fmtNum(r.m.price, 4) : '—') + '</div><div class="muted small">as of ' + esc(n.date || '—') + (n.category ? ' · ' + esc(n.category) : '') + '</div>';
        x += '<div class="chips" style="margin-top:12px">' + [[30, '1M'], [182, '6M'], [365, '1Y'], [1095, '3Y'], [1825, '5Y']].map(function (rg) { return '<button class="chip' + (range === rg[0] ? ' on' : '') + '" data-rg="' + rg[0] + '">' + rg[1] + '</button>'; }).join('') + '</div>';
        x += '<div class="chart-box"><div class="chart-tip" id="ctip"></div><canvas id="pchart"></canvas></div></div>';
        x += '<div class="card"><h3>Your investment</h3><div class="stats">';
        x += '<div><small>Units</small><b>' + C.fmtNum(h.units, 3) + '</b></div><div><small>Avg NAV</small><b>' + (h.units ? C.fmtNum(h.invested / h.units, 4) : '—') + '</b></div>';
        x += '<div><small>Invested</small><b>' + C.fmtINR(r.invested, 0) + '</b></div><div><small>Current value</small><b>' + C.fmtINR(r.value, 0) + '</b></div>';
        x += '<div><small>Returns</small><b class="' + cls(r.pnl) + '">' + sgn(r.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(r.pnlPct) + ')</b></div><div><small>Day change</small><b class="' + cls(r.dayChange) + '">' + sgn(r.dayChange, function (v) { return C.fmtINR(v, 0); }) + '</b></div>';
        x += '<div><small>Member</small><b>' + esc(r.member) + '</b></div><div><small>Since</small><b>' + (h.buyDate ? C.fmtDate(h.buyDate) : '—') + '</b></div></div>';
        x += '<p class="hint">NAV source: mfapi.in (AMFI data), fallback AMFI NAVAll.txt.</p></div>';
        x += '<div class="row" style="gap:10px"><button class="btn ghost block" id="edit">Edit</button><button class="btn danger block" id="del">Delete</button></div>';
        body.innerHTML = x;
        $$('[data-rg]', body).forEach(function (b) { b.onclick = function () { range = +b.getAttribute('data-rg'); draw(); }; });
        $('#edit', body).onclick = function () { openForm('mf', h); };
        $('#del', body).onclick = function () { deleteHolding(h); };
        drawChart();
      }
      function drawChart() {
        var canvas = $('#pchart', body), tip = $('#ctip', body);
        if (!hist) { Charts.line(canvas, [], { empty: 'Loading NAV history…' }); return; }
        var cut = Date.now() - range * 86400000;
        var s = hist.filter(function (p) { return p[0] >= cut; });
        Charts.line(canvas, s, { tip: tip, fmtY: function (v) { return C.fmtNum(v, 2); }, fmtTip: function (p) { return 'NAV ' + C.fmtNum(p[1], 4) + ' · ' + C.fmtDate(new Date(p[0])); }, defaultTip: s.length > 1 ? C.fmtPct((s[s.length - 1][1] / s[0][1] - 1) * 100) + ' over period' : '' });
      }
      entry.refresh = draw;
      draw();
      httpGet('https://api.mfapi.in/mf/' + encodeURIComponent(h.schemeCode)).then(function (t) {
        var j = JSON.parse(t);
        hist = (j.data || []).map(function (d) { return [+C.parseDate(d.date), parseFloat(d.nav)]; }).filter(function (p) { return p[0] && !isNaN(p[1]); }).reverse();
        if (document.body.contains(body)) drawChart();
      }).catch(function () { hist = []; if (document.body.contains(body)) drawChart(); });
      if (!CACHE.navs[h.schemeCode]) fetchNav(h.schemeCode).then(function () { saveCache(); draw(); }).catch(function () { });
    });
  }

  function deleteHolding(h) {
    confirmBox('Delete "' + (h.name || h.symbol || h.bank) + '"?', function () {
      S.holdings = S.holdings.filter(function (x) { return x.id !== h.id; }); save();
      while (sheetStack.length) closeTop();
      toast('Deleted'); render(true);
    });
  }

  // ---------------- add / edit forms ----------------
  var OTHER_TYPES = [['ppf', 'PPF'], ['epf', 'EPF'], ['nps', 'NPS'], ['gold', 'Gold / SGB'], ['bond', 'Bonds'], ['realestate', 'Real estate'], ['crypto', 'Crypto'], ['other', 'Other']];
  function chooseAddType() {
    picker('Add investment', [
      { label: '📈  Stock (NSE / BSE) – long or short', value: 'stock' },
      { label: '🧺  Mutual fund', value: 'mf' },
      { label: '🏦  Fixed deposit', value: 'fd' },
      { label: '💼  PPF, EPF, NPS, gold, bonds, property, crypto…', value: 'other' }
    ], function (v) { openForm(v, null); });
  }

  function memberOptions(sel) {
    return S.members.map(function (m) { return '<option value="' + esc(m.id) + '"' + (m.id === sel ? ' selected' : '') + '>' + esc(m.name) + '</option>'; }).join('');
  }
  function fld(label, inner) { return '<div class="field"><label>' + label + '</label>' + inner + '</div>'; }
  function inp(id, val, type, extra) { return '<input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val === undefined || val === null ? '' : val) + '" ' + (extra || '') + '>'; }

  function openForm(type, h) {
    var isNew = !h;
    h = h ? JSON.parse(JSON.stringify(h)) : { id: C.uid(), type: type, memberId: memberFilter || (S.members[0] && S.members[0].id) };
    var titles = { stock: 'stock', mf: 'mutual fund', fd: 'fixed deposit', other: 'investment' };
    openSheet((isNew ? 'Add ' : 'Edit ') + titles[type], function (body) {
      var x = fld('Family member', '<select id="f_member">' + memberOptions(h.memberId) + '</select>');
      if (type === 'stock') {
        x += fld('Search company (NSE/BSE)', inp('f_search', '', 'search', 'placeholder="e.g. Reliance, TCS, HDFC Bank" autocomplete="off"') + '<div id="f_results"></div>');
        x += '<div class="grid2">' + fld('Symbol', inp('f_symbol', h.symbol, 'text', 'autocapitalize="characters" placeholder="RELIANCE"')) + fld('Exchange', '<select id="f_exch"><option' + (h.exchange !== 'BSE' ? ' selected' : '') + '>NSE</option><option' + (h.exchange === 'BSE' ? ' selected' : '') + '>BSE</option></select>') + '</div>';
        x += fld('Company name', inp('f_name', h.name));
        x += fld('Position', '<div class="seg" id="f_pos"><button type="button" data-v="long" class="' + (h.position !== 'short' ? 'on' : '') + '">Long (bought)</button><button type="button" data-v="short" class="short ' + (h.position === 'short' ? 'on' : '') + '">Short (sold)</button></div>');
        x += '<div class="grid2">' + fld('Quantity', inp('f_qty', h.qty, 'number', 'inputmode="decimal" step="any"')) + fld('<span id="f_avgl">Avg ' + (h.position === 'short' ? 'sell' : 'buy') + ' price (₹)</span>', inp('f_avg', h.avgPrice, 'number', 'inputmode="decimal" step="any"')) + '</div>';
        x += fld('Buy / entry date', inp('f_date', h.buyDate, 'date'));
        x += '<div class="preview-box" id="f_prev"></div><br>';
      } else if (type === 'mf') {
        x += fld('Search scheme', inp('f_search', '', 'search', 'placeholder="e.g. Parag Parikh Flexi Cap Direct" autocomplete="off"') + '<div id="f_results"></div>');
        x += '<div class="grid2">' + fld('Scheme code', inp('f_code', h.schemeCode, 'text', 'inputmode="numeric"')) + fld('Units', inp('f_units', h.units, 'number', 'inputmode="decimal" step="any"')) + '</div>';
        x += fld('Scheme name', inp('f_name', h.name));
        x += '<div class="grid2">' + fld('Amount invested (₹)', inp('f_inv', h.invested, 'number', 'inputmode="decimal" step="any"')) + fld('Start date', inp('f_date', h.buyDate, 'date')) + '</div>';
        x += '<div class="preview-box" id="f_prev"></div><br>';
      } else if (type === 'fd') {
        x += fld('Bank / institution', inp('f_bank', h.bank, 'text', 'placeholder="SBI, HDFC Bank, Post Office…"'));
        x += '<div class="grid2">' + fld('Principal (₹)', inp('f_p', h.principal, 'number', 'inputmode="decimal" step="any"')) + fld('Interest rate (% p.a.)', inp('f_rate', h.rate, 'number', 'inputmode="decimal" step="any"')) + '</div>';
        x += '<div class="grid2">' + fld('Start date', inp('f_start', h.startDate || C.isoDate(new Date()), 'date')) + fld('Compounding', '<select id="f_comp">' + [['quarterly', 'Quarterly'], ['monthly', 'Monthly'], ['half-yearly', 'Half-yearly'], ['yearly', 'Yearly'], ['simple', 'Simple interest']].map(function (o) { return '<option value="' + o[0] + '"' + ((h.compounding || 'quarterly') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>') + '</div>';
        x += '<div class="grid2">' + fld('Tenure (months)', inp('f_tm', h.tenureMonths, 'number', 'inputmode="numeric"')) + fld('+ days', inp('f_td', h.tenureDays, 'number', 'inputmode="numeric"')) + '</div>';
        x += fld('FD number / notes', inp('f_notes', h.notes));
        x += '<div class="preview-box" id="f_prev"></div><br>';
      } else {
        x += fld('Type', '<select id="f_sub">' + OTHER_TYPES.map(function (o) { return '<option value="' + o[0] + '"' + (h.subtype === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>');
        x += fld('Name / description', inp('f_name', h.name, 'text', 'placeholder="e.g. PPF – SBI, SGB 2023 Series II, Flat in Pune"'));
        x += '<div class="grid2">' + fld('Invested (₹)', inp('f_inv', h.invested, 'number', 'inputmode="decimal" step="any"')) + fld('Current value (₹)', inp('f_cur', h.currentValue, 'number', 'inputmode="decimal" step="any"')) + '</div>';
        x += '<div class="grid2">' + fld('Date', inp('f_date', h.date, 'date')) + fld('Units / qty (optional)', inp('f_qty', h.qty, 'number', 'step="any"')) + '</div>';
        x += fld('Notes', inp('f_notes', h.notes));
        x += '<p class="hint">Update the current value whenever you get a new statement (e.g. PPF passbook, EPF passbook, NPS statement).</p>';
      }
      x += '<button class="btn block" id="f_save">' + (isNew ? 'Add' : 'Save changes') + '</button>';
      if (!isNew) x += '<br><br><button class="btn danger block" id="f_del">Delete</button>';
      body.innerHTML = x;
      var g = function (id) { var e = $('#' + id, body); return e ? e.value.trim() : ''; };
      var pos = h.position || 'long';

      function preview() {
        var p = $('#f_prev', body); if (!p) return;
        if (type === 'fd') {
          var f = C.fdValue({ principal: +g('f_p'), rate: +g('f_rate'), startDate: g('f_start'), tenureMonths: +g('f_tm'), tenureDays: +g('f_td'), compounding: g('f_comp') });
          p.innerHTML = 'Maturity value: <b>' + C.fmtINR(f.maturity) + '</b> on <b>' + C.fmtDate(f.maturityDate) + '</b><br>Value today: <b>' + C.fmtINR(f.current) + '</b> (interest so far ' + C.fmtINR(f.interestEarned) + ')';
        } else if (type === 'stock') {
          var ys = C.yahooSymbol(g('f_symbol'), g('f_exch'));
          var q = CACHE.quotes[ys];
          var m = C.stockMetrics({ qty: +g('f_qty'), avgPrice: +g('f_avg'), position: pos }, q);
          p.innerHTML = (g('f_symbol') ? 'Yahoo symbol: <b>' + esc(ys) + '</b>' + (q ? ' · LTP <b>' + C.fmtINR(q.price) + '</b>' : '') + '<br>' : '') + (pos === 'short' ? 'Exposure ' : 'Invested ') + '<b>' + C.fmtINR(m.exposure) + '</b>' + (q ? ' · P&amp;L <b class="' + cls(m.pnl) + '">' + C.fmtINR(m.pnl) + '</b>' : '');
        } else if (type === 'mf') {
          var n = CACHE.navs[g('f_code')];
          p.innerHTML = n ? ('Latest NAV <b>' + C.fmtNum(n.nav, 4) + '</b> (' + esc(n.date) + ') · Value <b>' + C.fmtINR((+g('f_units')) * n.nav) + '</b>') : 'Pick a scheme to fetch the latest NAV.';
        }
      }
      $$('input,select', body).forEach(function (e) { e.addEventListener('input', preview); e.addEventListener('change', preview); });
      if (type === 'stock') {
        $$('#f_pos button', body).forEach(function (b) { b.onclick = function () { pos = b.getAttribute('data-v'); $$('#f_pos button', body).forEach(function (o) { o.classList.toggle('on', o === b); }); $('#f_avgl', body).textContent = 'Avg ' + (pos === 'short' ? 'sell' : 'buy') + ' price (₹)'; preview(); }; });
        var lookupT;
        $('#f_symbol', body).addEventListener('change', function () {
          var ys = C.yahooSymbol(g('f_symbol'), g('f_exch'));
          clearTimeout(lookupT); lookupT = setTimeout(function () { fetchQuote(ys).then(function (q) { saveCache(); if (!g('f_name')) $('#f_name', body).value = q.name || ''; preview(); }).catch(function () { $('#f_prev', body).innerHTML += '<br><span class="loss">Could not find ' + esc(ys) + ' on Yahoo Finance.</span>'; }); }, 200);
        });
        bindSearch(body, function (q) {
          return yahoo('/v1/finance/search?q=' + encodeURIComponent(q) + '&quotesCount=12&newsCount=0&lang=en-IN&region=IN').then(function (t) {
            var r = C.parseYahooSearch(t);
            var ind = r.filter(function (x) { return /\.(NS|BO)$/.test(x.yahoo); });
            return (ind.length ? ind : r).map(function (x) { return { title: x.name, sub: x.yahoo + ' · ' + x.exchange, data: x }; });
          });
        }, function (x) {
          $('#f_symbol', body).value = x.symbol; $('#f_exch', body).value = /\.BO$/.test(x.yahoo) ? 'BSE' : 'NSE'; $('#f_name', body).value = x.name;
          fetchQuote(x.yahoo).then(function () { saveCache(); preview(); }).catch(function () { });
          preview();
        });
      }
      if (type === 'mf') {
        bindSearch(body, function (q) {
          return httpGet('https://api.mfapi.in/mf/search?q=' + encodeURIComponent(q)).then(function (t) {
            return JSON.parse(t).slice(0, 40).map(function (x) { return { title: x.schemeName, sub: 'Code ' + x.schemeCode, data: x }; });
          });
        }, function (x) {
          $('#f_code', body).value = x.schemeCode; $('#f_name', body).value = x.schemeName;
          fetchNav(String(x.schemeCode)).then(function () { saveCache(); preview(); }).catch(function () { });
        });
      }
      preview();
      $('#f_save', body).onclick = function () {
        h.memberId = g('f_member');
        if (type === 'stock') {
          h.symbol = C.cleanSymbol(g('f_symbol')); h.exchange = g('f_exch'); h.name = g('f_name') || h.symbol; h.qty = +g('f_qty'); h.avgPrice = +g('f_avg'); h.buyDate = g('f_date'); h.position = pos;
          if (!h.symbol || !(h.qty > 0)) return toast('Symbol and quantity are required');
        } else if (type === 'mf') {
          h.schemeCode = g('f_code'); h.name = g('f_name'); h.units = +g('f_units'); h.invested = +g('f_inv'); h.buyDate = g('f_date');
          if (!h.schemeCode || !(h.units > 0)) return toast('Scheme and units are required');
        } else if (type === 'fd') {
          h.bank = g('f_bank'); h.principal = +g('f_p'); h.rate = +g('f_rate'); h.startDate = g('f_start'); h.tenureMonths = +g('f_tm') || 0; h.tenureDays = +g('f_td') || 0; h.compounding = g('f_comp'); h.notes = g('f_notes');
          if (!(h.principal > 0) || !(h.tenureMonths || h.tenureDays)) return toast('Principal and tenure are required');
        } else {
          h.subtype = g('f_sub'); h.name = g('f_name'); h.invested = +g('f_inv') || 0; h.currentValue = g('f_cur') === '' ? '' : +g('f_cur'); h.date = g('f_date'); h.qty = g('f_qty') === '' ? '' : +g('f_qty'); h.notes = g('f_notes');
          if (!h.name && !h.invested) return toast('Add a name and amount');
        }
        var i = S.holdings.findIndex(function (x) { return x.id === h.id; });
        if (i >= 0) S.holdings[i] = h; else S.holdings.push(h);
        save();
        while (sheetStack.length) closeTop();
        toast(isNew ? 'Added' : 'Saved');
        render(true);
        if (type === 'stock' || type === 'mf') refreshAll();
      };
      if ($('#f_del', body)) $('#f_del', body).onclick = function () { deleteHolding(h); };
    });
  }

  function bindSearch(body, searchFn, pickFn) {
    var input = $('#f_search', body), out = $('#f_results', body), t, seq = 0;
    input.oninput = function () {
      clearTimeout(t);
      var q = input.value.trim();
      if (q.length < 2) { out.innerHTML = ''; return; }
      t = setTimeout(function () {
        var my = ++seq;
        out.innerHTML = '<div class="hint" style="padding:8px">Searching…</div>';
        searchFn(q).then(function (items) {
          if (my !== seq) return;
          if (!items.length) { out.innerHTML = '<div class="hint" style="padding:8px">No results</div>'; return; }
          out.innerHTML = '<div class="results">' + items.map(function (it, i) { return '<button type="button" data-i="' + i + '">' + esc(it.title) + '<small>' + esc(it.sub) + '</small></button>'; }).join('') + '</div>';
          $$('button', out).forEach(function (b) { b.onclick = function () { pickFn(items[+b.getAttribute('data-i')].data); out.innerHTML = ''; input.value = ''; }; });
        }).catch(function (e) { if (my === seq) out.innerHTML = '<div class="hint loss" style="padding:8px">Search failed: ' + esc(e.message) + '</div>'; });
      }, 350);
    };
  }

  // ---------------- news ----------------
  var NEWS_TTL = WEB ? 3 * 3600000 : 30 * 60000;
  function parseNewsText(t) { return /^\s*[{\[]/.test(t) ? C.parseNewsJson(t) : C.parseRss(t); }
  // fallbackQ: in the web build, if Google News is unreachable, use Yahoo Finance news search for this query
  function fetchNews(key, url, fallbackQ, max) {
    var c = CACHE.news[key];
    if (c && Date.now() - c.ts < NEWS_TTL) return Promise.resolve(c.items);
    var p = httpGet(url).then(function (t) { return parseNewsText(t); });
    if (WEB && fallbackQ) p = p.then(function (items) {
      if (items.length) return items;
      throw new Error('empty');
    }).catch(function (e) {
      return yahoo('/v1/finance/search?q=' + encodeURIComponent(fallbackQ) + '&quotesCount=0&newsCount=10&lang=en-IN&region=IN').then(function (t) {
        var items = C.parseNewsJson(t); if (!items.length) throw e; return items;
      });
    });
    return p.then(function (items) {
      items = items.slice(0, max || 12);
      CACHE.news[key] = { ts: Date.now(), items: items }; saveCache();
      return items;
    });
  }
  function newsHtml(items, tag) {
    return items.map(function (n) {
      return '<a class="news-item" href="#" data-url="' + esc(n.link) + '"><div class="nt">' + esc(n.title) + '</div><div class="nm">' + (tag && tag(n) ? '<span class="tag">' + esc(tag(n)) + '</span> · ' : '') + esc(n.source || '') + ' · ' + esc(timeAgo(n.ts)) + '</div></a>';
    }).join('');
  }
  function timeAgo(ts) {
    if (!ts) return '';
    var d = (Date.now() - ts) / 60000;
    if (d < 60) return Math.max(1, Math.round(d)) + 'm ago';
    if (d < 1440) return Math.round(d / 60) + 'h ago';
    return Math.round(d / 1440) + 'd ago';
  }
  function bindLinks(el) {
    $$('[data-url]', el).forEach(function (a) { a.onclick = function (e) { e.preventDefault(); openExternal(a.getAttribute('data-url')); }; });
  }
  function openExternal(url) { if (Bridge && Bridge.openExternal) Bridge.openExternal(url); else window.open(url, '_blank', 'noopener'); }
  function loadNewsInto(el, h, max) {
    fetchNews('s:' + (h.symbol || h.name), C.newsUrl(h), C.newsShortName(h)).then(function (items) {
      if (!items.length) { el.textContent = 'No recent news.'; return; }
      el.classList.remove('muted', 'small'); el.innerHTML = newsHtml(items.slice(0, max)); bindLinks(el);
    }).catch(function (e) { el.textContent = 'News unavailable: ' + e.message; });
  }
  var newsFilter = 'all';
  function renderNews(el) {
    var stocks = {}, list = [];
    S.holdings.forEach(function (h) { if (h.type === 'stock' && h.symbol && (!memberFilter || h.memberId === memberFilter) && !stocks[h.symbol]) { stocks[h.symbol] = { h: h, v: 0 }; list.push(h); } if (stocks[h.symbol]) { var qq = CACHE.quotes[C.yahooSymbol(h.symbol, h.exchange)]; stocks[h.symbol].v += (+h.qty || 0) * (qq && qq.price ? qq.price : (+h.avgPrice || 0)); } });
    list.sort(function (a, b) { return stocks[b.symbol].v - stocks[a.symbol].v; });
    var chipList = list.slice(0, 20); if (newsFilter !== 'all' && newsFilter !== 'market' && chipList.every(function (h) { return h.symbol !== newsFilter; })) { var cur = list.filter(function (h) { return h.symbol === newsFilter; })[0]; if (cur) chipList.push(cur); }
    var x = '<div class="chips"><button class="chip' + (newsFilter === 'all' ? ' on' : '') + '" data-nf="all">My top holdings</button><button class="chip' + (newsFilter === 'market' ? ' on' : '') + '" data-nf="market">Market</button>';
    chipList.forEach(function (h) { x += '<button class="chip' + (newsFilter === h.symbol ? ' on' : '') + '" data-nf="' + esc(h.symbol) + '">' + esc(h.symbol) + '</button>'; });
    var twoCol = isWide() && newsFilter === 'all';
    x += '</div>' + (twoCol ? '<div class="rp-2"><div class="card"><h3>📰 News on your top 20 holdings (by value)</h3><div id="newsBox"><div class="muted small">Loading news…</div></div></div><div class="card"><h3>🌐 Market news</h3><div id="mktBox"><div class="muted small">Loading…</div></div></div></div>' : '<div class="card" id="newsBox"><div class="muted small">Loading news…</div></div>') + '<p class="hint">Headlines from Google News' + (WEB ? ' (Yahoo Finance when unavailable)' : '') + '. Tap to open' + (WEB ? ' in a new tab' : ' in your browser') + '.</p>';
    el.innerHTML = x;
    $$('[data-nf]', el).forEach(function (b) { b.onclick = function () { newsFilter = b.getAttribute('data-nf'); renderNews(el); }; });
    var box = $('#newsBox', el);
    var mktUrl = 'https://news.google.com/rss/search?q=' + encodeURIComponent('Sensex Nifty stock market').replace(/%20/g, '+') + '&hl=en-IN&gl=IN&ceid=IN:en';
    var mb = $('#mktBox', el);
    if (mb) fetchNews('market', mktUrl, 'Sensex Nifty').then(function (items) { mb.innerHTML = newsHtml(items) || '<div class="muted">No news</div>'; bindLinks(mb); }).catch(function (e) { mb.innerHTML = '<div class="loss">News unavailable: ' + esc(e.message) + '</div>'; });
    if (newsFilter === 'market') {
      fetchNews('market', 'https://news.google.com/rss/search?q=' + encodeURIComponent('Sensex Nifty stock market').replace(/%20/g, '+') + '&hl=en-IN&gl=IN&ceid=IN:en', 'Sensex Nifty').then(function (items) {
        box.innerHTML = newsHtml(items) || '<div class="muted">No news</div>'; bindLinks(box);
      }).catch(function (e) { box.innerHTML = '<div class="loss">News unavailable: ' + esc(e.message) + '</div>'; });
      return;
    }
    var targets = newsFilter === 'all' ? list.slice(0, 20) : list.filter(function (h) { return h.symbol === newsFilter; });
    if (!targets.length) { box.innerHTML = '<div class="empty"><div class="em">📰</div>Add stocks to see daily news about them.</div>'; return; }
    var jobs;
    if (WEB && targets.length > 1) {
      // web: one combined Google News query per 6 holdings instead of one feed per stock (relay limits)
      var groups = []; for (var gi = 0; gi < targets.length; gi += 6) groups.push(targets.slice(gi, gi + 6));
      jobs = pool(groups, 2, function (g) {
        return fetchNews('g:' + g.map(function (h) { return h.symbol; }).join(','), C.groupNewsUrl(g), null, 20).then(function (items) {
          return items.map(function (n) { return Object.assign({ sym: C.matchNewsSymbol(n.title, g) }, n); });
        }, function () {
          return pool(g.slice(0, 3), 1, function (h) { return fetchNews('s:' + (h.symbol || h.name), C.newsUrl(h), C.newsShortName(h)).then(function (items) { return items.map(function (n) { return Object.assign({ sym: h.symbol }, n); }); }); }).then(function (rs) { return [].concat.apply([], rs.filter(Array.isArray)); });
        });
      });
    } else jobs = pool(targets, 3, function (h) { return fetchNews('s:' + (h.symbol || h.name), C.newsUrl(h), WEB ? C.newsShortName(h) : null).then(function (items) { return items.map(function (n) { return Object.assign({ sym: h.symbol }, n); }); }); });
    jobs.then(function (res) {
      if (!document.body.contains(box)) return;
      var all = [], seen = {};
      res.forEach(function (r) { if (Array.isArray(r)) r.forEach(function (n) { if (!seen[n.title]) { seen[n.title] = 1; all.push(n); } }); });
      all.sort(function (a, b) { return b.ts - a.ts; });
      if (newsFilter === 'all') all = all.slice(0, 80);
      box.innerHTML = all.length ? newsHtml(all, function (n) { return n.sym; }) : '<div class="muted">' + (res.some(function (r) { return r instanceof Error; }) ? 'News is unavailable right now (news relay busy). Try again in a few minutes.' : 'No news found.') + '</div>';
      bindLinks(box);
    });
  }

  // ---------------- import ----------------
  function renderImport(el) {
    var x = '<div class="card import-card"><div class="ic">📊</div><div class="grow"><b>Excel / CSV</b><div class="hint">Broker holdings export (Zerodha, Groww, Upstox, ICICI Direct, Angel…) or your own sheet.</div></div></div>';
    x += '<div class="card import-card"><div class="ic">📄</div><div class="grow"><b>PDF statement</b><div class="hint">CDSL / NSDL CAS, CAMS / KFintech, broker holding statements. Password-protected PDFs supported.</div></div></div>';
    x += '<button class="btn block" id="pickFile">Choose file (xlsx, xls, csv, pdf, txt)</button><input type="file" id="fileIn" accept=".xlsx,.xls,.csv,.pdf,.txt,.tsv,text/*,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none">';
    x += '<div class="section-title">Paste plain text</div><div class="card"><div class="field"><textarea id="pasteTxt" placeholder="One holding per line, e.g.&#10;RELIANCE 10 2450.50&#10;TCS qty 5 avg 3400&#10;INFY, 20 @ 1500&#10;Short TATAMOTORS 100 @ 950&#10;BSE 500325 15 2400"></textarea></div><button class="btn block ghost" id="parseTxt">Read holdings from text</button></div>';
    x += '<div class="section-title">Manual</div><button class="btn block ghost" data-act="add">+ Add investment manually</button>';
    el.innerHTML = x;
    bindCommon(el);
    $('#pickFile', el).onclick = function () { $('#fileIn', el).click(); };
    $('#fileIn', el).onchange = function (e) { var f = e.target.files[0]; if (f) importFile(f); e.target.value = ''; };
    $('#parseTxt', el).onclick = function () {
      var t = $('#pasteTxt', el).value;
      if (!t.trim()) return toast('Paste some text first');
      var d = C.parsePlainText(t);
      if (!d.length) return toast('Could not find holdings in that text');
      openPreview({ drafts: d, source: 'Pasted text' });
    };
  }

  function readAsArrayBuffer(f) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; r.readAsArrayBuffer(f); }); }
  function readAsText(f) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; r.readAsText(f); }); }

  function importFile(f) {
    var name = (f.name || '').toLowerCase();
    toast('Reading ' + (f.name || 'file') + '…');
    var p;
    if (/\.pdf$/.test(name) || f.type === 'application/pdf') p = readPdf(f).then(function (lines) {
      var drafts = C.parsePlainText(lines.join('\n'));
      return { drafts: drafts, source: f.name, rawText: lines.join('\n') };
    });
    else if (/\.(xlsx|xls|xlsm|ods)$/.test(name) || /sheet|excel/.test(f.type)) p = readAsArrayBuffer(f).then(function (buf) {
      var wb = XLSX.read(buf, { type: 'array', cellDates: false });
      var sheets = wb.SheetNames.map(function (n) { return { name: n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' }) }; });
      // choose the sheet that gives the most holdings
      var best = null;
      sheets.forEach(function (s) { var t = C.tableAuto(s.rows); t.sheet = s; if (!best || t.drafts.length > best.drafts.length) best = t; });
      return { drafts: best.drafts, table: best.sheet.rows, headerIdx: best.headerIdx, mapping: best.mapping, source: f.name + ' · ' + best.sheet.name, sheets: sheets };
    });
    else p = readAsText(f).then(function (text) {
      var delim = C.detectDelimiter(text);
      if (delim) {
        var rows = C.parseCSV(text, delim), t = C.tableAuto(rows);
        if (t.drafts.length) return { drafts: t.drafts, table: rows, headerIdx: t.headerIdx, mapping: t.mapping, source: f.name };
      }
      return { drafts: C.parsePlainText(text), source: f.name, rawText: text };
    });
    p.then(function (res) {
      if (!res.drafts.length && !res.table && !res.rawText) return toast('No holdings found in this file');
      openPreview(res);
    }).catch(function (e) { toast('Could not read file: ' + e.message); });
  }

  function readPdf(f) {
    var lib = window.pdfjsLib;
    if (!lib) return Promise.reject(new Error('PDF reader not loaded'));
    lib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    return readAsArrayBuffer(f).then(function (buf) {
      var task = lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false });
      task.onPassword = function (cb, reason) {
        var pw = window.prompt(reason === 2 ? 'Wrong password. Try again (CAS password is usually PAN in caps, or as set by you):' : 'This PDF is password-protected. Enter password (for CAS: usually your PAN in capitals):');
        if (pw === null) { task.destroy(); return; }
        cb(pw);
      };
      return task.promise;
    }).then(function (pdf) {
      var pages = [];
      for (var i = 1; i <= pdf.numPages; i++) pages.push(i);
      return pool(pages, 2, function (n) { return pdf.getPage(n).then(function (pg) { return pg.getTextContent(); }).then(function (tc) { return C.pdfItemsToLines(tc.items); }); })
        .then(function (res) { var all = []; res.forEach(function (r) { if (Array.isArray(r)) all = all.concat(r); }); return all; });
    });
  }

  function openPreview(res) {
    var drafts = res.drafts.map(function (d) { d.include = true; return d; });
    var defaultMember = memberFilter || (S.members[0] && S.members[0].id);
    var FIELDS = [['', '— ignore —'], ['symbol', 'Symbol'], ['name', 'Name'], ['isin', 'ISIN'], ['qty', 'Quantity / units'], ['avg', 'Avg price'], ['invested', 'Invested amount'], ['ltp', 'Current price'], ['value', 'Current value'], ['exchange', 'Exchange'], ['date', 'Date'], ['member', 'Member'], ['position', 'Long/short']];
    openSheet('Review import', function (body, entry) {
      function draw() {
        var x = '<div class="hint" style="margin-bottom:10px">Source: ' + esc(res.source) + ' · ' + drafts.length + ' rows found. Check every row before saving: fix symbols, quantities and prices, untick rows to skip.</div>';
        if (res.sheets && res.sheets.length > 1) {
          x += fld('Sheet', '<select id="p_sheet">' + res.sheets.map(function (s, i) { return '<option value="' + i + '"' + (res.source.indexOf(' · ' + s.name) > 0 ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select>');
        }
        if (res.table && res.headerIdx >= 0) {
          x += '<div class="card"><h3>Column mapping</h3><div class="hint" style="margin-bottom:8px">Detected header row ' + (res.headerIdx + 1) + '. Change any mapping if it looks wrong.</div>';
          x += '<div class="grid2">' + res.table[res.headerIdx].map(function (hd, i) {
            if (String(hd).trim() === '') return '';
            return fld(esc(String(hd).slice(0, 30)), '<select data-col="' + i + '">' + FIELDS.map(function (f) { return '<option value="' + f[0] + '"' + ((res.mapping[i] || '') === f[0] ? ' selected' : '') + '>' + f[1] + '</option>'; }).join('') + '</select>');
          }).join('') + '</div>';
          x += '<div class="field"><label>Header row number</label><input id="p_hrow" type="number" value="' + (res.headerIdx + 1) + '"></div></div>';
        } else if (res.table) {
          x += '<div class="card hint">No header row detected. <button class="btn sm ghost" id="p_sethdr">Use row 1 as header</button></div>';
        }
        var anyMemberCol = drafts.some(function (d) { return d.memberName; });
        x += fld('Save to family member', '<select id="p_member">' + memberOptions(defaultMember) + (anyMemberCol ? '<option value="__file">Use "member" column from file</option>' : '') + '</select>');
        x += '<div class="row" style="gap:8px;margin-bottom:10px;flex-wrap:wrap"><button class="btn sm ghost" id="p_resolve">🔎 Find symbols / scheme codes online</button><button class="btn sm ghost" id="p_addrow">+ Row</button><button class="btn sm ghost" id="p_all">Toggle all</button></div>';
        x += '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>✓</th><th>Type</th><th>Symbol / code</th><th>Name</th><th>Qty / units</th><th>Avg price</th><th>Exch</th><th>Side</th><th>Date</th></tr></thead><tbody>';
        drafts.forEach(function (d, i) {
          x += '<tr class="' + (d.include ? '' : 'off') + '" data-r="' + i + '"><td class="ck"><input type="checkbox" data-k="include"' + (d.include ? ' checked' : '') + '></td>';
          x += '<td><select data-k="type"><option value="stock"' + (d.type === 'stock' ? ' selected' : '') + '>Stock</option><option value="mf"' + (d.type === 'mf' ? ' selected' : '') + '>MF</option></select></td>';
          x += '<td><input data-k="' + (d.type === 'mf' ? 'schemeCode' : 'symbol') + '" value="' + esc(d.type === 'mf' ? (d.schemeCode || '') : d.symbol) + '" placeholder="' + (d.isin ? esc(d.isin) : '') + '" style="min-width:100px"></td>';
          x += '<td><input data-k="name" value="' + esc(d.name) + '" style="min-width:150px"></td>';
          x += '<td><input data-k="qty" type="number" step="any" value="' + esc(d.qty) + '"></td>';
          x += '<td><input data-k="avgPrice" type="number" step="any" value="' + esc(d.avgPrice || '') + '" placeholder="' + (d.ltp ? 'LTP ' + d.ltp : '') + '"></td>';
          x += '<td><select data-k="exchange"><option' + (d.exchange !== 'BSE' ? ' selected' : '') + '>NSE</option><option' + (d.exchange === 'BSE' ? ' selected' : '') + '>BSE</option></select></td>';
          x += '<td><select data-k="position"><option value="long"' + (d.position !== 'short' ? ' selected' : '') + '>Long</option><option value="short"' + (d.position === 'short' ? ' selected' : '') + '>Short</option></select></td>';
          x += '<td><input data-k="date" type="date" value="' + esc(d.date) + '"></td></tr>';
        });
        x += '</tbody></table></div>';
        if (!drafts.length) x += '<div class="card hint">No holding rows recognised automatically.' + (res.rawText ? ' Text extracted from the file is shown below; you can copy lines into the Paste box, or map columns above.' : '') + '</div>';
        if (res.rawText) x += '<details class="card"><summary>Show extracted text</summary><pre style="white-space:pre-wrap;font-size:11px;max-height:300px;overflow:auto">' + esc(res.rawText.slice(0, 20000)) + '</pre></details>';
        var missingAvg = drafts.filter(function (d) { return d.include && !d.avgPrice; }).length;
        if (missingAvg) x += '<p class="hint">' + missingAvg + ' row(s) have no average price (common in CAS statements). Enter your buy price for accurate P&amp;L; otherwise they are saved with avg price 0 and the whole value shows as gain.</p>';
        x += '<br><button class="btn block" id="p_save">Save ' + drafts.filter(function (d) { return d.include; }).length + ' holdings</button>';
        body.innerHTML = x;
        bind();
      }
      function bind() {
        $$('tr[data-r]', body).forEach(function (tr) {
          var d = drafts[+tr.getAttribute('data-r')];
          $$('[data-k]', tr).forEach(function (inpEl) {
            inpEl.onchange = function () {
              var k = inpEl.getAttribute('data-k');
              if (k === 'include') { d.include = inpEl.checked; tr.classList.toggle('off', !d.include); updateCount(); return; }
              d[k] = (k === 'qty' || k === 'avgPrice') ? +inpEl.value : inpEl.value;
              if (k === 'type') draw();
            };
          });
        });
        $$('[data-col]', body).forEach(function (s) { s.onchange = function () { res.mapping[s.getAttribute('data-col')] = s.value; remap(); }; });
        if ($('#p_hrow', body)) $('#p_hrow', body).onchange = function () { var v = Math.max(1, +$('#p_hrow', body).value) - 1; res.headerIdx = v; res.mapping = C.autoMapping(res.table[v] || []); remap(); };
        if ($('#p_sethdr', body)) $('#p_sethdr', body).onclick = function () { res.headerIdx = 0; res.mapping = C.autoMapping(res.table[0] || []); remap(); };
        if ($('#p_sheet', body)) $('#p_sheet', body).onchange = function () {
          var s = res.sheets[+$('#p_sheet', body).value], t = C.tableAuto(s.rows);
          res.table = s.rows; res.headerIdx = t.headerIdx; res.mapping = t.mapping; res.source = res.source.split(' · ')[0] + ' · ' + s.name;
          drafts = t.drafts.map(function (d) { d.include = true; return d; }); draw();
        };
        $('#p_addrow', body).onclick = function () { drafts.push({ include: true, type: 'stock', symbol: '', name: '', qty: 0, avgPrice: 0, exchange: 'NSE', position: 'long', date: '' }); draw(); };
        $('#p_all', body).onclick = function () { var on = !drafts.every(function (d) { return d.include; }); drafts.forEach(function (d) { d.include = on; }); draw(); };
        $('#p_resolve', body).onclick = resolveAll;
        $('#p_save', body).onclick = saveAll;
      }
      function updateCount() { var b = $('#p_save', body); if (b) b.textContent = 'Save ' + drafts.filter(function (d) { return d.include; }).length + ' holdings'; }
      function remap() { drafts = C.tableToDrafts(res.table, res.headerIdx, res.mapping).map(function (d) { d.include = true; return d; }); draw(); }
      function resolveAll() {
        var btn = $('#p_resolve', body); btn.disabled = true; btn.textContent = 'Searching…';
        var todo = drafts.filter(function (d) { return d.include && ((d.type === 'stock' && (!d.symbol || /\s/.test(d.symbol))) || (d.type === 'mf' && !d.schemeCode)); });
        pool(todo, 3, function (d) {
          if (d.type === 'mf') {
            var q = (d.name || '').replace(/\(.*?\)/g, ' ').replace(/[-–]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ');
            return httpGet('https://api.mfapi.in/mf/search?q=' + encodeURIComponent(q)).then(function (t) {
              var r = JSON.parse(t);
              var direct = /direct/i.test(d.name), growth = !/idcw|dividend/i.test(d.name);
              var pick = r.filter(function (x) { return (/direct/i.test(x.schemeName) === direct) && (/growth/i.test(x.schemeName) === growth); })[0] || r[0];
              if (pick) { d.schemeCode = String(pick.schemeCode); d.name = pick.schemeName; }
            });
          }
          var q2 = d.isin || d.name || d.symbol;
          return yahoo('/v1/finance/search?q=' + encodeURIComponent(q2) + '&quotesCount=6&newsCount=0').then(function (t) {
            var r = C.parseYahooSearch(t).filter(function (x) { return /\.(NS|BO)$/.test(x.yahoo); });
            if (!r.length && d.isin && d.name) return yahoo('/v1/finance/search?q=' + encodeURIComponent(d.name.split(' ').slice(0, 3).join(' ')) + '&quotesCount=6&newsCount=0').then(function (t2) { return C.parseYahooSearch(t2).filter(function (x) { return /\.(NS|BO)$/.test(x.yahoo); }); });
            return r;
          }).then(function (r) {
            var pick = r.filter(function (x) { return /\.NS$/.test(x.yahoo); })[0] || r[0];
            if (pick) { d.symbol = pick.symbol; d.exchange = /\.BO$/.test(pick.yahoo) ? 'BSE' : 'NSE'; if (!d.name) d.name = pick.name; }
          });
        }).then(function () {
          var miss = todo.filter(function (d) { return d.type === 'mf' ? !d.schemeCode : !d.symbol; }).length;
          toast(miss ? (todo.length - miss) + ' found, ' + miss + ' need manual entry' : 'All symbols found');
          draw();
        });
      }
      function saveAll() {
        var sel = $('#p_member', body).value, added = 0, skipped = 0;
        drafts.forEach(function (d) {
          if (!d.include) return;
          var memberId = sel;
          if (sel === '__file') {
            var mm = S.members.filter(function (m) { return d.memberName && m.name.toLowerCase() === d.memberName.toLowerCase(); })[0];
            if (!mm && d.memberName) { mm = { id: C.uid(), name: d.memberName, relation: '', color: Charts.PALETTE[S.members.length % 12] }; S.members.push(mm); }
            memberId = mm ? mm.id : defaultMember;
          }
          var qty = +d.qty;
          if (!(qty > 0)) { skipped++; return; }
          if (d.type === 'mf') {
            if (!d.schemeCode) { skipped++; return; }
            S.holdings.push({ id: C.uid(), type: 'mf', memberId: memberId, schemeCode: String(d.schemeCode), name: d.name, units: qty, invested: d.invested || (d.avgPrice ? d.avgPrice * qty : 0), buyDate: d.date || '' });
          } else {
            var sym = C.cleanSymbol(d.symbol);
            if (!sym || /\s/.test(sym)) { skipped++; return; }
            S.holdings.push({ id: C.uid(), type: 'stock', memberId: memberId, symbol: sym, exchange: d.exchange || 'NSE', name: d.name || sym, qty: qty, avgPrice: +d.avgPrice || 0, buyDate: d.date || '', position: d.position === 'short' ? 'short' : 'long' });
          }
          added++;
        });
        save();
        while (sheetStack.length) closeTop();
        toast('Imported ' + added + (skipped ? ', skipped ' + skipped + ' (missing symbol/qty)' : ''));
        setTab('holdings');
        refreshAll();
      }
      draw();
    });
  }

  // ---------------- settings ----------------
  function renderSettings(el) {
    var x = '<div class="section-title">Family members</div><div class="card" style="padding:4px 14px">';
    S.members.forEach(function (m, i) {
      var n = S.holdings.filter(function (h) { return h.memberId === m.id; }).length;
      x += '<div class="list-item" data-edit-member="' + esc(m.id) + '"><div class="avatar" style="background:' + esc(m.color || Charts.PALETTE[i % 12]) + '">' + esc(initials(m.name)) + '</div><div class="grow"><div class="li-title">' + esc(m.name) + '</div><div class="li-sub">' + esc(m.relation || '') + ' · ' + n + ' holdings</div></div><div class="muted">›</div></div>';
    });
    x += '</div><button class="btn ghost block" id="addMember">+ Add family member</button>';
    x += '<div class="section-title">Appearance & data</div><div class="card">';
    x += '<div class="field"><label>Theme</label><div class="seg" id="themeSeg">' + [['auto', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(function (t) { return '<button data-v="' + t[0] + '" class="' + (S.settings.theme === t[0] ? 'on' : '') + '">' + t[1] + '</button>'; }).join('') + '</div></div>';
    x += '<div class="row between" style="padding:6px 0"><div><b>Auto-refresh prices</b><div class="hint">' + (WEB ? 'Every 5 min' : 'Every 60 s') + ' during NSE hours (9:15–15:30 IST, Mon–Fri)</div></div><label class="switch"><input type="checkbox" id="autoRf"' + (S.settings.autoRefresh ? ' checked' : '') + '><span></span></label></div></div>';
    x += '<div class="section-title">Backup</div><div class="card">';
    x += '<button class="btn block" id="exportBtn">Export backup (JSON)</button><br><br><button class="btn ghost block" id="exportCsv">Export holdings (CSV)</button><br><br>';
    x += '<button class="btn ghost block" id="restoreBtn">Restore from backup</button><input type="file" id="restoreIn" accept=".json,application/json,text/*" style="display:none">';
    x += '<p class="hint">Data is stored only on this ' + (WEB ? 'device, in this browser' : 'phone') + '. Export a backup regularly and keep it safe (e.g. in Google Drive).' + (WEB ? ' Clearing site data for this page deletes it.' : '') + '</p></div>';
    if (WEB) {
      x += '<div id="installBox"></div>';
      var nc = window.WebNet.getConfig();
      x += '<div class="section-title">Advanced: data relays</div><div class="card"><details id="netDetails"><summary class="hint" style="cursor:pointer">Browsers block direct calls to Yahoo Finance, Google News and AMFI, so the web app reads them through free public relays. You can point it at your own proxy.</summary><br>';
      x += fld('Custom proxy (tried first)', inp('n_custom', nc.custom, 'text', 'placeholder="https://my-proxy.workers.dev/?url=" autocapitalize="off" spellcheck="false"'));
      x += '<p class="hint" style="margin-top:-6px">Prefix ending in <b>=</b> gets the URL encoded; or use <b>{url}</b> as a placeholder; otherwise the URL is appended as-is.</p>';
      x += fld('Public relay prefix', inp('n_relay', nc.relay, 'text', 'autocapitalize="off" spellcheck="false"'));
      x += fld('News converter prefix (rss2json)', inp('n_rss', nc.rss, 'text', 'autocapitalize="off" spellcheck="false"'));
      x += fld('rss2json API key (optional, raises news limits)', inp('n_key', nc.rssKey, 'text', 'autocapitalize="off" spellcheck="false"'));
      x += '<div class="row"><button class="btn grow" id="n_save" style="flex:1">Save</button><button class="btn ghost" id="n_test" style="flex:1">Test</button><button class="btn ghost" id="n_reset" style="flex:1">Defaults</button></div><div id="n_out" class="hint" style="margin-top:8px"></div></details></div>';
    }
    x += '<div class="section-title">About</div><div class="card"><div class="hint">Family Portfolio 1.0' + (WEB ? ' (web)' : '') + ' · Prices: Yahoo Finance (unofficial, may be delayed up to ~15 min) · MF NAV: mfapi.in / AMFI · News: Google News. For information only, not investment advice.</div><br><button class="btn danger block" id="wipe">Delete all data</button></div>';
    el.innerHTML = x;
    $$('[data-edit-member]', el).forEach(function (n) { n.onclick = function () { memberForm(member(n.getAttribute('data-edit-member'))); }; });
    $('#addMember', el).onclick = function () { memberForm(null); };
    $$('#themeSeg button', el).forEach(function (b) { b.onclick = function () { S.settings.theme = b.getAttribute('data-v'); save(); applyTheme(); renderSettings(el); }; });
    $('#autoRf', el).onchange = function () { S.settings.autoRefresh = this.checked; save(); };
    $('#exportBtn', el).onclick = function () {
      var d = new Date(), name = 'family-portfolio-' + C.isoDate(d) + '.json';
      saveFile(name, 'application/json', JSON.stringify({ app: 'FamilyPortfolio', exportedAt: d.toISOString(), state: S }, null, 2));
    };
    $('#exportCsv', el).onclick = function () {
      var t = C.summarize(S, ctx(), {});
      var lines = [['Member', 'Type', 'Name', 'Symbol/Code', 'Exchange', 'Position', 'Qty/Units', 'Avg price', 'Invested', 'Current value', 'P&L', 'P&L %'].join(',')];
      t.rows.forEach(function (r) {
        var h = r.h;
        lines.push([r.member, C.CLASS_LABEL[r.cls] || r.cls, r.name, h.symbol || h.schemeCode || '', h.exchange || '', h.position || '', h.qty || h.units || '', h.avgPrice || '', r.type === 'stock' ? r.m.exposure.toFixed(2) : r.invested.toFixed(2), (r.type === 'stock' ? r.m.marketValue : r.value).toFixed(2), r.pnl.toFixed(2), r.pnlPct.toFixed(2)].map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','));
      });
      saveFile('family-portfolio-' + C.isoDate(new Date()) + '.csv', 'text/csv', lines.join('\n'));
    };
    $('#restoreBtn', el).onclick = function () { $('#restoreIn', el).click(); };
    $('#restoreIn', el).onchange = function (e) {
      var f = e.target.files[0]; e.target.value = ''; if (!f) return;
      readAsText(f).then(function (t) {
        var obj = JSON.parse(t), err = C.validateBackup(obj);
        if (err) return toast('Invalid backup: ' + err);
        var st = obj.state || obj;
        confirmBox('Replace current data with backup (' + st.members.length + ' members, ' + st.holdings.length + ' holdings)?', function () {
          S = st; S.settings = Object.assign(C.emptyState().settings, S.settings || {}); save(); applyTheme(); toast('Backup restored'); render(); refreshAll({ force: true });
        });
      }).catch(function (e2) { toast('Could not read backup: ' + e2.message); });
    };
    if (WEB) bindWebSettings(el);
    $('#wipe', el).onclick = function () { confirmBox('Delete ALL members and holdings from this ' + (WEB ? 'browser' : 'phone') + '?', function () { S = C.emptyState(); CACHE = { quotes: {}, navs: {}, news: {} }; save(); saveCache(); applyTheme(); render(); toast('All data deleted'); }); };
  }

  // ---------------- web-only settings: install + relays ----------------
  var installEvt = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; renderInstall(); });
  window.addEventListener('appinstalled', function () { installEvt = null; toast('App installed'); renderInstall(); });
  function isStandalone() { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; }
  function renderInstallTop() {
    var b = $('#installTop'); if (!b) return;
    b.hidden = !installEvt || isStandalone();
    b.onclick = function () { var ev = installEvt; if (!ev) return; installEvt = null; ev.prompt(); (ev.userChoice || Promise.resolve()).then(function () { renderInstallTop(); renderInstall(); }); };
  }
  function renderInstall() {
    renderInstallTop();
    var box = $('#installBox'); if (!box) return;
    if (isStandalone()) { box.innerHTML = ''; return; }
    if (installEvt) {
      box.innerHTML = '<div class="card row between"><div><b>Install app</b><div class="hint">Add Family Portfolio to your home screen / desktop. Works offline for viewing.</div></div><button class="btn" id="installBtn" type="button">Install</button></div>';
      $('#installBtn', box).onclick = function () { var ev = installEvt; installEvt = null; ev.prompt(); (ev.userChoice || Promise.resolve()).then(function () { renderInstall(); }); };
    } else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
      box.innerHTML = '<div class="card"><b>Install app</b><div class="hint">In Safari tap Share → Add to Home Screen.</div></div>';
    } else box.innerHTML = '';
  }
  function bindWebSettings(el) {
    renderInstall();
    var g = function (id) { return $('#' + id, el).value.trim(); };
    $('#n_save', el).onclick = function () { window.WebNet.setConfig({ custom: g('n_custom'), relay: g('n_relay'), rss: g('n_rss'), rssKey: g('n_key') }); toast('Relay settings saved'); };
    $('#n_reset', el).onclick = function () { window.WebNet.setConfig({}); renderSettings(el); $('#netDetails').open = true; toast('Defaults restored'); };
    $('#n_test', el).onclick = function () {
      var out = $('#n_out', el); out.innerHTML = 'Testing…';
      window.WebNet.setConfig({ custom: g('n_custom'), relay: g('n_relay'), rss: g('n_rss'), rssKey: g('n_key') });
      var tests = [
        ['Prices (Yahoo)', 'https://query1.finance.yahoo.com/v8/finance/chart/RELIANCE.NS?range=1d&interval=1d', function (t) { return C.parseYahooChart(t).price > 0; }],
        ['MF NAV (mfapi)', 'https://api.mfapi.in/mf/122639/latest', function (t) { return C.parseMfLatest(t).nav > 0; }],
        ['News (Google)', C.newsUrl({ name: 'Reliance Industries' }), function (t) { return parseNewsText(t).length > 0; }]
      ];
      pool(tests, 1, function (tt) {
        var t0 = Date.now();
        return window.WebNet.get(tt[1]).then(function (t) { return (tt[2](t) ? '✅ ' : '⚠️ ') + tt[0] + ' · ' + (Date.now() - t0) + ' ms'; }, function (e) { return '❌ ' + tt[0] + ': ' + e.message; });
      }).then(function (r) { out.innerHTML = r.map(esc).join('<br>'); });
    };
  }

  function memberForm(m) {
    var isNew = !m;
    m = m ? Object.assign({}, m) : { id: C.uid(), name: '', relation: '', color: Charts.PALETTE[S.members.length % 12] };
    openSheet(isNew ? 'Add member' : 'Edit member', function (body) {
      var x = fld('Name', inp('m_name', m.name, 'text', 'placeholder="e.g. Priya"'));
      x += fld('Relation', '<select id="m_rel">' + ['Self', 'Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'HUF', 'Other'].map(function (r) { return '<option' + (m.relation === r ? ' selected' : '') + '>' + r + '</option>'; }).join('') + '</select>');
      x += fld('Colour', '<div class="row" style="flex-wrap:wrap;gap:8px">' + Charts.PALETTE.map(function (c) { return '<button type="button" data-c="' + c + '" style="width:34px;height:34px;border-radius:10px;border:3px solid ' + (m.color === c ? 'var(--text)' : 'transparent') + ';background:' + c + '"></button>'; }).join('') + '</div>');
      x += '<button class="btn block" id="m_save">' + (isNew ? 'Add member' : 'Save') + '</button>';
      if (!isNew && S.members.length > 1) x += '<br><br><button class="btn danger block" id="m_del">Remove member</button>';
      body.innerHTML = x;
      $$('[data-c]', body).forEach(function (b) { b.onclick = function () { m.color = b.getAttribute('data-c'); $$('[data-c]', body).forEach(function (o) { o.style.borderColor = o === b ? 'var(--text)' : 'transparent'; }); }; });
      $('#m_save', body).onclick = function () {
        m.name = $('#m_name', body).value.trim(); m.relation = $('#m_rel', body).value;
        if (!m.name) return toast('Enter a name');
        var i = S.members.findIndex(function (x) { return x.id === m.id; });
        if (i >= 0) S.members[i] = m; else S.members.push(m);
        save(); closeTop(); render(true); toast('Saved');
      };
      if ($('#m_del', body)) $('#m_del', body).onclick = function () {
        var n = S.holdings.filter(function (h) { return h.memberId === m.id; }).length;
        var others = S.members.filter(function (x) { return x.id !== m.id; });
        var go = function (target) {
          S.holdings.forEach(function (h) { if (h.memberId === m.id) h.memberId = target; });
          S.members = others; if (memberFilter === m.id) memberFilter = ''; save(); closeTop(); render(); toast('Member removed');
        };
        if (!n) return confirmBox('Remove ' + m.name + '?', function () { go(others[0].id); });
        picker('Move ' + n + ' holdings of ' + m.name + ' to…', others.map(function (o) { return { label: o.name, value: o.id }; }).concat([{ label: 'Delete those holdings too', value: '__del' }]), function (v) {
          if (v === '__del') { S.holdings = S.holdings.filter(function (h) { return h.memberId !== m.id; }); go(others[0].id); } else go(v);
        });
      };
    });
  }

  // ---------------- file save (native SAF, browser fallback) ----------------
  window.__nativeSaved = function (ok, msg) { toast(ok ? 'Saved ' + (msg || '') : ('Not saved' + (msg ? ': ' + msg : ''))); };
  function saveFile(name, mime, content) {
    if (Bridge && Bridge.saveFile) { Bridge.saveFile(name, mime, content); return; }
    var href = URL.createObjectURL(new Blob([content], { type: mime }));
    var a = document.createElement('a'); a.href = href; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(href); }, 30000);
    toast('Downloaded ' + name);
  }

  // ---------------- member chip ----------------
  function chooseMember() {
    picker('Show portfolio of', [{ label: 'Whole family', value: '', on: !memberFilter }].concat(S.members.map(function (m) { return { label: m.name + (m.relation ? ' (' + m.relation + ')' : ''), value: m.id, on: memberFilter === m.id }; })), function (v) { memberFilter = v; render(); });
  }

  // ---------------- pull to refresh ----------------
  function setupPTR() {
    var startY = null, dist = 0, ptr = $('#ptr');
    document.addEventListener('touchstart', function (e) { if (window.scrollY <= 0 && !sheetStack.length && (tab === 'dashboard' || tab === 'holdings' || tab === 'reports' || tab === 'news')) startY = e.touches[0].clientY; else startY = null; }, { passive: true });
    document.addEventListener('touchmove', function (e) { if (startY === null) return; dist = e.touches[0].clientY - startY; if (dist > 0) ptr.style.height = Math.min(70, dist / 2) + 'px'; }, { passive: true });
    document.addEventListener('touchend', function () {
      if (startY === null) return;
      if (dist > 120) {
        ptr.classList.add('loading'); ptr.style.height = '50px';
        if (tab === 'news') { CACHE.news = {}; renderNews($('#main')); }
        refreshAll({ force: true }).then(function () { ptr.classList.remove('loading'); ptr.style.height = '0'; });
        if (tab === 'news') setTimeout(function () { ptr.classList.remove('loading'); ptr.style.height = '0'; }, 1200);
      } else ptr.style.height = '0';
      startY = null; dist = 0;
    });
  }

  // ---------------- boot ----------------
  function boot() {
    load(); applyTheme();
    $$('#tabbar button').forEach(function (b) { b.onclick = function () { while (sheetStack.length) closeTop(); setTab(b.getAttribute('data-tab')); }; });
    $('#btnRefresh').onclick = function () { if (tab === 'news') { CACHE.news = {}; renderNews($('#main')); } refreshAll({ force: true }); };
    $('#memberChip').onclick = chooseMember;
    if (window.matchMedia) { var mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', applyTheme); }
    setupPTR();
    var wasWide = isWide(), rzT;
    window.addEventListener('resize', function () { clearTimeout(rzT); rzT = setTimeout(function () { var w = isWide(); if (w !== wasWide) { wasWide = w; render(true); } else if (tab === 'dashboard' || tab === 'reports') render(true); }, 200); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && (sheetStack.length || $('.modal-bg'))) window.__onBack(); });
    render();
    var stale = !CACHE.lastRefresh || Date.now() - CACHE.lastRefresh > 60000;
    if (stale) refreshAll();
    setInterval(function () {
      updateHeader();
      if (S.settings.autoRefresh && C.isMarketOpen() && !document.hidden) refreshAll();
    }, 60000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && CACHE.lastRefresh && Date.now() - CACHE.lastRefresh > 60000 && (C.isMarketOpen() || Date.now() - CACHE.lastRefresh > 3600000)) refreshAll();
    });
  }
  window.__app = { state: function () { return S; }, refreshAll: refreshAll, httpGet: httpGet };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();

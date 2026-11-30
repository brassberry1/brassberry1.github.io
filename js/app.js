/* Dugar Portfolio - UI */
(function () {
  'use strict';
  var C = window.Core;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  var STATE_KEY = 'fp_state_v1', CACHE_KEY = 'fp_cache_v1';
  var APP_VERSION = '2.7.9';
  var Bridge = window.AndroidBridge || null;
  // Web build: no native bridge, so HTTP goes through js/net.js (CORS relays, queue, cache)
  var WEB = !(Bridge && Bridge.httpGet) && !!window.WebNet;

  function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function cls(n) { return n > 0 ? 'gain' : (n < 0 ? 'loss' : ''); }
  function sgn(n, f) { return (n > 0 ? '+' : '') + f(n); }

  // ---------------- storage ----------------
  var S, CACHE;
  function load() {
    var raw = null;
    try { raw = localStorage.getItem(STATE_KEY); S = JSON.parse(raw); } catch (e) { S = null; }
    if (!S || !S.members) S = C.emptyState();
    if ((S.version || 1) < 2 && raw) {
      // one-time safety copy of the pre-2.0 data before migrating (persons, folder kinds, holding sources)
      try { if (!localStorage.getItem(STATE_KEY + '_pre2')) localStorage.setItem(STATE_KEY + '_pre2', raw); } catch (e) { }
    }
    if ((S.version || 1) < 3 && raw) {
      // 2.7.0: one-time untouched copy of the 2.6 data before the v3 migration (main names / sub-folders, data style)
      try { if (!localStorage.getItem(STATE_KEY + '_pre27')) localStorage.setItem(STATE_KEY + '_pre27', raw); } catch (e) { }
    }
    S = C.migrate(S);
    // 2.4.0: exit confirmation is enforced for everyone (older 'smart' / 'confirm' / 'exit' choices are retired)
    if ((S.settings.backAsk || 0) < 2 || S.settings.backMode !== 'ask') { S.settings.backAsk = 2; S.settings.backMode = 'ask'; }
    C.setCustomBrokers(S.customBrokers || []);
    S.names = S.names || {}; C.setNameMap(S.names);
    if (S.settings.breadthView === 'color') S.settings.breadthView = 'table';
    // give every portfolio its own colour (older imports reused an 8-colour palette)
    var usedC = {};
    S.members.forEach(function (m, i) {
      if (!m.color || usedC[m.color]) { var free = Charts.PALETTE.filter(function (c) { return !usedC[c]; }); m.color = free[0] || Charts.PALETTE[i % Charts.PALETTE.length]; }
      usedC[m.color] = 1;
    });
    try { CACHE = JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch (e) { CACHE = {}; }
    CACHE.quotes = CACHE.quotes || {}; CACHE.navs = CACHE.navs || {}; CACHE.news = CACHE.news || {};
  }
  function save() {
    try { localStorage.setItem(STATE_KEY, JSON.stringify(S)); }
    catch (e) { toast('Could not save: device storage is full'); }
  }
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
    if (/nseindia\.com\/api\/(quote|NextApi)|getScripHeaderData/.test(url)) return 60000;
    if (/getQouteSearch/.test(url)) return 24 * 3600000;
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
      var q = C.parseYahooChart(t); delete q.series; q.ts = Date.now(); q.src = 'yahoo';
      var old = CACHE.quotes[ys];
      if (old && (old.src === 'nse' || old.src === 'bse') && old.time >= q.time) { q.price = old.price; q.time = old.time; q.src = old.src; q.exCode = old.exCode; q.via = old.via; }
      CACHE.quotes[ys] = q; return q;
    });
  }
  // Web: batch quotes through Yahoo spark (20 symbols per request = Yahoo's max) to stay inside relay rate limits.
  // v7 spark returns full chart meta per symbol (price, prev close, day high/low, volume, 52-week range).
  // Failed batches are retried (2 more rounds); symbols still missing fall back to one chart call each.
  // Symbols that could not be refreshed keep their last known price, flagged stale; never-priced ones count at cost.
  var quoteProgress = null; // {done, total} while a web quote refresh runs
  function applySparkQuote(s, q) {
    var old = CACHE.quotes[s] || {};
    var np = Object.assign({}, q, { ts: Date.now(), src: 'yahoo' });
    if (np.prevClose === undefined || np.prevClose === null) np.prevClose = old.prevClose;
    if ((old.src === 'nse' || old.src === 'bse') && old.time >= (np.time || 0) && isFinite(old.price)) {
      // keep the fresher exchange price; take only the extra market data from Yahoo
      np.price = old.price; np.time = old.time; np.src = old.src; np.ts = old.ts; np.exCode = old.exCode; np.via = old.via;
      if (isFinite(old.dayHigh)) { np.dayHigh = old.dayHigh; np.dayLow = old.dayLow; }
    }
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
  // ---------------- live exchange prices (NSE / BSE), Yahoo as automatic fallback ----------------
  // NSE: www.nseindia.com/api/quote-equity (bot-protected; works through the user's own proxy, usually not via public relays)
  // BSE: api.bseindia.com getScripHeaderData (works via r.jina.ai with a bseindia.com Referer); code lookup cached forever.
  // Through the shared public relay only the biggest holdings get an exchange quote per refresh (relay rate limit);
  // with an own proxy every stock does. Anything that fails keeps the Yahoo price (~15 min delayed).
  var EX = { nseFail: 0, nseDownUntil: 0, nseErr: '', bseErr: '', lastRun: 0, ok: { nse: 0, bse: 0 }, running: false };
  function exSym(h) { return C.cleanSymbol(h.symbol || ''); }
  function isBseScrip(h) { return (h.exchange || 'NSE') === 'BSE' || /^\d{6}$/.test(exSym(h)); }
  // NSE: the new site API (getSymbolData) first, the classic quote-equity API second (the latter is Akamai-blocked on public relays)
  function nseQuote(h) {
    var sym = encodeURIComponent(exSym(h));
    return httpGet('https://www.nseindia.com/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolData&marketType=N&series=EQ&symbol=' + sym).then(function (t) { return C.parseNseQuote(t); })
      .catch(function () { return httpGet('https://www.nseindia.com/api/quote-equity?symbol=' + sym).then(function (t) { return C.parseNseQuote(t); }); });
  }
  function bseCode(h) {
    CACHE.bse = CACHE.bse || {};
    var key = exSym(h);
    if (/^\d{6}$/.test(key)) return Promise.resolve(key);
    if (CACHE.bse[key]) return Promise.resolve(CACHE.bse[key]);
    var q = h.isin || key;
    return httpGet('https://api.bseindia.com/Msource/1D/getQouteSearch.aspx?Type=EQ&text=' + encodeURIComponent(q) + '&flag=site').then(function (t) {
      var code = C.parseBseSearch(t, key, h.isin);
      if (!code) throw new Error('BSE code not found for ' + key);
      CACHE.bse[key] = code; saveCache(); return code;
    });
  }
  function bseQuote(h) {
    return bseCode(h).then(function (code) {
      return httpGet('https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w?Debtflag=&scripcode=' + code + '&seriesid=').then(function (t) {
        var q = C.parseBseHeader(t); q.exCode = code; return q;
      });
    });
  }
  function nseAvailable() { return Date.now() > EX.nseDownUntil; }
  // NSE first for NSE stocks, BSE for BSE scrips (and as the second try for dual-listed NSE stocks)
  function exchangeQuote(h) {
    if (!isBseScrip(h) && nseAvailable()) {
      return nseQuote(h).then(function (q) { EX.nseFail = 0; EX.nseErr = ''; return q; }, function (e) {
        EX.nseFail++; EX.nseErr = e.message;
        if (EX.nseFail >= 2) EX.nseDownUntil = Date.now() + 30 * 60000; // stop hammering a blocked route
        return bseQuote(h);
      });
    }
    return bseQuote(h);
  }
  function applyExchangeQuote(ys, q) {
    var old = CACHE.quotes[ys] || {};
    var nq = Object.assign({}, old, { price: q.price, time: q.time, src: q.src, ts: Date.now(), exCode: q.exCode || old.exCode, via: q.via || '' });
    if (isFinite(q.prevClose)) nq.prevClose = q.prevClose;
    if (isFinite(q.dayHigh)) { nq.dayHigh = q.dayHigh; nq.dayLow = q.dayLow; }
    if (isFinite(q.high52)) { nq.high52 = q.high52; nq.low52 = q.low52; }
    if (!nq.name && q.name) nq.name = q.name;
    delete nq.stale;
    CACHE.quotes[ys] = nq;
  }
  function exchangeBudget() {
    if (!WEB) return 300;
    return window.WebNet.getConfig().custom ? 200 : 10;
  }
  // stocks whose exchange quote is due, biggest value first
  function exchangeDue(force) {
    if (!S.settings.liveExchange) return [];
    var ttl = force ? 30000 : quoteTtl(), seen = {}, list = [];
    C.summarize(S, ctx(), {}).rows.forEach(function (r) {
      if (r.type !== 'stock' || !r.h.symbol) return;
      var ys = C.yahooSymbol(r.h.symbol, r.h.exchange);
      if (seen[ys]) { seen[ys].v += Math.abs(r.m.marketValue || 0); return; }
      seen[ys] = { ys: ys, h: r.h, v: Math.abs(r.m.marketValue || 0) }; list.push(seen[ys]);
    });
    return list.filter(function (x) {
      var q = CACHE.quotes[x.ys];
      return !q || !(q.src === 'nse' || q.src === 'bse') || Date.now() - (q.ts || 0) > ttl;
    }).sort(function (a, b) { return b.v - a.v; }).slice(0, exchangeBudget());
  }
  function refreshExchange(force) {
    var due = exchangeDue(force);
    if (!due.length || EX.running) return Promise.resolve(0);
    EX.running = true; EX.ok = { nse: 0, bse: 0 };
    return pool(due, 2, function (x) {
      return exchangeQuote(x.h).then(function (q) { applyExchangeQuote(x.ys, q); EX.ok[q.src]++; }, function (e) { EX.bseErr = e.message; });
    }).then(function () { EX.running = false; EX.lastRun = Date.now(); saveCache(); return EX.ok.nse + EX.ok.bse; });
  }
  // ---------------- 2.6: live prices with the user's own API keys (Breeze / NSE relay / BSE / custom) ----------------
  // Keys are read from the encrypted vault (only while it is unlocked). Keys are tried in list order; a stock that
  // one key could not price is offered to the next key that covers its person, then to the public NSE/BSE/Yahoo
  // routes as before. One quote per symbol serves every person / folder holding it (the whole family shares keys).
  var LIVE = { running: false, lastRun: 0, ok: 0, fail: 0, byKey: {} };
  function liveKeys() {
    if (!window.Secure || !window.LiveData || !Secure.vault.isUnlocked()) return [];
    try { return Secure.vault.get().keys.filter(LiveData.usable); } catch (e) { return []; }
  }
  function liveDue(force) {
    var keys = liveKeys(); if (!keys.length) return [];
    var ttl = force ? 30000 : quoteTtl(), seen = {}, list = [];
    S.holdings.forEach(function (h) {
      if (h.type !== 'stock' || !h.symbol) return;
      var ys = C.yahooSymbol(h.symbol, h.exchange), p = personOf(h.memberId), pid = p ? p.id : '';
      if (seen[ys]) { if (seen[ys].pids.indexOf(pid) < 0) seen[ys].pids.push(pid); return; }
      seen[ys] = { ys: ys, h: h, pids: [pid], symbol: exSym(h), exchange: isBseScrip(h) ? 'BSE' : 'NSE', isin: h.isin || '' }; list.push(seen[ys]);
    });
    return list.filter(function (x) { var q = CACHE.quotes[x.ys]; return !q || !q.via || Date.now() - (q.ts || 0) > ttl; }).slice(0, 300);
  }
  function refreshLive(force) {
    var keys = liveKeys(), todo = liveDue(force);
    if (!keys.length || !todo.length || LIVE.running) return Promise.resolve(0);
    LIVE.running = true; LIVE.ok = 0; LIVE.fail = 0;
    var ctxL = { bseCode: function (it) { return bseCode(it.h); } }, saves = {};
    var chain = keys.reduce(function (p, k) {
      return p.then(function () {
        var mine = todo.filter(function (it) { return it.pids.some(function (pid) { return LiveData.covers(k, pid); }) && LiveData.supports(k, it); });
        if (!mine.length) return;
        return LiveData.quotes(k, mine, ctxL).then(function (r) {
          var ok = 0, errs = [];
          Object.keys(r.quotes).forEach(function (ys) { applyExchangeQuote(ys, r.quotes[ys]); ok++; });
          Object.keys(r.errors).forEach(function (ys) { errs.push(ys.replace(/\.(NS|BO)$/, '') + ': ' + r.errors[ys]); });
          todo = todo.filter(function (it) { return !r.quotes[it.ys]; });
          LIVE.ok += ok; LIVE.byKey[k.id] = { t: Date.now(), ok: ok, fail: errs.length, err: errs.slice(0, 3).join(' · ') };
          if (Object.keys(r.updates).length) saves[k.id] = r.updates;
        });
      });
    }, Promise.resolve());
    return chain.then(function () {
      LIVE.fail = todo.length;
      var ids = Object.keys(saves);
      if (ids.length && Secure.vault.isUnlocked()) {
        var d = Secure.vault.get();
        d.keys.forEach(function (k) { if (saves[k.id]) Object.assign(k, saves[k.id]); });
        return Secure.vault.put(d).catch(function () { });
      }
    }).then(function () { LIVE.running = false; LIVE.lastRun = Date.now(); saveCache(); return LIVE.ok; }, function (e) { LIVE.running = false; throw e; });
  }
  // "NSE live · 3:41 PM" / "BSE · 27 Nov, 4:00 PM" / "Yahoo ~15m · 3:26 PM"
  function clockIST(ms) {
    if (!ms) return '—';
    var d = new Date(ms), sameDay = istDayKey(ms) === istDayKey(Date.now());
    var o = { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' };
    if (!sameDay) { o.day = 'numeric'; o.month = 'short'; }
    return d.toLocaleString('en-IN', o).replace(/\b(am|pm)\b/, function (x) { return x.toUpperCase(); });
  }
  var VIA_LABEL = { breeze: 'Breeze', custom: 'API', relay: 'relay', direct: '' };
  function srcName(q) { if (!q) return ''; var n = q.src === 'nse' ? 'NSE' : (q.src === 'bse' ? 'BSE' : 'Yahoo'); var v = (q.src === 'nse' || q.src === 'bse') && q.via && VIA_LABEL[q.via] ? ' (' + VIA_LABEL[q.via] + ')' : ''; return n + v; }
  function srcLabel(q) {
    if (!q || !isFinite(q.price)) return '';
    var ex = q.src === 'nse' || q.src === 'bse';
    var fresh = ex && C.isMarketOpen() && Date.now() - (q.time || 0) < 20 * 60000;
    return srcName(q) + (ex ? (fresh ? ' live' : '') : ' ~15m') + ' · ' + clockIST(q.time) + (q.stale ? ' · old' : '');
  }
  function srcTag(q) { var l = srcLabel(q); return l ? '<span class="src src-' + esc(q.src || 'yahoo') + '">' + esc(l) + '</span>' : ''; }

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
    if (!syms.length && !navCodes.length) {
      if (opts.force && !exchangeDue(true).length && !liveDue(true).length) toast('Nothing to refresh');
      else if ((exchangeDue(opts.force).length || liveDue(opts.force).length) && !refreshing) { refreshing = true; $('#btnRefresh').classList.add('spin'); return refreshLive(opts.force).catch(function () { }).then(function () { return refreshExchange(opts.force); }).catch(function () { }).then(function () { refreshing = false; $('#btnRefresh').classList.remove('spin'); saveCache(); render(true); if (opts.force) toast('Live prices updated'); }); }
      return Promise.resolve();
    }
    refreshing = true; $('#btnRefresh').classList.add('spin');
    var errs = 0;
    var onProg = function () { var hs = $('.hero-status'); if (hs && tab === 'dashboard') { hs.innerHTML = priceStatusHtml(C.summarize(S, ctx(), scopeOpts())); $$('[data-act="unpriced"]', hs).forEach(function (n) { n.onclick = showUnpriced; }); } };
    if (WEB) loadIndices(opts.force);
    var p1 = WEB ? fetchQuotesWeb(syms, onProg).then(function (n) { errs += n; }, function () { errs += syms.length; })
      : pool(syms, 4, function (s) { return fetchQuote(s).catch(function () { errs++; }); });
    var p2 = pool(navCodes, 4, function (c) { return fetchNav(c).catch(function () { return 'fail:' + c; }); }).then(function (res) {
      var failed = res.filter(function (r) { return typeof r === 'string'; }).map(function (r) { return r.slice(5); });
      if (failed.length) return fetchAmfi(failed).catch(function () { errs++; });
    });
    // 2.6: your API keys run alongside Yahoo / NAVs (they do not wait for the public relays)
    var p0 = refreshLive(opts.force).then(function (n) { if (n) render(true); }, function () { });
    return Promise.all([p0, p1, p2]).then(function () {
      render(true);
      return refreshExchange(opts.force).catch(function () { });
    }).then(function () {
      CACHE.lastRefresh = Date.now(); saveCache();
      refreshing = false; $('#btnRefresh').classList.remove('spin');
      resolveStockNames().catch(function () { });
      if (opts.force) toast(errs ? ('Updated (' + errs + ' failed' + (WEB ? ', price relay busy – try again in a minute' : '') + ')') : 'Prices updated');
      else if (errs && WEB && !refreshAll._warned) { refreshAll._warned = 1; toast('Some prices could not be loaded (relay busy). Showing last known values.'); }
      render(true);
    });
  }


  // ---------------- readable stock names (ISIN / numeric code -> company name) ----------------
  // Order: name in the import file -> names already resolved on this device (S.names) -> built-in list (Core) ->
  // name from the price quote (Yahoo / NSE / BSE) -> Yahoo search by ISIN / code (network). Results are kept in S.names.
  var nameJob = null;
  function nameKeysOf(h) { return [C.cleanSymbol(h.isin), C.cleanSymbol(h.symbol)].filter(function (k) { return k && C.isCodeLike(k); }); }
  function rememberName(h, name) {
    name = String(name || '').trim();
    if (!name || C.isCodeLike(name)) return false;
    S.names = S.names || {};
    nameKeysOf(h).forEach(function (k) { S.names[k] = name; });
    if (!h.isin && C.isIsin(h.symbol)) h.isin = C.cleanSymbol(h.symbol);
    if (!h.name || C.isCodeLike(h.name) || C.cleanSymbol(h.name) === C.cleanSymbol(h.symbol)) h.name = name;
    return true;
  }
  function resolveStockNames() {
    S.names = S.names || {}; C.setNameMap(S.names);
    var changed = false, todo = [], seen = {};
    S.holdings.forEach(function (h) {
      if (h.type !== 'stock') return;
      // the import file's own name, when it is a real name, is remembered for the codes it came with
      if (h.name && !C.isCodeLike(h.name) && nameKeysOf(h).some(function (k) { return !S.names[k]; })) { nameKeysOf(h).forEach(function (k) { if (!S.names[k]) { S.names[k] = String(h.name).trim(); changed = true; } }); }
      if (!h.name || C.isCodeLike(h.name)) {
        var known = C.knownName(h.isin) || C.knownName(h.symbol);
        var q = CACHE.quotes[C.yahooSymbol(h.symbol, h.exchange)];
        var qn = q && q.name && !C.isCodeLike(q.name) && !/\.(NS|BO)$/i.test(q.name) ? q.name : '';
        if (known || qn) { if (rememberName(h, known || qn)) changed = true; return; }
        var key = nameKeysOf(h)[0];
        if (key && !seen[key]) { seen[key] = 1; todo.push(h); }
      }
    });
    if (changed) save();
    if (!todo.length || nameJob) return Promise.resolve(changed);
    CACHE.nameMiss = CACHE.nameMiss || {};
    todo = todo.filter(function (h) { var t = CACHE.nameMiss[nameKeysOf(h)[0]]; return !t || Date.now() - t > 24 * 3600000; }).slice(0, 15);
    if (!todo.length) return Promise.resolve(changed);
    nameJob = pool(todo, 1, function (h) {
      var key = nameKeysOf(h)[0];
      return yahoo('/v1/finance/search?q=' + encodeURIComponent(key) + '&quotesCount=6&newsCount=0').then(function (t) {
        var r = C.parseYahooSearch(t).filter(function (x) { return /\.(NS|BO)$/.test(x.yahoo) && x.name && !C.isCodeLike(x.name); });
        var pick = r.filter(function (x) { return /\.NS$/.test(x.yahoo); })[0] || r[0];
        if (!pick) throw new Error('not found');
        // every holding with the same code gets the name
        S.holdings.forEach(function (o) { if (o.type === 'stock' && nameKeysOf(o).indexOf(key) >= 0) rememberName(o, pick.name); });
        S.names[key] = pick.name; changed = true;
      }).catch(function () { CACHE.nameMiss[key] = Date.now(); });
    }).then(function () { nameJob = null; saveCache(); if (changed) { save(); render(true); } return changed; });
    return nameJob;
  }

  // ---------------- UI shell ----------------
  var tab = 'dashboard';
  var memberFilter = '';   // one folder (account) id, or ''
  var personFilter = '';   // one person id (all of that person's folders), or ''
  function person(id) { return (S.persons || []).filter(function (p) { return p.id === id; })[0]; }
  function personOf(mid) { var m = member(mid); return m ? person(m.personId) : null; }
  function personFolders(pid) { return S.members.filter(function (m) { return m.personId === pid; }); }
  function scopeIds() { if (memberFilter) return [memberFilter]; if (personFilter) return personFolders(personFilter).map(function (m) { return m.id; }); return null; }
  // 2.6: asset-class view filter ('' = all, 'stock', 'mf', 'fd'), combinable with the person / folder filter.
  // The Stocks, Mutual funds and Fixed deposits screens are one class already, so they ignore it.
  var clsFilter = '';
  var VIEW_CLS = [['', 'All'], ['stock', '📈 Stocks'], ['mf', '🧺 Mutual funds'], ['fd', '🏦 FDs']];
  function viewClsLabel(c) { return ({ stock: 'Stocks', mf: 'Mutual funds', fd: 'FDs', other: 'Other' })[c] || 'All assets'; }
  function clsApplies() { return !!clsFilter && tab !== 'stocks' && tab !== 'mfs' && tab !== 'fds'; }
  function scopeOpts(cardCls) {
    var o = memberFilter ? { memberId: memberFilter } : (personFilter ? { memberIds: scopeIds() } : {});
    var c = cardCls !== undefined && cardCls !== null && cardCls !== 'inherit' ? cardCls : (clsApplies() ? clsFilter : '');
    if (c) o.cls = c;
    return o;
  }
  function setClsFilter(c) { clsFilter = c || ''; if (S.settings.cardCls) S.settings.cardCls = {}; render(); renderDrawerScope(); }
  function inScope(mid) { var ids = scopeIds(); return !ids || ids.indexOf(mid) >= 0; }
  function isScoped() { return !!(memberFilter || personFilter); }
  function scopeName() { var m = member(memberFilter); if (m) return m.name; var p = person(personFilter); return p ? p.name : 'Whole family'; }
  function scopeColor() { var m = member(memberFilter); if (m) return m.color; var p = person(personFilter); return p ? p.color : ''; }
  function setScope(kind, id) { memberFilter = kind === 'folder' ? id : ''; personFilter = kind === 'person' ? id : ''; holdLimit = 150; render(); renderDrawerScope(); }
  function defaultFolderId() { if (memberFilter) return memberFilter; if (personFilter) { var f = personFolders(personFilter)[0]; if (f) return f.id; } return S.members[0] && S.members[0].id; }
  var mainHoldFilter = { cls: 'all', q: '', pnl: '', position: '' };
  var holdFilter = mainHoldFilter; // points at the filter of the list on screen (Holdings, Stocks or Mutual funds)
  var sheetStack = [];

  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.remove('has-btn'); t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }
  // Themes: id -> label, dark base?, status-bar colour, preview swatch [bg, accent, accent2]
  var THEMES = [
    ['auto', 'Classic (as before)', null, '', ['#f4f6fb', '#3d6bff', '#0d1017']],
    // 2.6: four designer themes modelled on the reference screens (gradient cards, ring donuts, glowing charts)
    // 2.7: three 3D themes (layered depth, inner highlights, gradient borders, glowing allocation rings) on every screen
    ['neon3d', 'Neon 3D Dark', true, '#151331', ['#151331', '#ff4fd8', '#6c5cff']],
    ['dialglow', 'Dial Glow', true, '#0a0920', ['#0a0920', '#ff7a45', '#3d8bff']],
    ['lav3d', 'Lavender 3D', false, '#e6e9f7', ['#e6e9f7', '#5b4ee8', '#7b6cff']],
    ['neon', 'Neon pulse', true, '#262537', ['#262537', '#e040d0', '#7c3aed']],
    ['dial', 'Midnight dial', true, '#0b0a24', ['#0b0a24', '#ff6b3d', '#e2448f']],
    ['violet', 'Violet night', true, '#1c1b29', ['#1c1b29', '#3d7dff', '#a855f7']],
    ['softindigo', 'Soft indigo', false, '#e4e9f4', ['#e4e9f4', '#4f46e5', '#6d5dfc']],
    ['light', 'Light', false, '#f4f6fb', ['#f4f6fb', '#3d6bff', '#7c4dff']],
    ['dark', 'Dark', true, '#0d1017', ['#0d1017', '#6b8cff', '#a685ff']],
    ['ocean', 'Ocean', false, '#eef7fb', ['#eef7fb', '#0077b6', '#00b4d8']],
    ['forest', 'Forest', false, '#f1f7f2', ['#f1f7f2', '#2d6a4f', '#52b788']],
    ['sunset', 'Sunset', false, '#fff6ef', ['#fff6ef', '#e85d04', '#f48c06']],
    ['rose', 'Rose', false, '#fdf2f6', ['#fdf2f6', '#d6336c', '#f06595']],
    ['lavender', 'Lavender', false, '#f5f3ff', ['#f5f3ff', '#6d28d9', '#a78bfa']],
    ['sand', 'Sand', false, '#f7f3ea', ['#f7f3ea', '#8a5a2b', '#c08a4e']],
    ['amoled', 'AMOLED black', true, '#000000', ['#000000', '#4d8bff', '#9b6bff']],
    ['midnight', 'Midnight blue', true, '#0b1426', ['#0b1426', '#4cc9f0', '#4361ee']],
    ['emerald', 'Emerald night', true, '#07150f', ['#07150f', '#34d399', '#10b981']],
    ['dracula', 'Dracula', true, '#1e1f29', ['#1e1f29', '#ff79c6', '#bd93f9']],
    ['mocha', 'Mocha', true, '#1c1714', ['#1c1714', '#e0a458', '#c97b4a']],
    // 2.7.9: light fintech mint (charcoal top, mint-to-teal cards) and dark navy with green accent + orange chips
    ['mint', 'Mint', false, '#1f2229', ['#f5f7f8', '#3ee0a1', '#16b8a6']],
    ['navy', 'Midnight', false, '#f3f4f8', ['#f3f4f8', '#13223a', '#1fb07a']]
  ];
  var FX3D = ['neon3d', 'dialglow', 'lav3d'];
  function themeInfo(id) { return THEMES.filter(function (t) { return t[0] === id; })[0] || THEMES[0]; }
  // ---------------- layouts (structure, separate from colour themes) ----------------
  // classic: side menu + full cards (as before) · compact: dense lists, smaller cards and type ·
  // grid: big tile dashboard with quick tiles and a bottom navigation bar (side menu becomes a pop-out everywhere)
  var LAYOUTS = [['classic', 'Classic', 'Side menu, full-size cards (as before)'], ['compact', 'Compact', 'Dense lists, smaller cards and text: more on one screen'], ['grid', 'Cards / grid', 'Big tile dashboard with bottom navigation']];
  function layoutInfo(v) { return LAYOUTS.filter(function (l) { return l[0] === v; })[0] || LAYOUTS[0]; }
  function layoutName() { return layoutInfo(S && S.settings && S.settings.layout)[0]; }
  function isGridLayout() { return layoutName() === 'grid'; }
  function applyLayout() {
    var b = document.body, cur = layoutName();
    LAYOUTS.forEach(function (l) { b.classList.toggle('layout-' + l[0], l[0] === cur); });
    var bn = $('#bottomNav'); if (bn) bn.hidden = cur !== 'grid';
    try { localStorage.setItem('fp_ui_hint', JSON.stringify({ dark: document.documentElement.classList.contains('dark'), theme: document.documentElement.getAttribute('data-theme') || '', layout: cur })); } catch (e) { }
    if (cur !== 'grid' && isWide()) closeDrawer();
    syncBottomNav();
  }
  function syncBottomNav() {
    $$('#bottomNav [data-bn]').forEach(function (b) { var on = b.getAttribute('data-bn') === tab; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  }
  var QUICK_TILES = [['stocks', '📈', 'Stocks'], ['mfs', '🧺', 'Mutual funds'], ['fds', '🏦', 'FDs'], ['holdings', '🗂️', 'All holdings'], ['reports', '📊', 'Reports'], ['analysis', '🧭', 'Analysis'], ['family', '👪', 'Family'], ['profiles', '🪪', 'Profiles'], ['docs', '📁', 'Documents'], ['news', '📰', 'News'], ['import', '⬇️', 'Import'], ['apikeys', '🔑', 'API keys'], ['settings', '⚙️', 'Settings']];
  function quickTilesHtml() {
    return '<div class="qtiles span2">' + QUICK_TILES.map(function (q) { return '<button type="button" class="qtile" data-qt="' + q[0] + '"><span class="qi">' + q[1] + '</span><span>' + esc(q[2]) + '</span></button>'; }).join('') + '</div>';
  }
  // ---------------- "Dugar Family" start-up splash (markup in index.html so it paints before the app loads) ----------------
  function hideSplash(now) {
    var sp = $('#splash'); if (!sp || sp.classList.contains('out')) return;
    var t0 = window.__splashT0 || Date.now(), wait = now ? 0 : Math.max(0, 1500 - (Date.now() - t0));
    clearTimeout(hideSplash._t);
    hideSplash._t = setTimeout(function () { sp.classList.add('out'); setTimeout(function () { if (sp.parentNode) sp.parentNode.removeChild(sp); }, 450); }, wait);
  }
  function applyTheme() {
    applyDataStyle();
    var th = S.settings.theme || 'auto', ti = themeInfo(th);
    var sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var dark = ti[2] === null ? sysDark : ti[2];
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.setAttribute('data-theme', ti[2] === null ? (dark ? 'dark' : 'light') : ti[0]);
    document.documentElement.classList.toggle('fx3d', FX3D.indexOf(ti[0]) >= 0);
    if (document.body) THEMES.forEach(function (t) { document.body.classList.toggle('theme-' + t[0], t[0] === ti[0]); });
    if (Bridge && Bridge.setStatusBar) try { Bridge.setStatusBar(dark); } catch (e) { }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
    meta.setAttribute('content', ti[3] || (dark ? '#0d1017' : '#f4f6fb'));
    if (S) try { localStorage.setItem('fp_ui_hint', JSON.stringify({ dark: dark, theme: document.documentElement.getAttribute('data-theme') || '', layout: layoutName() })); } catch (e) { }
  }
  function ctx() { return { quotes: CACHE.quotes, navs: CACHE.navs }; }
  function member(id) { return S.members.filter(function (m) { return m.id === id; })[0]; }
  function memberColor(id, i) { var m = member(id); return (m && m.color) || Charts.PALETTE[(i || 0) % Charts.PALETTE.length]; }
  function initials(n) { return String(n || '?').split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase(); }
  var CLASS_COLOR = { stock: '#3d6bff', mf: '#00b894', fd: '#fdcb6e', ppf: '#e17055', epf: '#a685ff', nps: '#00cec9', gold: '#f1c40f', bond: '#636e72', realestate: '#fd79a8', crypto: '#ff9f43', other: '#95a5a6' };
  var CLASS_ICON = { stock: '📈', mf: '🧺', fd: '🏦', ppf: '🛡️', epf: '🏢', nps: '👴', gold: '🪙', bond: '📜', realestate: '🏠', crypto: '₿', other: '💼' };

  function updateHeader() {
    var titles = { dashboard: 'Dugar Portfolio', stocks: 'Stocks', mfs: 'Mutual funds', fds: 'Fixed deposits', holdings: 'Holdings', reports: 'Reports', news: 'News', import: 'Import', settings: 'Settings', family: 'Family', analysis: 'Analysis', profiles: 'Profiles', docs: 'Documents', apikeys: 'API keys & live data' };
    $('#tbTitle').textContent = titles[tab] || 'Dugar Portfolio';
    var tbs = $('#tbSub'); if (tbs) tbs.hidden = tab !== 'dashboard';
    document.body.classList.toggle('on-home', tab === 'dashboard');
    document.title = tab !== 'dashboard' && titles[tab] ? titles[tab] + ' · Dugar Portfolio' : 'Dugar Portfolio · Dugar Family Portfolio';
    $('#memberChipLabel').textContent = (personFilter ? '👤 ' : (memberFilter ? '📁 ' : '')) + scopeName() + (clsApplies() ? ' · ' + viewClsLabel(clsFilter) : '');
    $('#memberChip').style.display = (tab === 'dashboard' || tab === 'holdings' || tab === 'stocks' || tab === 'mfs' || tab === 'fds' || tab === 'reports' || tab === 'news' || tab === 'analysis') ? '' : 'none';
    var open = C.isMarketOpen();
    var ms = $('#mktStatus'); ms.textContent = open ? '● Market open' : 'Market closed'; ms.classList.toggle('open', open);
  }

  function render(keepScroll) {
    updateHeader();
    var y = window.scrollY;
    var main = $('#main');
    if (tab === 'dashboard') renderDashboard(main);
    else if (tab === 'holdings') renderHoldings(main);
    else if (tab === 'stocks') renderStocks(main);
    else if (tab === 'mfs') renderMfs(main);
    else if (tab === 'fds') renderFds(main);
    else if (tab === 'reports') renderReports(main);
    else if (tab === 'news') renderNews(main);
    else if (tab === 'import') renderImport(main);
    else if (tab === 'family') renderFamily(main);
    else if (tab === 'analysis') renderAnalysis(main);
    else if (tab === 'profiles') renderProfiles(main);
    else if (tab === 'docs') renderDocs(main);
    else if (tab === 'apikeys') renderApiKeys(main);
    else renderSettings(main);
    if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
    var top = sheetStack[sheetStack.length - 1];
    if (top && top.refresh) top.refresh();
    syncBackGuard();
  }

  var tabHist = [];
  function setTab(t, fromBack) {
    if (!fromBack && t !== tab) { tabHist.push(tab); if (tabHist.length > 30) tabHist.shift(); }
    if (t === 'dashboard') tabHist = [];
    tab = t;
    $$('#tabbar button').forEach(function (b) { var on = b.getAttribute('data-tab') === t; b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    var main = $('#main'); main.classList.remove('fade-in'); void main.offsetWidth; main.classList.add('fade-in');
    syncBottomNav();
    render();
    if (S.settings.sidePanel) renderSidePanel();
  }

  // ---------------- shared UI helpers (tables, bars, treemap, heat) ----------------
  var A = window.Analytics;
  function isWide() { return !!(window.matchMedia && window.matchMedia('(min-width: 1000px)').matches); }
  function isDark() { return document.documentElement.classList.contains('dark'); }
  function applyDataStyle() { document.documentElement.setAttribute('data-style', S && S.settings.dataStyle === 'column' ? 'column' : 'heat'); }
  function heatBg(pct, cap) {
    if (dataStyle() === 'column') return '';
    if (pct === null || pct === undefined || isNaN(pct) || !pct) return '';
    var a = Math.min(1, Math.abs(pct) / (cap || 5)); a = 0.08 + a * 0.32;
    return 'background:' + (pct > 0 ? 'rgba(16,163,94,' : 'rgba(224,56,74,') + a.toFixed(2) + ')';
  }
  // 2.7.9: folder / person rows tinted by overall return (heat style only): green gain, red loss, min alpha .10, full at ~100%
  function retTint(pct) {
    if (dataStyle() !== 'heat' || pct === null || pct === undefined || !isFinite(pct) || !pct) return '';
    var a = 0.10 + Math.min(1, Math.abs(pct) / 100) * 0.30;
    return ' style="background:' + (pct > 0 ? 'rgba(16,163,94,' : 'rgba(224,56,74,') + a.toFixed(2) + ')"';
  }
  function tintCls(pct) { return dataStyle() === 'heat' && isFinite(pct) && pct ? ' ret-tint' : ''; }
  function fmtPctCell(v, cap) { return '<td class="num" style="' + heatBg(v, cap) + '"><span class="' + cls(v) + '">' + C.fmtPct(v) + '</span></td>'; }
  function money(v) { return C.fmtINR(v, 0); }
  function moneyS(v) { return sgn(v, function (x) { return C.fmtINR(x, 0); }); }
  function istDayKey(ms) { return new Date((ms || Date.now()) + 5.5 * 3600000).toISOString().slice(0, 10); }
  function fmtDay(ms) { return ms ? new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—'; }
  function fmtTime(ms) { return ms ? new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—'; }
  function memberDot(id) { var m = member(id); return '<i class="dot" style="background:' + esc((m && m.color) || '#999') + '"></i>'; }
  function priceTag(src) { if (src === 'manual') return ' <span class="badge" title="No market price: value per share set by you">YOUR VALUE</span>'; if (src === 'file') return ' <span class="badge" title="Price from the imported statement">STATEMENT PRICE</span>'; return src === 'cost' ? ' <span class="badge warn" title="No price loaded: valued at cost">AT COST</span>' : (src === 'stale' ? ' <span class="badge" title="Latest refresh failed: last known price">LAST KNOWN</span>' : ''); }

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
    var sortable = cols.filter(function (c) { return c.v; });
    var h = sortable.length > 1 ? '<div class="tbl-sort"><button type="button" class="chip" data-tsort="' + esc(id) + '">⇅ ' + stripTags(col.label) + (st.dir === 'asc' ? ' ↑' : ' ↓') + '</button></div>' : '';
    h += '<div class="tbl-wrap cardwrap"><table class="tbl cardify" data-tbl="' + esc(id) + '"><thead><tr>';
    cols.forEach(function (c) { h += '<th class="' + (c.num ? 'num ' : '') + (c.hideSm ? 'hide-sm ' : '') + (c.v ? 'sortable' : '') + (st.k === c.k ? ' on' : '') + '"' + (c.v ? ' data-sort="' + c.k + '"' : '') + '>' + c.label + (st.k === c.k ? (st.dir === 'asc' ? ' ▲' : ' ▼') : '') + '</th>'; });
    h += '</tr></thead><tbody>';
    if (!list.length) h += '<tr><td colspan="' + cols.length + '" class="muted" style="text-align:center;padding:18px">' + esc(opts.empty || 'Nothing to show') + '</td></tr>';
    list.forEach(function (it) {
      var attr = opts.rowAttr ? opts.rowAttr(it) : '';
      h += '<tr' + attr + '>' + cols.map(function (c) { var td = c.td(it).replace(/^<td/, '<td data-label="' + esc(stripTags(c.label)) + '"'); return c.hideSm ? td.replace(/^<td( class=")?/, function (m0, q) { return q ? '<td class="hide-sm ' : '<td class="hide-sm"'; }) : td; }).join('') + '</tr>';
    });
    if (opts.foot) { var fi = 0; h += '<tr class="tfoot">' + opts.foot.replace(/<td/g, function () { var c = cols[fi++]; return c ? '<td data-label="' + esc(stripTags(c.label)) + '"' : '<td'; }) + '</tr>'; }
    return h + '</tbody></table></div>';
  }
  function stripTags(s) { var d = document.createElement('div'); d.innerHTML = String(s); return d.textContent; }
  function bindTables(el, rerender) {
    $$('[data-tsort]', el).forEach(function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-tsort'), st = TSORT[id], tbl = $('table[data-tbl="' + id + '"]', el); if (!tbl) return;
        var opts = $$('th[data-sort]', tbl).map(function (th) { var k = th.getAttribute('data-sort'); return { label: th.textContent.replace(/ [▲▼]$/, '') + (st.k === k ? (st.dir === 'asc' ? '  ↑ (tap to flip)' : '  ↓ (tap to flip)') : ''), value: k, on: st.k === k }; });
        picker('Sort by', opts, function (k) { if (st.k === k) st.dir = st.dir === 'asc' ? 'desc' : 'asc'; else { st.k = k; st.dir = 'desc'; } rerender(); });
      };
    });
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
    var h = S.holdings.filter(function (x) { return x.type === 'stock' && C.yahooSymbol(x.symbol, x.exchange) === ys && inScope(x.memberId); })[0] ||
      S.holdings.filter(function (x) { return x.type === 'stock' && C.yahooSymbol(x.symbol, x.exchange) === ys; })[0];
    if (h) openStockSheet(h.id);
  }
  function stockNameTd(a) {
    var nm = a.name && a.name !== a.label ? a.name : '', code = a.isin && C.isCodeLike(a.symbol) ? a.isin : (C.isCodeLike(a.symbol) ? C.cleanSymbol(a.symbol) : '');
    return '<td class="nm"><b>' + esc(a.label || a.symbol) + '</b>' + priceTag(a.priceSource) + '<small>' + esc([nm, code].filter(Boolean).join(' · ')) + (a.memberIds && a.memberIds.length && !memberFilter ? ' · ' + a.memberIds.map(memberDot).join('') : '') + '</small></td>';
  }
  function barsHtml(items, fmt) {
    var max = Math.max.apply(null, items.map(function (i) { return Math.abs(i.value); }).concat([1]));
    return '<div class="bars">' + items.map(function (i) {
      return '<div class="bar-row"' + (i.attr || '') + '><div class="bar-lbl" title="' + esc(i.label) + '">' + (i.dot || '') + esc(i.label) + '</div><div class="bar-track"><div class="bar-fill" style="width:' + Math.max(1, Math.abs(i.value) / max * 100).toFixed(1) + '%;background:' + esc(i.color || 'var(--accent)') + '"></div></div><div class="bar-v">' + (fmt || C.fmtShort)(i.value) + (i.sub ? '<small>' + i.sub + '</small>' : '') + '</div></div>';
    }).join('') + '</div>';
  }
  // Treemap: tile size = value, colour = % change (today's by default; cap = % for full colour).
  // items: {ys (stock) | hid (holding) | pid (person), label, value, pct}
  function drawTreemap(box, items, cap) {
    if (!box) return;
    var tkey = box.id || '';
    if (dataStyle(tkey ? 'tm:' + tkey : '') === 'column') return drawColumns(box, items, cap);
    box.classList.remove('as-cols');
    var W = box.clientWidth || 320, big = box.classList.contains('big'), H = Math.max(big ? 320 : 220, Math.min(big ? 640 : 460, Math.round(W * (big ? 0.6 : 0.55))));
    if (box.classList.contains('fam-tm')) H = Math.max(140, Math.min(240, Math.round(W * 0.32)));
    box.style.height = H + 'px';
    var rects = A.squarify(items, W, H), dark = isDark();
    box.innerHTML = rects.map(function (r) {
      var it = r.item, big = r.w > 64 && r.h > 34;
      var key = it.pid ? ' data-tpid="' + esc(it.pid) + '"' : (it.hid ? ' data-thid="' + esc(it.hid) + '"' : ' data-sym="' + esc(it.ys) + '"');
      return '<div class="tm-cell"' + key + ' title="' + esc(it.label + ' ' + C.fmtPct(it.pct) + ' · ' + C.fmtShort(it.value)) + '" style="left:' + r.x.toFixed(1) + 'px;top:' + r.y.toFixed(1) + 'px;width:' + Math.max(0, r.w - 2).toFixed(1) + 'px;height:' + Math.max(0, r.h - 2).toFixed(1) + 'px;background:' + A.heatColor(it.pct, cap || 4, dark) + '">' +
        (big ? '<b>' + esc(it.label) + '</b><span>' + C.fmtPct(it.pct) + '</span>' : (r.w > 34 && r.h > 16 ? '<b class="s">' + esc(it.label) + '</b>' : '')) + '</div>';
    }).join('');
    $$('.tm-cell', box).forEach(function (c) { c.onclick = function () { var pid = c.getAttribute('data-tpid'), hid = c.getAttribute('data-thid'); if (pid) setScope('person', pid); else if (hid) openHolding(hid); else openStockBySym(c.getAttribute('data-sym')); }; });
    if (tkey && rects.length) {
      var fb = document.createElement('button'); fb.type = 'button'; fb.className = 'tm-flip'; fb.title = 'Show as columns here'; fb.textContent = '📊';
      fb.onclick = function (e) { e.stopPropagation(); styleOverride['tm:' + tkey] = 'column'; drawTreemap(box, items, cap); };
      box.appendChild(fb);
    }
  }
  // 2.7 Column style: the same items as sorted bar columns (length = % change, label + value), tap opens the same thing.
  function drawColumns(box, items, cap) {
    var list = items.filter(function (it) { return it && it.value > 0; }).slice().sort(function (a, b) { return (isFinite(b.pct) ? b.pct : -1e9) - (isFinite(a.pct) ? a.pct : -1e9); });
    var max = list.reduce(function (m, it) { return isFinite(it.pct) ? Math.max(m, Math.abs(it.pct)) : m; }, 0) || (cap || 4);
    box.classList.add('as-cols'); box.style.height = 'auto';
    var tkey = box.id ? 'tm:' + box.id : '';
    box.innerHTML = '<div class="cols-head"><span>' + list.length + ' · sorted by % change</span>' + (tkey ? '<button type="button" class="cols-flip" title="Show as heatmap here">🔥 Heat</button>' : '') + '</div><div class="cols-list">' + list.map(function (it) {
      var key = it.pid ? ' data-tpid="' + esc(it.pid) + '"' : (it.hid ? ' data-thid="' + esc(it.hid) + '"' : ' data-sym="' + esc(it.ys) + '"');
      var p = isFinite(it.pct) ? it.pct : 0, w = Math.min(100, Math.abs(p) / max * 100);
      return '<div class="col-row tm-cell"' + key + '><span class="cr-l">' + esc(it.label) + '<small>' + C.fmtShort(it.value) + '</small></span><span class="cr-bar"><i class="' + (p >= 0 ? 'up' : 'dn') + '" style="width:' + Math.max(2, w).toFixed(1) + '%"></i></span><b class="cr-v ' + cls(p) + '">' + (isFinite(it.pct) ? C.fmtPct(it.pct) : '—') + '</b></div>';
    }).join('') + '</div>';
    $$('.tm-cell', box).forEach(function (c) { c.onclick = function () { var pid = c.getAttribute('data-tpid'), hid = c.getAttribute('data-thid'); if (pid) setScope('person', pid); else if (hid) openHolding(hid); else openStockBySym(c.getAttribute('data-sym')); }; });
    var fl = $('.cols-flip', box); if (fl) fl.onclick = function (e) { e.stopPropagation(); styleOverride[tkey] = 'heat'; box.classList.remove('as-cols'); drawTreemap(box, items, cap); };
  }
  function treemapItems(rows, n) {
    var agg = A.aggregateStocks(rows, CACHE.quotes, CACHE.stats);
    return agg.filter(function (a) { return a.value > 0; }).sort(function (a, b) { return b.value - a.value; }).slice(0, n || 60)
      .map(function (a) { return { ys: a.ys, label: a.label || a.symbol, value: a.value, pct: a.priceSource === 'cost' ? NaN : a.dayPct }; });
  }
  function priceStatusHtml(t, compact) {
    var x = '';
    if (quoteProgress) x += '<div class="pstat">⏳ Loading prices ' + quoteProgress.done + ' / ' + quoteProgress.total + '<div class="prog"><i style="width:' + (quoteProgress.total ? quoteProgress.done / quoteProgress.total * 100 : 0).toFixed(0) + '%"></i></div></div>';
    if (t.unpriced) x += '<button class="pstat warn" data-act="unpriced" type="button">⚠️ ' + t.unpriced + ' holding' + (t.unpriced > 1 ? 's' : '') + ' without live price · counted at cost (' + C.fmtShort(t.unpricedValue) + ')</button>';
    if (t.stale) x += '<button class="pstat" data-act="unpriced" type="button">🕘 ' + t.stale + ' at last known price (latest refresh failed)</button>';
    if (EX.running || LIVE.running) x += '<div class="pstat">⚡ Fetching live NSE / BSE prices' + (LIVE.running ? ' with your API keys' : '') + '…</div>';
    else if (window.Secure && Secure.vault.exists() && !Secure.vault.isUnlocked() && S.settings.liveKeysHint !== false) x += '<button class="pstat" data-act="unlockkeys" type="button">🔑 API keys locked: tap to unlock for live prices</button>';
    if (!compact) x += '<div class="pstat muted">' + priceMixText() + (CACHE.lastRefresh ? ' · updated ' + fmtTime(CACHE.lastRefresh) : '') + '</div>';
    return x;
  }
  function priceMixText() {
    var n = { nse: 0, bse: 0, yahoo: 0 }, seen = {}, keyed = 0;
    S.holdings.forEach(function (h) {
      if (h.type !== 'stock' || !h.symbol) return;
      var ys = C.yahooSymbol(h.symbol, h.exchange); if (seen[ys]) return; seen[ys] = 1;
      var q = CACHE.quotes[ys]; if (q && isFinite(q.price)) { n[q.src === 'nse' || q.src === 'bse' ? q.src : 'yahoo']++; if (q.via && (q.src === 'nse' || q.src === 'bse')) keyed++; }
    });
    var parts = [];
    if (n.nse) parts.push(n.nse + ' NSE live');
    if (n.bse) parts.push(n.bse + ' BSE live');
    if (n.yahoo) parts.push(n.yahoo + ' Yahoo (~15 min delayed)');
    if (keyed) parts.push(keyed + ' via your API keys');
    return 'Prices: ' + (parts.length ? parts.join(' · ') : 'NSE / BSE, fallback Yahoo');
  }
  function showUnpriced() {
    var t = C.summarize(S, ctx(), scopeOpts());
    var rows = t.rows.filter(function (r) { return r.type === 'stock' && r.m.priceSource !== 'live'; });
    openSheet('Holdings without live price', function (body) {
      var x = '<div class="card"><p class="hint">These are counted in net worth at <b>cost</b> (no price ever loaded) or at their <b>last known price</b> (latest refresh failed). Pull to refresh or tap ⟳ to retry; check the symbol if one never loads.</p>';
      x += tableHtml('unp', [
        { k: 'n', label: 'Holding', v: function (r) { return r.name; }, td: function (r) { return '<td class="nm"><b>' + esc(r.type === 'stock' ? C.stockLabel(r.h) : r.h.symbol) + '</b>' + priceTag(r.m.priceSource) + '<small>' + esc(r.member) + '</small></td>'; } },
        { k: 'v', label: 'Counted at', num: 1, v: function (r) { return r.value; }, td: function (r) { return '<td class="num">' + money(r.value) + '</td>'; } },
        { k: 't', label: 'Price time', v: function (r) { return r.m.priceTime || 0; }, td: function (r) { return '<td>' + (r.m.priceTime ? fmtTime(r.m.priceTime) : '—') + '</td>'; } }
      ], rows, { rowAttr: function (r) { return ' data-id="' + esc(r.id) + '"'; }, empty: 'All holdings have live prices.' });
      body.innerHTML = x + '</div>'; bindTables(body, function () { closeTop(); showUnpriced(); });
    });
  }

  // ---------------- dashboard ----------------
  function renderDashboard(el) {
    var t = C.summarize(S, ctx(), scopeOpts());
    var sc = scopeColor();
    var h = '<div class="dgrid">' + heroBannerHtml();
    h += '<div class="card hero span2" style="' + (sc ? 'background:linear-gradient(135deg,' + esc(sc) + ',var(--accent2))' : '') + '"><div class="lbl">' + esc(isScoped() ? scopeName() + ' · net worth' : 'Family net worth') + (clsApplies() ? ' · ' + esc(viewClsLabel(clsFilter)) + ' only' : '') + (personFilter ? ' · ' + personFolders(personFilter).length + ' folders' : '') + '</div>';
    h += '<div class="big">' + C.fmtINR(t.value, 0) + '</div>';
    h += '<div class="grid3"><div><small>Invested</small><b>' + C.fmtShort(t.invested) + '</b></div>';
    h += '<div><small>Total P&amp;L</small><b>' + sgn(t.pnl, C.fmtShort) + '</b><small>' + C.fmtPct(t.pnlPct) + '</small></div>';
    h += '<div><small>Today</small><b>' + sgn(t.dayChange, C.fmtShort) + '</b><small>' + C.fmtPct(t.dayChangePct) + '</small></div></div>';
    (function () { var sp = classSplit(t), parts = [['stock', 'Stocks'], ['mf', 'MF'], ['fd', 'FD'], ['other', 'Other']].filter(function (k) { return Math.abs(sp[k[0]]) >= 1; }); if (parts.length > 1) h += '<div class="nw-split">' + parts.map(function (k) { return '<div><small>' + k[1] + '</small><b>' + C.fmtShort(sp[k[0]]) + '</b></div>'; }).join('') + '</div>'; })();
    if (S.holdings.length) h += '<div class="ret-lbl">Returns · ' + esc(isScoped() ? scopeName() : 'whole family') + '</div>' + heroReturnsHtml(t.rows);
    h += '<div class="hero-status">' + priceStatusHtml(t) + '</div></div>';
    h += reminderCardHtml();

    if (!S.holdings.length) {
      h += '<div class="card empty span2"><div class="em">👋</div><b>Welcome to Dugar Portfolio</b><p>Set up persons and their folders (Angel One, Zerodha, MF, FD…) in Family, then import statements or add holdings manually.</p>';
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
    h += '<div class="kpi k1 tap" data-kpi="holdings" role="button" tabindex="0"><small>Holdings</small><b>' + t.rows.length + '</b><span>' + (memberFilter ? 'in this folder' : (personFilter ? personFolders(personFilter).length + ' folders' : S.members.length + ' folders')) + '</span></div>';
    h += '<div class="kpi k2 tap" data-kpi="profit" role="button" tabindex="0"><small>In profit</small><b>' + inProfit + ' / ' + t.rows.length + '</b><span>' + (t.rows.length ? Math.round(inProfit / t.rows.length * 100) : 0) + '% of holdings</span></div>';
    h += '<div class="kpi k3 tap" data-kpi="breadth" role="button" tabindex="0"><small>Advances / declines</small><b><span class="up">' + up + '</span> / <span class="dn">' + dn + '</span></b><span>stocks today</span></div>';
    var dv = divIncome();
    h += '<div class="kpi k4 tap" data-kpi="dividends" role="button" tabindex="0"><small>Dividends (12 m)</small><b>' + (dv ? C.fmtShort(isScoped() ? scopeIds().reduce(function (a, id) { return a + (dv.byMember[id] || 0); }, 0) : dv.total) : '—') + '</b><span>' + (dv ? 'estimated, NSE ex-dates' : 'open Reports to load') + '</span></div>';
    h += '</div>';

    if (isGridLayout()) h += quickTilesHtml();
    h += indicesCard('span2');
    // allocation by portfolio / class (2.6: each card has its own Stocks / Mutual funds / FDs chips)
    var clsItems = Object.keys(t.byClass).map(function (k) { return { label: C.CLASS_LABEL[k] || k, value: t.byClass[k], color: CLASS_COLOR[k] || '#999' }; }).filter(function (x) { return isFinite(x.value) && x.value > 0; }).sort(function (a, b) { return b.value - a.value; });
    var tMem = null, memItems = [];
    if (!memberFilter) {
      tMem = cardSummary('mem', t);
      memItems = S.members.map(function (m, i) { return { label: m.name, value: tMem.byMember[m.name] || 0, color: m.color || Charts.PALETTE[i % Charts.PALETTE.length], id: m.id }; }).filter(function (x) { return x.value > 0; }).sort(function (a, b) { return b.value - a.value; });
      if (tMem.byMember.Unassigned) memItems.push({ label: 'Unassigned', value: tMem.byMember.Unassigned, color: '#999' });
      h += '<div class="card alloc-card"><h3>Allocation by ' + (personFilter ? 'folder' : 'folder (account)') + clsTitle('mem') + '</h3>' + clsChipsHtml('mem') + (memItems.length ? '<div class="donut-wrap"><canvas id="dMem"></canvas>' + legend(memItems) + '</div>' : '<div class="muted small">No ' + esc(viewClsLabel(cardCls('mem')).toLowerCase()) + ' in this view.</div>') + '</div>';
    }
    if (clsItems.length > 1 || memberFilter || clsItems.some(function (c) { return c.label === C.CLASS_LABEL.fd; })) h += '<div class="card alloc-card"><h3>Asset allocation' + (clsApplies() ? ' · ' + esc(viewClsLabel(clsFilter)) : '') + '</h3><div class="donut-wrap"><canvas id="dClass"></canvas>' + legend(clsItems) + '</div></div>';
    var tAl = cardSummary('alloc', t), aggAl = tAl === t ? agg : A.aggregateStocks(tAl.rows, CACHE.quotes, CACHE.stats).sort(function (a, b) { return b.value - a.value; });
    var allocItems = dashAllocItems(tAl, aggAl);
    var unclassN = (dashAlloc === 'sector' || dashAlloc === 'industry') ? aggAl.filter(function (a) { return !sectorOf(a.ys, a.symbol); }).length : 0;
    h += '<div class="card alloc-card"><h3>Allocation · ' + esc((DASH_ALLOC.filter(function (d) { return d[0] === dashAlloc; })[0] || DASH_ALLOC[0])[1]) + clsTitle('alloc') + '</h3>' + clsChipsHtml('alloc') + '<div class="chips an-tabs" id="dAllocTabs">' + DASH_ALLOC.map(function (d) { return '<button type="button" class="chip' + (dashAlloc === d[0] ? ' on' : '') + '" data-dal="' + d[0] + '">' + d[1] + '</button>'; }).join('') + '</div>' +
      (allocItems.length ? '<div class="donut-wrap"><canvas id="dAlloc"></canvas>' + legend(allocItems.slice(0, 12)) + '</div>' : '<div class="muted small">' + (dashAlloc === 'sector' || dashAlloc === 'industry' ? (secJob ? 'Loading sector data…' : 'Nothing in this view.') : 'Nothing to show.') + '</div>') +
      '<div class="row gap wrap mt"><button type="button" class="btn ghost sm" data-act="analysis">Full analysis ›</button>' + ((dashAlloc === 'sector' || dashAlloc === 'industry') && aggAl.length ? '<button type="button" class="btn ghost sm" data-act="setsector">✎ Set a stock\'s sector' + (unclassN ? ' (' + unclassN + ' unclassified)' : '') + '</button>' : '') + '</div></div>';
    // top holdings: stocks (all folders combined), funds by scheme, FDs, and the rest
    var tTop = cardSummary('top', t), topCls = cardCls('top');
    var topStocks = topHoldingItems(tTop, tTop === t ? agg : null).slice(0, 10).map(function (a, i) { a.color = Charts.PALETTE[i % Charts.PALETTE.length]; a.sub = (a.value / (tTop.value || 1) * 100).toFixed(1) + '%'; return a; });
    h += '<div class="card alloc-card"><h3>Top holdings by value' + clsTitle('top') + '</h3>' + clsChipsHtml('top') + (topStocks.length ? barsHtml(topStocks) : '<div class="muted small">No ' + esc(viewClsLabel(topCls).toLowerCase()) + ' in this view.</div>') + '</div>';
    // heatmap
    h += heatCardHtml('tmap');
    if (!isScoped()) { h += familyHeatHtml(); h += personReturnsCardHtml(); }
    // portfolios
    if (!isScoped()) h += personsCardHtml(t);
    if (!memberFilter) {
      h += '<div class="card"><h3>' + (personFilter ? esc(scopeName()) + ' · folders' : 'Folders / accounts') + '</h3>';
      S.members.filter(function (m) { return inScope(m.id); }).map(function (m) { return { m: m, t: C.summarize(S, ctx(), { memberId: m.id }) }; }).sort(function (a, b) { return b.t.value - a.t.value; }).forEach(function (x) {
        var m = x.m, mt = x.t;
        h += '<div class="list-item' + tintCls(mt.pnlPct) + '" data-report="' + esc(m.id) + '"' + retTint(mt.pnlPct) + '><div class="avatar" style="background:' + esc(m.color || '#999') + '">' + esc(initials(m.name)) + '</div>';
        h += '<div class="grow"><div class="li-title">' + esc(m.name) + '</div><div class="li-sub">' + (personFilter ? '' : esc((person(m.personId) || {}).name || '') + ' · ') + mt.rows.length + ' holdings · <span class="' + cls(mt.dayChange) + '">' + sgn(mt.dayChange, C.fmtShort) + ' today</span>' + (mt.unpriced ? ' · <span class="warn-t">' + mt.unpriced + ' at cost</span>' : '') + '</div>';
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
        h += '<div class="mv" data-sym="' + esc(a.ys) + '" style="' + heatBg(a.dayPct, 6) + '"><b>' + esc(a.label || a.symbol) + '</b><span>' + C.fmtINR(a.price) + '</span><span class="' + cls(a.dayPct) + '">' + C.fmtPct(a.dayPct) + '</span></div>';
      });
      h += '</div><button class="btn ghost sm" data-act="reports">All reports ›</button></div>';
    }
    // insights
    var ins = A.insights(S, ctxFull(), Object.assign(scopeOpts(), { events: evList(), dividends: dv })).slice(0, 6);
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
    if ($('#dAlloc')) Charts.donut($('#dAlloc'), allocItems.slice(0, 12), { size: 120 });
    $$('[data-ccls]', el).forEach(function (b) { b.onclick = function () { var k = b.parentNode.getAttribute('data-ccard'); S.settings.cardCls = S.settings.cardCls || {}; S.settings.cardCls[k] = b.getAttribute('data-ccls'); save(); render(true); }; });
    $$('[data-act="setsector"]', el).forEach(function (b) { b.onclick = function () { setSectorFlow(aggAl); }; });
    $$('[data-dal]', el).forEach(function (b) { b.onclick = function () { dashAlloc = b.getAttribute('data-dal'); S.settings.dashAlloc = dashAlloc; save(); render(true); }; });
    $$('[data-act="analysis"]', el).forEach(function (b) { b.onclick = function () { anSec = { sector: 'sector', industry: 'industry', person: 'mix', broker: 'mix', fdbank: 'fd' }[dashAlloc] || 'sector'; setTab('analysis'); }; });
    if ($('#dMem')) Charts.donut($('#dMem'), memItems, { size: 130 });
    bindHeatCard(el, 'tmap', t.rows);
    drawFamilyHeat(el);
    bindCommon(el);
    $$('[data-report]', el).forEach(function (n) { n.onclick = function () { openPortfolioReport(n.getAttribute('data-report')); }; });
    $$('[data-person]', el).forEach(function (n) { n.onclick = function () { openPerson(n.getAttribute('data-person')); }; });
    $$('[data-sym]', el).forEach(function (n) { if (!n.classList.contains('tm-cell')) n.onclick = function () { openStockBySym(n.getAttribute('data-sym')); }; });
    $$('[data-topid]', el).forEach(function (n) { n.onclick = function () { openHolding(n.getAttribute('data-topid')); }; });
    $$('[data-act="unpriced"]', el).forEach(function (n) { n.onclick = showUnpriced; });
    $$('[data-act="reports"]', el).forEach(function (n) { n.onclick = function () { setTab('reports'); }; });
    $$('[data-act="remset"]', el).forEach(function (n) { n.onclick = openReminderSettings; });
    $$('[data-qt]', el).forEach(function (n) { n.onclick = function () { setTab(n.getAttribute('data-qt')); }; });
    $$('[data-kpi]', el).forEach(function (n) {
      var go = function () {
        var k = n.getAttribute('data-kpi');
        if (k === 'holdings') { mainHoldFilter.pnl = ''; setTab('holdings'); }
        else if (k === 'profit') { mainHoldFilter.pnl = 'gain'; setTab('holdings'); }
        else if (k === 'breadth') openBreadth();
        else openDividends();
      };
      n.onclick = go; n.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    });
    ensureEvents(); loadIndices();
    clearTimeout(renderDashboard._rt); renderDashboard._rt = setTimeout(function () { if (Date.now() - (renderDashboard._st || 0) > 10 * 60000) { renderDashboard._st = Date.now(); ensureStats(); } ensureMfRefs(); }, 1200);
  }

  // ---------------- advances / declines detail ----------------
  // 2.7: global data style (Settings › Appearance): 'heat' = heatmap tiles / coloured % cells, 'column' = bar columns + plain tables.
  // A local toggle on a screen overrides it only until the app is reopened (styleOverride, not saved).
  var styleOverride = {};
  function dataStyle(key) { var o = key && styleOverride[key]; return o || (S.settings.dataStyle === 'column' ? 'column' : 'heat'); }
  function breadthView() { return dataStyle('breadth') === 'heat' ? 'heat' : 'table'; }
  function openBreadth() {
    openSheet('Advances / declines · ' + scopeName(), function (body, entry) {
      function draw() {
        var t = C.summarize(S, ctx(), scopeOpts());
        var agg = A.aggregateStocks(t.rows, CACHE.quotes, CACHE.stats).filter(function (a) { return a.priceSource !== 'cost' && a.hasPrice && isFinite(a.dayPct); });
        var adv = agg.filter(function (a) { return a.dayPct > 0; }).sort(function (a, b) { return b.dayPct - a.dayPct; });
        var dec = agg.filter(function (a) { return a.dayPct < 0; }).sort(function (a, b) { return a.dayPct - b.dayPct; });
        var unch = agg.length - adv.length - dec.length;
        var sum = function (l) { return l.reduce(function (s, a) { return s + (a.dayChange || 0); }, 0); };
        var mode = breadthView();
        var x = '<div class="br-sum"><div class="br-box up"><small>Advances</small><b>' + adv.length + '</b><span>' + moneyS(sum(adv)) + ' today</span></div>' +
          '<div class="br-box dn"><small>Declines</small><b>' + dec.length + '</b><span>' + moneyS(sum(dec)) + ' today</span></div>' +
          '<div class="br-box"><small>Unchanged</small><b>' + unch + '</b><span>' + agg.length + ' priced stocks</span></div></div>';
        if (agg.length) {
          var tot = adv.length + dec.length || 1;
          x += '<div class="br-bar"><i class="up" style="width:' + (adv.length / tot * 100).toFixed(1) + '%"></i><i class="dn" style="width:' + (dec.length / tot * 100).toFixed(1) + '%"></i></div>';
        }
        x += '<div class="seg br-seg" id="brSeg"><button type="button" data-v="heat" class="' + (mode === 'heat' ? 'on' : '') + '">🔥 Heatmap</button><button type="button" data-v="table" class="' + (mode === 'table' ? 'on' : '') + '">📋 Column list</button></div>';
        function section(title, list, id) {
          var s = '<div class="section-title">' + title + ' (' + list.length + ')</div>';
          if (!list.length) return s + '<div class="muted small">None right now.</div>';
          if (mode === 'heat') return s + '<div class="treemap" id="' + id + '"></div>';
          return s + '<div class="tbl-wrap br-wrap"><table class="tbl br-tbl"><thead><tr><th>Stock</th><th class="num">LTP</th><th class="num">Prev close</th><th class="num">% chg</th><th class="num">₹ chg / sh</th><th class="num">Qty</th><th class="num">Your ₹ chg</th></tr></thead><tbody>' + list.map(function (a) {
            var per = isFinite(a.prevClose) && a.prevClose ? a.price - a.prevClose : (a.qty ? (a.dayChange || 0) / a.qty : 0);
            return '<tr class="br-tile" data-sym="' + esc(a.ys) + '"><td><b>' + esc(a.label || a.symbol) + '</b></td><td class="num">' + C.fmtNum(a.price, 2) + '</td><td class="num">' + (isFinite(a.prevClose) ? C.fmtNum(a.prevClose, 2) : '—') + '</td><td class="num" style="' + heatBg(a.dayPct, 5) + '"><b class="' + cls(a.dayPct) + '">' + C.fmtPct(a.dayPct) + '</b></td><td class="num ' + cls(per) + '">' + (per >= 0 ? '+' : '') + C.fmtNum(per, 2) + '</td><td class="num">' + C.fmtNum(a.qty, 0) + '</td><td class="num"><b class="' + cls(a.dayChange) + '">' + moneyS(a.dayChange || 0) + '</b></td></tr>';
          }).join('') + '<tr class="br-tot"><td colspan="6"><b>Total</b></td><td class="num"><b class="' + cls(sum(list)) + '">' + moneyS(sum(list)) + '</b></td></tr></tbody></table></div>';
        }
        x += section('📈 Advances', adv, 'brAdv') + section('📉 Declines', dec, 'brDec');
        if (!agg.length) x += '<p class="hint">No live prices yet. Pull down or tap ⟳ to refresh prices.</p>';
        x += '<p class="hint mt">Colour = today\'s % change' + (mode === 'heat' ? ', tile size = holding value' : '') + '. Tap a stock for details. Default comes from Settings › Appearance › Data style (Heat / Column).</p>';
        body.innerHTML = x;
        var toItems = function (l) { return l.filter(function (a) { return a.value > 0; }).map(function (a) { return { ys: a.ys, label: a.label || a.symbol, value: a.value, pct: a.dayPct }; }); };
        if (mode === 'heat') { drawTreemap($('#brAdv', body), toItems(adv)); drawTreemap($('#brDec', body), toItems(dec)); }
        $$('.br-tile', body).forEach(function (n) { n.onclick = function () { openStockBySym(n.getAttribute('data-sym')); }; });
        $$('#brSeg button', body).forEach(function (b) { b.onclick = function () { styleOverride.breadth = b.getAttribute('data-v') === 'heat' ? 'heat' : 'column'; draw(); }; });
      }
      entry.refresh = draw; draw();
    });
  }

  // ---------------- dividends earned, by share ----------------
  function openDividends() {
    openSheet('Dividends earned · ' + scopeName(), function (body, entry) {
      function draw() {
        var dv = divIncome();
        if (!dv) {
          body.innerHTML = '<div class="card soft"><b>Loading NSE dividend calendar…</b><p class="hint">This takes a few seconds the first time.</p></div>';
          ensureEvents().then(function () { if (divIncome()) draw(); else body.innerHTML = '<p class="hint">Could not load the NSE corporate calendar right now. Try again in a minute.</p>'; }, function () { body.innerHTML = '<p class="hint">Could not load the NSE corporate calendar right now. Try again in a minute.</p>'; });
          return;
        }
        var ids = scopeIds();
        var items = dv.items.filter(function (i) { return !ids || ids.indexOf(i.memberId) >= 0; });
        var by = {}, list = [], total = 0;
        items.forEach(function (i) {
          var k = String(i.sym).toUpperCase(), g = by[k];
          if (!g) { g = by[k] = { sym: i.sym, amount: 0, payouts: {}, events: [], holders: {} }; list.push(g); }
          g.amount += i.amount; total += i.amount; g.payouts[i.date + '|' + i.perShare] = 1; g.events.push(i);
          var m = member(i.memberId); g.holders[m ? m.name : 'Unassigned'] = (g.holders[m ? m.name : 'Unassigned'] || 0) + i.amount;
        });
        list.sort(function (a, b) { return b.amount - a.amount; });
        var x = '<div class="card hero" style="margin-bottom:12px"><div class="lbl">Dividends earned · last 12 months</div><div class="big">' + C.fmtINR(total, 0) + '</div><div class="hero-status"><div class="pstat">' + list.length + ' paying share' + (list.length === 1 ? '' : 's') + ' · ' + items.length + ' credits</div></div></div>';
        if (!list.length) x += '<p class="hint">None of these holdings had an NSE dividend ex-date in the last 12 months.</p>';
        else {
          var max = list[0].amount || 1;
          x += '<div class="section-title">By share</div>';
          x += list.map(function (g) {
            var evs = {}; g.events.forEach(function (e) { var k = e.date + '|' + e.perShare; (evs[k] = evs[k] || { date: e.date, perShare: e.perShare, qty: 0, amount: 0 }); evs[k].qty += e.qty; evs[k].amount += e.amount; });
            var evl = Object.keys(evs).map(function (k) { return evs[k]; }).sort(function (a, b) { return b.date - a.date; });
            var holders = Object.keys(g.holders).sort(function (a, b) { return g.holders[b] - g.holders[a]; });
            return '<details class="dv-row"><summary><div class="grow"><div class="li-title">💰 ' + esc(g.sym) + ' <span class="muted small">' + evl.length + ' payout' + (evl.length === 1 ? '' : 's') + '</span></div><div class="mini-bar"><i style="width:' + (g.amount / max * 100).toFixed(1) + '%;background:var(--gain)"></i></div></div><div class="li-right"><b class="gain">' + C.fmtINR(g.amount, 0) + '</b><span class="muted">' + (total ? (g.amount / total * 100).toFixed(1) : 0) + '%</span></div></summary>' +
              '<div class="dv-detail">' + evl.map(function (e) { return '<div class="dv-ev"><span>' + fmtDay(e.date) + '</span><span>₹' + C.fmtNum(e.perShare, 2) + ' × ' + C.fmtNum(e.qty, 0) + ' sh</span><b>' + C.fmtINR(e.amount, 0) + '</b></div>'; }).join('') +
              (holders.length > 1 || isScoped() === false ? '<div class="hint">' + holders.map(function (h) { return esc(h) + ': ' + C.fmtINR(g.holders[h], 0); }).join(' · ') + '</div>' : '') +
              '<button class="btn ghost sm" type="button" data-dvsym="' + esc(g.sym) + '">Open ' + esc(g.sym) + ' ›</button></div></details>';
          }).join('');
        }
        x += '<p class="hint mt">Estimate = current quantity × dividend per share for every NSE ex-date in the last 12 months (assumes the shares were held on the ex-date; BSE-only stocks not included).</p>';
        body.innerHTML = x;
        $$('[data-dvsym]', body).forEach(function (b) { b.onclick = function () { var s0 = b.getAttribute('data-dvsym'); var h = S.holdings.filter(function (q) { return q.type === 'stock' && String(q.symbol).toUpperCase() === String(s0).toUpperCase(); })[0]; if (h) openStockSheet(h.id); }; });
      }
      entry.refresh = draw; draw();
    });
  }

  // ---------------- app updates (web) ----------------
  var updateInfo = null; // {version, notes} when a newer build is on the server
  function verNewer(a, b) { a = String(a || '0').split('.').map(Number); b = String(b || '0').split('.').map(Number); for (var i = 0; i < 3; i++) { if ((a[i] || 0) > (b[i] || 0)) return true; if ((a[i] || 0) < (b[i] || 0)) return false; } return false; }
  function checkForUpdate(manual) {
    if (location.protocol === 'file:') { if (manual) toast('Updates work on the installed web app'); return Promise.resolve(false); }
    if (manual) toast('Checking for updates…');
    return fetch('version.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (v) {
      try { localStorage.setItem('fp_upd_check', String(Date.now())); } catch (e) { }
      if (v && verNewer(v.version, APP_VERSION)) { updateInfo = v; renderUpdateBadge(); if (manual) openUpdateSheet(); else toast('Update ' + v.version + ' available · Menu › Update'); return true; }
      updateInfo = null; renderUpdateBadge();
      if (manual) toast('You have the latest version (' + APP_VERSION + ')');
      return false;
    }).catch(function () { if (manual) toast('Could not check for updates (offline?)'); return false; });
  }
  function applyUpdate() {
    toast('Updating…');
    var done = false, finish = function () { if (done) return; done = true; allowUnload = true; location.reload(); };
    var wipe = function () {
      var p = window.caches ? caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k.indexOf('fp-web-') === 0; }).map(function (k) { return caches.delete(k); })); }) : Promise.resolve();
      return p.catch(function () { });
    };
    if (!('serviceWorker' in navigator)) return wipe().then(finish);
    navigator.serviceWorker.addEventListener('controllerchange', finish);
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) return wipe().then(finish);
      if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      return reg.update().then(function () {
        var w = reg.installing || reg.waiting;
        if (w) { w.postMessage({ type: 'SKIP_WAITING' }); setTimeout(function () { wipe().then(finish); }, 8000); }
        else wipe().then(finish); // same service worker: drop the cached shell so the reload pulls fresh files
      });
    }).catch(function () { wipe().then(finish); });
  }
  function openUpdateSheet() {
    openSheet('App update', function (body) {
      var x = '<div class="install-hero"><img src="icons/icon-192.png" alt=""><div><b>Installed: ' + APP_VERSION + '</b><div class="hint">' + (updateInfo ? 'New version ' + esc(updateInfo.version) + ' is ready' : 'You are on the latest version') + '</div></div></div>';
      if (updateInfo) {
        // only the versions newer than the one installed, newest first
        var groups = (updateInfo.history || []).filter(function (h) { return h && verNewer(h.version, APP_VERSION) && h.notes && h.notes.length; });
        if (!groups.length && updateInfo.notes && updateInfo.notes.length) groups = [{ version: updateInfo.version, notes: updateInfo.notes }];
        if (groups.length) x += '<div class="card soft"><b>What\'s new</b>' + groups.map(function (h) { return (groups.length > 1 ? '<div class="upd-ver">' + esc(h.version) + '</div>' : '') + '<ul class="upd-notes">' + h.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>'; }).join('') + '</div>';
      }
      x += updateInfo ? '<button class="btn block" id="u_go" type="button">⬇ Update now</button><p class="hint">Your portfolio, profiles and documents stay on this device; only the app files are refreshed.</p>' : '<button class="btn ghost block" id="u_chk" type="button">🔄 Check again</button>';
      body.innerHTML = x;
      var g = $('#u_go', body); if (g) g.onclick = applyUpdate;
      var c = $('#u_chk', body); if (c) c.onclick = function () { closeTop(); checkForUpdate(true); };
    }, '', { size: 'form' });
  }
  function renderUpdateBadge() {
    var b = $('#drawerUpdate'); if (b) { b.textContent = updateInfo ? '⬇ Update to ' + updateInfo.version : '🔄 Check for updates'; b.classList.toggle('has-upd', !!updateInfo); }
    var t = $('#updDot'); if (t) t.hidden = !updateInfo;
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
    var qk = A.periodRefs().qeKey;
    var syms = stockSymbols().filter(function (s) { var st = CACHE.stats[s]; return force || !st || istDayKey(st.ts) !== today || st.qeKey !== qk || !('firstTrade' in st); });
    if (!syms.length) return Promise.resolve();
    var batches = []; for (var i = 0; i < syms.length; i += 20) batches.push(syms.slice(i, i + 20));
    var done = 0; statsProgress = { done: 0, total: syms.length };
    function upd() { var p = $('#statsProg'); if (p) { p.querySelector('i').style.width = (statsProgress.done / statsProgress.total * 100).toFixed(0) + '%'; p.querySelector('span').textContent = statsProgress.done + ' / ' + statsProgress.total; } }
    function round(list) {
      var failed = [];
      return pool(list, 2, function (b) {
        return yahoo('/v7/finance/spark?symbols=' + b.map(encodeURIComponent).join(',') + '&range=max&interval=1mo').then(function (t) {
          var m = A.parseSparkStats(t);
          b.forEach(function (s) { var st = m[s]; if (st) { CACHE.stats[s] = { ts: Date.now(), ath: st.ath, atl: st.atl, athClose: st.athClose, atlClose: st.atlClose, athDate: st.athDate, atlDate: st.atlDate, high52: st.high52, low52: st.low52, yeClose: st.yeClose, qeClose: st.qeClose, yeKey: st.yeKey, qeKey: st.qeKey, firstTrade: st.firstTrade || 0, listClose: st.listClose, m1Close: st.m1Close }; } });
          done += b.length; statsProgress.done = Math.min(done, syms.length); upd();
        }, function () { failed.push(b); });
      }).then(function () { return failed; });
    }
    statsJob = round(batches).then(function (f) { return f.length ? round(f) : f; }).then(function () {
      saveCache(); statsJob = null; statsProgress = null;
      if (tab === 'reports' || tab === 'dashboard' || tab === 'stocks') render(true);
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
    var t = C.summarize(S, ctx(), scopeOpts());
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
      $$('.idx-box').forEach(function (b) { b.innerHTML = indicesInner(); bindIndexTiles(b); });
    });
    return idxJob;
  }
  // Index heatmap: same colour scale and tile look as the advances / declines heatmap (green / red, intensity = % change).
  // Benchmarks first, then sector indices sorted by today's move. Tap a tile for its level and previous close.
  var IDX_BENCH = { '^NSEI': 1, '^BSESN': 1, '^NSEBANK': 1, '^CNX100': 1, '^NSEMDCP50': 1, 'NIFTY_MIDCAP_100.NS': 1, '^CNXSC': 1, '^INDIAVIX': 1 };
  var IDX_CAP = 2; // indices move less than single stocks: full colour at ±2%
  function indexRows() {
    var c = CACHE.indices; if (!c || !c.q) return [];
    return INDICES.map(function (i) {
      var q = c.q[i[0]]; if (!q || !isFinite(q.price)) return null;
      return { sym: i[0], name: i[1], price: q.price, prevClose: q.prevClose, pct: q.prevClose ? (q.price - q.prevClose) / q.prevClose * 100 : NaN, bench: !!IDX_BENCH[i[0]], vix: i[0] === '^INDIAVIX' };
    }).filter(Boolean);
  }
  function indexTile(r, dark) {
    // VIX up = more fear, so it is coloured inversely
    var colPct = r.vix ? -r.pct : r.pct;
    return '<button type="button" class="idx-tile' + (r.bench ? ' bench' : '') + '" data-idx="' + esc(r.sym) + '" style="background:' + A.heatColor(colPct, IDX_CAP, dark) + '" title="' + esc(r.name + ' ' + C.fmtPct(r.pct) + (r.vix ? ' (volatility: up = more fear)' : '')) + '">' +
      '<b>' + esc(r.name) + '</b><span class="lv">' + C.fmtNum(r.price, 2) + '</span><span class="p">' + C.fmtPct(r.pct) + '</span></button>';
  }
  function indicesInner() {
    var c = CACHE.indices;
    if (!c || !c.q) return '<div class="muted small">Loading indices…</div>';
    var dark = isDark(), rows = indexRows();
    if (!rows.length) return '<div class="muted small">Indices unavailable right now' + (c.err ? ' (' + esc(c.err) + ')' : '') + '.</div>';
    var bench = rows.filter(function (r) { return r.bench; }), sect = rows.filter(function (r) { return !r.bench; }).sort(function (a, b) { return (isFinite(b.pct) ? b.pct : -99) - (isFinite(a.pct) ? a.pct : -99); });
    var nonVix = rows.filter(function (r) { return !r.vix && isFinite(r.pct); }), up = nonVix.filter(function (r) { return r.pct > 0; }).length, dn = nonVix.filter(function (r) { return r.pct < 0; }).length;
    var x = '<div class="idx-sum"><span class="up">▲ ' + up + ' up</span><span class="dn">▼ ' + dn + ' down</span>' + (nonVix.length - up - dn ? '<span>' + (nonVix.length - up - dn) + ' flat</span>' : '') + '</div>';
    x += '<div class="idx-heat bench">' + bench.map(function (r) { return indexTile(r, dark); }).join('') + '</div>';
    if (sect.length) x += '<div class="idx-sub">Sectors</div><div class="idx-heat">' + sect.map(function (r) { return indexTile(r, dark); }).join('') + '</div>';
    x += '<div class="heat-legend"><span>-' + IDX_CAP + '%</span><i></i><span>+' + IDX_CAP + '%</span></div>';
    x += '<div class="hint" style="margin-top:4px">Yahoo Finance, may be delayed · ' + fmtTime(c.ts) + (c.err ? ' · last refresh failed' : '') + ' · India VIX coloured inversely (up = more fear)</div>';
    return x;
  }
  function bindIndexTiles(root) {
    $$('.idx-tile', root || document).forEach(function (b) {
      b.onclick = function () {
        var r = indexRows().filter(function (x) { return x.sym === b.getAttribute('data-idx'); })[0]; if (!r) return;
        toast(r.name + ' ' + C.fmtNum(r.price, 2) + ' · ' + C.fmtPct(r.pct) + (isFinite(r.prevClose) ? ' · prev close ' + C.fmtNum(r.prevClose, 2) : ''));
      };
    });
  }
  function indicesCard(extraCls) { return '<div class="card idx-card ' + (extraCls || '') + '"><h3>Market indices · today <span class="muted small">heatmap</span></h3><div class="idx-box">' + indicesInner() + '</div></div>'; }

  // ---------------- reports tab ----------------
  var rpSec = 'summary';
  var RP_SECTIONS = [['summary', 'Portfolios'], ['heatmaps', 'Heatmaps'], ['movers', 'Gainers / losers'], ['volume', 'Volume'], ['dayrange', 'Day high / low'], ['w52', '52-week'], ['ath', 'All-time high / low'], ['nonperf', 'Non-performers'], ['biggest', 'Biggest holdings'], ['events', 'Events & dividends'], ['share', 'Shareholding'], ['newlist', '🆕 New listings'], ['nottrading', '💤 Not trading'], ['insights', 'Insights']];
  function stockCols(extra, base) {
    var cols = [{ k: 'sym', label: 'Stock', v: function (a) { return a.label || a.symbol; }, td: stockNameTd },
      { k: 'ltp', label: 'Price', num: 1, v: function (a) { return a.price; }, td: function (a) { return '<td class="num">' + (a.hasPrice ? C.fmtINR(a.price) + '<small>' + srcTag(CACHE.quotes[a.ys]) + '</small>' : '—') + '</td>'; } },
      { k: 'day', label: 'Today', num: 1, v: function (a) { return a.dayPct; }, td: function (a) { return fmtPctCell(a.dayPct, 5); } }];
    cols = cols.concat(extra || []);
    if (base !== false) cols.push({ k: 'val', label: 'Value', num: 1, hideSm: 1, v: function (a) { return a.value; }, td: function (a) { return '<td class="num">' + money(a.value) + '</td>'; } },
      { k: 'pnlp', label: 'P&amp;L %', num: 1, hideSm: 1, v: function (a) { return a.pnlPct; }, td: function (a) { return fmtPctCell(a.pnlPct, 50); } });
    return cols;
  }
  function symAttr(a) { return ' data-sym="' + esc(a.ys) + '"'; }
  function renderReports(el) {
    var t = C.summarize(S, ctx(), scopeOpts());
    var R = A.buildReports(t.rows, CACHE.quotes, CACHE.stats || {}, 15);
    var stocksN = R.stocks.length, statsN = R.stocks.filter(function (a) { return CACHE.stats && CACHE.stats[a.ys]; }).length;
    var x = '<div class="chips rp-chips">' + RP_SECTIONS.map(function (s) { return '<button class="chip' + (rpSec === s[0] ? ' on' : '') + '" data-rp="' + s[0] + '">' + s[1] + '</button>'; }).join('') + '</div>';
    x += '<div class="rp-status">' + priceStatusHtml(t, true);
    if (statsProgress) x += '<div class="pstat" id="statsProg">📈 Loading 52-week / all-time data <span>' + statsProgress.done + ' / ' + statsProgress.total + '</span><div class="prog"><i style="width:' + (statsProgress.done / statsProgress.total * 100).toFixed(0) + '%"></i></div></div>';
    x += '<div class="pstat muted">' + stocksN + ' stocks' + (isScoped() ? ' in ' + esc(scopeName()) : ' across ' + S.members.length + ' folders') + ' · ' + priceMixText() + ' · ATH/ATL: ' + statsN + '/' + stocksN + ' loaded</div></div>';
    var sec = rpSec, body = '';
    var rr = function () { renderReports(el); };
    if (sec === 'summary') {
      var P0 = A.portfolioTable(S, ctx()), P = P0.filter(function (p) { return inScope(p.id); });
      P.total = isScoped() ? { name: 'Total', count: t.rows.length, invested: t.invested, value: t.value, pnl: t.pnl, pnlPct: t.pnlPct, day: t.dayChange, dayPct: t.dayChangePct } : P0.total;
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
      body = '<div class="card wide"><h3>My holdings heatmap <span class="muted small">size = current value · colour = today\'s % change' + (isScoped() ? ' · ' + esc(scopeName()) : ' · whole family (use the filter above)') + '</span></h3><div class="treemap big" id="rpTmap"></div>' +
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
      var nc = [{ k: 'sym', label: 'Stock', v: function (a) { return a.label || a.symbol; }, td: stockNameTd },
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
    else if (sec === 'newlist') body = newListingsCard(R);
    else if (sec === 'nottrading') body = notTradingCard(t);
    else if (sec === 'insights') {
      var ins = A.insights(S, ctxFull(), Object.assign(scopeOpts(), { events: evList(), dividends: divIncome() }));
      body = '<div class="card wide"><h3>Insights <span class="badge">rule-based · not investment advice</span></h3>' + (ins.length ? ins.map(insightHtml).join('') : '<div class="muted">No flags right now.</div>') + '</div>';
      if (!memberFilter) S.members.filter(function (m) { return inScope(m.id); }).forEach(function (m) {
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
    $$('[data-act="ntopen"]', el).forEach(function (n) { n.onclick = function () { openNotTrading(); }; });
    if ($('#rpTmap', el)) drawTreemap($('#rpTmap', el), treemapItems(t.rows, 150));
    ensureStats(); ensureEvents(); if (sec === 'heatmaps') loadIndices();
    if (sec === 'nottrading') ensureVol();
  }

  // ================= 2.7.9: new listings report =================
  function newListingsCard(R) {
    var list = A.newListings(R.stocks, CACHE.stats || {});
    var loading = statsProgress || R.stocks.some(function (a) { var st = (CACHE.stats || {})[a.ys]; return !st || !('firstTrade' in st); });
    var cols = [{ k: 'sym', label: 'Stock', v: function (a) { return a.label || a.symbol; }, td: stockNameTd },
      { k: 'ld', label: 'Listed on', v: function (a) { return a.listedOn; }, td: function (a) { return '<td>' + fmtDay(a.listedOn) + '</td>'; } },
      { k: 'lp', label: 'Listing price <small>(first month close)</small>', num: 1, hideSm: 1, v: function (a) { return a.listPrice; }, td: function (a) { return '<td class="num">' + (a.listPrice > 0 ? C.fmtNum(a.listPrice) : '—') + '</td>'; } },
      { k: 'cp', label: 'Current price', num: 1, v: function (a) { return a.price; }, td: function (a) { return '<td class="num">' + C.fmtNum(a.price) + '</td>'; } },
      { k: 'm1', label: '1-month %', num: 1, hideSm: 1, v: function (a) { return a.m1Ret; }, td: function (a) { return fmtPctCell(a.m1Ret, 20); } },
      { k: 'sl', label: 'Since listing %', num: 1, v: function (a) { return a.sinceList; }, td: function (a) { return fmtPctCell(a.sinceList, 60); } },
      { k: 'yr', label: 'Your return %', num: 1, v: function (a) { return a.yourRet; }, td: function (a) { return fmtPctCell(a.yourRet, 60); } }];
    return '<div class="card wide"><h3>🆕 New listings in your portfolio <span class="muted small">last 12 months · ' + list.length + '</span></h3>' +
      tableHtml('newl', cols, list, { sort: 'ld', rowAttr: symAttr, empty: loading ? 'Loading listing dates…' : 'None of your stocks listed in the last 12 months' }) +
      '<p class="hint">Listed on = first trade date on Yahoo Finance. Listing price is the <b>first month\'s closing price</b> (approximate: the actual issue / listing-day price can differ). 1-month % compares today\'s price with the previous monthly close. Your return % is against your average buy price. A stock that changed its symbol (merger, demerger, re-listing) can show a recent first trade date.</p></div>';
  }

  // ================= 2.7.9: "Not trading" virtual folder =================
  // Held stocks with no price ever found, no trade for 90 days, or zero volume over 3 months. A virtual view: data stays in its folder
  // unless the user moves it to a real "Not trading" sub-folder.
  var volJob = null, VOL_TTL = 7 * 86400000;
  function ensureVol(force) {
    if (volJob) return volJob;
    CACHE.vol3m = CACHE.vol3m || {};
    var syms = A.volumeCandidates(C.summarize(S, ctx(), {}).rows, CACHE.quotes).filter(function (sy) { var v = CACHE.vol3m[sy]; return force || !v || Date.now() - v.ts > VOL_TTL; });
    if (!syms.length) return Promise.resolve();
    var batches = [], need = []; for (var i = 0; i < syms.length; i += 20) batches.push(syms.slice(i, i + 20));
    function put(sy, v) { CACHE.vol3m[sy] = { ts: Date.now(), sum: v.sum, bars: v.bars }; }
    volJob = pool(batches, 2, function (b) {
      return yahoo('/v7/finance/spark?symbols=' + b.map(encodeURIComponent).join(',') + '&range=3mo&interval=1d').then(function (t) {
        var m = A.parseVolume3m(t);
        b.forEach(function (sy) { var v = m[sy]; if (v && v.bars > 0) put(sy, v); else need.push(sy); });
      }, function () { need = need.concat(b); });
    }).then(function () {
      // spark gave no volume: weekly chart per symbol (at most 40 per run; the rest next time)
      return pool(need.slice(0, 40), 2, function (sy) {
        return yahoo('/v8/finance/chart/' + encodeURIComponent(sy) + '?range=3mo&interval=1wk').then(function (t) { var m = A.parseVolume3m(t), k = Object.keys(m)[0]; if (k) put(sy, m[k]); });
      });
    }).then(function () {
      volJob = null; saveCache();
      if (tab === 'reports') render(true); else refreshSheets();
      renderDrawerScope();
    }, function () { volJob = null; });
    return volJob;
  }
  function isNtFolder(m) { return !!m && (m.notTrading || /^not trading$/i.test(folderLabel(m))); }
  function notTradingList(opts) {
    var rows = C.summarize(S, ctx(), opts || {}).rows;
    return A.notTrading(rows, CACHE.quotes, CACHE.vol3m || {}, { refreshed: !!CACHE.lastRefresh });
  }
  function ntQty(r) { return C.fmtNum(r.h.qty, 4) + (r.h.position === 'short' ? ' sh short' : ' sh'); }
  function notTradingCard(t) {
    var list = A.notTrading(t.rows, CACHE.quotes, CACHE.vol3m || {}, { refreshed: !!CACHE.lastRefresh });
    var tv = list.reduce(function (sm, x) { return sm + (x.row.value || 0); }, 0);
    var cols = [{ k: 'n', label: 'Stock', v: function (x) { return C.stockLabel(x.row.h); }, td: function (x) { return '<td class="nm"><b>' + esc(C.stockLabel(x.row.h)) + '</b>' + priceTag(x.row.m.priceSource) + '<small>' + esc(folderPathOf(x.row.memberId)) + '</small></td>'; } },
      { k: 'q', label: 'Qty', num: 1, hideSm: 1, v: function (x) { return +x.row.h.qty || 0; }, td: function (x) { return '<td class="num">' + C.fmtNum(x.row.h.qty, 4) + '</td>'; } },
      { k: 'v', label: 'Counted at', num: 1, v: function (x) { return x.row.value; }, td: function (x) { return '<td class="num">' + money(x.row.value) + '</td>'; } },
      { k: 'r', label: 'Reason', v: function (x) { return x.reasons[0].k; }, td: function (x) { return '<td class="nt-why">' + x.reasons.map(function (z) { return esc(z.text); }).join('<br>') + '</td>'; } }];
    return '<div class="card wide"><div class="row between wrap gap"><h3 style="margin:0">💤 Not trading <span class="muted small">' + list.length + ' holding' + (list.length === 1 ? '' : 's') + ' · counted at ' + C.fmtShort(tv) + '</span></h3><button type="button" class="btn sm" data-act="ntopen">Open list · move / set value</button></div>' +
      (CACHE.lastRefresh ? '' : '<p class="hint warn-t">Prices have not loaded yet: refresh first, or every stock looks unpriced.</p>') +
      tableHtml('ntr', cols, list, { sort: 'v', rowAttr: function (x) { return ' data-id="' + esc(x.row.id) + '"'; }, empty: 'Every held stock has a recent price and volume' }) +
      '<p class="hint">A virtual folder: these stay in their own folders. Collected automatically when no price was ever found (unlisted, delisted, grey market or a wrong symbol), the last trade is older than ' + A.NT_DAYS + ' days, or Yahoo shows zero volume over the last 3 months (checked weekly, only for stocks without volume today)' + (volJob ? ' · checking volumes…' : '') + '. Set a stock to “Listed” in its edit form to keep it out of here.</p></div>';
  }
  function folderPathOf(mid) { var m = member(mid); return m ? folderPath(m) : 'No folder'; }
  function openNotTrading() {
    var sel = {};
    openSheet('💤 Not trading', function (body, entry) {
      function draw() {
        var list = notTradingList({}).sort(function (a, b) { return (b.row.value || 0) - (a.row.value || 0); });
        var tv = list.reduce(function (sm, x) { return sm + (x.row.value || 0); }, 0);
        var movable = list.filter(function (x) { return !isNtFolder(member(x.row.memberId)); });
        var nSel = movable.filter(function (x) { return sel[x.row.id]; }).length;
        var x = '<p class="hint" style="margin-top:0">Held stocks with no price found, no trade for ' + A.NT_DAYS + ' days, or zero volume for 3 months: ' + list.length + ' · counted in net worth at ' + C.fmtINR(tv, 0) + '. This list is virtual: nothing moves unless you choose to.' + (volJob ? ' Checking 3-month volumes…' : '') + '</p>';
        if (!CACHE.lastRefresh) x += '<p class="hint warn-t">Prices have not loaded yet: tap ⟳ first.</p>';
        if (!list.length) x += '<div class="empty"><div class="em">✅</div>Every held stock has a recent price and volume.</div>';
        else {
          x += (movable.length ? '<label class="row check-row mh-all"><input type="checkbox" id="nt_all"' + (nSel && nSel === movable.length ? ' checked' : '') + '> <span><b>Select all</b> <small class="muted">' + movable.length + ' not yet in a “Not trading” sub-folder</small></span></label>' : '') + '<div class="mh-list">';
          x += list.map(function (it) {
            var r = it.row, inNt = isNtFolder(member(r.memberId)), canVal = !(CACHE.quotes[it.ys] && isFinite(CACHE.quotes[it.ys].price));
            return '<div class="mh-row nt-row">' + (inNt ? '<span class="nt-in" title="Already in a Not trading sub-folder">📁</span>' : '<input type="checkbox" data-nt="' + esc(r.id) + '"' + (sel[r.id] ? ' checked' : '') + '>') +
              '<span class="grow"><b>' + esc(C.stockLabel(r.h)) + '</b>' + priceTag(r.m.priceSource) + '<small>' + esc(folderPathOf(r.memberId)) + ' · ' + ntQty(r) + '</small><small class="nt-why">' + it.reasons.map(function (z) { return esc(z.text); }).join(' · ') + '</small>' +
              '<span class="row gap nt-btns"><button type="button" class="btn sm ghost" data-ntopen="' + esc(r.id) + '">Open</button>' + (canVal ? '<button type="button" class="btn sm ghost" data-ntval="' + esc(r.id) + '">' + (+r.h.manualPrice > 0 ? 'Change value' : 'Set value') + '</button>' : '') + '</span></span>' +
              '<span class="num">' + C.fmtShort(r.value) + '</span></div>';
          }).join('') + '</div>';
          if (movable.length) x += '<div class="sticky-save row"><button class="btn grow" id="nt_go" type="button"' + (nSel ? '' : ' disabled') + '>Move ' + nSel + ' to a “Not trading” sub-folder</button></div><p class="hint">Each goes to a sub-folder named “Not trading” under the same person (created if needed). Values still count in net worth. An undo copy is kept. Note: a later statement import into the old sub-folder may add a moved stock back there.</p>';
        }
        body.innerHTML = x;
        var all = $('#nt_all', body); if (all) all.onchange = function () { var on = this.checked; movable.forEach(function (z) { sel[z.row.id] = on; }); draw(); };
        $$('[data-nt]', body).forEach(function (c) { c.onchange = function () { sel[c.getAttribute('data-nt')] = c.checked; draw(); }; });
        $$('[data-ntopen]', body).forEach(function (b) { b.onclick = function () { openHolding(b.getAttribute('data-ntopen')); }; });
        $$('[data-ntval]', body).forEach(function (b) { b.onclick = function () { openManualValue(b.getAttribute('data-ntval')); }; });
        var go = $('#nt_go', body); if (go) go.onclick = function () {
          var ids = movable.filter(function (z) { return sel[z.row.id]; }).map(function (z) { return z.row.id; }); if (!ids.length) return;
          var res = { n: 0, skipped: 0 };
          sel = {};
          doChange('Move ' + ids.length + ' to Not trading', function () { res = opMoveToNotTrading(ids); }, ids.length + ' moved to “Not trading” sub-folders');
          if (res.skipped) toast(res.skipped + ' skipped: their folder is not under a main name');
        };
      }
      entry.refresh = draw; draw();
      ensureVol();
    }, '', { size: 'form' });
  }
  function opMoveToNotTrading(ids) {
    var n = 0, skipped = 0;
    ids.forEach(function (id) {
      var h = S.holdings.filter(function (x) { return x.id === id; })[0]; if (!h) return;
      var m = member(h.memberId), p = m && person(m.personId);
      if (!p) { skipped++; return; }
      if (isNtFolder(m)) return;
      var tgt = personFolders(p.id).filter(isNtFolder)[0];
      if (!tgt) {
        var used = {}; S.members.forEach(function (o) { used[o.color] = 1; });
        tgt = { id: C.uid(), name: p.name + ' · Not trading', relation: p.relation || '', color: Charts.PALETTE.filter(function (c) { return !used[c]; })[0] || '#95a5a6', personId: p.id, kind: 'demat', broker: '', fromName: p.name, notTrading: true };
        S.members.push(tgt);
      }
      h.ntFrom = h.memberId; h.memberId = tgt.id; n++;
    });
    return { n: n, skipped: skipped };
  }
  // value per share for a stock with no market price (stored as h.manualPrice; a live price always wins)
  function openManualValue(hid) {
    var h = S.holdings.filter(function (x) { return x.id === hid; })[0]; if (!h) return;
    openSheet('Set value · ' + C.stockLabel(h), function (body) {
      var x = '<p class="hint" style="margin-top:0">No market price is found for this stock, so it is counted at ' + (+h.lastPrice > 0 ? 'the statement price' : 'cost') + '. Enter what one share is worth (e.g. a grey-market or last deal price; 0 to write it off is not allowed, use a tiny value like 0.01).</p>';
      x += fld('Value per share (₹)', inp('mv_p', h.manualPrice || '', 'number', 'inputmode="decimal" step="any" min="0"'));
      x += '<div class="preview-box" id="mv_prev"></div><br><button class="btn block" id="mv_save" type="button">Save</button>' + (+h.manualPrice > 0 ? '<br><br><button class="btn ghost block" id="mv_clr" type="button">Remove my value</button>' : '');
      body.innerHTML = x;
      var pv = function () { var v = +$('#mv_p', body).value; $('#mv_prev', body).innerHTML = v > 0 ? C.fmtNum(h.qty, 4) + ' × ' + C.fmtINR(v) + ' = <b>' + C.fmtINR(v * (+h.qty || 0), 0) + '</b>' : ''; };
      $('#mv_p', body).oninput = pv; pv();
      $('#mv_save', body).onclick = function () {
        var v = +$('#mv_p', body).value; if (!(v > 0)) return toast('Enter a value above 0');
        closeTop(); doChange('Set value of ' + C.stockLabel(h), function () { h.manualPrice = v; }, C.stockLabel(h) + ' now counted at ' + C.fmtINR(v) + ' a share');
      };
      var clr = $('#mv_clr', body); if (clr) clr.onclick = function () { closeTop(); doChange('Remove value of ' + C.stockLabel(h), function () { delete h.manualPrice; }, 'Value removed'); };
    }, '', { size: 'form' });
  }
  function stockAlloc(list, n) {
    var s = list.slice().sort(function (a, b) { return b.value - a.value; }), out = s.slice(0, n).map(function (a, i) { return { label: a.label || a.symbol, value: a.value, color: Charts.PALETTE[i % Charts.PALETTE.length] }; });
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
      var rows = S.members.filter(function (m) { return inScope(m.id); }).map(function (m) { return { id: m.id, name: m.name, color: m.color, v: dv.byMember[m.id] || 0, n: dv.items.filter(function (i) { return i.memberId === m.id; }).length }; });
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
      { k: 'sym', label: 'Stock', v: function (r) { return r.a.label || r.a.symbol; }, td: function (r) { return stockNameTd(r.a); } },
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
        x += '<div class="card"><h3>Near 52-week high / low</h3>' + tableHtml('p52' + mid, [{ k: 'sym', label: 'Stock', v: function (r) { return r.a.label || r.a.symbol; }, td: function (r) { return stockNameTd(r.a); } },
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
        $('#pHold', body).onclick = function () { memberFilter = mid; personFilter = ''; while (sheetStack.length) closeTop(); setTab('holdings'); };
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
      var pc = it.value / tot * 100;
      return '<div><i style="background:' + esc(it.color) + ';--c:' + esc(it.color) + ';--p:' + pc.toFixed(1) + '"></i><span>' + esc(it.label) + '</span><span class="v">' + pc.toFixed(1) + '%</span></div>';
    }).join('') + '</div>';
  }

  function rowHtml(r, mode) {
    var icon = CLASS_ICON[r.cls] || '💼';
    var right;
    if (mode === 'day') right = '<b>' + (r.m.hasPrice ? C.fmtINR(r.m.price) : '—') + '</b><span class="' + cls(r.dayChangePct) + '">' + C.fmtPct(r.dayChangePct) + '</span>';
    else right = '<b>' + C.fmtINR(r.type === 'stock' && r.h.position === 'short' ? r.m.marketValue : r.value, 0) + '</b><span class="' + cls(r.pnl) + '">' + sgn(r.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(r.pnlPct) + ')</span>';
    var badge = r.type === 'stock' && r.h.position === 'short' ? ' <span class="badge short">SHORT</span>' : '';
    if (r.type === 'stock') badge += priceTag(r.m.priceSource);
    var day = (r.type === 'stock' || r.type === 'mf') && r.m.hasPrice && r.m.priceSource !== 'file' && r.m.priceSource !== 'manual' && mode !== 'day' ? ' · <span class="' + cls(r.dayChange) + '">' + C.fmtPct(r.dayChangePct) + ' today</span>' : '';
    var price = r.type === 'stock' && r.m.hasPrice ? ' · ' + C.fmtINR(r.m.price) + ' ' + srcTag(CACHE.quotes[C.yahooSymbol(r.h.symbol, r.h.exchange)]) : (r.type === 'mf' && r.m.hasPrice ? ' · NAV ' + C.fmtNum(r.m.price, 4) : '');
    return '<div class="list-item" data-id="' + esc(r.id) + '"><div class="avatar" style="background:' + (CLASS_COLOR[r.cls] || '#999') + '22;font-size:18px">' + icon + '</div>' +
      '<div class="grow"><div class="li-title">' + esc(r.name) + badge + '</div><div class="li-sub">' + esc(memberFilter ? '' : r.member + ' · ') + esc(r.sub) + (r.h.source && r.h.source !== 'Manual' ? ' · ' + esc(r.h.source) : '') + '</div>' + (price || day ? '<div class="li-sub">' + price.replace(/^ · /, '') + day + '</div>' : '') + '</div>' +
      '<div class="li-right">' + right + '</div></div>';
  }

  function bindCommon(el) {
    bindIndexTiles(el);
    $$('[data-id]', el).forEach(function (n) { n.onclick = function () { openHolding(n.getAttribute('data-id')); }; });
    $$('[data-member]', el).forEach(function (n) { n.onclick = function () { setScope('folder', n.getAttribute('data-member')); }; });
    $$('[data-act="add"]', el).forEach(function (n) { n.onclick = chooseAddType; });
    $$('[data-act="goimport"]', el).forEach(function (n) { n.onclick = function () { setTab('import'); }; });
  }

  // ---------------- holdings ----------------
  var SORTS = [['value', 'Value'], ['name', 'Name'], ['pnl', 'P&L'], ['pnlPct', 'P&L %'], ['day', 'Day change'], ['dayPct', 'Day change %'], ['invested', 'Invested'], ['member', 'Member'], ['type', 'Asset type']];
  var holdLimit = 150;
  // Unlisted / delisted / suspended / zero-value holdings get their own section.
  var DEAD_LABEL = { unlisted: 'Unlisted', delisted: 'Delisted', suspended: 'Suspended', zero: 'Zero value', auto: 'No market price' };
  function deadKind(r) {
    if (!r || r.type !== 'stock') return '';
    var st = r.h.status || '';
    if (st === 'listed') return '';
    if (st) return st;
    var q = r.m || {};
    if (q.hasPrice && q.priceSource !== 'cost' && +q.price > 0 && +q.price <= 2) return 'zero';
    if (q.priceSource === 'cost' && CACHE.lastRefresh && !(+r.h.avgPrice > 0) && !(+r.h.lastPrice > 2)) return 'auto';
    return '';
  }
  function deadSectionHtml(dead) {
    if (!dead.length) return '';
    var tv = 0, ti = 0; dead.forEach(function (r) { tv += Math.max(0, r.value || 0); ti += r.invested || 0; });
    var open = S.settings.deadOpen !== 0;
    var h = '<div class="section-title" id="deadHead" style="margin:16px 0 6px;cursor:pointer">' + (open ? '▾' : '▸') + ' 🗃 Unlisted, delisted &amp; zero-value · ' + dead.length + ' · ' + C.fmtShort(tv) + '</div>';
    if (!open) return h;
    h += '<div class="card" style="padding:4px 14px"><p class="hint" style="margin:6px 0">Kept out of the main list. Invested ' + C.fmtShort(ti) + '. Tap a holding to change its status.</p>';
    var groups = {}, order = [];
    dead.forEach(function (r) { if (!groups[r.member]) { groups[r.member] = []; order.push(r.member); } groups[r.member].push(r); });
    order.forEach(function (g) {
      h += '<div class="section-title" style="margin:10px 0 0">' + esc(g) + '</div>';
      groups[g].forEach(function (r) { h += rowHtml(r).replace('</div><div class="li-sub">', ' <span class="badge">' + esc(DEAD_LABEL[deadKind(r)] || '') + '</span></div><div class="li-sub">'); });
    });
    return h + '</div>';
  }

  // opts (v2.5): { lock: 'stock' | 'mf', filter, top: html above the list, after: fn } for the Stocks / Mutual funds menus
  function renderHoldings(el, opts) {
    opts = opts || {};
    holdFilter = opts.filter || mainHoldFilter;
    var lock = opts.lock || '';
    if (lock) holdFilter.cls = lock;
    var again = function () { renderHoldings(el, opts); };
    var t = C.summarize(S, ctx(), scopeOpts());
    var rows = C.filterRows(t.rows, holdFilter.cls === 'dead' ? Object.assign({}, holdFilter, { cls: 'all' }) : holdFilter);
    if (lock === 'stock' && holdFilter.cap && holdFilter.cap !== 'all') rows = rows.filter(function (r) { return capOfH(r.h) === holdFilter.cap; });
    rows = C.sortRows(rows, S.settings.sort, S.settings.sortDir);
    var deadRows = rows.filter(function (r) { return deadKind(r); });
    if (holdFilter.cls === 'dead') { rows = deadRows; }
    else rows = rows.filter(function (r) { return !deadKind(r); });
    var inv = 0, val = 0, pnl = 0, day = 0;
    rows.forEach(function (r) { inv += r.invested; val += r.value; pnl += r.pnl; day += r.dayChange; });
    var h = (opts.top || '') + '<div class="toolbar"><input class="search" id="hq" placeholder="Search ' + (lock === 'stock' ? 'stocks' : (lock === 'mf' ? 'mutual funds' : 'holdings')) + '" value="' + esc(holdFilter.q) + '">';
    h += '<button class="btn ghost sm" id="sortBtn">⇅ ' + esc((SORTS.filter(function (s) { return s[0] === S.settings.sort; })[0] || SORTS[0])[1]) + (S.settings.sortDir === 'asc' ? ' ↑' : ' ↓') + '</button></div>';
    holdView = S.settings.holdView === 'combined' ? 'combined' : 'list';
    var comb = holdView === 'combined';
    h += '<div class="seg hv-seg"><button type="button" data-hv="list" class="' + (comb ? '' : 'on') + '">☰ List</button><button type="button" data-hv="combined" class="' + (comb ? 'on' : '') + '">⧉ Combined by stock</button></div>';
    var chips = comb ? [['all', 'All'], ['stock', 'Stocks'], ['mf', 'Mutual funds']] : [['all', 'All'], ['stock', 'Stocks'], ['mf', 'Mutual funds'], ['fd', 'FDs'], ['others', 'Others'], ['dead', '🗃 Unlisted/zero']];
    if (comb && holdFilter.cls !== 'all' && holdFilter.cls !== 'stock' && holdFilter.cls !== 'mf') holdFilter.cls = 'all';
    if (lock === 'stock') chips = [['all', 'All caps']].concat(['large', 'mid', 'small', 'micro', 'etf', 'none'].map(function (k) { return [k, C.CAP_LABEL[k].replace(' / index fund', '')]; }));
    else if (lock) chips = [];
    h += '<div class="chips">' + chips.map(function (c) { return lock === 'stock' ? '<button class="chip' + ((holdFilter.cap || 'all') === c[0] ? ' on' : '') + '" data-cap="' + c[0] + '">' + c[1] + '</button>' : '<button class="chip' + (holdFilter.cls === c[0] ? ' on' : '') + '" data-cls="' + c[0] + '">' + c[1] + '</button>'; }).join('');
    if (lock !== 'mf') h += '<button class="chip' + (holdFilter.position === 'short' ? ' on' : '') + '" data-pos="short">Short only</button>';
    h += '<button class="chip' + (holdFilter.pnl === 'gain' ? ' on' : '') + '" data-pnl="gain">Gainers</button>';
    h += '<button class="chip' + (holdFilter.pnl === 'loss' ? ' on' : '') + '" data-pnl="loss">Losers</button></div>';
    if (comb) h += renderCombined(t);
    else h += '<div class="sum-strip"><div><span class="muted">Value</span><b>' + C.fmtShort(val) + '</b></div><div><span class="muted">Invested</span><b>' + C.fmtShort(inv) + '</b></div><div><span class="muted">P&amp;L</span><b class="' + cls(pnl) + '">' + sgn(pnl, C.fmtShort) + '</b></div><div><span class="muted">Today</span><b class="' + cls(day) + '">' + sgn(day, C.fmtShort) + '</b></div></div>';
    if (comb) { }
    else if (!rows.length) h += '<div class="card empty"><div class="em">📭</div>' + (S.holdings.length ? 'No holdings match these filters.' : 'No holdings yet. Tap + to add one, or use Import.') + '</div>';
    else {
      if (isWide()) {
        h += '<div class="card wide">' + tableHtml('hold', [
          { k: 'name', label: 'Holding', v: function (r) { return r.name.toLowerCase(); }, td: function (r) { return '<td class="nm"><b>' + esc(r.type === 'stock' ? C.stockLabel(r.h) : r.name) + '</b>' + (r.type === 'stock' && r.h.position === 'short' ? ' <span class="badge short">SHORT</span>' : '') + (r.type === 'stock' ? priceTag(r.m.priceSource) : '') + '<small>' + esc(r.type === 'stock' ? r.name : (C.CLASS_LABEL[r.cls] || '')) + '</small></td>'; } },
          { k: 'cap', label: 'Cap', v: function (r) { return r.type === 'stock' ? C.CAP_ORDER.indexOf(capOfH(r.h)) : 99; }, td: function (r) { return '<td>' + (r.type === 'stock' ? capBadge(r.h) : '<span class="muted">—</span>') + '</td>'; } },
          { k: 'member', label: 'Folder', v: function (r) { return r.member; }, td: function (r) { return '<td class="pf">' + memberDot(r.memberId) + esc(r.member) + (r.h.source && r.h.source !== 'Manual' ? '<small>' + esc(r.h.source) + '</small>' : '') + '</td>'; } },
          { k: 'qty', label: 'Qty', num: 1, v: function (r) { return +(r.h.qty || r.h.units) || 0; }, td: function (r) { return '<td class="num">' + C.fmtNum(r.h.qty || r.h.units, 3) + '</td>'; } },
          { k: 'avg', label: 'Avg cost', num: 1, v: function (r) { return +r.h.avgPrice || NaN; }, td: function (r) { return '<td class="num">' + (r.h.avgPrice ? C.fmtNum(r.h.avgPrice) : '—') + '</td>'; } },
          { k: 'ltp', label: 'LTP', num: 1, v: function (r) { return r.m.price; }, td: function (r) { return '<td class="num">' + (r.m.hasPrice ? C.fmtNum(r.m.price) : '—') + (r.type === 'stock' ? '<small>' + srcTag(CACHE.quotes[C.yahooSymbol(r.h.symbol, r.h.exchange)]) + '</small>' : '') + '</td>'; } },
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
    if (!comb && holdFilter.cls !== 'dead') h += deadSectionHtml(deadRows);
    h += '<button class="fab" data-act="add">+</button>';
    el.innerHTML = h;
    bindTables(el, function () { again(); });
    bindCommon(el);
    var dh = $('#deadHead', el); if (dh) dh.onclick = function () { S.settings.deadOpen = S.settings.deadOpen === 0 ? 1 : 0; save(); again(); };
    var mb = $('#moreRows', el); if (mb) mb.onclick = function () { holdLimit += 150; again(); };
    $$('[data-hid]', el).forEach(function (n) { n.onclick = function () { openStockSheet(n.getAttribute('data-hid')); }; });
    $$('[data-hv]', el).forEach(function (b) { b.onclick = function () { S.settings.holdView = b.getAttribute('data-hv'); save(); again(); }; });
    var q = $('#hq', el);
    q.oninput = function () { holdFilter.q = q.value; var pos = q.selectionStart; again(); var nq = $('#hq', el); nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) { } };
    $$('[data-cls]', el).forEach(function (b) { b.onclick = function () { holdFilter.cls = b.getAttribute('data-cls'); holdFilter.position = ''; again(); }; });
    $$('[data-cap]', el).forEach(function (b) { b.onclick = function () { holdFilter.cap = b.getAttribute('data-cap'); again(); }; });
    $$('[data-pnl]', el).forEach(function (b) { b.onclick = function () { var v = b.getAttribute('data-pnl'); holdFilter.pnl = holdFilter.pnl === v ? '' : v; again(); }; });
    $$('[data-pos]', el).forEach(function (b) { b.onclick = function () { holdFilter.position = holdFilter.position ? '' : 'short'; if (holdFilter.position && !lock) holdFilter.cls = 'all'; again(); }; });
    $('#sortBtn', el).onclick = function () {
      picker('Sort holdings by', SORTS.map(function (s) {
        var on = S.settings.sort === s[0];
        return { label: s[1] + (on ? (S.settings.sortDir === 'asc' ? '  ↑ (tap to flip)' : '  ↓ (tap to flip)') : ''), on: on, value: s[0] };
      }), function (v) {
        if (S.settings.sort === v) S.settings.sortDir = S.settings.sortDir === 'asc' ? 'desc' : 'asc';
        else { S.settings.sort = v; S.settings.sortDir = (v === 'name' || v === 'member' || v === 'type') ? 'asc' : 'desc'; }
        save(); again();
      });
    };
    if (opts.after) opts.after();
  }

  // ---------------- modal picker (bottom sheet on phones, dialog on desktop) ----------------
  function syncBodyLock() { document.body.classList.toggle('has-sheet', sheetStack.length > 0); }
  function picker(title, options, cb) {
    var bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><div class="sheet-grab"></div><h3>' + esc(title) + '</h3><div class="opts">' + options.map(function (o, i) {
      return '<button type="button" class="opt' + (o.on ? ' on' : '') + (o.indent ? ' indent' : '') + '" data-i="' + i + '">' + (o.dot ? '<i class="dot" style="background:' + esc(o.dot) + '"></i>' : '') + '<span class="grow">' + esc(o.label) + (o.sub ? '<small>' + esc(o.sub) + '</small>' : '') + '</span>' + (o.on ? '<span class="tick">✓</span>' : '') + '</button>';
    }).join('') + '</div></div>';
    document.body.appendChild(bg);
    var entry = { modal: true, close: function () { bg.remove(); syncBodyLock(); } };
    sheetStack.push(entry); syncBodyLock();
    function close() { var i = sheetStack.indexOf(entry); if (i >= 0) sheetStack.splice(i, 1); bg.remove(); syncBodyLock(); }
    bg.onclick = function (e) { if (e.target === bg) close(); };
    $$('.opt', bg).forEach(function (b) { b.onclick = function () { close(); cb(options[+b.getAttribute('data-i')].value); }; });
  }
  function confirmBox(msg, cb) { picker(msg, [{ label: 'Yes, continue', value: true }, { label: 'Cancel', value: false }], function (v) { if (v) cb(); }); }

  // ---------------- sheets: bottom sheets on phones, centred dialogs / panels on desktop ----------------
  // opts.size: 'form' (narrow dialog) | 'wide' (detail panel, default)
  function openSheet(title, buildFn, actionsHtml, opts) {
    opts = opts || {};
    var wrap = document.createElement('div'); wrap.className = 'sheet-wrap sz-' + (opts.size || 'wide');
    wrap.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + esc(title) + '"><div class="sheet-grab"></div><div class="sheet-head"><div class="t">' + esc(title) + '</div>' + (actionsHtml || '') + '<button class="back-btn" type="button" aria-label="Close">✕</button></div><div class="sheet-body"></div></div>';
    $('#sheets').appendChild(wrap);
    var el = $('.sheet', wrap);
    var entry = { el: el, close: function () { wrap.classList.add('closing'); setTimeout(function () { wrap.remove(); }, 170); } };
    sheetStack.push(entry); syncBodyLock();
    $('.back-btn', el).onclick = function () { closeEntry(entry); };
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closeEntry(entry); });
    // swipe the grab handle / header down to close on touch screens
    var y0 = null, head = $('.sheet-head', el), grab = $('.sheet-grab', el);
    [head, grab].forEach(function (h) {
      h.addEventListener('touchstart', function (e) { y0 = e.touches[0].clientY; }, { passive: true });
      h.addEventListener('touchmove', function (e) { if (y0 === null) return; var d = e.touches[0].clientY - y0; if (d > 0) el.style.transform = 'translateY(' + d + 'px)'; }, { passive: true });
      h.addEventListener('touchend', function (e) { if (y0 === null) return; var d = (e.changedTouches[0] || {}).clientY - y0; y0 = null; el.style.transform = ''; if (d > 90) closeEntry(entry); });
    });
    entry.body = $('.sheet-body', el);
    buildFn(entry.body, entry);
    return entry;
  }
  function closeEntry(entry) {
    var i = sheetStack.indexOf(entry); if (i < 0) return;
    sheetStack.splice(i, 1); entry.close(); syncBodyLock(); if (entry.onClose) entry.onClose();
  }
  function closeTop() {
    var e = sheetStack.pop();
    if (e) { e.close(); syncBodyLock(); if (e.onClose) e.onClose(); return true; }
    return false;
  }
  // Called by native back button. Return true when handled.
  // Back button (v2.4.0, enforced): back closes popups / the menu, leaves a person or folder view, returns to the
  // previous screen, and on the Home dashboard ALWAYS asks "Exit Dugar Portfolio?" with Yes / No.
  // The older 2.1–2.3 choices (exit from Home without asking, press twice, always exit) are retired: every saved
  // backMode is treated as 'ask'. The same dialog is used by Menu › Exit app.
  function backMode() { return 'ask'; }
  var exitAsking = false, nativeExitUntil = 0;
  // Clear two-button Yes / No dialog. Tapping outside or pressing back = No.
  function yesNo(title, msg, yesLabel, noLabel, cb) {
    var bg = document.createElement('div'); bg.className = 'modal-bg yn-bg';
    bg.innerHTML = '<div class="modal yn" role="alertdialog" aria-modal="true" aria-labelledby="ynT"><img class="yn-ic" src="icons/icon-192.png" alt=""><h3 id="ynT">' + esc(title) + '</h3>' + (msg ? '<p class="muted">' + esc(msg) + '</p>' : '') +
      '<div class="yn-btns"><button type="button" class="btn ghost" data-yn="0">' + esc(noLabel || 'No') + '</button><button type="button" class="btn danger" data-yn="1">' + esc(yesLabel || 'Yes') + '</button></div></div>';
    document.body.appendChild(bg);
    var done = false;
    var entry = { modal: true, close: function () { bg.remove(); syncBodyLock(); }, onClose: function () { finish(false, true); } };
    function finish(v, viaBack) {
      if (done) return; done = true;
      if (!viaBack) { var i = sheetStack.indexOf(entry); if (i >= 0) sheetStack.splice(i, 1); bg.remove(); syncBodyLock(); }
      cb(v);
    }
    sheetStack.push(entry); syncBodyLock();
    bg.onclick = function (e) { if (e.target === bg) finish(false); };
    $$('[data-yn]', bg).forEach(function (b) { b.onclick = function () { finish(b.getAttribute('data-yn') === '1'); }; });
    var no = $('[data-yn="0"]', bg); if (no) try { no.focus(); } catch (e) { }
  }
  function askExit() {
    if (exitAsking) return; exitAsking = true;
    yesNo('Exit Dugar Portfolio?', '', 'Yes, exit', 'No, stay', function (yes) {
      exitAsking = false;
      if (yes) doExit(); else syncBackGuardSoon();
    });
  }
  function doExit() {
    if (NATIVE_BACK) {
      if (Bridge.exitApp) { Bridge.exitApp(); return; }
      nativeExitUntil = Date.now() + 3000; toast('Press back once more to close'); return;
    }
    // web / installed PWA: drop our guard entries, then step out of the app's history (closes a standalone PWA)
    exitArmedUntil = Date.now() + 4000; allowUnload = true;
    var depth = backGuard ? Math.max(1, guardDepth) : 0;
    backGuard = false; guardDepth = 0;
    try { if (depth) { ignorePop++; history.go(-depth); } } catch (e) { }
    setTimeout(function () { try { history.back(); } catch (e) { } try { window.close(); } catch (e) { } }, 80);
    // a normal browser tab cannot be closed by a page: if we are still here, show a closed screen instead of
    // leaving the user on a live app (tap to open it again)
    setTimeout(function () {
      if (document.hidden) return;
      var o = document.createElement('div'); o.className = 'exit-screen';
      o.innerHTML = '<div><img src="icons/icon-192.png" alt="" width="72" height="72"><h2>Dugar Portfolio closed</h2><p>Dugar Family Portfolio · you can close this tab or window now.</p><button type="button" class="btn">Open again</button></div>';
      document.body.appendChild(o);
      $('button', o).onclick = function () { o.remove(); allowUnload = false; exitArmedUntil = 0; syncBackGuard(); };
    }, 700);
  }
  function atHomeScreen() {
    return !sheetStack.length && !document.body.classList.contains('drawer-open') && !(isScoped() && (tab === 'dashboard' || tab === 'holdings' || tab === 'stocks' || tab === 'mfs' || tab === 'fds' || tab === 'reports' || tab === 'analysis')) && tab === 'dashboard';
  }
  // there is always something for back to do inside the app: at worst, show the exit question
  function canGoBack() { return true; }
  window.__onBack = function () {
    if (appLocked) return true; // the lock screen cannot be dismissed with back
    if (sheetStack.length) { closeTop(); return true; }
    if (document.body.classList.contains('drawer-open')) { closeDrawer(); return true; }
    if (isScoped() && (tab === 'dashboard' || tab === 'holdings' || tab === 'stocks' || tab === 'mfs' || tab === 'fds' || tab === 'reports' || tab === 'analysis')) { setScope('', ''); return true; }
    if (tab !== 'dashboard') {
      var prev = tabHist.pop(); while (prev && prev === tab) prev = tabHist.pop();
      setTab(prev || 'dashboard', true); return true;
    }
    if (NATIVE_BACK && Date.now() < nativeExitUntil) return false; // user already said Yes
    askExit(); return true;
  };
  // Web / installed PWA: the phone's back button walks browser history. Keep exactly one "guard" entry
  // while there is somewhere to go back to inside the app, so back never leaves the app by accident;
  // on the Home dashboard the guard is removed and one back press exits.
  var NATIVE_BACK = !!(Bridge && Bridge.httpGet), backGuard = false, ignorePop = 0, exitArmedUntil = 0;
  // v2.5: Chrome skips history entries pushed without a user gesture when the user presses back, so the start-up guard
  // can be skipped and back would leave the app without asking. Track whether the guard was pushed with a user
  // activation; if not, push one more on the first real tap / key press (guardDepth counts our entries).
  var guardDepth = 0, guardActivated = false, allowUnload = false;
  function hasActivation() { var ua = navigator.userActivation; return ua ? !!ua.isActive : true; }
  function syncBackGuard(fromGesture) {
    if (NATIVE_BACK || !window.history || !history.pushState || !S) return;
    var want = canGoBack() && Date.now() > exitArmedUntil;
    if (want && (!backGuard || (fromGesture && !guardActivated && hasActivation()))) {
      try { history.pushState({ fpGuard: 1 }, ''); backGuard = true; guardDepth++; guardActivated = hasActivation(); } catch (e) { }
    }
    else if (!want && backGuard) { backGuard = false; guardDepth = 0; ignorePop++; history.back(); }
  }
  var bgT; function syncBackGuardSoon() { clearTimeout(bgT); bgT = setTimeout(syncBackGuard, 30); }
  function setupBack() {
    if (NATIVE_BACK || !window.history || !history.pushState) return;
    window.addEventListener('popstate', function () {
      if (ignorePop) { ignorePop--; return; }
      guardDepth = Math.max(0, guardDepth - 1); backGuard = guardDepth > 0; if (!backGuard) guardActivated = false;
      if (Date.now() < exitArmedUntil) return; // leaving after "Yes, exit"
      if (appLocked) { setTimeout(syncBackGuard, 80); return; }
      if (atHomeScreen()) { askExit(); setTimeout(syncBackGuard, 80); return; }
      window.__onBack(); syncBackGuard();
    });
    // popups, drawer and dialogs open / close through many paths: watch the DOM instead of patching each one
    if (window.MutationObserver) {
      var mo = new MutationObserver(syncBackGuardSoon);
      mo.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });
      var sh = $('#sheets'); if (sh) mo.observe(sh, { childList: true });
    }
    // Chrome / Android skip history entries added before the user has touched the page, so a guard pushed at
    // start-up may not catch the first back press. Re-arm it on every touch / key press (cheap: no-op when present).
    // touchend / click / keydown carry a user activation (pointerdown on touch screens does not)
    ['pointerdown', 'touchstart', 'touchend', 'pointerup', 'click', 'keydown'].forEach(function (ev) {
      document.addEventListener(ev, function () { if (!backGuard || !guardActivated) syncBackGuard(true); }, { capture: true, passive: true });
    });
    // installed app window on a computer: closing the window asks the browser's own "Leave?" question
    window.addEventListener('beforeunload', function (e) {
      var standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
      if (!standalone || allowUnload || NATIVE_BACK) return;
      e.preventDefault(); e.returnValue = ''; return '';
    });
    syncBackGuard();
  }

  function openHolding(id) {
    var h = S.holdings.filter(function (x) { return x.id === id; })[0];
    if (!h) return;
    if (h.type === 'stock' || h.type === 'mf') openStockSheet(h.id);
    else openForm(h.type, h);
  }

  // ---------------- combined holdings: one stock / fund across every person and folder ----------------
  var holdView = 'list'; // 'list' | 'combined'
  var gsTab = 'holders';  // last tab used in the stock sheet
  function nameKey(n) {
    return String(n || '').toLowerCase().replace(/\((nse|bse)\)/g, ' ').replace(/[^a-z0-9]+/g, ' ')
      .replace(/\b(the|ltd|limited|pvt|private|co|company|corp|corporation|inc|eq|nse|bse)\b/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // Union-find over all stock / MF holdings. Stocks link by ISIN, exchange-free symbol, BSE scrip code
  // (a 6-digit symbol, the cached BSE search, or the code on the live quote) and normalised company name,
  // so NSE RELIANCE and BSE 500325 land in one group. Funds link by scheme code, then ISIN, then name.
  function groupIndex() {
    var parent = {}, keyOf = {}, bse = CACHE.bse || {};
    function add(x) { if (!(x in parent)) parent[x] = x; }
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    function link(a, b) { add(a); add(b); var ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }
    S.holdings.forEach(function (h) {
      var node = 'h:' + h.id; add(node);
      if (h.type === 'stock') {
        var sym = C.cleanSymbol(h.symbol || ''), q = CACHE.quotes[C.yahooSymbol(h.symbol, h.exchange)] || {};
        if (h.isin) link(node, 'SI:' + String(h.isin).toUpperCase());
        if (/^\d{6}$/.test(sym)) link(node, 'SB:' + sym);
        else if (sym) { link(node, 'SY:' + sym); if (bse[sym]) link(node, 'SB:' + bse[sym]); }
        if (q.exCode) link(node, 'SB:' + q.exCode);
        var nk = nameKey(h.name); if (nk.length >= 3) link(node, 'SN:' + nk);
      } else if (h.type === 'mf') {
        if (h.schemeCode) link(node, 'M:' + h.schemeCode);
        if (h.isin) link(node, 'MI:' + String(h.isin).toUpperCase());
        if (!h.schemeCode && !h.isin && nameKey(h.name)) link(node, 'MN:' + nameKey(h.name));
      }
    });
    S.holdings.forEach(function (h) { if (h.type === 'stock' || h.type === 'mf') keyOf[h.id] = find('h:' + h.id); });
    return keyOf;
  }
  function buildGroups(rows, keyOf) {
    var by = {}, list = [];
    rows.forEach(function (r) {
      if (r.type !== 'stock' && r.type !== 'mf') return;
      var k = keyOf[r.id]; if (!k) return;
      var g = by[k];
      if (!g) { g = by[k] = { key: k, type: r.type, rows: [], longQty: 0, shortQty: 0, longCost: 0, shortCost: 0, shortMv: 0, exposure: 0, invested: 0, value: 0, mv: 0, pnl: 0, day: 0, persons: [], folders: [] }; list.push(g); }
      g.rows.push(r);
      var p = personOf(r.memberId), pid = p ? p.id : '_none';
      if (g.persons.indexOf(pid) < 0) g.persons.push(pid);
      if (g.folders.indexOf(r.memberId) < 0) g.folders.push(r.memberId);
      if (r.type === 'stock') {
        var q = +r.h.qty || 0;
        if (r.h.position === 'short') { g.shortQty += q; g.shortCost += r.m.exposure; g.shortMv += r.m.marketValue; }
        else { g.longQty += q; g.longCost += r.m.exposure; g.mv += r.m.marketValue; }
        g.exposure += r.m.exposure;
      } else { g.longQty += +r.h.units || 0; g.longCost += r.invested; g.exposure += r.invested; g.mv += r.value; }
      g.invested += r.invested; g.value += r.value; g.pnl += r.pnl; g.day += r.dayChange;
    });
    list.forEach(function (g) {
      var pick = function (f) { return g.rows.filter(f)[0]; };
      var rep = g.type === 'stock'
        ? (pick(function (r) { return r.m.priceSource === 'live' && (r.h.exchange || 'NSE') === 'NSE' && !/^\d{6}$/.test(C.cleanSymbol(r.h.symbol)); }) || pick(function (r) { return r.m.priceSource === 'live'; }) || pick(function (r) { return r.m.hasPrice; }) || g.rows[0])
        : (pick(function (r) { return r.m.hasPrice; }) || g.rows[0]);
      var named = g.type === 'stock' ? (pick(function (r) { return !/^\d{6}$/.test(C.cleanSymbol(r.h.symbol)) && (r.h.exchange || 'NSE') === 'NSE'; }) || pick(function (r) { return !/^\d{6}$/.test(C.cleanSymbol(r.h.symbol)); }) || rep) : rep;
      g.rep = rep; g.repId = rep.id;
      g.symbol = g.type === 'stock' ? named.h.symbol : '';
      g.label = g.type === 'stock' ? (g.rows.map(function (r) { return C.stockLabel(r.h); }).filter(function (l) { return !C.isCodeLike(l); })[0] || C.stockLabel(named.h)) : '';
      g.name = (named.h.name && !C.isCodeLike(named.h.name) && !/\((bse|nse)\)/i.test(named.h.name)) ? named.h.name : (g.rows.map(function (r) { return r.type === 'stock' ? C.stockName(r.h) : r.h.name; }).filter(function (n) { return n && !C.isCodeLike(n) && !/\((bse|nse)\)/i.test(n); }).sort(function (a, b) { return b.length - a.length; })[0] || named.name);
      g.ys = g.type === 'stock' ? C.yahooSymbol(rep.h.symbol, rep.h.exchange) : '';
      g.quote = g.type === 'stock' ? CACHE.quotes[g.ys] : CACHE.navs[rep.h.schemeCode];
      g.price = rep.m.price; g.hasPrice = rep.m.hasPrice; g.priceSource = rep.m.priceSource;
      g.dayPct = rep.m.hasPrice ? (g.type === 'stock' && rep.h.position === 'short' ? -rep.dayChangePct : rep.dayChangePct) : NaN;
      g.avg = g.longQty ? g.longCost / g.longQty : NaN;
      g.shortAvg = g.shortQty ? g.shortCost / g.shortQty : NaN;
      g.pnlPct = g.exposure ? g.pnl / g.exposure * 100 : 0;
      var ex = {}; g.rows.forEach(function (r) { if (r.type === 'stock') ex[(r.h.exchange || (/^\d{6}$/.test(C.cleanSymbol(r.h.symbol)) ? 'BSE' : 'NSE'))] = 1; });
      g.exchanges = Object.keys(ex).sort().reverse();
      g.isin = (g.rows.filter(function (r) { return r.h.isin; })[0] || { h: {} }).h.isin || '';
      g.searchText = (g.symbol + ' ' + (g.label || '') + ' ' + g.name + ' ' + (g.isin || '') + ' ' + g.rows.map(function (r) { return r.h.symbol || ''; }).join(' ')).toLowerCase();
    });
    return list;
  }
  function personDots(g) {
    return g.persons.map(function (pid) { var p = person(pid); return '<i class="dot" title="' + esc(p ? p.name : 'Unassigned') + '" style="background:' + esc((p && p.color) || '#999') + '"></i>'; }).join('');
  }
  function holdersText(g) { return g.persons.length + (g.persons.length === 1 ? ' person' : ' people') + ' · ' + g.folders.length + (g.folders.length === 1 ? ' folder' : ' folders'); }
  function qtyUnit(g) { return g.type === 'mf' ? 'units' : 'sh'; }
  function groupQtyHtml(g) {
    var x = C.fmtNum(g.longQty, g.type === 'mf' ? 3 : 4);
    if (g.shortQty) x = (g.longQty ? x + ' ' : '') + '<span class="badge short">SHORT ' + C.fmtNum(g.shortQty, 4) + '</span>';
    return x;
  }
  function sortGroups(list) {
    var key = S.settings.sort, d = S.settings.sortDir === 'asc' ? 1 : -1;
    var get = { name: function (g) { return (g.label || g.symbol || g.name).toLowerCase(); }, value: function (g) { return g.value; }, invested: function (g) { return g.invested; }, pnl: function (g) { return g.pnl; }, pnlPct: function (g) { return g.pnlPct; }, day: function (g) { return g.day; }, dayPct: function (g) { return isFinite(g.dayPct) ? g.dayPct : -1e9; }, member: function (g) { return g.persons.length * 1000 + g.folders.length; }, type: function (g) { return g.type + '\u0000' + (g.symbol || g.name).toLowerCase(); } }[key] || function (g) { return g.value; };
    return list.slice().sort(function (a, b) { var x = get(a), y = get(b); return x < y ? -d : (x > y ? d : 0); });
  }
  function renderCombined(t) {
    var keyOf = groupIndex();
    var capF = holdFilter.cap && holdFilter.cap !== 'all' && holdFilter.cls === 'stock' ? holdFilter.cap : '';
    var rows = t.rows.filter(function (r) { return (r.type === 'stock' || r.type === 'mf') && (holdFilter.cls === 'all' || holdFilter.cls === r.type) && (!capF || capOfH(r.h) === capF); });
    var groups = buildGroups(rows, keyOf);
    var q = (holdFilter.q || '').toLowerCase();
    groups = groups.filter(function (g) {
      if (q && g.searchText.indexOf(q) < 0) return false;
      if (holdFilter.pnl === 'gain' && g.pnl < 0) return false;
      if (holdFilter.pnl === 'loss' && g.pnl >= 0) return false;
      if (holdFilter.position === 'short' && !g.shortQty) return false;
      return true;
    });
    groups = sortGroups(groups);
    var inv = 0, val = 0, pnl = 0, day = 0;
    groups.forEach(function (g) { inv += g.invested; val += g.value; pnl += g.pnl; day += g.day; });
    var nS = groups.filter(function (g) { return g.type === 'stock'; }).length, nM = groups.length - nS, multi = groups.filter(function (g) { return g.folders.length > 1; }).length;
    var h = '<div class="sum-strip"><div><span class="muted">Value</span><b>' + C.fmtShort(val) + '</b></div><div><span class="muted">Invested</span><b>' + C.fmtShort(inv) + '</b></div><div><span class="muted">P&amp;L</span><b class="' + cls(pnl) + '">' + sgn(pnl, C.fmtShort) + '</b></div><div><span class="muted">Today</span><b class="' + cls(day) + '">' + sgn(day, C.fmtShort) + '</b></div></div>';
    h += '<p class="hint comb-note">' + nS + ' stock' + (nS === 1 ? '' : 's') + (nM ? ' · ' + nM + ' fund' + (nM === 1 ? '' : 's') : '') + ' combined across ' + esc(scopeName() === 'Whole family' ? 'the whole family' : scopeName()) + (multi ? ' · ' + multi + ' held in more than one folder' : '') + '. Tap one to see who holds how much.' + (holdFilter.cls !== 'all' && holdFilter.cls !== 'stock' && holdFilter.cls !== 'mf' ? '' : '') + '</p>';
    if (!groups.length) return h + '<div class="card empty"><div class="em">📭</div>' + (holdFilter.cls === 'fd' || holdFilter.cls === 'others' ? 'The combined view covers stocks and mutual funds. Switch to List for FDs and other assets.' : 'No stocks or funds match these filters.') + '</div>';
    if (isWide()) {
      h += '<div class="card wide">' + tableHtml('comb', [
        { k: 'name', label: 'Stock / fund', v: function (g) { return (g.label || g.symbol || g.name).toLowerCase(); }, td: function (g) { return '<td class="nm"><b>' + esc(g.type === 'stock' ? (g.label || g.symbol) : g.name) + '</b>' + (g.shortQty ? ' <span class="badge short">SHORT</span>' : '') + (g.type === 'stock' ? priceTag(g.priceSource) : '') + '<small>' + esc(g.type === 'stock' ? g.name : 'Mutual fund · ' + (g.rep.h.schemeCode || '')) + '</small></td>'; } },
        { k: 'holders', label: 'Held by', v: function (g) { return g.persons.length * 1000 + g.folders.length; }, td: function (g) { return '<td class="pf"><span class="pdots">' + personDots(g) + '</span>' + g.persons.length + (g.persons.length === 1 ? ' person' : ' people') + '<small>' + g.folders.length + (g.folders.length === 1 ? ' folder' : ' folders') + '</small></td>'; } },
        { k: 'qty', label: 'Qty', num: 1, v: function (g) { return g.longQty - g.shortQty; }, td: function (g) { return '<td class="num"><b>' + groupQtyHtml(g) + '</b></td>'; } },
        { k: 'avg', label: 'Avg cost', num: 1, v: function (g) { return g.avg; }, td: function (g) { return '<td class="num">' + (isFinite(g.avg) ? C.fmtNum(g.avg, g.type === 'mf' ? 4 : 2) : (isFinite(g.shortAvg) ? C.fmtNum(g.shortAvg) + '<small>sell</small>' : '—')) + '</td>'; } },
        { k: 'ltp', label: 'LTP', num: 1, v: function (g) { return g.price; }, td: function (g) { return '<td class="num">' + (g.hasPrice ? C.fmtNum(g.price, g.type === 'mf' ? 4 : 2) : '—') + (g.type === 'stock' ? '<small>' + srcTag(g.quote) + '</small>' : '<small>NAV</small>') + '</td>'; } },
        { k: 'dayPct', label: 'Today', num: 1, v: function (g) { return g.dayPct; }, td: function (g) { return fmtPctCell(g.dayPct, 5); } },
        { k: 'invested', label: 'Invested', num: 1, v: function (g) { return g.exposure; }, td: function (g) { return '<td class="num">' + money(g.exposure) + '</td>'; } },
        { k: 'value', label: 'Value', num: 1, v: function (g) { return g.value; }, td: function (g) { return '<td class="num"><b>' + money(g.value) + '</b></td>'; } },
        { k: 'pnl', label: 'P&amp;L', num: 1, v: function (g) { return g.pnl; }, td: function (g) { return '<td class="num ' + cls(g.pnl) + '">' + moneyS(g.pnl) + '</td>'; } },
        { k: 'pnlPct', label: 'P&amp;L %', num: 1, v: function (g) { return g.pnlPct; }, td: function (g) { return fmtPctCell(g.pnlPct, 60); } }
      ], groups, { sort: 'value', rowAttr: function (g) { return ' data-hid="' + esc(g.repId) + '"'; } }) + '</div>';
    } else {
      h += '<div class="card" style="padding:4px 14px">' + groups.map(function (g) {
        var sub2 = (g.longQty || !g.shortQty ? C.fmtNum(g.longQty, g.type === 'mf' ? 3 : 4) + ' ' + qtyUnit(g) : '') + (g.shortQty ? ' <span class="badge short">SHORT ' + C.fmtNum(g.shortQty, 4) + '</span>' : '') + (isFinite(g.avg) ? ' · avg ' + C.fmtINR(g.avg, g.type === 'mf' ? 2 : 2) : '') + (g.hasPrice ? ' · ' + (g.type === 'mf' ? 'NAV ' + C.fmtNum(g.price, 2) : C.fmtINR(g.price) + ' ' + srcTag(g.quote)) : '');
        return '<div class="list-item cg" data-hid="' + esc(g.repId) + '"><div class="avatar" style="background:' + (CLASS_COLOR[g.type] || '#999') + '22;font-size:18px">' + (CLASS_ICON[g.type] || '💼') + '</div>' +
          '<div class="grow"><div class="li-title">' + esc(g.type === 'stock' ? (g.label || g.symbol) : g.name) + (g.type === 'stock' ? priceTag(g.priceSource) : '') + '</div>' +
          (g.type === 'stock' ? '<div class="li-sub">' + esc(g.name) + '</div>' : '') +
          '<div class="li-sub">' + sub2 + '</div>' +
          '<div class="li-sub cg-holders"><span class="pdots">' + personDots(g) + '</span>' + holdersText(g) + (isFinite(g.dayPct) ? ' · <span class="' + cls(g.dayPct) + '">' + C.fmtPct(g.dayPct) + ' today</span>' : '') + '</div></div>' +
          '<div class="li-right"><b>' + C.fmtINR(g.value, 0) + '</b><span class="' + cls(g.pnl) + '">' + sgn(g.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(g.pnlPct) + ')</span></div></div>';
      }).join('') + '</div>';
    }
    h += '<p class="hint">The same company is merged across NSE and BSE (by ISIN, BSE scrip code or name) and across every folder; funds by scheme code. Average cost is quantity-weighted.</p>';
    return h;
  }

  // ---------------- stock / fund sheet: totals + who holds how much, with chart / news / data in a second tab ----------------
  function openStockSheet(hid, opts) {
    opts = opts || {};
    var h0 = S.holdings.filter(function (x) { return x.id === hid; })[0];
    if (!h0) return;
    var useScope = isScoped() && inScope(h0.memberId);
    var tabNow = opts.tab || gsTab;
    var detailEntry = null, detailFor = null;
    openSheet(h0.type === 'stock' ? (C.cleanSymbol(h0.symbol) + (h0.name ? ' · ' + h0.name : '')) : (h0.name || 'Mutual fund'), function (body, entry) {
      function current() {
        var keyOf = groupIndex(), k = keyOf[hid];
        var t = C.summarize(S, ctx(), useScope ? scopeOpts() : {});
        var g = buildGroups(t.rows.filter(function (r) { return keyOf[r.id] === k; }), keyOf)[0];
        if (!g && useScope) { useScope = false; return current(); }
        return g;
      }
      function draw() {
        if (!document.body.contains(body)) return;
        var g = current();
        if (!g) { body.innerHTML = '<div class="card empty">No holdings of this stock left.</div>'; return; }
        var x = '';
        if (isScoped()) x += '<div class="seg gs-scope"><button type="button" data-gscope="1" class="' + (useScope ? 'on' : '') + '">' + esc(scopeName()) + '</button><button type="button" data-gscope="0" class="' + (useScope ? '' : 'on') + '">Whole family</button></div>';
        x += '<div class="seg gs-tabs"><button type="button" data-gtab="holders" class="' + (tabNow === 'holders' ? 'on' : '') + '">👥 Who holds it</button><button type="button" data-gtab="details" class="' + (tabNow === 'details' ? 'on' : '') + '">📊 Chart, news &amp; data</button></div>';
        x += sectorLineHtml(g.rep.h);
        x += '<div class="gs-pane"></div>';
        body.innerHTML = x;
        $$('[data-setsec]', body).forEach(function (b) { b.onclick = function () { setSectorFor(b.getAttribute('data-setsec'), draw); }; });
        $$('[data-gtab]', body).forEach(function (b) { b.onclick = function () { tabNow = gsTab = b.getAttribute('data-gtab'); detailFor = null; draw(); }; });
        $$('[data-gscope]', body).forEach(function (b) { b.onclick = function () { useScope = b.getAttribute('data-gscope') === '1'; draw(); }; });
        var pane = $('.gs-pane', body);
        if (tabNow === 'details') {
          detailEntry = {}; detailFor = g.repId;
          var hr = g.rep.h;
          if (g.type === 'stock') stockDetailInto(pane, detailEntry, hr, { group: g.rows.length > 1 || g.folders.length > 1 });
          else mfDetailInto(pane, detailEntry, hr, { group: g.rows.length > 1 });
          return;
        }
        pane.innerHTML = holdersHtml(g, useScope);
        $$('.bk-row[data-hid]', pane).forEach(function (n) { n.onclick = function () { var hh = S.holdings.filter(function (y) { return y.id === n.getAttribute('data-hid'); })[0]; if (!hh) return; if (hh.type === 'stock') openStockDetail(hh); else openMfDetail(hh); }; });
        $$('[data-gtab-go]', pane).forEach(function (b) { b.onclick = function () { tabNow = gsTab = 'details'; draw(); }; });
      }
      entry.refresh = function () {
        if (tabNow === 'details' && detailEntry && detailEntry.refresh && detailFor && document.body.contains(body) && $('.gs-pane', body)) { detailEntry.refresh(); return; }
        draw();
      };
      draw();
      if (h0.type === 'stock') ensureEvents();
    });
  }
  function holdersHtml(g, useScope) {
    var isMf = g.type === 'mf', unit = isMf ? 'units' : 'shares', dec = isMf ? 3 : 4;
    var q = g.quote || {};
    var x = '<div class="card gs-head"><div class="muted small">' + (isMf ? 'Scheme ' + esc(g.rep.h.schemeCode || '—') : esc(g.label || g.symbol) + ' · ' + esc(g.exchanges.join(' + '))) + (g.isin ? ' · ISIN ' + esc(g.isin) : '') + ' · ' + esc(useScope ? scopeName() : 'Whole family') + '</div>';
    x += '<div class="gs-total"><b>' + C.fmtNum(g.longQty, dec) + '</b> <span>' + unit + (g.shortQty ? ' long' : '') + '</span>';
    if (g.shortQty) x += ' <span class="badge short">SHORT ' + C.fmtNum(g.shortQty, dec) + '</span> <span class="muted small">net ' + C.fmtNum(g.longQty - g.shortQty, dec) + '</span>';
    x += '</div><div class="gs-held"><span class="pdots">' + personDots(g) + '</span>held by ' + holdersText(g) + '</div>';
    // price line with source
    if (isMf) x += '<div class="gs-price"><b>NAV ' + (g.hasPrice ? C.fmtNum(g.price, 4) : '—') + '</b>' + (q.date ? ' <span class="muted">as of ' + esc(q.date) + '</span>' : '') + ' <span class="src">AMFI</span></div>';
    else {
      x += '<div class="gs-price"><b>' + (g.hasPrice ? C.fmtINR(g.price) : '—') + '</b>';
      if (q && isFinite(q.price) && isFinite(q.prevClose) && q.prevClose) x += ' <span class="' + cls(q.price - q.prevClose) + '">' + sgn(q.price - q.prevClose, function (v) { return C.fmtNum(v, 2); }) + ' (' + C.fmtPct((q.price - q.prevClose) / q.prevClose * 100) + ') today</span>';
      x += ' ' + (g.quote ? srcTag(g.quote) : '<span class="warn-t">No price yet: valued at cost</span>') + (g.quote && (g.quote.src === 'yahoo' || !g.quote.src) ? ' <span class="muted small">may be ~15 min delayed</span>' : '') + (g.quote && g.quote.stale ? ' <span class="warn-t small">last known (refresh failed)</span>' : '') + '</div>';
    }
    x += '<div class="stats gs-stats">';
    x += '<div><small>Total value</small><b>' + C.fmtINR(g.value, 0) + '</b></div>';
    x += '<div><small>' + (g.shortQty && !g.longQty ? 'Exposure at entry' : 'Invested') + '</small><b>' + C.fmtINR(g.exposure, 0) + '</b></div>';
    x += '<div><small>Unrealised P&amp;L</small><b class="' + cls(g.pnl) + '">' + sgn(g.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(g.pnlPct) + ')</b></div>';
    x += '<div><small>Today\'s P&amp;L</small><b class="' + cls(g.day) + '">' + sgn(g.day, function (v) { return C.fmtINR(v, 0); }) + '</b></div>';
    x += '<div><small>Avg cost (weighted)</small><b>' + (isFinite(g.avg) ? C.fmtINR(g.avg, isMf ? 4 : 2) : '—') + '</b></div>';
    x += '<div><small>' + (g.shortQty ? 'Avg sell price (short)' : 'Holders') + '</small><b>' + (g.shortQty ? C.fmtINR(g.shortAvg) : holdersText(g)) + '</b></div>';
    x += '</div>';
    // per-person split bar (long quantity)
    var byP = {}, order = [];
    g.rows.forEach(function (r) {
      var p = personOf(r.memberId), pid = p ? p.id : '_none';
      if (!byP[pid]) { byP[pid] = { p: p, rows: [], longQty: 0, shortQty: 0, value: 0, pnl: 0, exposure: 0 }; order.push(pid); }
      var b = byP[pid], qy = isMf ? (+r.h.units || 0) : (+r.h.qty || 0);
      b.rows.push(r);
      if (!isMf && r.h.position === 'short') b.shortQty += qy; else b.longQty += qy;
      b.value += r.value; b.pnl += r.pnl; b.exposure += isMf ? r.invested : r.m.exposure;
    });
    var pOrder = (S.persons || []).map(function (p) { return p.id; });
    order.sort(function (a, b) { var d = byP[b].longQty - byP[a].longQty; if (d) return d; return pOrder.indexOf(a) - pOrder.indexOf(b); });
    if (g.longQty > 0 && order.length > 1) {
      x += '<div class="gs-bar">' + order.filter(function (pid) { return byP[pid].longQty > 0; }).map(function (pid) { var b = byP[pid]; return '<i style="width:' + (b.longQty / g.longQty * 100).toFixed(2) + '%;background:' + esc((b.p && b.p.color) || '#999') + '" title="' + esc((b.p ? b.p.name : 'Unassigned') + ' ' + (b.longQty / g.longQty * 100).toFixed(1) + '%') + '"></i>'; }).join('') + '</div>';
      x += '<div class="gs-legend">' + order.filter(function (pid) { return byP[pid].longQty > 0; }).map(function (pid) { var b = byP[pid]; return '<span><i class="dot" style="background:' + esc((b.p && b.p.color) || '#999') + '"></i>' + esc(b.p ? b.p.name : 'Unassigned') + ' <b>' + (b.longQty / g.longQty * 100).toFixed(1) + '%</b></span>'; }).join('') + '</div>';
    }
    x += '</div>';
    // breakdown
    x += '<div class="card gs-bk"><h3>Who holds how much <span class="muted small">tap a folder to edit it</span></h3>';
    x += '<div class="bk-headrow"><span>Person / folder</span><span>Qty</span><span>Avg price</span><span>Invested</span><span>Value</span><span>P&amp;L</span><span>% of total</span></div>';
    order.forEach(function (pid) {
      var b = byP[pid], p = b.p;
      var pct = g.longQty ? b.longQty / g.longQty * 100 : NaN;
      x += '<div class="bk-person"><div class="bk-ph"><i class="dot" style="background:' + esc((p && p.color) || '#999') + '"></i><div class="grow"><b>' + esc(p ? p.name : 'Unassigned') + '</b>' + (p && p.entity && p.entity !== 'Individual' ? ' <span class="badge">' + esc(p.entity) + '</span>' : '') +
        '<small>' + b.rows.length + (b.rows.length === 1 ? ' holding' : ' holdings') + (p && p.relation ? ' · ' + esc(p.relation) : '') + '</small></div>' +
        '<div class="bk-pt"><b>' + (b.longQty || !b.shortQty ? C.fmtNum(b.longQty, dec) + ' ' + (isMf ? 'u' : 'sh') : '') + (b.shortQty ? ' <span class="badge short">SHORT ' + C.fmtNum(b.shortQty, dec) + '</span>' : '') + '</b><small>' + C.fmtINR(b.value, 0) + (isFinite(pct) && b.longQty ? ' · ' + pct.toFixed(1) + '%' : '') + '</small></div></div>';
      b.rows.slice().sort(function (r1, r2) { return r2.value - r1.value; }).forEach(function (r) {
        var m = member(r.memberId) || {}, short = !isMf && r.h.position === 'short';
        var qy = isMf ? (+r.h.units || 0) : (+r.h.qty || 0);
        var avg = isMf ? (qy ? r.invested / qy : NaN) : (+r.h.avgPrice || NaN);
        var inv = isMf ? r.invested : r.m.exposure, val = isMf ? r.value : r.m.marketValue;
        var rp = short ? (g.shortQty ? qy / g.shortQty * 100 : NaN) : (g.longQty ? qy / g.longQty * 100 : NaN);
        var srcBits = [m.broker || r.h.source || ''].filter(function (s) { return s && s !== 'Manual'; });
        if (!isMf) srcBits.push((r.h.exchange || 'NSE') + (/^\d{6}$/.test(C.cleanSymbol(r.h.symbol)) ? ' ' + C.cleanSymbol(r.h.symbol) : ''));
        x += '<div class="bk-row' + (short ? ' short' : '') + '" data-hid="' + esc(r.id) + '"><div class="bk-f"><b>' + esc(m.name || 'Unassigned') + '</b>' + (short ? ' <span class="badge short">SHORT</span>' : '') + priceTag(r.type === 'stock' ? r.m.priceSource : '') + '<small>' + esc(srcBits.join(' · ')) + '</small></div>' +
          '<div class="bk-c" data-l="Qty">' + (short ? '−' : '') + C.fmtNum(qy, dec) + '</div>' +
          '<div class="bk-c" data-l="' + (short ? 'Avg sell' : 'Avg price') + '">' + (isFinite(avg) ? C.fmtNum(avg, isMf ? 4 : 2) : '—') + '</div>' +
          '<div class="bk-c" data-l="' + (short ? 'Exposure' : 'Invested') + '">' + money(inv) + '</div>' +
          '<div class="bk-c" data-l="Value">' + money(val) + (short ? '<small>exposure</small>' : '') + '</div>' +
          '<div class="bk-c ' + cls(r.pnl) + '" data-l="P&amp;L">' + moneyS(r.pnl) + '<small>' + C.fmtPct(r.pnlPct) + '</small></div>' +
          '<div class="bk-c" data-l="% of total">' + (isFinite(rp) ? rp.toFixed(1) + '%' : '—') + (short ? '<small>of short</small>' : '') + '</div></div>';
      });
      x += '</div>';
    });
    x += '<div class="bk-row bk-tot"><div class="bk-f"><b>Total</b><small>' + esc(useScope ? scopeName() : 'Whole family') + '</small></div>' +
      '<div class="bk-c" data-l="Qty">' + C.fmtNum(g.longQty, dec) + (g.shortQty ? '<small>−' + C.fmtNum(g.shortQty, dec) + ' short</small>' : '') + '</div>' +
      '<div class="bk-c" data-l="Avg price">' + (isFinite(g.avg) ? C.fmtNum(g.avg, isMf ? 4 : 2) : '—') + '</div>' +
      '<div class="bk-c" data-l="Invested">' + money(g.exposure) + '</div>' +
      '<div class="bk-c" data-l="Value">' + money(g.value) + (g.shortQty ? '<small>net of short</small>' : '') + '</div>' +
      '<div class="bk-c ' + cls(g.pnl) + '" data-l="P&amp;L">' + moneyS(g.pnl) + '<small>' + C.fmtPct(g.pnlPct) + '</small></div>' +
      '<div class="bk-c" data-l="% of total">100%</div></div>';
    x += '<p class="hint">Each folder is valued at its own exchange price; the headline price is ' + (isMf ? 'the latest NAV.' : esc(srcLabel(g.quote) || 'the best available quote') + '.') + (g.shortQty ? ' Short positions add only their unrealised P&amp;L to total value; a short row\'s Value is its market exposure.' : '') + '</p>';
    x += '<button class="btn ghost block" type="button" data-gtab-go="1">📊 Chart, news, corporate events' + (isMf ? '' : ', 52-week &amp; ATH') + ' ›</button>';
    x += '</div>';
    return x;
  }

  // ---------------- stock detail ----------------
  function openStockDetail(h) {
    openSheet(C.stockName(h) || h.symbol, function (body, entry) { stockDetailInto(body, entry, h, {}); });
  }
  // o.group: shown inside the combined stock sheet (hides the single-folder position card and edit / delete)
  function stockDetailInto(body, entry, h, o) {
    o = o || {};
    var ys = C.yahooSymbol(h.symbol, h.exchange);
    var range = '1mo';
    (function () {
      function draw() {
        if (!document.body.contains(body)) return;
        var q = CACHE.quotes[ys];
        var r = C.holdingRow(h, { members: S.members, quotes: CACHE.quotes, navs: CACHE.navs });
        var m = r.m;
        var x = '<div class="card"><div class="row between"><div><div class="muted small">' + esc(ys) + ' · ' + esc(h.exchange || 'NSE') + (h.position === 'short' ? ' · <span class="badge short">SHORT</span>' : '') + '</div>';
        x += '<div style="font-size:28px;font-weight:800;margin-top:4px">' + (m.hasPrice ? C.fmtINR(m.price) : '—') + '</div>';
        if (q) x += '<div class="' + cls(q.price - q.prevClose) + '" style="font-weight:600">' + sgn(q.price - q.prevClose, function (v) { return C.fmtNum(v, 2); }) + ' (' + C.fmtPct((q.price - q.prevClose) / q.prevClose * 100) + ') today</div>';
        x += '<div class="psrc">' + (q ? srcTag(q) + (q.src === 'yahoo' || !q.src ? ' <span class="muted">Yahoo Finance may be delayed ~15 min</span>' : '') + (q.stale ? ' · <span class="warn-t">last known (refresh failed)</span>' : '') : '<span class="warn-t">No price yet: valued at cost</span>') + '</div>';
        x += '<div class="psrc" id="bseLive"><button class="btn sm ghost" id="bseBtn" type="button">⚡ Get live ' + (isBseScrip(h) || !nseAvailable() ? 'BSE' : 'NSE / BSE') + ' price now</button></div>';
        x += '</div></div>';
        x += '<div class="chips" style="margin-top:12px">' + [['1d', '1D'], ['5d', '5D'], ['1mo', '1M'], ['6mo', '6M'], ['1y', '1Y'], ['5y', '5Y']].map(function (rg) { return '<button class="chip' + (range === rg[0] ? ' on' : '') + '" data-rg="' + rg[0] + '">' + rg[1] + '</button>'; }).join('') + '</div>';
        x += '<div class="chart-box"><div class="chart-tip" id="ctip"></div><canvas id="pchart"></canvas></div></div>';
        if (!o.group) x += '<div class="card"><h3>Your position</h3><div class="stats">';
        if (!o.group) x += '<div><small>Quantity</small><b>' + C.fmtNum(h.qty, 4) + '</b></div><div><small>Avg ' + (h.position === 'short' ? 'sell' : 'buy') + ' price</small><b>' + C.fmtINR(h.avgPrice) + '</b></div>';
        if (!o.group) x += '<div><small>' + (h.position === 'short' ? 'Exposure at entry' : 'Invested') + '</small><b>' + C.fmtINR(m.exposure, 0) + '</b></div><div><small>Market value</small><b>' + C.fmtINR(m.marketValue, 0) + '</b></div>';
        if (!o.group) x += '<div><small>Unrealised P&amp;L</small><b class="' + cls(m.pnl) + '">' + sgn(m.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(m.pnlPct) + ')</b></div><div><small>Today\'s P&amp;L</small><b class="' + cls(m.dayChange) + '">' + sgn(m.dayChange, function (v) { return C.fmtINR(v, 0); }) + '</b></div>';
        if (!o.group) x += '<div><small>Member</small><b>' + esc(r.member) + '</b></div><div><small>Buy date</small><b>' + (h.buyDate ? C.fmtDate(h.buyDate) : '—') + '</b></div>';
        if (!o.group) x += '</div></div>';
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
          x += '</div><p class="hint">Price: ' + esc(srcLabel(q)) + '. Day range / 52-week / volume: exchange where available, else Yahoo Finance (unofficial).' + (st ? ' All-time high/low on monthly closes plus the 52-week range.' : '') + '</p></div>';
        }
        var evs = evList().filter(function (e) { return e.sym === String(h.symbol).toUpperCase() && e.date >= Date.now() - 400 * 86400000; });
        if (evs.length || (h.exchange || 'NSE') === 'NSE') {
          var nowD = Date.now() - 86400000;
          x += '<div class="card"><h3>Corporate events <span class="muted small">NSE</span></h3>' + (evs.length ? evs.filter(function (e) { return e.date >= nowD; }).concat(evs.filter(function (e) { return e.date < nowD; }).reverse()).slice(0, 10).map(eventHtml).join('') : '<div class="muted small">' + (CACHE.events ? 'No events in the last year or the next 90 days.' : 'Loading…') + '</div>') + '</div>';
        }
        if ((h.exchange || 'NSE') === 'NSE' && !/^0P/.test(h.symbol)) x += shareholdingCard(h.symbol);
        x += '<div class="card"><h3>Latest news</h3><div id="snews" class="muted small">Loading…</div></div>';
        if (!o.group) x += '<div class="row" style="gap:10px"><button class="btn ghost block" id="edit">Edit</button><button class="btn danger block" id="del">Delete</button></div>';
        else x += '<p class="hint">To edit or delete one folder\'s holding, open the Holders tab and tap that folder.</p>';
        body.innerHTML = x;
        $$('[data-rg]', body).forEach(function (b) { b.onclick = function () { range = b.getAttribute('data-rg'); draw(); }; });
        if (!o.group) { $('#edit', body).onclick = function () { openForm('stock', h); }; $('#del', body).onclick = function () { deleteHolding(h); }; }
        loadChart();
        loadNewsInto($('#snews', body), h, 8);
        fillShareholding($('#shBox', body), h.symbol);
        var bb = $('#bseBtn', body);
        if (bb) bb.onclick = function () {
          var box = $('#bseLive', body); box.textContent = 'Checking ' + (isBseScrip(h) || !nseAvailable() ? 'BSE' : 'NSE') + '…';
          exchangeQuote(h).then(function (eq) {
            applyExchangeQuote(ys, eq); saveCache();
            if (!document.body.contains(box)) return;
            draw();
            var nb = $('#bseLive', body);
            if (nb) nb.innerHTML = '⚡ <b>' + srcName(eq) + ' ' + C.fmtINR(eq.price) + '</b> · H ' + C.fmtNum(eq.dayHigh) + ' / L ' + C.fmtNum(eq.dayLow) + (eq.exCode ? ' · BSE code ' + esc(eq.exCode) : '');
          }).catch(function (e) { if (document.body.contains(box)) box.innerHTML = '<span class="warn-t">Exchange price unavailable (' + esc(e.message) + '). Showing Yahoo.</span>'; });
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
      if (!CACHE.quotes[ys] || (WEB && CACHE.quotes[ys].dayHigh === undefined)) fetchQuote(ys).then(function () { saveCache(); if (entry.refresh) entry.refresh(); }).catch(function () { });
    })();
  }

  // ---------------- MF detail ----------------
  function openMfDetail(h) {
    openSheet(h.name || 'Mutual fund', function (body, entry) { mfDetailInto(body, entry, h, {}); });
  }
  function mfDetailInto(body, entry, h, o) {
    o = o || {};
    (function () {
      var hist = null, range = 365;
      function draw() {
        if (!document.body.contains(body)) return;
        var r = C.holdingRow(h, { members: S.members, quotes: CACHE.quotes, navs: CACHE.navs });
        var n = CACHE.navs[h.schemeCode] || {};
        var x = '<div class="card"><div class="muted small">Scheme ' + esc(h.schemeCode) + (n.house ? ' · ' + esc(n.house) : '') + '</div>';
        x += '<div style="font-size:26px;font-weight:800;margin:4px 0">NAV ' + (r.m.hasPrice ? C.fmtNum(r.m.price, 4) : '—') + '</div><div class="muted small">as of ' + esc(n.date || '—') + (n.category ? ' · ' + esc(n.category) : '') + '</div>';
        x += '<div class="chips" style="margin-top:12px">' + [[30, '1M'], [182, '6M'], [365, '1Y'], [1095, '3Y'], [1825, '5Y']].map(function (rg) { return '<button class="chip' + (range === rg[0] ? ' on' : '') + '" data-rg="' + rg[0] + '">' + rg[1] + '</button>'; }).join('') + '</div>';
        x += '<div class="chart-box"><div class="chart-tip" id="ctip"></div><canvas id="pchart"></canvas></div></div>';
        if (!o.group) x += '<div class="card"><h3>Your investment</h3><div class="stats">';
        if (!o.group) x += '<div><small>Units</small><b>' + C.fmtNum(h.units, 3) + '</b></div><div><small>Avg NAV</small><b>' + (h.units ? C.fmtNum(h.invested / h.units, 4) : '—') + '</b></div>';
        if (!o.group) x += '<div><small>Invested</small><b>' + C.fmtINR(r.invested, 0) + '</b></div><div><small>Current value</small><b>' + C.fmtINR(r.value, 0) + '</b></div>';
        if (!o.group) x += '<div><small>Returns</small><b class="' + cls(r.pnl) + '">' + sgn(r.pnl, function (v) { return C.fmtINR(v, 0); }) + ' (' + C.fmtPct(r.pnlPct) + ')</b></div><div><small>Day change</small><b class="' + cls(r.dayChange) + '">' + sgn(r.dayChange, function (v) { return C.fmtINR(v, 0); }) + '</b></div>';
        if (!o.group) x += '<div><small>Member</small><b>' + esc(r.member) + '</b></div><div><small>Since</small><b>' + (h.buyDate ? C.fmtDate(h.buyDate) : '—') + '</b></div></div>';
        x += '<p class="hint">NAV source: mfapi.in (AMFI data), fallback AMFI NAVAll.txt.</p>' + (o.group ? '' : '</div>');
        if (!o.group) x += '<div class="row" style="gap:10px"><button class="btn ghost block" id="edit">Edit</button><button class="btn danger block" id="del">Delete</button></div>';
        body.innerHTML = x;
        $$('[data-rg]', body).forEach(function (b) { b.onclick = function () { range = +b.getAttribute('data-rg'); draw(); }; });
        if (!o.group) { $('#edit', body).onclick = function () { openForm('mf', h); }; $('#del', body).onclick = function () { deleteHolding(h); }; }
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
      if (!CACHE.navs[h.schemeCode]) fetchNav(h.schemeCode).then(function () { saveCache(); if (entry.refresh) entry.refresh(); }).catch(function () { });
    })();
  }

  function deleteHolding(h) {
    confirmBox('Delete "' + ((h.type === 'stock' ? C.stockName(h) : h.name) || h.symbol || h.bank) + '"?', function () {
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
    var out = '', done = {};
    (S.persons || []).forEach(function (p) {
      var fs = personFolders(p.id); if (!fs.length) return;
      out += '<optgroup label="' + esc(p.name) + '">' + fs.map(function (m) { done[m.id] = 1; return '<option value="' + esc(m.id) + '"' + (m.id === sel ? ' selected' : '') + '>' + esc(m.name) + '</option>'; }).join('') + '</optgroup>';
    });
    S.members.forEach(function (m) { if (!done[m.id]) out += '<option value="' + esc(m.id) + '"' + (m.id === sel ? ' selected' : '') + '>' + esc(m.name) + '</option>'; });
    return out;
  }
  function fld(label, inner) { return '<div class="field"><label>' + label + '</label>' + inner + '</div>'; }
  function inp(id, val, type, extra) { return '<input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val === undefined || val === null ? '' : val) + '" ' + (extra || '') + '>'; }

  // fopts (2.7.9): { isNew: true } opens a prefilled draft as a new holding (e.g. the renewed FD), { title }
  function openForm(type, h, fopts) {
    fopts = fopts || {};
    var isNew = !h || !!fopts.isNew;
    h = h ? JSON.parse(JSON.stringify(h)) : { id: C.uid(), type: type, memberId: defaultFolderId(), source: 'Manual' };
    var prevFdStatus = h.fdStatus || '';
    var titles = { stock: 'stock', mf: 'mutual fund', fd: 'fixed deposit', other: 'investment' };
    openSheet(fopts.title || ((isNew ? 'Add ' : 'Edit ') + titles[type]), function (body) {
      var x = fld('Folder (person · account)', '<select id="f_member">' + memberOptions(h.memberId) + '</select>');
      if (type === 'stock') {
        x += fld('Search company (NSE/BSE)', inp('f_search', '', 'search', 'placeholder="e.g. Reliance, TCS, HDFC Bank" autocomplete="off"') + '<div id="f_results"></div>');
        x += '<div class="grid2">' + fld('Symbol', inp('f_symbol', h.symbol, 'text', 'autocapitalize="characters" placeholder="RELIANCE"')) + fld('Exchange', '<select id="f_exch"><option' + (h.exchange !== 'BSE' ? ' selected' : '') + '>NSE</option><option' + (h.exchange === 'BSE' ? ' selected' : '') + '>BSE</option></select>') + '</div>';
        x += fld('Company name', inp('f_name', h.name));
        x += fld('Position', '<div class="seg" id="f_pos"><button type="button" data-v="long" class="' + (h.position !== 'short' ? 'on' : '') + '">Long (bought)</button><button type="button" data-v="short" class="short ' + (h.position === 'short' ? 'on' : '') + '">Short (sold)</button></div>');
        x += fld('Listing status', '<select id="f_status">' + [['', 'Auto-detect'], ['listed', 'Listed (always in main list)'], ['unlisted', 'Unlisted'], ['delisted', 'Delisted'], ['suspended', 'Suspended'], ['zero', 'Zero / near-zero value']].map(function (o) { return '<option value="' + o[0] + '"' + ((h.status || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>');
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
        x += fdScanHtml(h);
        x += fld('Bank / institution', inp('f_bank', h.bank, 'text', 'placeholder="SBI, HDFC Bank, Post Office…"'));
        x += '<div class="grid2">' + fld('Principal (₹)', inp('f_p', h.principal, 'number', 'inputmode="decimal" step="any"')) + fld('Interest rate (% p.a.)', inp('f_rate', h.rate, 'number', 'inputmode="decimal" step="any"')) + '</div>';
        x += '<div class="grid2">' + fld('Start date', inp('f_start', h.startDate || C.isoDate(new Date()), 'date')) + fld('Compounding', '<select id="f_comp">' + [['quarterly', 'Quarterly'], ['monthly', 'Monthly'], ['half-yearly', 'Half-yearly'], ['yearly', 'Yearly'], ['simple', 'Simple interest']].map(function (o) { return '<option value="' + o[0] + '"' + ((h.compounding || 'quarterly') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>') + '</div>';
        x += '<div class="grid2">' + fld('Tenure (months)', inp('f_tm', h.tenureMonths, 'number', 'inputmode="numeric"')) + fld('+ days', inp('f_td', h.tenureDays, 'number', 'inputmode="numeric"')) + '</div>';
        x += '<div class="grid2">' + fld('Maturity date (fills tenure)', inp('f_mdate', h.startDate ? (function () { var md = C.fdValue(h).maturityDate; return md ? isoDay(md) : ''; })() : '', 'date')) + fld('Maturity amount on receipt (₹)', inp('f_mamt', h.maturityAmount, 'number', 'inputmode="decimal" step="any" placeholder="optional"')) + '</div>';
        x += '<div class="grid2">' + fld('FD / receipt number', inp('f_fdno', h.fdNo, 'text', 'autocapitalize="characters"')) + fld('Notes', inp('f_notes', h.notes)) + '</div>';
        x += '<div class="grid2">' + fld('Nominee', inp('f_nominee', h.nominee || '', 'text', 'autocapitalize="words" placeholder="blank if none"')) + '</div>';
        if (!isNew) {
          // 2.7.9: a matured FD that was paid out or renewed stops counting in net worth
          var fdMd = C.fdValue(h).maturityDate;
          x += '<div class="grid2">' + fld('Status', '<select id="f_fdst">' + [['', 'Active'], ['closed', 'Closed (paid out)'], ['renewed', 'Renewed']].map(function (o) { return '<option value="' + o[0] + '"' + ((h.fdStatus || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>') +
            fld('Closed / renewed on', inp('f_cdate', h.closedDate || (fdMd ? isoDay(fdMd) : ''), 'date')) + '</div>';
          x += '<p class="hint" style="margin-top:-6px">Closed and renewed FDs are kept on the FDs screen under “Closed / renewed” but no longer count in net worth or any total.</p>';
        }
        if (h.renewedFrom) x += '<p class="hint">Renewal of an earlier FD: principal = its maturity value, start = its maturity date. Check the new rate and tenure.</p>';
        x += '<div class="row between toggle-row"><div><b>Maturity reminder</b><div class="hint">Dashboard alert' + ' and notification before it matures</div></div><label class="switch"><input type="checkbox" id="f_rem"' + (h.remind !== false ? ' checked' : '') + '><span></span></label></div>';
        if (!isNew) x += '<div class="row"><button type="button" class="btn ghost sm grow" id="fd_gcal">📅 Google Calendar</button><button type="button" class="btn ghost sm grow" id="fd_ics">📅 Calendar file (.ics)</button></div>';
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
      var scanSt = { files: [] };
      if (type === 'fd') bindFdScan(body, h, scanSt);

      function preview() {
        var p = $('#f_prev', body); if (!p) return;
        if (type === 'fd') {
          // v2.5 FD calculator: principal + rate + start + tenure (or maturity date) -> maturity amount, interest, value today.
          // Rate blank but maturity amount known -> rate worked out; principal blank but rate + maturity amount known -> principal worked out.
          var P0 = +g('f_p'), R0 = +g('f_rate'), M0 = +g('f_mamt'), tmv = +g('f_tm'), tdv = +g('f_td'), comp = g('f_comp') || 'quarterly';
          var yrs = (tmv || 0) / 12 + (tdv || 0) / 365, note = '';
          if (!(P0 > 0) && R0 > 0 && M0 > 0 && yrs > 0) { P0 = Math.round(M0 / C.fdAmountAt(1, R0, yrs, comp)); note = 'Principal worked out from the maturity amount: <b>' + C.fmtINR(P0, 0) + '</b> <button type="button" class="btn sm ghost" id="f_useP">Use it</button><br>'; }
          if (!(P0 > 0)) { p.innerHTML = 'Enter the principal (or the rate and maturity amount) to calculate the FD.'; return; }
          if (!g('f_start') || !yrs) { p.innerHTML = 'Add the start date and the tenure or maturity date to calculate maturity and interest.'; return; }
          var f = C.fdValue({ principal: P0, rate: R0, maturityAmount: M0, startDate: g('f_start'), tenureMonths: tmv, tenureDays: tdv, compounding: comp });
          if (!(f.rate > 0)) { p.innerHTML = note + 'Add the interest rate (or the maturity amount from the receipt) to calculate.'; return; }
          p.innerHTML = note + (f.rateDerived ? 'Rate worked out from the maturity amount: <b>' + f.rate.toFixed(2) + '% p.a.</b> <button type="button" class="btn sm ghost" id="f_useR">Use it</button><br>' : '') +
            '<div class="fd-kv calc"><div><small>Maturity amount</small><b>' + C.fmtINR(f.maturity, 0) + '</b></div><div><small>Interest at maturity</small><b class="gain">' + C.fmtINR(f.interestAtMaturity, 0) + '</b></div><div><small>Matures on</small><b>' + C.fmtDate(f.maturityDate) + '</b></div>' +
            '<div><small>Value today</small><b>' + C.fmtINR(f.current, 0) + '</b></div><div><small>Interest so far</small><b class="gain">' + C.fmtINR(f.interestEarned, 0) + '</b></div><div><small>Effective yield</small><b>' + f.yield.toFixed(2) + '%</b></div></div>' +
            '<small class="muted">' + esc(fdCompLabel(comp)) + ' compounding' + (comp === 'quarterly' ? ' (Indian bank default)' : '') + (M0 > 0 && !f.rateDerived && Math.abs(M0 - f.maturity) >= 2 ? ' · receipt says ' + C.fmtINR(M0, 0) : '') + '</small>';
          var up = $('#f_useP', body); if (up) up.onclick = function () { $('#f_p', body).value = P0; preview(); };
          var ur = $('#f_useR', body); if (ur) ur.onclick = function () { $('#f_rate', body).value = f.rate.toFixed(2); preview(); };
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
          h.symbol = C.cleanSymbol(g('f_symbol')); h.exchange = g('f_exch'); h.name = g('f_name') || h.symbol; h.qty = +g('f_qty'); h.avgPrice = +g('f_avg'); h.buyDate = g('f_date'); h.position = pos; h.status = g('f_status') || '';
          if (!h.symbol || !(h.qty > 0)) return toast('Symbol and quantity are required');
        } else if (type === 'mf') {
          h.schemeCode = g('f_code'); h.name = g('f_name'); h.units = +g('f_units'); h.invested = +g('f_inv'); h.buyDate = g('f_date');
          if (!h.schemeCode || !(h.units > 0)) return toast('Scheme and units are required');
        } else if (type === 'fd') {
          h.bank = g('f_bank'); h.principal = +g('f_p'); h.rate = +g('f_rate'); h.startDate = g('f_start'); h.tenureMonths = +g('f_tm') || 0; h.tenureDays = +g('f_td') || 0; h.compounding = g('f_comp'); h.notes = g('f_notes'); h.fdNo = g('f_fdno'); h.nominee = (g('f_nominee') || '').trim(); h.maturityAmount = +g('f_mamt') || ''; h.remind = $('#f_rem', body).checked;
          if (!(h.principal > 0) && h.rate > 0 && h.maturityAmount > 0 && (h.tenureMonths || h.tenureDays)) h.principal = Math.round(h.maturityAmount / C.fdAmountAt(1, h.rate, h.tenureMonths / 12 + h.tenureDays / 365, h.compounding || 'quarterly'));
          if (!h.compounding) h.compounding = 'quarterly';
          if (!(h.principal > 0) || !(h.tenureMonths || h.tenureDays)) return toast('Principal and tenure (or maturity date) are required');
          if ($('#f_fdst', body)) {
            var fst = g('f_fdst');
            if (fst) { h.fdStatus = fst; h.closedDate = g('f_cdate') || h.closedDate || (function () { var md = C.fdValue(h).maturityDate; return md ? isoDay(md) : C.isoDate(new Date()); })(); }
            else { delete h.fdStatus; delete h.closedDate; }
          }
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
        if (type === 'fd') saveFdDocs(h, scanSt.files).then(function () { notifyDueFds(); });
        if (type === 'fd' && h.renewedFrom) { var oldFd = S.holdings.filter(function (o) { return o.id === h.renewedFrom; })[0]; if (oldFd && isNew) { oldFd.renewedTo = h.id; if (!C.fdInactive(oldFd)) { oldFd.fdStatus = 'renewed'; oldFd.closedDate = h.startDate; } save(); render(true); } }
        if (type === 'fd' && h.fdStatus === 'renewed' && prevFdStatus !== 'renewed' && !h.renewedTo && !isNew) confirmBox('Add the renewed FD now? (same bank and folder, principal = maturity value)', function () { openRenewedFd(h.id); });
      };
      if ($('#f_del', body)) $('#f_del', body).onclick = function () { deleteHolding(h); };
    }, '', { size: 'form' });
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
    S.holdings.forEach(function (h) { if (h.type === 'stock' && h.symbol && inScope(h.memberId) && !stocks[h.symbol]) { stocks[h.symbol] = { h: h, v: 0 }; list.push(h); } if (stocks[h.symbol]) { var qq = CACHE.quotes[C.yahooSymbol(h.symbol, h.exchange)]; stocks[h.symbol].v += (+h.qty || 0) * (qq && qq.price ? qq.price : (+h.avgPrice || 0)); } });
    list.sort(function (a, b) { return stocks[b.symbol].v - stocks[a.symbol].v; });
    var chipList = list.slice(0, 20); if (newsFilter !== 'all' && newsFilter !== 'market' && chipList.every(function (h) { return h.symbol !== newsFilter; })) { var cur = list.filter(function (h) { return h.symbol === newsFilter; })[0]; if (cur) chipList.push(cur); }
    var x = '<div class="chips"><button class="chip' + (newsFilter === 'all' ? ' on' : '') + '" data-nf="all">My top holdings</button><button class="chip' + (newsFilter === 'market' ? ' on' : '') + '" data-nf="market">Market</button>';
    chipList.forEach(function (h) { x += '<button class="chip' + (newsFilter === h.symbol ? ' on' : '') + '" data-nf="' + esc(h.symbol) + '">' + esc(C.stockLabel(h)) + '</button>'; });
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
    var x = '<div class="card soft"><b>🔄 Statements sync, not duplicate</b><div class="hint">Import the latest holdings statement of one folder (e.g. Rajiv Dugar · Angel One). Holdings sold since the last import are removed, quantities and average prices are updated and new ones added, only for that broker / source. You see Added / Updated / Removed before anything changes.</div></div>';
    x += '<div class="card import-card"><div class="ic">📊</div><div class="grow"><b>Excel / CSV</b><div class="hint">Broker holdings export (Angel One, Zerodha, Groww, Upstox, ICICI Direct, HDFC Sec, Kotak…) or your own sheet.</div></div></div>';
    x += '<div class="card import-card"><div class="ic">📄</div><div class="grow"><b>PDF statement</b><div class="hint">Angel One / broker holding statements, CDSL / NSDL CAS, CAMS / KFintech. Password-protected PDFs supported.</div></div></div>';
    x += '<button class="btn block" id="pickFile">Choose file (Excel, CSV, PDF, photo, text)</button><input type="file" id="fileIn" accept=".xlsx,.xls,.xlsm,.ods,.csv,.pdf,.txt,.tsv,.htm,.html,.jpg,.jpeg,.png,.webp,image/*,text/*,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none">';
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
      openPreview({ drafts: d, source: 'Pasted text', detected: C.detectSource('', t), pasted: true });
    };
  }

  function readAsArrayBuffer(f) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; r.readAsArrayBuffer(f); }); }
  function readAsText(f) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; r.readAsText(f); }); }

  function importFile(f) {
    var name = (f.name || '').toLowerCase();
    toast('Reading ' + (f.name || 'file') + '…');
    var p;
    if (/\.pdf$/.test(name) || f.type === 'application/pdf') p = fileToText(f, function () { }).then(function (txt) {
      var drafts = C.parsePlainText(txt);
      return { drafts: drafts, source: f.name, rawText: txt, meta: C.textMeta(txt) };
    });
    else if (/^image\//.test(f.type) || /\.(jpe?g|png|webp|heic)$/.test(name)) p = fileToText(f, function (m) { toast(m); }).then(function (txt) {
      return { drafts: C.parsePlainText(txt), source: f.name + ' · photo', rawText: txt, meta: C.textMeta(txt) };
    });
    else if (/\.(xlsx|xls|xlsm|ods)$/.test(name) || /sheet|excel/.test(f.type)) p = readAsArrayBuffer(f).then(function (buf) {
      var wb = XLSX.read(buf, { type: 'array', cellDates: false });
      var sheets = wb.SheetNames.map(function (n) { return { name: n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' }) }; });
      // choose the sheet that gives the most holdings
      var best = null;
      sheets.forEach(function (s) { var t = C.tableAuto(s.rows); t.sheet = s; if (!best || t.drafts.length > best.drafts.length) best = t; });
      return { drafts: best.drafts, table: best.sheet.rows, headerIdx: best.headerIdx, mapping: best.mapping, source: f.name + ' · ' + best.sheet.name, sheets: sheets, meta: C.sheetMeta(best.sheet.rows, best.headerIdx) };
    });
    else p = readAsText(f).then(function (text) {
      var delim = C.detectDelimiter(text);
      if (delim) {
        var rows = C.parseCSV(text, delim), t = C.tableAuto(rows);
        if (t.drafts.length) return { drafts: t.drafts, table: rows, headerIdx: t.headerIdx, mapping: t.mapping, source: f.name, meta: C.sheetMeta(rows, t.headerIdx) };
      }
      return { drafts: C.parsePlainText(text), source: f.name, rawText: text, meta: C.textMeta(text) };
    });
    p.then(function (res) {
      var sample = res.rawText || (res.table || []).slice(0, 25).map(function (r) { return (r || []).join(' '); }).join('\n');
      res.detected = C.detectSource(f.name, sample);
      res.fileName = f.name;
      if (!res.drafts.length && !res.table && !res.rawText) return toast('No holdings found in this file');
      if (res.drafts.some(function (d) { return d.memberName; })) return openPreview(res);
      whoWhereStep(res, function (mid, src) { res.memberId = mid; res.detected = src; res.chosen = true; openPreview(res); });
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
    var defaultMember = res.memberId || defaultFolderId();
    var srcLabel0 = res.detected || '';
    var mode = res.pasted ? 'add' : 'sync';
    var FIELDS = [['', '— ignore —'], ['symbol', 'Symbol'], ['name', 'Name'], ['isin', 'ISIN'], ['qty', 'Quantity / units'], ['avg', 'Avg price'], ['invested', 'Invested amount'], ['ltp', 'Current price'], ['value', 'Current value'], ['exchange', 'Exchange'], ['date', 'Date'], ['member', 'Member'], ['position', 'Long/short']];
    openSheet('Review import' + (res.fileName ? ' · ' + res.fileName : ''), function (body, entry) {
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
        var known = C.brokerLabels().concat(S.holdings.map(function (h) { return h.source; })).filter(function (v, i, a) { return v && a.indexOf(v) === i; });
        x += '<div class="card soft import-target"><div class="grid2">' + fld('Main name › sub-folder', '<select id="p_member">' + memberOptions(defaultMember) + (anyMemberCol ? '<option value="__file">Use "member" column from file (exact holder names; old names find their sub-folder)</option>' : '') + '<option value="__new">+ New sub-folder / main name…</option></select>');
        x += fld('Source (broker / account)' + (res.detected ? ' <span class="badge pos">detected</span>' : ''), inp('p_source', srcLabel0, 'text', 'list="srcList" placeholder="e.g. Angel One, Zerodha, CAMS"') + '<datalist id="srcList">' + known.map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist>') + '</div>';
        x += fld('How to import', '<div class="seg" id="p_mode"><button type="button" data-v="sync" class="' + (mode === 'sync' ? 'on' : '') + '">Sync (replace this source)</button><button type="button" data-v="add" class="' + (mode === 'add' ? 'on' : '') + '">Add only</button></div>');
        x += '<p class="hint" style="margin:0">' + (mode === 'sync' ? 'Sync makes this folder match the file for this source: sold holdings are removed, quantities / avg prices updated, new ones added. Holdings from other brokers are not touched. You will see a preview first.' : 'Add only: rows are added; nothing is removed or updated.') + '</p></div>';
        x += '<div class="row" style="gap:8px;margin-bottom:10px;flex-wrap:wrap"><button class="btn sm ghost" id="p_resolve">🔎 Find symbols / scheme codes online</button><button class="btn sm ghost" id="p_addrow">+ Row</button><button class="btn sm ghost" id="p_all">Toggle all</button></div>';
        x += '<div class="tbl-wrap cardwrap"><table class="tbl cardify edit"><thead><tr><th>✓</th><th>Type</th><th>Symbol / code</th><th>Name</th><th>Qty / units</th><th>Avg price</th><th>Exch</th><th>Side</th><th>Date</th></tr></thead><tbody>';
        drafts.forEach(function (d, i) {
          x += '<tr class="' + (d.include ? '' : 'off') + '" data-r="' + i + '"><td class="ck" data-label="Include"><input type="checkbox" data-k="include"' + (d.include ? ' checked' : '') + '></td>';
          x += '<td data-label="Type"><select data-k="type"><option value="stock"' + (d.type === 'stock' ? ' selected' : '') + '>Stock</option><option value="mf"' + (d.type === 'mf' ? ' selected' : '') + '>MF</option></select></td>';
          x += '<td data-label="Symbol / code"><input data-k="' + (d.type === 'mf' ? 'schemeCode' : 'symbol') + '" value="' + esc(d.type === 'mf' ? (d.schemeCode || '') : d.symbol) + '" placeholder="' + (d.isin ? esc(d.isin) : '') + '" style="min-width:100px"></td>';
          x += '<td data-label="Name" class="wide-cell"><input data-k="name" value="' + esc(d.name) + '" style="min-width:150px"></td>';
          x += '<td data-label="Qty / units"><input data-k="qty" type="number" step="any" value="' + esc(d.qty) + '"></td>';
          x += '<td data-label="Avg price"><input data-k="avgPrice" type="number" step="any" value="' + esc(d.avgPrice || '') + '" placeholder="' + (d.ltp ? 'LTP ' + d.ltp : '') + '"></td>';
          x += '<td data-label="Exch"><select data-k="exchange"><option' + (d.exchange !== 'BSE' ? ' selected' : '') + '>NSE</option><option' + (d.exchange === 'BSE' ? ' selected' : '') + '>BSE</option></select></td>';
          x += '<td data-label="Side"><select data-k="position"><option value="long"' + (d.position !== 'short' ? ' selected' : '') + '>Long</option><option value="short"' + (d.position === 'short' ? ' selected' : '') + '>Short</option></select></td>';
          x += '<td data-label="Date"><input data-k="date" type="date" value="' + esc(d.date) + '"></td></tr>';
        });
        x += '</tbody></table></div>';
        if (!drafts.length) x += '<div class="card hint">No holding rows recognised automatically.' + (res.rawText ? ' Text extracted from the file is shown below; you can copy lines into the Paste box, or map columns above.' : '') + '</div>';
        if (res.rawText) x += '<details class="card"><summary>Show extracted text</summary><pre style="white-space:pre-wrap;font-size:11px;max-height:300px;overflow:auto">' + esc(res.rawText.slice(0, 20000)) + '</pre></details>';
        var missingAvg = drafts.filter(function (d) { return d.include && !d.avgPrice; }).length;
        if (missingAvg) x += '<p class="hint">' + missingAvg + ' row(s) have no average price (common in CAS statements). Enter your buy price for accurate P&amp;L; otherwise they are saved with avg price 0 and the whole value shows as gain.</p>';
        x += '<div class="sticky-save"><button class="btn block" id="p_save">Review changes (' + drafts.filter(function (d) { return d.include; }).length + ' rows) ›</button></div>';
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
        $$('#p_mode button', body).forEach(function (b) { b.onclick = function () { keepTop(); mode = b.getAttribute('data-v'); draw(); }; });
        $('#p_source', body).oninput = function () { srcLabel0 = this.value; };
        $('#p_member', body).onchange = function () {
          if (this.value === '__new') { this.value = defaultMember; memberForm(null, function (m) { defaultMember = m.id; draw(); }); }
          else if (this.value !== '__file') defaultMember = this.value;
        };
      }
      function needsLookup(d) { return d.include && ((d.type === 'stock' && (!d.symbol || /\s/.test(d.symbol))) || (d.type === 'mf' && !d.schemeCode)); }
      function updateCount() { var b = $('#p_save', body); if (b) b.textContent = 'Review changes (' + drafts.filter(function (d) { return d.include; }).length + ' rows) ›'; }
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
      function keepTop() { var sel = $('#p_member', body); if (sel && sel.value !== '__new') defaultMember = sel.value === '__file' ? defaultMember : sel.value; var so = $('#p_source', body); if (so) srcLabel0 = so.value.trim(); }
      function saveAll() {
        var sel = $('#p_member', body).value, source = $('#p_source', body).value.trim().replace(/\s+/g, ' ');
        if (!source) return toast('Enter the source (broker / account) of this statement');
        if (sel === '__new') return toast('Choose a folder');
        var groups = {}, order = [];
        // rows whose symbol could not be found: keep them under a name-based code, valued at the statement price
        drafts.forEach(function (d) {
          if (d.include && d.type === 'stock' && !C.cleanSymbol(d.symbol || '') && (d.name || d.isin)) {
            d.symbol = d.isin || String(d.name).toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 20);
            d.symGuess = 1;
          }
        });
        drafts.forEach(function (d) {
          if (!d.include || !(+d.qty > 0)) return;
          var memberId = sel;
          if (sel === '__file') {
            // exact holder-name match only ("Rajiv Dugar HUF" never goes to "Rajiv Dugar")
            var pk = C.personKey(d.memberName);
            var pp = (S.persons || []).filter(function (p) { return pk && C.personKey(p.name) === pk; })[0];
            // 2.7: an old name that was organised into a sub-folder still finds that sub-folder
            var viaFolder = !pp && pk && S.members.filter(function (m) { return m.fromName && C.personKey(m.fromName) === pk && C.sameSource(m.broker, source); })[0] || (!pp && pk && S.members.filter(function (m) { return m.fromName && C.personKey(m.fromName) === pk; })[0]);
            if (viaFolder && person(viaFolder.personId)) { memberId = viaFolder.id; if (!groups[memberId]) { groups[memberId] = { memberId: memberId, drafts: [] }; order.push(memberId); } groups[memberId].drafts.push(d); return; }
            if (!pp && pk) pp = (S.persons || []).filter(function (p) { return (p.aliases || []).some(function (a) { return C.personKey(a) === pk; }); })[0];
            if (!pp && d.memberName) { pp = { id: 'p_' + C.uid(), name: d.memberName.trim(), entity: C.entityGuess(d.memberName), relation: '', color: Charts.PALETTE[S.persons.length % Charts.PALETTE.length], profile: {} }; S.persons.push(pp); }
            var mm = pp && S.members.filter(function (m) { return m.personId === pp.id && C.sameSource(m.broker, source); })[0];
            if (!mm && pp) { mm = { id: C.uid(), name: pp.name + ' · ' + source, relation: pp.relation || '', color: Charts.PALETTE[S.members.length % Charts.PALETTE.length], personId: pp.id, kind: C.folderKindGuess(source), broker: source }; S.members.push(mm); delete pp.suggested; }
            memberId = mm ? mm.id : defaultMember;
          }
          if (!groups[memberId]) { groups[memberId] = { memberId: memberId, drafts: [] }; order.push(memberId); }
          groups[memberId].drafts.push(d);
        });
        if (!order.length) return toast('No rows selected');
        var m0 = member(order[0]); if (m0 && !m0.broker && order.length === 1 && m0.kind !== 'other') { m0.broker = source; }
        openSyncPreview(order.map(function (k) { return groups[k]; }), source, mode, function () { setTab('holdings'); refreshAll(); });
      }
      draw();
      if (drafts.some(needsLookup)) setTimeout(resolveAll, 60);
    });
  }

  // ---------------- web-only settings: install + relays ----------------
  var installEvt = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; renderInstall(); });
  window.addEventListener('appinstalled', function () { installEvt = null; toast('App installed'); renderInstall(); });
  function isStandalone() { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; }
  function renderInstallTop() {
    var b = $('#installTop'); if (b) { b.hidden = !installEvt || isStandalone(); b.onclick = doInstall; }
    var d = $('#drawerInstall'); if (d) { d.hidden = isStandalone(); d.onclick = function () { if (drawerIsOverlay()) closeDrawer(); doInstall(); }; }
  }
  function renderInstall() { renderInstallTop(); }

  // ---------------- settings (menu of popups) ----------------
  function renderSettings(el) {
    var rows = [
      ['family', '👪', 'Persons & folders', (S.persons || []).length + ' persons · ' + S.members.length + ' folders'],
      ['manage', '👥', 'Manage profiles', 'Add, delete, move or reorder main names and sub-folders'],
      ['check', '🩺', 'Check accounts', 'Every sub-folder with broker, holdings and issues'],
      ['nottrading', '💤', 'Not trading', 'Held stocks with no price, no trade for ' + A.NT_DAYS + ' days or zero volume · move them to a sub-folder'],
      ['newlist', '🆕', 'New listings', 'Stocks you hold that listed in the last 12 months'],
      ['sidepanel', '📌', 'Side panel (shortcuts)', S.settings.sidePanel ? 'On · ' + spItems().filter(Boolean).length + ' of 5 slots used' : 'Off · 5 quick shortcuts on the side of the screen'],
      ['brokers', '🏦', 'Brokers, banks & accounts', 'Fix which broker / bank each account is with · add new ones'],
      ['prices', '⚡', 'Live prices & data sources', S.settings.liveExchange ? 'NSE / BSE first, Yahoo fallback' : 'Yahoo only (~15 min delayed)'],
      ['security', '🔒', 'Security, PIN & fingerprint', S.settings.pin ? 'PIN on' + (window.Secure && Secure.bio.enrolled() ? ' · fingerprint / Face ID on' : '') + (S.settings.lockOnOpen ? ' · locks when opened' : ' · required for profiles') : 'No PIN set'],
      ['apikeys', '🔑', 'API keys & live data', apiKeysSummary()],
      ['appearance', '🎨', 'Appearance & behaviour', layoutInfo(S.settings.layout)[1] + ' layout · ' + themeInfo(S.settings.theme)[1] + ' theme · asks before exit' + (S.settings.autoRefresh ? ' · auto-refresh on' : '')],
      ['reminders', '⏰', 'FD maturity reminders', remCfg().on ? remCfg().days.map(function (d) { return d ? d + ' d' : 'same day'; }).join(', ') + ' before' + (remCfg().notify ? ' · notifications on' : '') : 'Off'],
      ['update', '🔄', 'Check for updates', updateInfo ? 'Version ' + updateInfo.version + ' available · tap to update' : 'Installed ' + APP_VERSION],
      ['backup', '💾', 'Privacy, backup & restore', 'Encrypted backup file · Dropbox (your own app folder)' + (dbxConnected() ? ' · connected' : '')],
      ['install', '⬇', 'Install app', isStandalone() ? 'Installed' : 'Phone home screen or PC app'],
      ['about', 'ℹ️', 'About', 'Dugar Portfolio ' + APP_VERSION]
    ];
    var x = '<div class="card set-themes"><div class="row between"><h3 style="margin:0">🎨 Themes</h3><button type="button" class="btn sm ghost" id="setThMore">More…</button></div><div class="mt">' + themesPickerHtml() + '</div></div>';
    x += '<div class="card menu-list">' + rows.map(function (r) {
      var pd = SET_DEST[r[0]];
      return '<button type="button" class="menu-row" data-set="' + r[0] + '"><span class="mr-ic">' + r[1] + '</span><span class="grow"><b>' + esc(r[2]) + '</b><small>' + esc(r[3]) + '</small></span>' + (pd ? pinHtml(pd) : '') + '<span class="muted">›</span></button>';
    }).join('') + '</div>';
    x += '<div class="card hint">🔒 All portfolio data, profiles and documents are stored only in this browser on this device. Nothing is uploaded unless you turn on Dropbox backup (encrypted on this device first, into your own private app folder). API keys are encrypted here and sent only to the provider / relay you set for them.</div>';
    x += '<button class="btn danger block" id="wipe">Delete all data on this device</button>';
    el.innerHTML = x;
    bindPins(el);
    bindThemesPicker(el, function () { render(true); });
    $('#setThMore', el).onclick = function () { openAppearance(); };
    $$('[data-set]', el).forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-set');
        if (k === 'family') setTab('family');
        else if (k === 'manage') openManageProfiles();
        else if (k === 'check') openAccountsCheck();
        else if (k === 'nottrading') openNotTrading();
        else if (k === 'newlist') goDest('act:newlist');
        else if (k === 'sidepanel') openSidePanelSettings();
        else if (k === 'prices') openPriceSettings();
        else if (k === 'brokers') openBrokers();
        else if (k === 'security') openSecurity();
        else if (k === 'apikeys') setTab('apikeys');
        else if (k === 'appearance') openAppearance();
        else if (k === 'backup') openBackup();
        else if (k === 'install') doInstall();
        else if (k === 'reminders') openReminderSettings();
        else if (k === 'update') { if (updateInfo) openUpdateSheet(); else checkForUpdate(true); }
        else openAbout();
      };
    });
    $('#wipe', el).onclick = function () {
      confirmBox('Delete ALL persons, folders, holdings, profiles, documents and saved API keys from this ' + (WEB ? 'browser' : 'phone') + '?', function () {
        S = C.emptyState(); CACHE = { quotes: {}, navs: {}, news: {} }; memberFilter = ''; personFilter = ''; unlockedUntil = 0;
        if (window.Vault) Vault.clearDocs().catch(function () { });
        if (window.Secure) { Secure.vault.reset(); Secure.bio.remove(); } try { localStorage.removeItem('fp_dbx_on'); } catch (e) { } clsFilter = '';
        save(); saveCache(); applyTheme(); render(); renderDrawerScope(); toast('All data deleted');
      });
    };
  }
  function openAppearance() {
    openSheet('Appearance & behaviour', function (body) {
      function draw() {
        var cur = S.settings.theme || 'auto';
        var x = '<div class="field"><label>Layout</label><div class="layout-pick" id="layoutSeg">' + LAYOUTS.map(function (l) {
          return '<button type="button" data-v="' + l[0] + '" class="opt-card layout-opt' + (layoutName() === l[0] ? ' on' : '') + '"><span class="lo-prev lo-' + l[0] + '"><i></i><i></i><i></i><i></i></span><b>' + esc(l[1]) + '</b><small>' + esc(l[2]) + '</small></button>';
        }).join('') + '</div><div class="hint">Changes how screens are arranged. Colours come from the theme below.</div></div>';
        x += '<div class="field"><label>Colour theme</label><div class="theme-grid" id="themeSeg">' + THEMES.map(function (t) {
          var sw = t[4];
          return '<button type="button" data-v="' + t[0] + '" class="theme-opt' + (cur === t[0] ? ' on' : '') + '"><span class="th-prev" style="background:' + sw[0] + '"><i style="background:linear-gradient(135deg,' + sw[1] + ',' + sw[2] + ')"></i></span><span>' + esc(t[1]) + '</span></button>';
        }).join('') + '</div><div class="hint">New in 2.7.9: <b>Mint</b> (light, mint-to-teal cards, charcoal top bar) and <b>Midnight</b> (navy side menu and panels, green cards, orange chips); also in Menu › Themes. 2.7: <b>Neon 3D Dark</b>, <b>Dial Glow</b> and <b>Lavender 3D</b> — soft 3D cards with depth, glowing rings for allocation %, gradient charts, on every screen. 2.6: Neon pulse, Midnight dial, Violet night, Soft indigo. “Classic” keeps the original look (light or dark with your phone). Saved on this device.</div></div>';
        x += '<div class="field"><label>Back button</label><div class="card soft yn-note">🚪 Back closes popups and returns to the previous screen. On the Home dashboard it always asks <b>“Exit Dugar Portfolio?”</b> with <b>Yes</b> / <b>No</b> (also in the installed app). Menu › Exit app asks the same.</div></div>';
        var ds = S.settings.dataStyle === 'column' ? 'column' : 'heat';
        x += '<div class="field"><label>Data style (whole app)</label><div class="style-pick" id="dsSeg"><button type="button" data-v="heat" class="opt-card ds-opt' + (ds === 'heat' ? ' on' : '') + '"><span class="ds-prev ds-heat"><i></i><i></i><i></i><i></i><i></i></span><b>🔥 Heat</b><small>Heatmap tiles and cells coloured by % change</small></button><button type="button" data-v="column" class="opt-card ds-opt' + (ds === 'column' ? ' on' : '') + '"><span class="ds-prev ds-col"><i></i><i></i><i></i><i></i><i></i></span><b>📊 Column</b><small>Column / bar charts and plain columnar tables</small></button></div><div class="hint">Every screen follows this: dashboard, holdings, stocks, sectors, indices, advances / declines, family, and single person or folder views. A toggle on a screen changes only that screen until you reopen the app.</div></div>';
        x += '<div class="row between toggle-row"><div><b>Show side panel</b><div class="hint">5 shortcuts on the right edge (Menu › Side panel to fill the slots)</div></div><label class="switch"><input type="checkbox" id="spOn2"' + (S.settings.sidePanel ? ' checked' : '') + '><span></span></label></div>';
        x += '<div class="row between toggle-row"><div><b>Auto-refresh prices</b><div class="hint">' + (WEB ? 'Every 5 min' : 'Every 60 s') + ' during NSE hours (9:15–15:30 IST, Mon–Fri)</div></div><label class="switch"><input type="checkbox" id="autoRf"' + (S.settings.autoRefresh ? ' checked' : '') + '><span></span></label></div>';
        body.innerHTML = x;
        $$('#themeSeg button', body).forEach(function (b) { b.onclick = function () { S.settings.theme = b.getAttribute('data-v'); save(); applyTheme(); draw(); }; });
        $$('#layoutSeg button', body).forEach(function (b) { b.onclick = function () { S.settings.layout = b.getAttribute('data-v'); save(); applyLayout(); draw(); render(true); toast(layoutInfo(S.settings.layout)[1] + ' layout'); }; });
        $$('#dsSeg button', body).forEach(function (b) { b.onclick = function () { S.settings.dataStyle = b.getAttribute('data-v'); styleOverride = {}; save(); applyDataStyle(); draw(); render(true); toast((S.settings.dataStyle === 'column' ? 'Column' : 'Heat') + ' style everywhere'); }; });
        $('#autoRf', body).onchange = function () { S.settings.autoRefresh = this.checked; save(); };
        $('#spOn2', body).onchange = function () { S.settings.sidePanel = this.checked; save(); renderSidePanel(); };
      }
      draw();
    }, '', { size: 'form' });
  }
  function openPriceSettings() {
    openSheet('Live prices & data sources', function (body) {
      var nc = WEB ? window.WebNet.getConfig() : {};
      var x = '<div class="row between toggle-row"><div><b>Prefer NSE / BSE live prices</b><div class="hint">NSE India quote for NSE stocks, BSE India for BSE scrips (and as the second try). Falls back to Yahoo Finance (~15 min delayed) automatically.</div></div><label class="switch"><input type="checkbox" id="liveEx"' + (S.settings.liveExchange ? ' checked' : '') + '><span></span></label></div>';
      x += '<div class="card soft"><b>Status</b><div class="hint" id="exStat">' + exStatusHtml() + '</div><button class="btn sm ghost mt" id="exTest" type="button">Test NSE · BSE · Yahoo now</button><div id="exOut" class="hint mt"></div></div>';
      if (WEB) {
        x += '<div class="section-title">Your own proxy (recommended for NSE live)</div>';
        x += '<p class="hint">Through the free public relay (r.jina.ai) NSE / BSE live quotes are fetched for your ' + 10 + ' biggest holdings per refresh (the relay allows ~20 requests a minute); the rest use Yahoo. NSE sometimes blocks public relays; then BSE and Yahoo are used automatically. A free Cloudflare Worker of your own removes the limit and is more reliable (copy-paste script in the README). The proxy only forwards public price requests; your portfolio never leaves the device.</p>';
        x += fld('Custom proxy (tried first)', inp('n_custom', nc.custom, 'text', 'placeholder="https://my-proxy.workers.dev/?url=" autocapitalize="off" spellcheck="false"'));
        x += '<p class="hint" style="margin-top:-6px">Prefix ending in <b>=</b> gets the URL encoded; or use <b>{url}</b> as a placeholder; otherwise the URL is appended as-is.</p>';
        x += '<details class="card soft"><summary><b>Advanced relays</b></summary><div class="mt">' + fld('Public relay prefix', inp('n_relay', nc.relay, 'text', 'autocapitalize="off" spellcheck="false"'));
        x += fld('News converter prefix (rss2json)', inp('n_rss', nc.rss, 'text', 'autocapitalize="off" spellcheck="false"'));
        x += fld('rss2json API key (optional)', inp('n_key', nc.rssKey, 'text', 'autocapitalize="off" spellcheck="false"')) + '</div></details>';
        x += '<div class="row"><button class="btn grow" id="n_save" type="button">Save</button><button class="btn ghost grow" id="n_reset" type="button">Defaults</button></div>';
      }
      x += '<p class="hint mt">Sources: NSE India, BSE India, Yahoo Finance (unofficial), mfapi.in / AMFI for MF NAV, NSE corporate calendar, Google News.</p>';
      body.innerHTML = x;
      $('#liveEx', body).onchange = function () { S.settings.liveExchange = this.checked; save(); if (this.checked) refreshAll({ force: true }); else render(true); };
      var g = function (id) { var e = $('#' + id, body); return e ? e.value.trim() : ''; };
      if (WEB) {
        $('#n_save', body).onclick = function () { window.WebNet.setConfig({ custom: g('n_custom'), relay: g('n_relay'), rss: g('n_rss'), rssKey: g('n_key') }); EX.nseFail = 0; EX.nseDownUntil = 0; toast('Saved'); };
        $('#n_reset', body).onclick = function () { window.WebNet.setConfig({}); closeTop(); openPriceSettings(); toast('Defaults restored'); };
      }
      $('#exTest', body).onclick = function () {
        if (WEB) window.WebNet.setConfig({ custom: g('n_custom'), relay: g('n_relay') || window.WebNet.defaults().relay, rss: g('n_rss') || window.WebNet.defaults().rss, rssKey: g('n_key') });
        var out = $('#exOut', body); out.innerHTML = 'Testing… (can take ~30 s)';
        var h = { symbol: 'RELIANCE', exchange: 'NSE' }, t0;
        var tests = [
          ['NSE India (RELIANCE)', function () { return nseQuote(h); }],
          ['BSE India (500325)', function () { return bseQuote({ symbol: '500325', exchange: 'BSE' }); }],
          ['Yahoo (RELIANCE.NS)', function () { return yahoo('/v8/finance/chart/RELIANCE.NS?range=1d&interval=1d').then(function (t) { var q = C.parseYahooChart(t); q.src = 'yahoo'; return q; }); }]
        ];
        if (WEB) window.WebNet.clearCache();
        pool(tests, 1, function (tt) {
          t0 = Date.now();
          return tt[1]().then(function (q) { return '✅ ' + tt[0] + ': ' + C.fmtINR(q.price) + ' · ' + srcLabel(q) + ' · ' + (Date.now() - t0) + ' ms'; }, function (e) { return '❌ ' + tt[0] + ': ' + e.message; });
        }).then(function (r) {
          if (/❌ NSE/.test(r[0])) { EX.nseFail = 2; EX.nseDownUntil = Date.now() + 30 * 60000; } else { EX.nseFail = 0; EX.nseDownUntil = 0; }
          out.innerHTML = r.map(esc).join('<br>') + (/❌ NSE/.test(r[0]) ? '<br><b>NSE is blocked on this route.</b> BSE live + Yahoo are used instead. Add your own proxy above for NSE live.' : '');
          var st = $('#exStat', body); if (st) st.innerHTML = exStatusHtml();
        });
      };
    }, '', { size: 'form' });
  }
  function exStatusHtml() {
    var parts = [priceMixText()];
    parts.push(nseAvailable() ? 'NSE route: will be tried' + (EX.nseErr ? ' (last error: ' + esc(EX.nseErr.slice(0, 60)) + ')' : '') : 'NSE route: blocked, paused until ' + clockIST(EX.nseDownUntil) + ' (BSE + Yahoo in use)');
    if (EX.lastRun) parts.push('Last exchange refresh ' + clockIST(EX.lastRun) + ': ' + EX.ok.nse + ' NSE, ' + EX.ok.bse + ' BSE');
    parts.push('Live quotes per refresh: ' + (S.settings.liveExchange ? exchangeBudget() + ' biggest holdings' : 'off'));
    return parts.join('<br>');
  }
  function openSecurity() {
    openSheet('Security, PIN & fingerprint', function (body) {
      function draw() {
        var on = !!(S.settings.pin && S.settings.pin.hash);
        var bioOn = !!(window.Secure && Secure.bio.enrolled());
        var x = '<div class="card soft"><b>' + (on ? '🔒 App PIN is on' : '🔓 No app PIN') + '</b><div class="hint">' + (on ? 'The PIN is required to open any person\'s profile and documents' + (S.settings.lockOnOpen ? ', and to open the app' : '') + '. It unlocks for 5 minutes.' : 'Set a 4–8 digit PIN to protect profiles (PAN, Aadhaar, bank accounts, documents).') + '</div></div>';
        x += on ? '<div class="row"><button class="btn ghost grow" id="pinChange">Change PIN</button><button class="btn danger grow" id="pinOff">Turn off PIN</button></div><button class="btn ghost block mt" id="pinLock">Lock now</button>' : '<button class="btn block" id="pinSet">Set app PIN</button>';
        if (on) {
          x += '<div class="section-title">Fingerprint / Face ID</div>';
          x += '<div class="row between toggle-row"><div><b>Unlock with fingerprint / Face ID</b><div class="hint" id="bioHint">Uses this device\'s own fingerprint, face or screen lock (WebAuthn, nothing leaves the device). The PIN always keeps working, so you can never be locked out.</div></div><label class="switch"><input type="checkbox" id="bioTg"' + (bioOn ? ' checked' : '') + '><span></span></label></div>';
          x += '<div class="row between toggle-row"><div><b>Ask when the app opens</b><div class="hint">PIN or fingerprint when Dugar Portfolio starts and after 5 minutes in the background.</div></div><label class="switch"><input type="checkbox" id="lockOpen"' + (S.settings.lockOnOpen ? ' checked' : '') + '><span></span></label></div>';
          if (bioOn && window.Secure && Secure.vault.exists()) x += '<button class="btn ghost block mt" id="bioVault">' + (Secure.vault.hasBio() ? '🔑 Fingerprint also unlocks API keys ✓ (tap to unlink)' : '🔑 Also unlock API keys with fingerprint') + '</button>';
        } else x += '<div class="card soft hint mt">Set a PIN first to turn on fingerprint / Face ID unlock (the PIN stays as the fallback).</div>';
        x += '<p class="hint mt">The PIN is stored only as a salted PBKDF2 hash on this device. It is a privacy lock for the app screen: it does not encrypt the browser storage, so keep the device itself locked. API keys and encrypted backups use their own passphrase (AES-256-GCM). If you forget the PIN, delete this site\'s data in the browser and restore a backup. Masked numbers (PAN, Aadhaar, accounts) are shown in full only when tapped and hide again after 20 seconds.</p>';
        body.innerHTML = x;
        if ($('#pinSet', body)) $('#pinSet', body).onclick = function () { newPin(draw); };
        if ($('#pinChange', body)) $('#pinChange', body).onclick = function () { requirePinFresh(function () { newPin(draw); }); };
        if ($('#pinOff', body)) $('#pinOff', body).onclick = function () { requirePinFresh(function () { delete S.settings.pin; S.settings.lockOnOpen = false; if (window.Secure) Secure.bio.remove(); save(); unlockedUntil = 0; toast('PIN turned off (fingerprint unlock removed too)'); draw(); render(true); }); };
        if ($('#pinLock', body)) $('#pinLock', body).onclick = function () { unlockedUntil = 0; if (window.Secure) Secure.vault.lock(); toast('Locked'); if (S.settings.lockOnOpen) { closeTop(); showAppLock(); } };
        var tg = $('#bioTg', body);
        if (tg) {
          if (window.Secure) Secure.bio.supported().then(function (ok) { if (!ok && !bioOn) { tg.disabled = true; var hh = $('#bioHint', body); if (hh) hh.innerHTML = 'Not available here: this browser / device does not offer fingerprint or Face ID to websites (needs Chrome, Edge or Safari with a screen lock set, and the https app address). The PIN keeps working.'; } });
          tg.onchange = function () {
            var want = tg.checked; draw();
            if (!want) return confirmBox('Remove fingerprint / Face ID unlock from this device? The PIN keeps working.', function () { Secure.bio.remove(); toast('Fingerprint unlock removed'); draw(); });
            requirePinFresh(function () {
              Secure.bio.enrol({ displayName: 'Dugar Portfolio (this device)' }).then(function (rec) {
                toast('Fingerprint / Face ID unlock is on');
                draw();
                if (rec.prf && Secure.vault.isUnlocked()) confirmBox('Also unlock your API keys with the fingerprint?', function () { Secure.vault.linkBio().then(function () { toast('API keys: fingerprint unlock on'); draw(); }, function (e) { toast(e.message); }); });
              }, function (e) { toast(e.message); draw(); });
            });
          };
        }
        var lo = $('#lockOpen', body);
        if (lo) lo.onchange = function () { S.settings.lockOnOpen = lo.checked; save(); toast(lo.checked ? 'The app will ask for the PIN when it opens' : 'No lock when the app opens'); draw(); };
        var bv = $('#bioVault', body);
        if (bv) bv.onclick = function () {
          if (Secure.vault.hasBio()) { Secure.vault.unlinkBio(); toast('API keys: passphrase only'); return draw(); }
          unlockKeys(function () { Secure.vault.linkBio().then(function () { toast('API keys: fingerprint unlock on'); draw(); }, function (e) { toast(e.message); }); });
        };
      }
      draw();
    }, '', { size: 'form' });
  }
  function requirePinFresh(cb) { unlockedUntil = 0; requirePin('Confirm your current PIN.', cb, { pinOnly: true }); }
  function newPin(done) {
    pinPrompt('New PIN', '4–8 digits', function (pin, close1) {
      close1();
      pinPrompt('Confirm PIN', 'Enter the same PIN again', function (pin2, close2) {
        if (pin2 !== pin) return close2('PINs do not match');
        Vault.makePin(pin).then(function (rec) { S.settings.pin = rec; save(); unlockedUntil = Date.now() + 5 * 60000; close2(); toast('App PIN set'); render(true); if (done) done(); }).catch(function (e) { close2(e.message); });
      });
    });
  }
  // ---------------- 2.6: encrypted backups (local file + Dropbox app folder) ----------------
  function dbxConnected() { try { return localStorage.getItem('fp_dbx_on') === '1'; } catch (e) { return false; } }
  function buildBackupObj(withDocs, withKeys) {
    var d = new Date();
    var obj = { app: 'DugarPortfolio', version: C.STATE_VERSION, appVersion: APP_VERSION, exportedAt: d.toISOString(), state: S };
    if (withKeys && window.Secure) { var rec = Secure.vault.exportRecord(); if (rec) obj.secure = rec; } // stays encrypted with the key-vault passphrase
    return (withDocs && window.Vault ? Vault.exportDocs().then(function (docs) { obj.docs = docs; }) : Promise.resolve()).then(function () { return obj; });
  }
  function encryptBackup(obj, pass) {
    return Secure.crypto.encryptText(JSON.stringify(obj), pass, { app: 'DugarPortfolio', appVersion: APP_VERSION, exportedAt: obj.exportedAt, hasDocs: !!obj.docs, hasKeys: !!obj.secure });
  }
  function askBackupPass(cb) {
    passPrompt('Backup passphrase', 'The backup is encrypted on this device with this passphrase (AES-256-GCM). You need it to restore. It is not saved anywhere.', { confirm: true, min: 8, okText: 'Encrypt' }, cb);
  }
  // restore an encrypted envelope: ask the passphrase, decrypt locally, then hand the JSON to onPlain(text)
  function decryptBackupFlow(env, onPlain) {
    passPrompt('Restore encrypted backup', 'Enter the passphrase used when this backup was made' + (env.exportedAt ? ' (' + String(env.exportedAt).slice(0, 10) + ')' : '') + '.', { okText: 'Decrypt' }, function (pass, done) {
      Secure.crypto.decryptText(env, pass).then(function (plain) { done(); onPlain(plain); }, function (e) { done(e.message); });
    });
  }
  function withDropbox(fn) {
    unlockKeys(function () {
      var cfg = Secure.vault.get().dropbox || {};
      LiveData.Dropbox.token(cfg).then(function (r) {
        var p = r.updates ? (function () { var d = Secure.vault.get(); Object.assign(d.dropbox, r.updates); return Secure.vault.put(d); })() : Promise.resolve();
        return p.then(function () { return fn(r.token, cfg); });
      }).catch(function (e) { toast('Dropbox: ' + e.message); });
    });
  }
  function dropboxSetup(onDone) {
    var ensureVault = function (cb) {
      if (Secure.vault.exists()) return unlockKeys(cb);
      passPrompt('Create key vault', 'Dropbox access is stored encrypted in the key vault. Choose its passphrase (8+ characters).', { confirm: true, min: 8, okText: 'Create' }, function (pass, done) { Secure.vault.setup(pass).then(function () { done(); cb(); }, function (e) { done(e.message); }); });
    };
    picker('Connect your Dropbox', [
      { label: '🔗 Sign in with my Dropbox app (PKCE)', sub: 'Uses your own app key (App folder access). Recommended: refreshes by itself.', value: 'oauth' },
      { label: '📋 Paste an access token', sub: 'Generated in your Dropbox app console. Short-lived tokens expire after ~4 hours.', value: 'token' }
    ], function (how) {
      ensureVault(function () {
        if (how === 'token') return passPrompt('Dropbox access token', 'From dropbox.com/developers/apps › your app › Generate access token. Stored encrypted on this device.', { okText: 'Save', placeholder: 'sl.…' }, function (tok, done) {
          tok = tok.trim(); var d = Secure.vault.get(); d.dropbox = { mode: 'token', token: tok };
          Secure.vault.put(d).then(function () { localStorage.setItem('fp_dbx_on', '1'); done(); toast('Dropbox connected'); if (onDone) onDone(); }, function (e) { done(e.message); });
        });
        passPrompt('Dropbox app key', 'Create a free app at dropbox.com/developers/apps (Scoped access › App folder; permissions files.content.write + files.content.read). Add this redirect URI in its settings: ' + LiveData.Dropbox.redirectUri(), { okText: 'Continue', placeholder: 'App key' }, function (key, done) {
          LiveData.Dropbox.startAuth(key.trim()).then(function (url) { done(); location.href = url; }, function (e) { done(e.message); });
        });
      });
    });
  }
  // back from Dropbox with ?code=: unlock the vault, swap the code for tokens, save them encrypted
  function finishDropboxAuth() {
    if (!window.LiveData) return;
    var pend = LiveData.Dropbox.pending(); if (!pend) return;
    setTab('settings');
    unlockKeys(function () {
      LiveData.Dropbox.finishAuth(pend).then(function (tk) {
        var d = Secure.vault.get(); d.dropbox = tk; return Secure.vault.put(d);
      }).then(function () { localStorage.setItem('fp_dbx_on', '1'); LiveData.Dropbox.clearPending(); toast('Dropbox connected'); openBackup(); }, function (e) { LiveData.Dropbox.clearPending(); toast('Dropbox sign-in failed: ' + e.message); });
    });
  }
  function openBackup() {
    openSheet('Privacy, backup & restore', function (body) {
      var x = '<div class="card soft hint">🔒 Everything stays on this device (browser storage + IndexedDB for documents). Nothing is public. Backups below are encrypted here before they leave the device; only you have the passphrase.</div>';
      x += '<div class="card soft"><b>🔐 Encrypted backup file (recommended)</b><div class="hint">Same content as the JSON backup, encrypted with your passphrase (AES-256-GCM, PBKDF2). Safe to keep in Drive, email or WhatsApp.</div><label class="row check-row"><input type="checkbox" id="bkKeys" checked> <span>Include the API-key vault <small class="muted">(stays locked with its own passphrase)</small></span></label><button class="btn block" id="encExport" type="button">Download encrypted backup (.dpbk)</button><button class="btn ghost block mt" id="encShare" type="button">Share encrypted backup</button></div>';
      x += '<div class="card soft"><b>☁️ Dropbox (your own private app folder)</b><div class="hint" id="dbxStat">' + (dbxConnected() ? 'Connected. Backups go to Apps › <i>your app</i> as encrypted .dpbk files.' : 'Not connected. Optional: uses your own Dropbox app; the file is encrypted before upload.') + '</div>' +
        (dbxConnected() ? '<button class="btn block mt" id="dbxUp" type="button">⬆ Back up to Dropbox now</button><button class="btn ghost block mt" id="dbxDown" type="button">⬇ Restore from Dropbox</button><button class="btn ghost block mt" id="dbxOff" type="button">Disconnect Dropbox</button>' : '<button class="btn ghost block mt" id="dbxOn" type="button">Connect Dropbox</button>') + '</div>';
      x += '<div class="card soft"><b>Export backup (plain JSON)</b><div class="hint">Persons, folders, holdings, profiles and settings in one JSON file' + '.</div>';
      x += '<label class="row check-row"><input type="checkbox" id="bkDocs"> <span>Include documents <small class="muted" id="bkDocInfo">(checking…)</small></span></label>';
      x += '<button class="btn block" id="exportBtn">Download backup (JSON)</button><button class="btn ghost block mt" id="shareBtn">Share / save to Drive or WhatsApp</button><button class="btn ghost block mt" id="copyBtn">Copy backup as text</button><button class="btn ghost block mt" id="exportCsv">Export holdings (CSV)</button><div class="hint mt">If download does nothing (common inside in-app browsers), use Share or Copy.</div></div>';
      x += '<div class="card soft"><b>Restore</b><div class="hint">Works with backups from this app and the older Family Portfolio app (they are upgraded automatically). Replaces the data on this device.</div><button class="btn ghost block mt" id="restoreBtn">Restore from backup file</button><input type="file" id="restoreIn" accept=".json,.txt,.dpbk,application/json,application/octet-stream,text/*" hidden><button class="btn ghost block mt" id="pasteBtn">Paste backup text</button><textarea id="pasteIn" rows="5" placeholder="Paste the copied backup text here" style="display:none;width:100%;margin-top:8px"></textarea><button class="btn block mt" id="pasteGo" style="display:none">Restore pasted backup</button></div>';
      x += '<p class="hint">⚠️ The plain JSON backup contains profile details (PAN, Aadhaar, bank accounts) in readable form; prefer the encrypted backup. Restore accepts both (.dpbk and .json).</p>';
      body.innerHTML = x;
      if (window.Vault) Vault.listDocs().then(function (l) { var sz = l.reduce(function (a, d) { return a + (d.size || 0); }, 0); $('#bkDocInfo', body).textContent = '(' + l.length + ' file' + (l.length === 1 ? '' : 's') + ', ' + fmtSize(sz) + (sz > 20 * 1048576 ? ', large' : '') + ')'; if (!l.length) $('#bkDocs', body).disabled = true; }).catch(function () { $('#bkDocInfo', body).textContent = '(unavailable)'; });
      function buildBackup() {
        var d = new Date(), name = 'dugar-portfolio-' + C.isoDate(d) + '.json';
        var obj = { app: 'DugarPortfolio', version: C.STATE_VERSION, appVersion: APP_VERSION, exportedAt: d.toISOString(), state: S };
        var withDocs = $('#bkDocs', body).checked && window.Vault;
        return (withDocs ? Vault.exportDocs().then(function (docs) { obj.docs = docs; }) : Promise.resolve()).then(function () {
          return { name: name, text: JSON.stringify(obj, null, withDocs ? 0 : 2) };
        });
      }
      $('#exportBtn', body).onclick = function () {
        buildBackup().then(function (b) { saveFile(b.name, 'application/json', b.text); }).catch(function (e) { toast('Backup failed: ' + e.message); });
      };
      $('#shareBtn', body).onclick = function () {
        buildBackup().then(function (b) {
          var f = null;
          try { f = new File([b.text], b.name.replace(/\.json$/, '.txt'), { type: 'text/plain' }); } catch (e) { }
          if (f && navigator.canShare && navigator.canShare({ files: [f] })) return navigator.share({ files: [f], title: 'Dugar Portfolio backup' });
          if (navigator.share) return navigator.share({ title: 'Dugar Portfolio backup', text: b.text });
          saveFile(b.name, 'application/json', b.text);
        }).catch(function (e) { if (e && e.name !== 'AbortError') toast('Share failed: ' + e.message + '. Try Copy.'); });
      };
      $('#copyBtn', body).onclick = function () {
        buildBackup().then(function (b) {
          if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(b.text).then(function () { toast('Backup copied. Paste it in WhatsApp/Notes/Drive to keep it.'); });
          var ta = document.createElement('textarea'); ta.value = b.text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast('Backup copied');
        }).catch(function (e) { toast('Copy failed: ' + e.message); });
      };
      $('#pasteBtn', body).onclick = function () { $('#pasteIn', body).style.display = ''; $('#pasteGo', body).style.display = ''; $('#pasteIn', body).focus(); };
      $('#pasteGo', body).onclick = function () { var t = $('#pasteIn', body).value.trim(); if (!t) return toast('Paste the backup text first'); restoreText(t); };
      $('#exportCsv', body).onclick = function () {
        var t = C.summarize(S, ctx(), {});
        var lines = [['Person', 'Folder', 'Source', 'Type', 'Name', 'Symbol/Code', 'ISIN', 'Exchange', 'Position', 'Qty/Units', 'Avg price', 'Invested', 'Current value', 'P&L', 'P&L %'].join(',')];
        t.rows.forEach(function (r) {
          var h = r.h, pp = personOf(h.memberId);
          lines.push([pp ? pp.name : '', r.member, h.source || '', C.CLASS_LABEL[r.cls] || r.cls, r.name, h.symbol || h.schemeCode || '', h.isin || '', h.exchange || '', h.position || '', h.qty || h.units || '', h.avgPrice || '', r.type === 'stock' ? r.m.exposure.toFixed(2) : r.invested.toFixed(2), (r.type === 'stock' ? r.m.marketValue : r.value).toFixed(2), r.pnl.toFixed(2), r.pnlPct.toFixed(2)].map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','));
        });
        saveFile('dugar-portfolio-' + C.isoDate(new Date()) + '.csv', 'text/csv', lines.join('\n'));
      };
      $('#restoreBtn', body).onclick = function () { $('#restoreIn', body).click(); };
      var encBuild = function (cb) {
        if (!window.Secure) return toast('Encryption is not available in this browser');
        askBackupPass(function (pass, done) {
          buildBackupObj($('#bkDocs', body).checked, $('#bkKeys', body).checked).then(function (obj) { return encryptBackup(obj, pass); }).then(function (env) { done(); cb(JSON.stringify(env), 'dugar-portfolio-' + C.isoDate(new Date()) + '.dpbk'); }, function (e) { done(e.message); });
        });
      };
      $('#encExport', body).onclick = function () { encBuild(function (text, name) { saveFile(name, 'application/octet-stream', text); toast('Encrypted backup saved'); }); };
      $('#encShare', body).onclick = function () {
        encBuild(function (text, name) {
          var f = null; try { f = new File([text], name, { type: 'application/octet-stream' }); } catch (e) { }
          if (f && navigator.canShare && navigator.canShare({ files: [f] })) return navigator.share({ files: [f], title: 'Dugar Portfolio encrypted backup' }).catch(function () { });
          saveFile(name, 'application/octet-stream', text);
        });
      };
      if ($('#dbxOn', body)) $('#dbxOn', body).onclick = function () { dropboxSetup(function () { closeTop(); openBackup(); }); };
      if ($('#dbxOff', body)) $('#dbxOff', body).onclick = function () {
        confirmBox('Disconnect Dropbox on this device? Files already in your Dropbox stay there.', function () {
          var fin = function () { localStorage.removeItem('fp_dbx_on'); toast('Dropbox disconnected'); closeTop(); openBackup(); };
          if (!window.Secure || !Secure.vault.isUnlocked()) return unlockKeys(function () { var d = Secure.vault.get(); d.dropbox = {}; Secure.vault.put(d).then(fin); });
          var d = Secure.vault.get(), cfg = d.dropbox || {}; d.dropbox = {};
          if (cfg.mode === 'oauth' && cfg.access) LiveData.Dropbox.revoke(cfg.access);
          Secure.vault.put(d).then(fin);
        });
      };
      if ($('#dbxUp', body)) $('#dbxUp', body).onclick = function () {
        withDropbox(function (token) {
          askBackupPass(function (pass, done) {
            buildBackupObj($('#bkDocs', body).checked, $('#bkKeys', body).checked).then(function (obj) { return encryptBackup(obj, pass); }).then(function (env) {
              var name = '/dugar-portfolio-' + C.isoDate(new Date()) + '.dpbk';
              return LiveData.Dropbox.upload(token, name, JSON.stringify(env)).then(function (r) { done(); toast('Uploaded to Dropbox: ' + (r.name || name)); var d = Secure.vault.get(); d.dropbox.lastBackup = Date.now(); Secure.vault.put(d); });
            }).catch(function (e) { done(e.message); });
          });
        });
      };
      if ($('#dbxDown', body)) $('#dbxDown', body).onclick = function () {
        withDropbox(function (token) {
          LiveData.Dropbox.list(token).then(function (files) {
            if (!files.length) return toast('No backups in your Dropbox app folder yet');
            picker('Restore which backup?', files.slice(0, 15).map(function (f) { return { label: f.name, sub: String(f.server_modified || '').replace('T', ' ').replace('Z', ' UTC') + ' · ' + fmtSize(f.size || 0), value: f.path_lower || ('/' + f.name) }; }), function (path) {
              LiveData.Dropbox.download(token, path).then(restoreText, function (e) { toast('Dropbox: ' + e.message); });
            });
          }, function (e) { toast('Dropbox: ' + e.message); });
        });
      };
      $('#restoreIn', body).onchange = function (e) {
        var f = e.target.files[0]; e.target.value = ''; if (!f) return;
        readAsText(f).then(restoreText).catch(function (e2) { toast('Could not read backup: ' + e2.message); });
      };
      function restoreText(t) {
        try {
          var a = t.indexOf('{'), z = t.lastIndexOf('}'); if (a > 0 || z < t.length - 1) t = t.slice(a, z + 1);
          var obj = JSON.parse(t);
          if (window.Secure && Secure.crypto.isEnvelope(obj)) return decryptBackupFlow(obj, restoreText);
          var err = C.validateBackup(obj);
          if (err) return toast('Invalid backup: ' + err);
          var st = JSON.parse(JSON.stringify(obj.state || obj)), docs = Array.isArray(obj.docs) ? obj.docs : null;
          var old = (st.version || 1) < C.STATE_VERSION;
          confirmBox('Replace current data with this backup (' + st.members.length + ' folders, ' + st.holdings.length + ' holdings' + (docs ? ', ' + docs.length + ' documents' : '') + (old ? ', older format: will be upgraded' : '') + ')?', function () {
            S = C.migrate(st); C.setCustomBrokers(S.customBrokers || []); memberFilter = ''; personFilter = ''; clsFilter = ''; unlockedUntil = 0; save(); applyTheme(); applyLayout();
            if (obj.secure && window.Secure) { try { if (!Secure.vault.exists()) { Secure.vault.importRecord(obj.secure); toast('API-key vault restored (locked with its own passphrase)'); } else setTimeout(function () { confirmBox('This backup also has an API-key vault. Replace the keys on this device with it?', function () { Secure.vault.importRecord(obj.secure); toast('API-key vault restored'); render(true); }); }, 600); } catch (e3) { } }
            var p = docs && window.Vault ? Vault.importDocs(docs, true).then(function (n) { return n; }) : Promise.resolve(-1);
            p.then(function (n) { while (sheetStack.length) closeTop(); toast('Backup restored' + (n >= 0 ? ' · ' + n + ' documents' : '')); render(); renderDrawerScope(); refreshAll({ force: true }); })
              .catch(function (e2) { toast('Restored data, but documents failed: ' + e2.message); render(); });
          });
        } catch (e2) { toast('Could not read backup: ' + e2.message); }
      }
    }, '', { size: 'form' });
  }
  function openAbout() {
    openSheet('About', function (body) {
      setTimeout(function () { var hb = document.createElement('button'); hb.className = 'btn block mt'; hb.type = 'button'; hb.textContent = updateInfo ? '⬇ Update to ' + updateInfo.version : '🔄 Check for updates'; hb.onclick = function () { closeTop(); if (updateInfo) openUpdateSheet(); else checkForUpdate(true); }; body.appendChild(hb); }, 0);
      body.innerHTML = '<div class="install-hero"><img src="icons/icon-192.png" alt=""><div><b>Dugar Portfolio ' + APP_VERSION + '</b><div class="hint">' + (WEB ? 'Web app (PWA)' : 'Android') + '</div></div></div><p class="hint">Prices: NSE India / BSE India where reachable, otherwise Yahoo Finance (unofficial, ~15 min delayed). MF NAV: mfapi.in / AMFI. Events: NSE. News: Google News. For information only, not investment advice.</p><p class="hint">All data stays on this device. Nothing is uploaded to any server; network requests only fetch public prices, NAVs and news. API keys you add are encrypted here and sent only to the provider / relay you set for them; Dropbox backup (optional) uploads a file encrypted on this device to your own app folder.</p>';
    }, '', { size: 'form' });
  }

  // =====================================================================
  // 2.6.0: API keys & live data (encrypted key vault on this device)
  // =====================================================================
  function apiKeysSummary() {
    if (!window.Secure) return 'Not available in this browser';
    if (!Secure.vault.exists()) return 'Add ICICI Breeze / NSE / BSE / custom keys for live prices';
    if (!Secure.vault.isUnlocked()) return '🔒 Locked · tap to manage';
    var ks = Secure.vault.get().keys, on = ks.filter(LiveData.usable).length;
    return ks.length + ' key' + (ks.length === 1 ? '' : 's') + ' · ' + on + ' in use';
  }
  function maskSecret(v) { v = String(v || ''); if (!v) return '—'; return v.length <= 6 ? '••••' : v.slice(0, 3) + '••••' + v.slice(-3); }
  function personNames(scope) {
    if (!scope || scope === 'all') return 'Whole family (all persons)';
    var n = (S.persons || []).filter(function (p) { return scope.indexOf(p.id) >= 0; }).map(function (p) { return p.name; });
    return n.length ? n.join(', ') : 'No one selected';
  }
  function renderApiKeys(el) {
    var x = '';
    if (!window.Secure || !window.LiveData || !(window.crypto && crypto.subtle)) {
      el.innerHTML = '<div class="card">This browser cannot encrypt data (needs https and a modern browser), so API keys cannot be stored here.</div>'; return;
    }
    x += '<div class="card soft hint">🔐 Keys are encrypted on this device with AES-256-GCM using a key derived from your vault passphrase (PBKDF2, 310 000 rounds). They are never uploaded anywhere: each key is sent only to the provider or relay URL you set for it. Every person and folder in the family uses the same keys for their prices.</div>';
    if (!Secure.vault.exists()) {
      x += '<div class="card"><h3>Set up the key vault</h3><p class="hint">Choose a passphrase (8+ characters) to encrypt your API keys. It is not stored anywhere: if you forget it, the keys have to be entered again (your portfolio is not affected).</p><button class="btn block" id="kvSetup" type="button">Create key vault</button></div>';
      el.innerHTML = x + liveHelpHtml();
      $('#kvSetup', el).onclick = function () {
        passPrompt('Key-vault passphrase', 'Encrypts your API keys on this device.', { confirm: true, min: 8, okText: 'Create', note: 'Tip: a short sentence is easy to remember and strong.' }, function (pass, done) {
          Secure.vault.setup(pass).then(function () { done(); toast('Key vault created'); render(true); }, function (e) { done(e.message); });
        });
      };
      return;
    }
    if (!Secure.vault.isUnlocked()) {
      x += '<div class="card"><h3>🔒 API keys are locked</h3><p class="hint">Unlock to view, add or use keys. Live prices with your keys run only while the vault is unlocked (until the app is closed or you lock it).</p><button class="btn block" id="kvUnlock" type="button">Unlock' + (Secure.vault.hasBio() ? ' (fingerprint or passphrase)' : '') + '</button></div>';
      el.innerHTML = x + liveHelpHtml();
      $('#kvUnlock', el).onclick = function () { unlockKeys(function () { render(true); }); };
      return;
    }
    var d = Secure.vault.get();
    x += '<div class="card"><h3>Your keys</h3>';
    if (!d.keys.length) x += '<p class="muted small">No keys yet. Add ICICI Breeze, an NSE relay, BSE or any JSON quote API.</p>';
    d.keys.forEach(function (k, i) {
      var p = LiveData.provider(k.provider), st = LIVE.byKey[k.id], dl = LiveData.daysLeft(k);
      var exp = k.expiry ? (LiveData.expired(k) ? '<span class="badge bad">expired ' + esc(k.expiry) + '</span>' : (dl <= 7 ? '<span class="badge warn">expires in ' + dl + ' d</span>' : '<span class="badge">until ' + esc(k.expiry) + '</span>')) : '';
      x += '<div class="key-card' + (k.enabled === false ? ' off' : '') + '"><div class="key-head"><span class="prov">' + esc(p[1]) + '</span><div class="grow"><b>' + esc(k.label || p[1]) + '</b></div><label class="switch"><input type="checkbox" data-ken="' + esc(k.id) + '"' + (k.enabled !== false ? ' checked' : '') + '><span></span></label></div>';
      x += '<div class="key-meta">' + (k.apiKey ? 'Key ' + esc(maskSecret(k.apiKey)) + ' · ' : '') + (k.apiSecret ? 'secret saved · ' : '') + (k.session ? 'session token saved' + (k.provider === 'breeze' && k.sessionDay ? ' (active ' + esc(k.sessionDay) + ')' : '') + ' · ' : '') + (k.relayUrl ? esc(String(k.relayUrl).replace(/^https?:\/\//, '').slice(0, 48)) + ' · ' : '') + 'For: ' + esc(personNames(k.scope)) + ' ' + exp + (i === 0 && d.keys.length > 1 ? ' <span class="badge">tried first</span>' : '') + '</div>';
      if (st) x += '<div class="key-meta">Last run ' + clockIST(st.t) + ': ' + st.ok + ' priced' + (st.fail ? ', ' + st.fail + ' failed' : '') + (st.err ? '<br><span class="warn-t">' + esc(st.err) + '</span>' : '') + '</div>';
      if (k.notes) x += '<div class="key-meta">📝 ' + esc(k.notes) + '</div>';
      x += '<div class="key-actions"><button class="btn sm ghost" data-kedit="' + esc(k.id) + '" type="button">✎ Edit</button><button class="btn sm ghost" data-ktest="' + esc(k.id) + '" type="button">⚡ Test</button>' + (i > 0 ? '<button class="btn sm ghost" data-kup="' + esc(k.id) + '" type="button">↑ Try first</button>' : '') + '<button class="btn sm ghost" data-kdel="' + esc(k.id) + '" type="button">🗑 Delete</button></div><div class="pre-out" id="kout_' + esc(k.id) + '" hidden></div></div>';
    });
    x += '<button class="btn block" id="kAdd" type="button">+ Add API key</button></div>';
    x += '<div class="card"><h3>Live data</h3><div class="hint">' + (LIVE.lastRun ? 'Last run ' + clockIST(LIVE.lastRun) + ': ' + LIVE.ok + ' stocks priced with your keys' + (LIVE.fail ? ', ' + LIVE.fail + ' left to the public routes (NSE / BSE / Yahoo)' : '') : 'Not run yet in this session.') + '</div><button class="btn block mt" id="kRefresh" type="button">⟳ Refresh prices now</button></div>';
    x += '<div class="card"><h3>Vault</h3><div class="row gap wrap"><button class="btn ghost grow" id="kvLock" type="button">🔒 Lock keys now</button><button class="btn ghost grow" id="kvPass" type="button">Change passphrase</button></div>' + (Secure.bio.enrolled() ? '<button class="btn ghost block mt" id="kvBio" type="button">' + (Secure.vault.hasBio() ? '👆 Fingerprint unlock linked ✓ (tap to unlink)' : '👆 Unlock keys with fingerprint too') + '</button>' : '<p class="hint mt">Turn on fingerprint / Face ID in Settings › Security to unlock keys with it (where the browser supports it).</p>') + '<button class="btn danger block mt" id="kvReset" type="button">Delete all saved keys</button></div>';
    el.innerHTML = x + liveHelpHtml();
    $$('[data-ken]', el).forEach(function (c) { c.onchange = function () { saveKey(c.getAttribute('data-ken'), { enabled: c.checked }); }; });
    $$('[data-kedit]', el).forEach(function (b) { b.onclick = function () { openKeyForm(b.getAttribute('data-kedit')); }; });
    $$('[data-kdel]', el).forEach(function (b) { b.onclick = function () { confirmBox('Delete this key from the vault?', function () { var dd = Secure.vault.get(); dd.keys = dd.keys.filter(function (k) { return k.id !== b.getAttribute('data-kdel'); }); Secure.vault.put(dd).then(function () { toast('Key deleted'); render(true); }); }); }; });
    $$('[data-kup]', el).forEach(function (b) { b.onclick = function () { var dd = Secure.vault.get(), id = b.getAttribute('data-kup'), k = dd.keys.filter(function (x) { return x.id === id; })[0]; dd.keys = [k].concat(dd.keys.filter(function (x) { return x.id !== id; })); Secure.vault.put(dd).then(function () { render(true); }); }; });
    $$('[data-ktest]', el).forEach(function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-ktest'), k = Secure.vault.get().keys.filter(function (x) { return x.id === id; })[0], out = $('#kout_' + id, el);
        out.hidden = false; out.textContent = 'Testing…';
        LiveData.test(k, { bseCode: function (it) { return it.bse ? Promise.resolve(it.bse) : bseCode({ symbol: it.symbol, isin: it.isin }); } }).then(function (r) {
          out.textContent = r.text;
          if (r.updates && Object.keys(r.updates).length) saveKey(id, r.updates, true);
        }, function (e) { out.textContent = '❌ ' + e.message; });
      };
    });
    $('#kAdd', el).onclick = function () { openKeyForm(null); };
    $('#kRefresh', el).onclick = function () { refreshAll({ force: true }).then(function () { render(true); }); };
    $('#kvLock', el).onclick = function () { Secure.vault.lock(); toast('API keys locked'); render(true); };
    $('#kvPass', el).onclick = function () { passPrompt('New key-vault passphrase', 'Re-encrypts the vault key. Your keys stay as they are.', { confirm: true, min: 8, okText: 'Change' }, function (pass, done) { Secure.vault.changePassphrase(pass).then(function () { done(); toast('Passphrase changed'); }, function (e) { done(e.message); }); }); };
    if ($('#kvBio', el)) $('#kvBio', el).onclick = function () { if (Secure.vault.hasBio()) { Secure.vault.unlinkBio(); toast('Fingerprint unlinked from API keys'); render(true); } else Secure.vault.linkBio().then(function () { toast('API keys: fingerprint unlock on'); render(true); }, function (e) { toast(e.message); }); };
    $('#kvReset', el).onclick = function () { confirmBox('Delete the key vault and every saved API key (and the Dropbox connection) from this device?', function () { Secure.vault.reset(); toast('Key vault deleted'); render(true); }); };
  }
  function liveHelpHtml() {
    return '<details class="card"><summary><b>How live data works · limits</b></summary><div class="hint mt">' +
      '<p><b>ICICI Breeze</b>: create an app at api.icicidirect.com (app key + secret). Each trading day open the Breeze login link, copy the <i>API session</i> value from the address you land on and paste it in the key\'s “Session token”: it is valid for that day only. The checksum is computed on this phone, so the secret is never sent. Breeze uses ICICI\'s own stock codes (e.g. RELIANCE = RELIND): add pairs in “Symbol map” when a stock does not price.</p>' +
      '<p><b>NSE</b>: NSE has no public API keys and blocks browsers from other sites, so quotes go through your own relay (free Cloudflare Worker, script and steps in relay/README.md). NSE sometimes blocks cloud servers too; BSE / Yahoo then take over automatically.</p>' +
      '<p><b>BSE</b>: tried directly from the browser first; bseindia.com normally refuses other sites (CORS), so add the relay URL to the key for reliable BSE prices.</p>' +
      '<p><b>Relay security</b>: the relay accepts requests only from the sites in its <code>ALLOWED_ORIGINS</code> setting and only with your relay token. The current relay/worker.js allows <b>brassberrynine.github.io</b> and <b>brassberrythree-cpu.github.io</b> by default. This app is running on <b>' + esc(location.origin) + '</b>: if your relay answers “origin not allowed”, add exactly that origin (no path) to <code>ALLOWED_ORIGINS</code> in Cloudflare (comma-separated) and press Deploy, or redeploy the new worker.js. Order: your keys first (in list order), then the public NSE / BSE / Yahoo routes as before.</p></div></details>';
  }
  function saveKey(id, patch, quiet) {
    var d = Secure.vault.get(), k = d.keys.filter(function (x) { return x.id === id; })[0];
    if (!k) return Promise.resolve();
    Object.assign(k, patch, { updated: Date.now() });
    return Secure.vault.put(d).then(function () { if (!quiet) { toast('Saved'); render(true); } }, function (e) { toast(e.message); });
  }
  function openKeyForm(id) {
    var d = Secure.vault.get(), old = id ? d.keys.filter(function (x) { return x.id === id; })[0] : null;
    var k = Object.assign({ id: C.uid(), provider: 'breeze', label: '', apiKey: '', apiSecret: '', session: '', clientCode: '', relayUrl: '', relayToken: '', expiry: '', notes: '', codeMap: '', enabled: true, scope: 'all', created: Date.now() }, old || {});
    openSheet(old ? 'Edit API key' : 'Add API key', function (body) {
      function secretInp(fid, val, ph) { return '<div class="pass-wrap">' + inp(fid, val, 'password', 'autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' + esc(ph || '') + '"') + '<button type="button" class="peek" data-peek="' + fid + '">Show</button></div>'; }
      function draw() {
        var p = LiveData.provider(k.provider);
        var x = fld('Provider', '<select id="k_prov">' + LiveData.PROVIDERS.map(function (pp) { return '<option value="' + pp[0] + '"' + (k.provider === pp[0] ? ' selected' : '') + '>' + esc(pp[1]) + '</option>'; }).join('') + '</select>') + '<p class="hint" style="margin-top:-6px">' + esc(p[2]) + '</p>';
        x += fld('Label', inp('k_label', k.label, 'text', 'placeholder="e.g. Rajiv · ICICI Breeze"'));
        x += '<div class="grid2">' + fld(k.provider === 'breeze' ? 'App key (API key)' : 'API key', secretInp('k_key', k.apiKey)) + fld(k.provider === 'breeze' ? 'Secret key' : 'API secret', secretInp('k_secret', k.apiSecret, k.provider === 'breeze' ? 'stays on this device' : '')) + '</div>';
        x += fld(k.provider === 'breeze' ? 'Session token (today\'s API session)' : 'Session / bearer token', secretInp('k_session', k.session, k.provider === 'breeze' ? 'from the Breeze login redirect' : 'optional'));
        x += '<div class="grid2">' + fld('Client / app code', inp('k_client', k.clientCode, 'text', 'autocapitalize="off" spellcheck="false" placeholder="optional"')) + fld('Expiry date', inp('k_expiry', k.expiry, 'date')) + '</div>';
        x += fld(k.provider === 'custom' ? 'Quote URL template' : 'Relay URL', inp('k_relay', k.relayUrl, 'url', 'autocapitalize="off" spellcheck="false" placeholder="' + (k.provider === 'custom' ? 'https://api.example.com/quote?s={symbol}&ex={exchange}' : 'https://dugar-relay.<you>.workers.dev') + '"'));
        if (k.provider !== 'custom' || k.relayToken) x += fld('Relay token (shared secret)', secretInp('k_rtoken', k.relayToken, 'same value as RELAY_TOKEN on the relay'));
        if (k.provider === 'breeze') x += fld('Symbol map (NSE symbol = ICICI code)', '<textarea id="k_map" rows="3" autocapitalize="characters" spellcheck="false" placeholder="RELIANCE=RELIND, INFY=INFTEC, HDFCBANK=HDFBAN">' + esc(k.codeMap || '') + '</textarea>');
        x += fld('Notes', '<textarea id="k_notes" rows="2">' + esc(k.notes || '') + '</textarea>');
        var all = !k.scope || k.scope === 'all';
        x += fld('Use for', '<div class="check-list"><label><input type="checkbox" id="k_all"' + (all ? ' checked' : '') + '> Whole family (all persons)</label>' + (S.persons || []).map(function (pp) { return '<label class="k-person"' + (all ? ' hidden' : '') + '><input type="checkbox" data-kp="' + esc(pp.id) + '"' + (!all && k.scope.indexOf(pp.id) >= 0 ? ' checked' : '') + '> ' + esc(pp.name) + '</label>'; }).join('') + '</div>');
        x += '<div class="row between toggle-row"><div><b>Enabled</b><div class="hint">Use this key for live prices</div></div><label class="switch"><input type="checkbox" id="k_on"' + (k.enabled !== false ? ' checked' : '') + '><span></span></label></div>';
        x += '<div class="row gap"><button class="btn ghost grow" id="k_test" type="button">⚡ Test</button><button class="btn grow" id="k_save" type="button">' + (old ? 'Save' : 'Add key') + '</button></div><div class="pre-out" id="k_out" hidden></div>';
        x += '<p class="hint mt">Encrypted on this device. Sent only to ' + (k.provider === 'custom' ? 'the URL above' : 'the relay above (and from there to ' + (k.provider === 'breeze' ? 'ICICI Breeze' : k.provider === 'nse' ? 'NSE India' : 'BSE India') + ')') + '.</p>';
        body.innerHTML = x;
        $('#k_prov', body).onchange = function () { read(); k.provider = this.value; draw(); };
        $('#k_all', body).onchange = function () { $$('.k-person', body).forEach(function (l) { l.hidden = $('#k_all', body).checked; }); };
        $$('[data-peek]', body).forEach(function (b) { b.onclick = function () { var i = $('#' + b.getAttribute('data-peek'), body); i.type = i.type === 'password' ? 'text' : 'password'; b.textContent = i.type === 'password' ? 'Show' : 'Hide'; }; });
        $('#k_test', body).onclick = function () {
          read(); var out = $('#k_out', body); out.hidden = false; out.textContent = 'Testing…';
          LiveData.test(k, { bseCode: function (it) { return it.bse ? Promise.resolve(it.bse) : bseCode({ symbol: it.symbol, isin: it.isin }); } }).then(function (r) { out.textContent = r.text; Object.assign(k, r.updates || {}); }, function (e) { out.textContent = '❌ ' + e.message; });
        };
        $('#k_save', body).onclick = function () {
          read();
          if (k.relayUrl && !/^https:\/\//i.test(k.relayUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(k.relayUrl)) return toast('The relay / API URL must start with https://');
          if (k.provider === 'breeze' && !k.apiKey) return toast('Breeze needs the app key');
          if (k.scope !== 'all' && !k.scope.length) return toast('Choose at least one person, or Whole family');
          var dd = Secure.vault.get(), i = -1;
          dd.keys.forEach(function (x, n) { if (x.id === k.id) i = n; });
          k.updated = Date.now();
          if (k.provider === 'breeze' && old && old.session !== k.session) { delete k.sessionB64; delete k.sessionDay; delete k.sessionFor; }
          if (i >= 0) dd.keys[i] = k; else dd.keys.push(k);
          Secure.vault.put(dd).then(function () { closeTop(); toast(old ? 'Key saved' : 'Key added'); render(true); }, function (e) { toast(e.message); });
        };
      }
      function read() {
        var g = function (fid) { var e = $('#' + fid, body); return e ? e.value.trim() : undefined; };
        k.label = g('k_label') || ''; k.apiKey = g('k_key') || ''; k.apiSecret = g('k_secret') || ''; k.session = g('k_session') || '';
        k.clientCode = g('k_client') || ''; k.expiry = g('k_expiry') || ''; k.relayUrl = (g('k_relay') || '').replace(/\/+$/, '');
        if ($('#k_rtoken', body)) k.relayToken = g('k_rtoken') || '';
        if ($('#k_map', body)) k.codeMap = g('k_map') || '';
        k.notes = g('k_notes') || ''; k.enabled = $('#k_on', body).checked;
        k.scope = $('#k_all', body).checked ? 'all' : $$('[data-kp]', body).filter(function (c) { return c.checked; }).map(function (c) { return c.getAttribute('data-kp'); });
      }
      draw();
    }, '', { size: 'form' });
  }

  // ---------------- folders (accounts) ----------------
  function memberForm(m, onSaved, presetPerson) {
    var isNew = !m;
    m = m ? Object.assign({}, m) : { id: C.uid(), name: '', relation: '', color: Charts.PALETTE[S.members.length % Charts.PALETTE.length], personId: presetPerson || personFilter || '', kind: 'demat', broker: '' };
    openSheet(isNew ? 'Add folder / account' : 'Edit folder', function (body) {
      var x = fld('Main name (person / entity)', '<select id="m_person"><option value="">— choose —</option>' + (S.persons || []).map(function (p) { return '<option value="' + esc(p.id) + '"' + (m.personId === p.id ? ' selected' : '') + '>' + esc(p.name) + (p.entity && p.entity !== 'Individual' ? ' (' + esc(p.entity) + ')' : '') + '</option>'; }).join('') + '<option value="__new">+ New person / entity…</option></select>');
      x += '<div class="grid2">' + fld('Type', '<select id="m_kind">' + KINDS.map(function (k) { return '<option value="' + k[0] + '"' + (m.kind === k[0] ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select>') + fld('Broker / institution', inp('m_broker', m.broker, 'text', 'list="brokerList2" placeholder="Angel One, Zerodha, CAMS, SBI…"')) + '</div>';
      x += '<datalist id="brokerList2">' + C.brokerLabels().map(function (b) { return '<option value="' + esc(b) + '">'; }).join('') + '</datalist>';
      x += fld('Sub-folder name', inp('m_name', m.name, 'text', 'placeholder="e.g. Indra Devi Dugar Kotak"'));
      x += fld('Colour', '<div class="swatches">' + Charts.PALETTE.map(function (c) { return '<button type="button" data-c="' + c + '" class="sw' + (m.color === c ? ' on' : '') + '" style="background:' + c + '"></button>'; }).join('') + '</div>');
      x += '<button class="btn block" id="m_save">' + (isNew ? 'Add folder' : 'Save') + '</button>';
      if (!isNew && S.members.length > 1) x += '<button class="btn danger block mt" id="m_del">Remove folder</button>';
      body.innerHTML = x;
      var autoName = isNew;
      function suggest() {
        if (!autoName) return;
        var p = person($('#m_person', body).value), b = $('#m_broker', body).value.trim(), k = $('#m_kind', body).value;
        $('#m_name', body).value = (p ? p.name : '') + (p ? ' · ' : '') + (b || kindLabel(k).replace(/ \/.*| \(.*/, ''));
      }
      $('#m_name', body).oninput = function () { autoName = false; };
      $('#m_broker', body).oninput = suggest; $('#m_kind', body).onchange = suggest;
      $('#m_person', body).onchange = function () {
        if (this.value === '__new') { var sel = this; sel.value = ''; personForm(null, function (np) { closeTop(); memberForm(Object.assign(m, { personId: np.id, name: $('#m_name', body) ? $('#m_name', body).value : '' }), onSaved); }); return; }
        suggest();
      };
      $$('[data-c]', body).forEach(function (b) { b.onclick = function () { m.color = b.getAttribute('data-c'); $$('[data-c]', body).forEach(function (o) { o.classList.toggle('on', o === b); }); }; });
      if (isNew && m.personId) suggest();
      $('#m_save', body).onclick = function () {
        m.personId = $('#m_person', body).value; m.kind = $('#m_kind', body).value; m.broker = $('#m_broker', body).value.trim(); m.name = $('#m_name', body).value.trim();
        if (!m.personId) return toast('Choose the person / entity this folder belongs to');
        if (!m.name) return toast('Enter a folder name');
        var pp = person(m.personId); if (pp) { delete pp.suggested; m.relation = pp.relation || ''; if (!m.fromName) m.fromName = pp.name; }
        var i = S.members.findIndex(function (o) { return o.id === m.id; });
        if (i >= 0) S.members[i] = m; else S.members.push(m);
        save(); closeTop(); render(true); renderDrawerScope(); toast('Saved');
        if (onSaved) onSaved(m);
      };
      if ($('#m_del', body)) $('#m_del', body).onclick = function () { closeTop(); deleteFolderFlow(m.id); };
    }, '', { size: 'form' });
  }

  // ---------------- import: snapshot sync ----------------
  function draftValid(d) {
    if (!(+d.qty > 0)) return false;
    if (d.type === 'mf') return !!d.schemeCode;
    var sym = C.cleanSymbol(d.symbol);
    return !!sym && !/\s/.test(sym);
  }
  function draftToHolding(d, memberId, source) {
    var qty = +d.qty;
    if (d.type === 'mf') return { id: C.uid(), type: 'mf', memberId: memberId, schemeCode: String(d.schemeCode), name: d.name, isin: d.isin || '', units: qty, invested: +d.invested || (d.avgPrice ? d.avgPrice * qty : 0), buyDate: d.date || '', source: source };
    var sym = C.cleanSymbol(d.symbol);
    return { id: C.uid(), type: 'stock', memberId: memberId, symbol: sym, exchange: d.exchange || 'NSE', name: d.name || sym, isin: d.isin || '', qty: qty, avgPrice: +d.avgPrice || 0, buyDate: d.date || '', position: d.position === 'short' ? 'short' : 'long', source: source, lastPrice: +d.ltp || (d.value && qty ? +d.value / qty : 0) || 0, pledged: +d.pledged || 0 };
  }
  // groups: [{memberId, drafts}] ; source: label ; mode: 'sync' | 'add'
  function openSyncPreview(groups, source, mode, onDone) {
    var state = groups.map(function (g) {
      var folderH = S.holdings.filter(function (h) { return h.memberId === g.memberId && (h.type === 'stock' || h.type === 'mf'); });
      var untagged = folderH.filter(function (h) { return !h.source; });
      var otherTagged = folderH.filter(function (h) { return h.source && !C.sameSource(h.source, source) && h.source !== 'Manual'; });
      return { g: g, untagged: untagged, includeUntagged: untagged.length > 0 && !otherTagged.length, otherSources: otherTagged.map(function (h) { return h.source; }).filter(function (v, i, a) { return a.indexOf(v) === i; }) };
    });
    function compute(st) {
      var drafts = st.g.drafts.filter(function (d) { return +d.qty > 0; });
      if (mode === 'add') {
        return { added: drafts.filter(draftValid), updated: [], unchanged: [], removed: [], skipped: drafts.filter(function (d) { return !draftValid(d); }), types: {} };
      }
      var existing = S.holdings.filter(function (h) { return h.memberId === st.g.memberId && (C.sameSource(h.source, source) || (st.includeUntagged && !h.source)); });
      var d = C.snapshotDiff(existing, drafts);
      d.skipped = d.added.filter(function (x) { return !draftValid(x); });
      d.added = d.added.filter(draftValid);
      return d;
    }
    function label(x) { return x.type === 'mf' ? (x.name || ('Scheme ' + x.schemeCode)) : (C.cleanSymbol(x.symbol) || x.name || x.isin); }
    function q(x) { return C.fmtNum(x.type === 'mf' ? (x.units !== undefined ? x.units : x.qty) : x.qty, 3); }
    openSheet(mode === 'sync' ? 'Sync preview' : 'Import preview', function (body) {
      function draw() {
        var tot = { a: 0, u: 0, r: 0, s: 0, k: 0 }, html = '';
        state.forEach(function (st) {
          var d = st.diff = compute(st), m = member(st.g.memberId), pp = m && person(m.personId);
          tot.a += d.added.length; tot.u += d.updated.length; tot.r += d.removed.length; tot.s += d.unchanged.length; tot.k += d.skipped.length;
          html += '<div class="card"><h3><i class="dot" style="background:' + esc(m ? m.color : '#999') + '"></i>' + esc(m ? m.name : '?') + (pp ? ' <span class="muted small">' + esc(pp.name) + '</span>' : '') + '</h3>';
          if (mode === 'sync') {
            html += '<div class="hint">Source <b>' + esc(source) + '</b>: holdings from this source in this folder are replaced by the file. ' + (st.otherSources.length ? 'Other sources here (' + esc(st.otherSources.join(', ')) + ') are not touched.' : '') + (d.types && !d.types.mf ? ' Only stocks are compared (no mutual funds in this file).' : '') + (d.types && !d.types.stock ? ' Only mutual funds are compared (no stocks in this file).' : '') + '</div>';
            if (st.untagged.length) html += '<label class="row check-row"><input type="checkbox" data-untag="' + state.indexOf(st) + '"' + (st.includeUntagged ? ' checked' : '') + '> <span>Treat ' + st.untagged.length + ' older untagged holding' + (st.untagged.length > 1 ? 's' : '') + ' in this folder as from ' + esc(source) + ' <small class="muted">(they can be removed if not in the file)</small></span></label>';
          }
          html += '<div class="sync-counts"><div class="sc add"><b>' + d.added.length + '</b><small>Added</small></div><div class="sc upd"><b>' + d.updated.length + '</b><small>Updated</small></div><div class="sc rem"><b>' + d.removed.length + '</b><small>Removed (sold)</small></div><div class="sc same"><b>' + d.unchanged.length + '</b><small>Unchanged</small></div></div>';
          if (d.added.length) html += '<details open class="sync-list"><summary>➕ Added (' + d.added.length + ')</summary>' + d.added.map(function (x) { return '<div class="sl add"><b>' + esc(label(x)) + '</b><span>' + q(x) + (x.type !== 'mf' && x.avgPrice ? ' @ ' + C.fmtNum(x.avgPrice) : '') + '</span></div>'; }).join('') + '</details>';
          if (d.updated.length) html += '<details open class="sync-list"><summary>✏️ Updated (' + d.updated.length + ')</summary>' + d.updated.map(function (u) { return '<div class="sl upd"><b>' + esc(label(u.h)) + '</b><span>' + u.changes.map(function (c) { return esc(c.f) + ' ' + C.fmtNum(c.from, 3) + ' → ' + C.fmtNum(c.to, 3); }).join(' · ') + '</span></div>'; }).join('') + '</details>';
          if (d.removed.length) html += '<details open class="sync-list"><summary>🗑 Removed · sold (' + d.removed.length + ')</summary>' + d.removed.map(function (h) { return '<div class="sl rem"><b>' + esc(label(h)) + '</b><span>' + q(h) + (h.source ? ' · ' + esc(h.source) : ' · untagged') + '</span></div>'; }).join('') + '</details>';
          if (d.skipped.length) html += '<details class="sync-list"><summary>⚠️ Skipped, need symbol / scheme code (' + d.skipped.length + ')</summary>' + d.skipped.map(function (x) { return '<div class="sl"><b>' + esc(x.name || x.isin || '?') + '</b><span>' + q(x) + '</span></div>'; }).join('') + '<div class="hint">Go back and use “Find symbols” or type them in.</div></details>';
          html += '</div>';
        });
        var x = '<div class="sync-total"><b>' + tot.a + '</b> added · <b>' + tot.u + '</b> updated · <b class="loss">' + tot.r + '</b> removed · ' + tot.s + ' unchanged</div>' + html;
        x += '<div class="sticky-save row"><button class="btn ghost grow" id="sy_cancel" type="button">Cancel</button><button class="btn grow" id="sy_apply" type="button">Apply' + (tot.r ? ' (removes ' + tot.r + ')' : '') + '</button></div>';
        body.innerHTML = x;
        $$('[data-untag]', body).forEach(function (c) { c.onchange = function () { state[+c.getAttribute('data-untag')].includeUntagged = c.checked; draw(); }; });
        $('#sy_cancel', body).onclick = function () { closeTop(); };
        $('#sy_apply', body).onclick = apply;
      }
      function apply() {
        var counts = { a: 0, u: 0, r: 0 };
        state.forEach(function (st) {
          var d = st.diff, mid = st.g.memberId, rm = {};
          d.removed.forEach(function (h) { rm[h.id] = 1; counts.r++; });
          S.holdings = S.holdings.filter(function (h) { return !rm[h.id]; });
          d.updated.forEach(function (u) {
            var h = u.h, x = u.d;
            if (h.type === 'mf') { h.units = +x.qty; var inv = +x.invested || (x.avgPrice ? x.avgPrice * x.qty : 0); if (inv) h.invested = inv; }
            else { h.qty = +x.qty; if (+x.avgPrice > 0) h.avgPrice = +x.avgPrice; if (+x.ltp > 0) h.lastPrice = +x.ltp; else if (+x.value > 0 && +x.qty > 0) h.lastPrice = +x.value / +x.qty; }
            if (!h.isin && x.isin) h.isin = x.isin; h.source = source; counts.u++;
          });
          d.unchanged.forEach(function (u) { u.h.source = source; if (!u.h.isin && u.d.isin) u.h.isin = u.d.isin; });
          d.added.forEach(function (x) { S.holdings.push(draftToHolding(x, mid, source)); counts.a++; });
          var fm = member(mid); if (fm) { fm.lastImport = Date.now(); fm.lastImportSource = source; }
        });
        save();
        while (sheetStack.length) closeTop();
        toast((mode === 'sync' ? 'Synced: ' : 'Imported: ') + counts.a + ' added, ' + counts.u + ' updated' + (mode === 'sync' ? ', ' + counts.r + ' removed' : ''));
        if (onDone) onDone();
      }
      draw();
    }, '', { size: 'form' });
  }

  // ---------------- drawer (hamburger menu) + scope ----------------
  function openDrawer() { document.body.classList.add('drawer-open'); $('#menuBtn').setAttribute('aria-expanded', 'true'); renderDrawerScope(); }
  function closeDrawer() { document.body.classList.remove('drawer-open'); $('#menuBtn').setAttribute('aria-expanded', 'false'); }
  function drawerIsOverlay() { return !isWide() || isGridLayout(); }
  // 2.7: "Viewing" is organised by asset type (Stocks, Mutual funds, FDs, Other) in serial order. Under each section
  // the main names (persons) in the user's order, expandable to their sub-folders. Tap a main name = whole person,
  // a sub-folder = only that folder; the asset filter follows the section. Long-press (or ✎) = rename / organise.
  var DS_SECS = [['stock', '📈', 'Stocks', 'stocks'], ['mf', '🧺', 'Mutual funds', 'mfs'], ['fd', '🏦', 'FDs', 'fds'], ['other', '💼', 'Other assets', '']];
  var drawerExp = {}, drawerEdit = false;
  function folderTypes() {
    var t = {};
    S.holdings.forEach(function (h) { var k = h.type === 'stock' || h.type === 'mf' || h.type === 'fd' ? h.type : 'other'; (t[h.memberId] = t[h.memberId] || {})[k] = (t[h.memberId][k] || 0) + 1; });
    S.members.forEach(function (m) { if (!t[m.id]) { t[m.id] = {}; t[m.id][m.kind === 'mf' ? 'mf' : (m.kind === 'fd' ? 'fd' : (m.kind === 'other' ? 'other' : 'stock'))] = 0; } });
    return t;
  }
  function shortFolderName(m, p) {
    var n = m.name || '', pn = p ? p.name : '';
    if (pn && n.toLowerCase().indexOf(pn.toLowerCase()) === 0) { var rest = n.slice(pn.length).replace(/^[\s·:\-|]+/, ''); if (rest) n = rest; }
    var parts = n.split(/\s+·\s+/); if (parts.length === 2 && C.personKey(parts[0]).slice(-C.personKey(parts[1]).length) === C.personKey(parts[1])) n = parts[0];
    return n;
  }
  function renderDrawerScope() {
    var box = $('#drawerScope'); if (!box) return;
    var ft = folderTypes(), sugg = organiseSuggestions().length;
    var x = '<div class="ds-top"><div class="ds-label">Viewing</div><button type="button" class="ds-edit' + (drawerEdit ? ' on' : '') + '" id="dsEdit" aria-pressed="' + drawerEdit + '">' + (drawerEdit ? '✓ Done' : '✎ Edit') + '</button></div>';
    x += '<div class="ds-chips"><button type="button" class="ds-chip' + (!isScoped() && !clsFilter ? ' on' : '') + '" data-scope="" data-cls="">👪 Whole family</button></div>';
    var nIss = issueCount();
    x += '<div class="ds-tools"><button type="button" class="ds-tool" id="dsCheck">🩺 Check accounts' + (nIss ? ' <b>' + nIss + '</b>' : '') + '</button><button type="button" class="ds-tool" id="dsManage">👥 Manage profiles</button>' + (function () { var nNt = 0; try { nNt = notTradingList({}).length; } catch (e) { } return '<button type="button" class="ds-tool" id="dsNotTrading">💤 Not trading' + (nNt ? ' <b>' + nNt + '</b>' : '') + '</button>'; })() + '<button type="button" class="ds-tool" id="dsThemes">🎨 Themes</button></div>';
    if (sugg) x += '<button type="button" class="ds-org" id="dsOrg">✨ Organise into main names <b>' + sugg + '</b></button>';
    if (drawerEdit) x += '<div class="ds-hint">Tap ✎ to rename, add a sub-folder, move under a main name or change the order. Long-press works too.</div>';
    DS_SECS.forEach(function (sec) {
      var rows = '';
      (S.persons || []).forEach(function (p) {
        var fs = personFolders(p.id).filter(function (m) { return ft[m.id] && ft[m.id][sec[0]] !== undefined; });
        if (!fs.length) return;
        var key = sec[0] + ':' + p.id, onP = personFilter === p.id && (clsFilter === sec[0]);
        var subOn = memberFilter && fs.some(function (m) { return m.id === memberFilter; }) && clsFilter === sec[0];
        var canExp = fs.length > 1 || (fs[0] && folderLabel(fs[0], p) !== 'Main account');
        var open = canExp && (drawerExp[key] || subOn || drawerEdit);
        rows += '<div class="ds-p' + (open ? ' open' : '') + '"><div class="ds-prow"><button type="button" class="ds-row ds-main' + (onP ? ' on' : '') + '" data-scope="p:' + esc(p.id) + '" data-cls="' + sec[0] + '" data-lp="p:' + esc(p.id) + '"><i class="dot" style="background:' + esc(p.color || '#999') + '"></i><span class="ds-n">' + esc(p.name) + '</span>' + (fs.length > 1 ? '<small class="ds-cnt">' + fs.length + '</small>' : '') + '</button>' +
          (canExp ? '<button type="button" class="ds-exp" data-exp="' + esc(key) + '" aria-label="' + (open ? 'Hide' : 'Show') + ' sub-folders of ' + esc(p.name) + '" aria-expanded="' + !!open + '">' + (open ? '▾' : '▸') + '</button>' : '') +
          (drawerEdit ? '<button type="button" class="ds-pen" data-act="p:' + esc(p.id) + '" aria-label="Edit ' + esc(p.name) + '">✎</button>' : '') + '</div>';
        if (open) rows += '<div class="ds-subs">' + fs.map(function (m) {
          return '<div class="ds-prow"><button type="button" class="ds-row ds-subf' + (memberFilter === m.id && clsFilter === sec[0] ? ' on' : '') + '" data-scope="f:' + esc(m.id) + '" data-cls="' + sec[0] + '" data-lp="f:' + esc(m.id) + '"><span class="ds-tree">└</span><span class="ds-n">' + esc(folderLabel(m, p)) + '</span>' + (m.broker && C.personKey(brokerShort(m.broker)) !== C.personKey(folderLabel(m, p)) ? '<small class="ds-bk">' + esc(brokerShort(m.broker)) + '</small>' : '') + '</button>' + (drawerEdit ? '<button type="button" class="ds-pen" data-act="f:' + esc(m.id) + '" aria-label="Edit folder ' + esc(m.name) + '">✎</button>' : '') + '</div>';
        }).join('') + (drawerEdit ? '<button type="button" class="ds-addsub" data-addsub="' + esc(p.id) + '">+ Sub-folder</button>' : '') + '</div>';
        rows += '</div>';
      });
      if (rows) x += '<div class="ds-sec"><div class="ds-sec-h"><span>' + sec[1] + '</span>' + esc(sec[2]) + '</div>' + rows + '</div>';
    });
    // 2.7.1: main names without any sub-folder (new profiles, or every folder moved away) were invisible here
    var bare = (S.persons || []).filter(function (p) { return !personFolders(p.id).length; });
    if (bare.length) x += '<div class="ds-sec"><div class="ds-sec-h"><span>👤</span>No sub-folders yet</div>' + bare.map(function (p) { return '<div class="ds-prow"><button type="button" class="ds-row ds-main ds-bare" data-bare="' + esc(p.id) + '" data-lp="p:' + esc(p.id) + '"><i class="dot" style="background:' + esc(p.color || '#999') + '"></i><span class="ds-n">' + esc(p.name) + '</span><small class="ds-cnt">+ add</small></button></div>'; }).join('') + '</div>';
    var orphH = S.holdings.filter(function (h) { return !member(h.memberId); }).length;
    if (orphH) x += '<button type="button" class="ds-org ds-warn" id="dsOrph">⚠ ' + orphH + ' holding' + (orphH > 1 ? 's' : '') + ' without a folder <b>Fix</b></button>';
    var orphan = S.members.filter(function (m) { return !person(m.personId); });
    if (orphan.length) x += '<div class="ds-sec"><div class="ds-sec-h">📁 No main name</div>' + orphan.map(function (m) { return '<div class="ds-prow"><button type="button" class="ds-row ds-subf" data-scope="f:' + esc(m.id) + '" data-cls="" data-lp="f:' + esc(m.id) + '"><span class="ds-n">' + esc(m.name) + '</span></button></div>'; }).join('') + '</div>';
    x += '<div class="ds-label ds-label2">Asset type</div><div class="ds-chips ds-cls">' + VIEW_CLS.map(function (c) { return '<button type="button" class="ds-chip' + (clsFilter === c[0] ? ' on' : '') + '" data-vcls="' + c[0] + '">' + (c[0] ? c[1] : '🧩 All') + '</button>'; }).join('') + '</div>';
    box.innerHTML = x;
    var lpFired = false;
    $$('[data-scope]', box).forEach(function (b) {
      b.onclick = function () {
        if (lpFired) { lpFired = false; return; }
        var v = b.getAttribute('data-scope'), c = b.getAttribute('data-cls') || '';
        var sec = DS_SECS.filter(function (s) { return s[0] === c; })[0];
        clsFilter = c;
        if (!v) { clsFilter = ''; setScope('', ''); }
        else if ((tab === 'stocks' || tab === 'mfs' || tab === 'fds') && sec && sec[3]) { memberFilter = v.indexOf('f:') === 0 ? v.slice(2) : ''; personFilter = v.indexOf('p:') === 0 ? v.slice(2) : ''; holdLimit = 150; if (tab !== sec[3]) setTab(sec[3]); else render(); renderDrawerScope(); }
        else applyScopeValue(v);
        if (drawerIsOverlay()) closeDrawer();
      };
    });
    $$('[data-lp]', box).forEach(function (b) {
      var t = null;
      var start = function () { clearTimeout(t); t = setTimeout(function () { lpFired = true; scopeActions(b.getAttribute('data-lp')); if (navigator.vibrate) try { navigator.vibrate(15); } catch (e) { } }, 550); };
      var stop = function () { clearTimeout(t); };
      b.addEventListener('touchstart', start, { passive: true }); b.addEventListener('touchend', stop); b.addEventListener('touchmove', stop, { passive: true });
      b.addEventListener('mousedown', start); b.addEventListener('mouseup', stop); b.addEventListener('mouseleave', stop);
      b.addEventListener('contextmenu', function (e) { e.preventDefault(); clearTimeout(t); lpFired = false; scopeActions(b.getAttribute('data-lp')); });
    });
    $$('[data-act]', box).forEach(function (b) { b.onclick = function () { scopeActions(b.getAttribute('data-act')); }; });
    $$('[data-exp]', box).forEach(function (b) { b.onclick = function () { var k = b.getAttribute('data-exp'); drawerExp[k] = !b.closest('.ds-p').classList.contains('open'); renderDrawerScope(); }; });
    $$('[data-addsub]', box).forEach(function (b) { b.onclick = function () { memberForm(null, null, b.getAttribute('data-addsub')); }; });
    $('#dsEdit', box).onclick = function () { drawerEdit = !drawerEdit; renderDrawerScope(); };
    if ($('#dsOrg', box)) $('#dsOrg', box).onclick = function () { openOrganise(); };
    $('#dsCheck', box).onclick = function () { if (drawerIsOverlay()) closeDrawer(); openAccountsCheck(); };
    $('#dsManage', box).onclick = function () { if (drawerIsOverlay()) closeDrawer(); openManageProfiles(); };
    $('#dsNotTrading', box).onclick = function () { if (drawerIsOverlay()) closeDrawer(); openNotTrading(); };
    $('#dsThemes', box).onclick = function () { if (drawerIsOverlay()) closeDrawer(); openThemes(); };
    if ($('#dsOrph', box)) $('#dsOrph', box).onclick = function () { if (drawerIsOverlay()) closeDrawer(); openAccountsCheck(); };
    $$('[data-bare]', box).forEach(function (b) { b.onclick = function () { if (lpFired) { lpFired = false; return; } addSubFolderQuick(b.getAttribute('data-bare')); }; });
    $$('[data-vcls]', box).forEach(function (b) { b.onclick = function () { var c = b.getAttribute('data-vcls'); if ((tab === 'stocks' || tab === 'mfs' || tab === 'fds') && c) { clsFilter = c; setTab('dashboard'); renderDrawerScope(); } else setClsFilter(c); if (drawerIsOverlay()) closeDrawer(); }; });
  }

  // ---------------- 2.7: rename, sub-folders, move under a main name, organise ----------------
  function refreshAfterOrg(msg) { save(); render(true); renderDrawerScope(); refreshSheets(); if (msg) toast(msg); }
  function renameForm(title, cur, hint, onSave) {
    openSheet(title, function (body) {
      body.innerHTML = fld('Name', inp('rn_name', cur, 'text', 'autocomplete="off"')) + (hint ? '<p class="hint" style="margin-top:-6px">' + hint + '</p>' : '') + '<button class="btn block" id="rn_save">Save name</button>';
      var i = $('#rn_name', body); setTimeout(function () { try { i.focus(); i.select(); } catch (e) { } }, 60);
      var go = function () { var v = i.value.trim().replace(/\s+/g, ' '); if (!v) return toast('Enter a name'); if (onSave(v) !== false) closeTop(); };
      $('#rn_save', body).onclick = go; i.onkeydown = function (e) { if (e.key === 'Enter') go(); };
    }, '', { size: 'form' });
  }
  function renamePerson(pid) {
    var p = person(pid); if (!p) return;
    renameForm('Rename main name', p.name, 'Its sub-folders keep their own names (rename them separately). "' + esc(p.name) + ' HUF" style entities stay separate persons.', function (v) {
      if (v === p.name) return;
      var dup = (S.persons || []).filter(function (o) { return o.id !== pid && C.personKey(o.name) === C.personKey(v); })[0];
      if (dup) { setTimeout(function () { confirmBox('"' + dup.name + '" already exists. Move all of ' + p.name + '\'s folders under it?', function () { mergePersonInto(pid, dup.id); refreshAfterOrg('Moved under ' + dup.name); }); }, 200); return; }
      if (!Array.isArray(p.aliases)) p.aliases = [];
      if (p.aliases.indexOf(p.name) < 0) p.aliases.push(p.name);
      p.name = v; if (/\bHUF\b/i.test(v)) p.entity = 'HUF'; delete p.suggested;
      refreshAfterOrg('Renamed to ' + v);
    });
  }
  function renameFolder(mid) {
    var m = member(mid); if (!m) return;
    renameForm('Rename sub-folder', m.name, 'e.g. "' + esc((personOf(mid) || {}).name || 'Indra Devi Dugar') + ' Kotak". Holdings, their source tags and statement sync are not affected.', function (v) { m.name = v; refreshAfterOrg('Renamed to ' + v); });
  }
  // Move every folder of person src under person dst (holdings stay in their folders with their source tags).
  function mergePersonInto(srcId, dstId, docLog) {
    var src = person(srcId), dst = person(dstId); if (!src || !dst || srcId === dstId) return;
    var fs = personFolders(srcId);
    fs.forEach(function (m) {
      if (!m.fromName) m.fromName = src.name;
      // 2.7.1: keep the folder's own name (it carries the broker); prefix the old main name only when it is missing
      if (C.personKey(m.name).indexOf(C.personKey(src.name)) < 0) m.name = src.name + ' · ' + m.name;
      m.personId = dstId;
    });
    if (!Array.isArray(dst.aliases)) dst.aliases = [];
    [src.name].concat(src.aliases || []).forEach(function (a) { if (dst.aliases.indexOf(a) < 0) dst.aliases.push(a); });
    dst.profile = dst.profile || {}; Object.keys(src.profile || {}).forEach(function (k) { if (dst.profile[k] === undefined || dst.profile[k] === '') dst.profile[k] = src.profile[k]; });
    delete dst.suggested;
    S.persons = S.persons.filter(function (o) { return o.id !== srcId; });
    if (personFilter === srcId) personFilter = dstId;
    if (window.Vault) return Vault.listDocs(srcId).then(function (l) { return Promise.all(l.map(function (d) { if (docLog) docLog.push({ id: d.id, from: srcId }); d.personId = dstId; return Vault.putDoc(d); })); }).catch(function () { });
    return Promise.resolve();
  }
  function newMainPerson(name) {
    var used = {}; S.persons.forEach(function (o) { used[o.color] = 1; });
    var col = Charts.PALETTE.filter(function (c) { return !used[c]; })[0] || Charts.PALETTE[S.persons.length % Charts.PALETTE.length];
    var np = { id: 'p_' + C.uid(), name: name, entity: C.entityGuess(name), relation: '', color: col, profile: {}, aliases: [] };
    S.persons.push(np); return np;
  }
  function chooseMain(title, excludeId, cb) {
    var opts = (S.persons || []).filter(function (o) { return o.id !== excludeId; }).map(function (o) { return { label: o.name + (o.entity && o.entity !== 'Individual' ? ' (' + o.entity + ')' : ''), sub: personFolders(o.id).length + ' sub-folder(s)', value: o.id, dot: o.color }; });
    opts.push({ label: '+ New main name…', value: '__new' });
    picker(title, opts, function (v) {
      if (v !== '__new') return cb(v);
      renameForm('New main name', '', 'Exact holder name, e.g. "Indra Devi Dugar" or "Rajiv Dugar HUF".', function (n) {
        var ex = (S.persons || []).filter(function (o) { return C.personKey(o.name) === C.personKey(n); })[0];
        cb(ex ? ex.id : newMainPerson(n).id);
      });
    });
  }
  function movePerson(pid, dir) {
    var i = S.persons.findIndex(function (o) { return o.id === pid; }), j = i + dir;
    if (i < 0 || j < 0 || j >= S.persons.length) return;
    var t = S.persons[i]; S.persons[i] = S.persons[j]; S.persons[j] = t; refreshAfterOrg();
  }
  function backupBeforeOrganise(docLog) {
    var rec = snapPush('Organise into main names');
    try { localStorage.setItem(STATE_KEY + '_pre_org', JSON.stringify(rec)); } catch (e) { }
    return rec;
  }
  function undoLegacy() {
    var rec; try { rec = JSON.parse(localStorage.getItem(STATE_KEY + '_pre_org')); } catch (e) { rec = null; }
    if (!rec || !rec.state) return toast('Nothing to undo');
    confirmBox('Undo the last organise / move (' + fmtTime(rec.at) + ')? Names and folders go back to how they were then; holdings changed since are kept only if they were there then.', function () {
      (rec.docs || []).forEach(function (d) { if (window.Vault) Vault.getDoc(d.id).then(function (doc) { if (doc) { doc.personId = d.from; Vault.putDoc(doc); } }).catch(function () { }); });
      var keepSettings = S.settings; S = C.migrate(rec.state); S.settings = keepSettings;
      memberFilter = ''; personFilter = '';
      try { localStorage.removeItem(STATE_KEY + '_pre_org'); } catch (e) { }
      while (sheetStack.length) closeTop();
      refreshAfterOrg('Restored');
    });
  }
  function scopeActions(v) {
    var kind = v.slice(0, 1), id = v.slice(2);
    if (kind === 'p') {
      var p = person(id); if (!p) return;
      var i = S.persons.indexOf(p), fs = personFolders(id);
      picker(p.name, [
        { label: '✎ Rename main name', value: 'rn' },
        { label: '+ Add sub-folder', sub: 'Kotak / ICICI / Mehta / IFA Planet / Bank-FD…', value: 'add' },
        fs.length ? { label: '✎ Sub-folder name & broker…', value: 'rnf' } : null,
        { label: '⤵ Move under another main name', sub: 'Its sub-folders move there (holdings and source tags kept)', value: 'merge' },
        i > 0 ? { label: '↑ Move up in the list', value: 'up' } : null,
        i < S.persons.length - 1 ? { label: '↓ Move down in the list', value: 'down' } : null,
        { label: '🩺 Check accounts', value: 'check' },
        { label: '⚙ Edit details (type, colour)', value: 'edit' },
        { label: '🗑 Delete profile…', sub: 'Move its holdings elsewhere or delete everything · Undo available', value: 'del' }
      ].filter(Boolean), function (a) {
        if (a === 'rn') renamePerson(id);
        else if (a === 'add') addSubFolderQuick(id);
        else if (a === 'merge') movePersonFlow(id);
        else if (a === 'rnf') { var f2 = personFolders(id); if (f2.length === 1) return editSubFolder(f2[0].id); picker('Which sub-folder?', f2.map(function (m) { return { label: folderLabel(m, p), sub: m.broker ? brokerShort(m.broker) : 'no broker tag', value: m.id, dot: m.color }; }), editSubFolder); }
        else if (a === 'up') movePerson(id, -1);
        else if (a === 'down') movePerson(id, 1);
        else if (a === 'check') openAccountsCheck(id);
        else if (a === 'del') deleteProfileFlow(id);
        else personForm(p);
      });
    } else {
      var m = member(id); if (!m) return;
      var pp = person(m.personId), nh = S.holdings.filter(function (h) { return h.memberId === id; }).length;
      var srcs = Object.keys(folderSources(id)).filter(function (k) { return k; });
      picker(pp ? pp.name + ' › ' + folderLabel(m, pp) : m.name, [
        { label: '✎ Name & broker', sub: m.broker ? 'Now: ' + brokerShort(m.broker) : 'No broker tag yet', value: 'rn' },
        { label: '⤴ Move to another main name', sub: pp ? 'Now under ' + pp.name : 'No main name yet', value: 'mv' },
        { label: '↗ Make it its own main profile', value: 'split' },
        nh ? { label: '⇄ Move holdings to another sub-folder…', sub: 'Pick one or many', value: 'mh' } : null,
        srcs.length > 1 ? { label: '✂ Split by broker', sub: srcs.map(brokerShort).join(', '), value: 'sp' } : null,
        { label: '⚙ Edit folder (type, colour)', value: 'edit' },
        { label: '🗑 Delete sub-folder…', sub: nh ? nh + ' holdings: move them or delete' : 'Empty', value: 'del' }
      ].filter(Boolean), function (a) {
        if (a === 'rn') editSubFolder(id);
        else if (a === 'mv') moveFolderFlow(id);
        else if (a === 'split') folderToProfileFlow(id);
        else if (a === 'mh') moveHoldingsFlow(id);
        else if (a === 'sp') splitFlow(id);
        else if (a === 'del') deleteFolderFlow(id);
        else memberForm(m);
      });
    }
  }
  function backupRefresh(rec) { try { localStorage.setItem(STATE_KEY + '_pre_org', JSON.stringify(rec)); } catch (e) { } snapCommit(rec); }
  function organiseSuggestions() { return C.suggestOrganise ? C.suggestOrganise(S, function (pid) { return personFolders(pid).length > 0; }) : []; }
  function openOrganise() {
    var list = organiseSuggestions().map(function (s) { s.on = true; return s; });
    openSheet('Organise into main names', function (body) {
      function draw() {
        if (!list.length) { body.innerHTML = '<div class="card soft">✅ Nothing to organise: no entry looks like another main name + a bank / broker word.</div>'; return; }
        var x = '<p class="hint">These entries look like a main name plus a bank / broker word. Tick the ones to move: each becomes a <b>sub-folder</b> under its main name. Holdings, source tags and statement sync stay as they are. HUF stays a separate entity. Nothing changes until you tap Organise, and you can undo it.</p>';
        var groups = {};
        list.forEach(function (s, i) { var k = C.personKey(s.dstName); (groups[k] = groups[k] || { name: s.dstName, isNew: !s.dstId, items: [] }).items.push(i); });
        Object.keys(groups).forEach(function (k) {
          var g = groups[k];
          x += '<div class="card org-card"><div class="org-main">👤 ' + esc(g.name) + (g.isNew ? ' <span class="badge">new main name</span>' : '') + '</div>' + g.items.map(function (i) {
            var s = list[i], n = personFolders(s.srcId).length;
            return '<label class="org-row"><input type="checkbox" data-oi="' + i + '"' + (s.on ? ' checked' : '') + '><span class="grow"><b>' + esc(s.srcName) + '</b><small>→ sub-folder of ' + esc(s.dstName) + ' · ' + n + ' folder' + (n === 1 ? '' : 's') + '</small></span></label>';
          }).join('') + '</div>';
        });
        var nOn = list.filter(function (s) { return s.on; }).length;
        x += '<div class="sticky-save row"><button class="btn ghost grow" id="og_cancel" type="button">Cancel</button><button class="btn grow" id="og_go" type="button"' + (nOn ? '' : ' disabled') + '>Organise (' + nOn + ')</button></div>';
        body.innerHTML = x;
        $$('[data-oi]', body).forEach(function (c) { c.onchange = function () { list[+c.getAttribute('data-oi')].on = c.checked; draw(); }; });
        $('#og_cancel', body).onclick = function () { closeTop(); };
        $('#og_go', body).onclick = function () {
          var rec = backupBeforeOrganise([]), made = {}, n = 0;
          list.filter(function (s) { return s.on; }).forEach(function (s) {
            if (!person(s.srcId)) return;
            var dst = s.dstId && person(s.dstId);
            if (!dst) { var k = C.personKey(s.dstName); dst = made[k] || (S.persons || []).filter(function (o) { return C.personKey(o.name) === k; })[0] || newMainPerson(s.dstName); made[k] = dst; }
            mergePersonInto(s.srcId, dst.id, rec.docs); n++;
          });
          setTimeout(function () { backupRefresh(rec); }, 800);
          closeTop(); refreshAfterOrg(n + ' moved into main names · Undo in Family');
        };
      }
      draw();
    }, '', { size: 'form' });
  }
  function applyScopeValue(v) {
    if (!v) setScope('', '');
    else if (v.indexOf('p:') === 0) setScope('person', v.slice(2));
    else setScope('folder', v.slice(2));
  }
  function chooseMember() {
    var opts = [{ label: '👪  Whole family', value: '', on: !isScoped() }];
    (S.persons || []).forEach(function (p) {
      var fs = personFolders(p.id);
      if (!fs.length) return;
      opts.push({ label: p.name + (p.entity && p.entity !== 'Individual' ? ' (' + p.entity + ')' : ''), sub: 'All ' + fs.length + ' folder' + (fs.length > 1 ? 's' : '') + ' combined', value: 'p:' + p.id, on: personFilter === p.id, dot: p.color });
      fs.forEach(function (m) { opts.push({ label: m.name, sub: m.broker || kindLabel(m.kind), value: 'f:' + m.id, on: memberFilter === m.id, indent: 1, dot: m.color }); });
    });
    var orphan = S.members.filter(function (m) { return !person(m.personId); });
    orphan.forEach(function (m) { opts.push({ label: m.name, sub: 'No person', value: 'f:' + m.id, on: memberFilter === m.id }); });
    if (tab !== 'stocks' && tab !== 'mfs' && tab !== 'fds') VIEW_CLS.forEach(function (c) { opts.push({ label: 'Asset type: ' + (c[0] ? viewClsLabel(c[0]) : 'All'), sub: c[0] ? 'Only ' + viewClsLabel(c[0]).toLowerCase() + ', combined with the person above' : 'Stocks, funds, FDs and the rest', value: 'c:' + c[0], on: clsFilter === c[0] }); });
    picker('Show portfolio of', opts, function (v) { if (String(v).indexOf('c:') === 0) setClsFilter(v.slice(2)); else applyScopeValue(v); });
  }
  var KINDS = [['demat', 'Demat / broking'], ['mf', 'Mutual funds'], ['fd', 'Fixed deposits'], ['other', 'Other (PPF, EPF, gold…)']];
  function kindLabel(k) { return (KINDS.filter(function (x) { return x[0] === k; })[0] || KINDS[0])[1]; }

  // ---------------- family: persons and their folders ----------------
  function personTotals(pid) { var ids = personFolders(pid).map(function (m) { return m.id; }); return C.summarize(S, ctx(), { memberIds: ids }); }
  function personsCardHtml(t) {
    var ps = (S.persons || []).filter(function (p) { return personFolders(p.id).length; });
    if (!ps.length) return '';
    var h = '<div class="card"><h3>By person <span class="muted small">tap for combined view</span></h3>';
    ps.map(function (p) { return { p: p, t: personTotals(p.id) }; }).sort(function (a, b) { return b.t.value - a.t.value; }).forEach(function (x) {
      var p = x.p, pt = x.t, n = personFolders(p.id).length;
      h += '<div class="list-item' + tintCls(pt.pnlPct) + '" data-person="' + esc(p.id) + '"' + retTint(pt.pnlPct) + '><div class="avatar" style="background:' + esc(p.color || '#999') + '">' + esc(initials(p.name)) + '</div>';
      h += '<div class="grow"><div class="li-title">' + esc(p.name) + entityBadge(p) + '</div><div class="li-sub">' + n + ' folder' + (n > 1 ? 's' : '') + ' · ' + pt.rows.length + ' holdings · <span class="' + cls(pt.dayChange) + '">' + sgn(pt.dayChange, C.fmtShort) + ' today</span></div>';
      h += '<div class="mini-bar"><i style="width:' + (pt.value / (t.value || 1) * 100).toFixed(1) + '%;background:' + esc(p.color || '#999') + '"></i></div></div>';
      h += '<div class="li-right"><b>' + C.fmtShort(pt.value) + '</b><span class="' + cls(pt.pnl) + '">' + sgn(pt.pnl, C.fmtShort) + ' (' + C.fmtPct(pt.pnlPct) + ')</span></div></div>';
    });
    return h + '</div>';
  }
  function entityBadge(p) { return p.entity && p.entity !== 'Individual' ? ' <span class="badge ent">' + esc(p.entity) + '</span>' : ''; }
  function renderFamily(el) {
    var all = C.summarize(S, ctx(), {});
    var x = '<div class="dgrid">';
    var nSug = organiseSuggestions().length, hasUndo = false; try { hasUndo = !!localStorage.getItem(STATE_KEY + '_pre_org'); } catch (e) { }
    x += '<div class="card span2 org-tools"><h3>Main names &amp; sub-folders</h3><p class="hint" style="margin-top:0">A main name (e.g. Indra Devi Dugar) holds sub-folders (Indra Devi Dugar Kotak, … Mehta, … ICICI, … IFA Planet). Rename anything with ✎, use ⋯ to move an entry under a main name, ↑ ↓ for the order used in the menu. In the menu, long-press a name for the same options.</p><div class="row wrap gap"><button class="btn sm" id="famOrg"' + (nSug ? '' : ' disabled') + '>✨ Organise into main names' + (nSug ? ' (' + nSug + ')' : '') + '</button>' + '<button class="btn sm ghost" id="famCheck">🩺 Check accounts</button><button class="btn sm ghost" id="famManage">👥 Manage profiles</button>' + (hasUndo || snapList().length ? '<button class="btn sm ghost" id="famUndo">↩ Undo last change</button>' : '') + '</div></div>';
    x += '<div class="card hero span2"><div class="lbl">Family · ' + (S.persons || []).length + ' persons · ' + S.members.length + ' folders</div><div class="big">' + C.fmtINR(all.value, 0) + '</div><div class="grid3"><div><small>Invested</small><b>' + C.fmtShort(all.invested) + '</b></div><div><small>P&amp;L</small><b>' + sgn(all.pnl, C.fmtShort) + '</b><small>' + C.fmtPct(all.pnlPct) + '</small></div><div><small>Today</small><b>' + sgn(all.dayChange, C.fmtShort) + '</b></div></div></div>';
    (S.persons || []).forEach(function (p) {
      var fs = personFolders(p.id), pt = personTotals(p.id);
      x += '<div class="card pcard"><div class="pc-head" data-open-person="' + esc(p.id) + '"><div class="avatar lg" style="background:' + esc(p.color || '#999') + '">' + esc(initials(p.name)) + '</div><div class="grow"><div class="li-title">' + esc(p.name) + entityBadge(p) + (p.suggested ? ' <span class="badge">suggested</span>' : '') + '</div><div class="li-sub">' + esc(p.relation || p.entity || '') + ' · ' + fs.length + ' folder' + (fs.length === 1 ? '' : 's') + '</div></div><div class="li-right"><b>' + C.fmtShort(pt.value) + '</b><span class="' + cls(pt.pnl) + '">' + C.fmtPct(pt.pnlPct) + '</span></div></div>';
      if (fs.length) {
        x += '<div class="pc-folders">' + fs.map(function (m) {
          var mt = C.summarize(S, ctx(), { memberId: m.id });
          return '<button type="button" class="pc-folder" data-report="' + esc(m.id) + '"><i class="dot" style="background:' + esc(m.color || '#999') + '"></i><span class="grow">' + esc(m.name) + '<small>' + esc(m.broker || kindLabel(m.kind)) + ' · ' + mt.rows.length + '</small></span><b>' + C.fmtShort(mt.value) + '</b></button>';
        }).join('') + '</div>';
      } else x += '<div class="hint" style="margin:6px 0">No folders yet. Add one (e.g. Angel One, Zerodha, MF, FD) to start.</div>';
      var pi = S.persons.indexOf(p);
      x += '<div class="pc-actions"><button class="btn sm" data-view-person="' + esc(p.id) + '"' + (fs.length ? '' : ' disabled') + '>📊 Portfolio</button><button class="btn sm ghost" data-rename-person="' + esc(p.id) + '">✎ Rename</button><button class="btn sm ghost" data-add-folder="' + esc(p.id) + '">+ Sub-folder</button><button class="btn sm ghost" data-pact="' + esc(p.id) + '" aria-label="More options for ' + esc(p.name) + '">⋯</button><button class="btn sm ghost" data-profile="' + esc(p.id) + '">🔒 Profile</button><span class="pc-order"><button class="btn sm ghost" data-pmove="' + esc(p.id) + ':-1"' + (pi > 0 ? '' : ' disabled') + ' aria-label="Move up">↑</button><button class="btn sm ghost" data-pmove="' + esc(p.id) + ':1"' + (pi < S.persons.length - 1 ? '' : ' disabled') + ' aria-label="Move down">↓</button></span></div></div>';
    });
    x += '</div><div class="row wrap-gap"><button class="btn ghost" id="addPerson">+ Add person / entity</button><button class="btn ghost" id="addFolder2">+ Add folder</button></div>';
    var orphan = S.members.filter(function (m) { return !person(m.personId); });
    if (orphan.length) x += '<div class="card warn-card">' + orphan.length + ' folder(s) have no person. Tap one to assign it: ' + orphan.map(function (m) { return '<button class="btn sm ghost" data-edit-member="' + esc(m.id) + '">' + esc(m.name) + '</button>'; }).join(' ') + '</div>';
    el.innerHTML = x;
    $$('[data-open-person]', el).forEach(function (n) { n.onclick = function () { openPerson(n.getAttribute('data-open-person')); }; });
    $$('[data-report]', el).forEach(function (n) {
      var t, lp = false;
      n.onclick = function () { if (lp) { lp = false; return; } openPortfolioReport(n.getAttribute('data-report')); };
      n.addEventListener('touchstart', function () { t = setTimeout(function () { lp = true; scopeActions('f:' + n.getAttribute('data-report')); }, 550); }, { passive: true });
      n.addEventListener('touchend', function () { clearTimeout(t); }); n.addEventListener('touchmove', function () { clearTimeout(t); }, { passive: true });
      n.addEventListener('contextmenu', function (e) { e.preventDefault(); clearTimeout(t); scopeActions('f:' + n.getAttribute('data-report')); });
    });
    $$('[data-rename-person]', el).forEach(function (n) { n.onclick = function () { renamePerson(n.getAttribute('data-rename-person')); }; });
    $$('[data-pact]', el).forEach(function (n) { n.onclick = function () { scopeActions('p:' + n.getAttribute('data-pact')); }; });
    $$('[data-pmove]', el).forEach(function (n) { n.onclick = function () { var v = n.getAttribute('data-pmove').split(':'); movePerson(v[0], +v[1]); }; });
    if ($('#famOrg', el)) $('#famOrg', el).onclick = openOrganise;
    if ($('#famUndo', el)) $('#famUndo', el).onclick = function () { undoLast(); };
    $('#famCheck', el).onclick = function () { openAccountsCheck(); };
    $('#famManage', el).onclick = function () { openManageProfiles(); };
    $$('[data-view-person]', el).forEach(function (n) { n.onclick = function () { setScope('person', n.getAttribute('data-view-person')); setTab('dashboard'); }; });
    $$('[data-profile]', el).forEach(function (n) { n.onclick = function () { openProfile(n.getAttribute('data-profile')); }; });
    $$('[data-add-folder]', el).forEach(function (n) { n.onclick = function () { memberForm(null, null, n.getAttribute('data-add-folder')); }; });
    $$('[data-edit-member]', el).forEach(function (n) { n.onclick = function () { memberForm(member(n.getAttribute('data-edit-member'))); }; });
    $('#addPerson', el).onclick = function () { addProfileForm(); };
    $('#addFolder2', el).onclick = function () { memberForm(null); };
  }
  function openPerson(pid) {
    var p = person(pid); if (!p) return;
    openSheet(p.name, function (body, entry) {
      function draw() {
        p = person(pid); if (!p) { closeTop(); return; }
        var fs = personFolders(pid), pt = personTotals(pid);
        var x = '<div class="card hero" style="background:linear-gradient(135deg,' + esc(p.color || '#3d6bff') + ',var(--accent2))"><div class="lbl">' + esc(p.name) + (p.entity ? ' · ' + esc(p.entity) : '') + ' · ' + fs.length + ' folders · ' + pt.rows.length + ' holdings</div><div class="big">' + C.fmtINR(pt.value, 0) + '</div>';
        x += '<div class="grid3"><div><small>Invested</small><b>' + C.fmtShort(pt.invested) + '</b></div><div><small>P&amp;L</small><b>' + sgn(pt.pnl, C.fmtShort) + '</b><small>' + C.fmtPct(pt.pnlPct) + '</small></div><div><small>Today</small><b>' + sgn(pt.dayChange, C.fmtShort) + '</b><small>' + C.fmtPct(pt.dayChangePct) + '</small></div></div></div>';
        x += '<div class="card"><h3>Folders · breakdown</h3>';
        if (!fs.length) x += '<div class="muted small">No folders yet.</div>';
        fs.map(function (m) { return { m: m, t: C.summarize(S, ctx(), { memberId: m.id }) }; }).sort(function (a, b) { return b.t.value - a.t.value; }).forEach(function (o) {
          var srcs = {}; o.t.rows.forEach(function (r) { var k = r.h.source || 'Untagged'; srcs[k] = (srcs[k] || 0) + 1; });
          x += '<div class="list-item" data-report="' + esc(o.m.id) + '"><div class="avatar" style="background:' + esc(o.m.color || '#999') + '">' + esc(initials(o.m.name)) + '</div><div class="grow"><div class="li-title">' + esc(o.m.name) + '</div><div class="li-sub">' + esc(o.m.broker || kindLabel(o.m.kind)) + ' · ' + o.t.rows.length + ' holdings' + (Object.keys(srcs).length > 1 || (Object.keys(srcs)[0] && Object.keys(srcs)[0] !== o.m.broker) ? ' · ' + Object.keys(srcs).map(function (k) { return esc(k) + ' ' + srcs[k]; }).join(', ') : '') + '</div><div class="mini-bar"><i style="width:' + (o.t.value / (pt.value || 1) * 100).toFixed(1) + '%;background:' + esc(o.m.color || '#999') + '"></i></div></div><div class="li-right"><b>' + C.fmtShort(o.t.value) + '</b><span class="' + cls(o.t.pnl) + '">' + sgn(o.t.pnl, C.fmtShort) + ' (' + C.fmtPct(o.t.pnlPct) + ')</span></div></div>';
        });
        x += '</div>';
        var clsItems = Object.keys(pt.byClass).map(function (k) { return { label: C.CLASS_LABEL[k] || k, value: pt.byClass[k], color: CLASS_COLOR[k] || '#999' }; }).sort(function (a, b) { return b.value - a.value; });
        if (clsItems.length) x += '<div class="card"><h3>Asset allocation</h3><div class="donut-wrap"><canvas id="ppDonut"></canvas>' + legend(clsItems) + '</div></div>';
        x += '<div class="btn-grid"><button class="btn" id="pp_view"' + (fs.length ? '' : ' disabled') + '>📊 Open combined dashboard</button><button class="btn ghost" id="pp_hold"' + (fs.length ? '' : ' disabled') + '>📋 All holdings</button><button class="btn ghost" id="pp_prof">🔒 Profile &amp; documents</button><button class="btn ghost" id="pp_add">+ Add folder</button><button class="btn ghost" id="pp_edit">✎ Edit person</button></div>';
        body.innerHTML = x;
        if (clsItems.length) Charts.donut($('#ppDonut', body), clsItems, { size: 120 });
        $$('[data-report]', body).forEach(function (n) { n.onclick = function () { openPortfolioReport(n.getAttribute('data-report')); }; });
        $('#pp_view', body).onclick = function () { while (sheetStack.length) closeTop(); personFilter = pid; memberFilter = ''; setTab('dashboard'); renderDrawerScope(); };
        $('#pp_hold', body).onclick = function () { while (sheetStack.length) closeTop(); personFilter = pid; memberFilter = ''; setTab('holdings'); renderDrawerScope(); };
        $('#pp_prof', body).onclick = function () { openProfile(pid); };
        $('#pp_add', body).onclick = function () { memberForm(null, null, pid); };
        $('#pp_edit', body).onclick = function () { personForm(p); };
      }
      entry.refresh = draw; draw();
    }, '', { size: 'wide' });
  }
  var ENT_REL = ['Self', 'Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'];
  function personForm(p, onSaved) {
    var isNew = !p;
    p = p ? JSON.parse(JSON.stringify(p)) : { id: 'p_' + C.uid(), name: '', entity: 'Individual', relation: '', color: Charts.PALETTE[(S.persons || []).length % Charts.PALETTE.length], profile: {} };
    openSheet(isNew ? 'Add person / entity' : 'Edit ' + p.name, function (body) {
      var x = fld('Holder name (exact, as on statements)', inp('pf_name', p.name, 'text', 'placeholder="e.g. Rajiv Dugar HUF"'));
      x += '<p class="hint" style="margin-top:-6px">Folders are grouped by this exact name. "Rajiv Dugar" and "Rajiv Dugar HUF" are separate persons.</p>';
      x += '<div class="grid2">' + fld('Entity type', '<select id="pf_ent">' + C.ENTITIES.map(function (e) { return '<option' + (p.entity === e ? ' selected' : '') + '>' + e + '</option>'; }).join('') + '</select>') + fld('Relation', '<select id="pf_rel"><option value="">—</option>' + ENT_REL.map(function (r) { return '<option' + (p.relation === r ? ' selected' : '') + '>' + r + '</option>'; }).join('') + '</select>') + '</div>';
      x += fld('Colour', '<div class="swatches">' + Charts.PALETTE.map(function (c) { return '<button type="button" data-c="' + c + '" class="sw' + (p.color === c ? ' on' : '') + '" style="background:' + c + '" aria-label="colour ' + c + '"></button>'; }).join('') + '</div>');
      x += '<button class="btn block" id="pf_save">' + (isNew ? 'Add person' : 'Save') + '</button>';
      if (!isNew) x += '<button class="btn danger block mt" id="pf_del">Remove person</button>';
      body.innerHTML = x;
      $$('[data-c]', body).forEach(function (b) { b.onclick = function () { p.color = b.getAttribute('data-c'); $$('[data-c]', body).forEach(function (o) { o.classList.toggle('on', o === b); }); }; });
      $('#pf_name', body).oninput = function () { if (/\bHUF\b/i.test(this.value)) $('#pf_ent', body).value = 'HUF'; };
      $('#pf_save', body).onclick = function () {
        p.name = $('#pf_name', body).value.trim().replace(/\s+/g, ' '); p.entity = $('#pf_ent', body).value; p.relation = $('#pf_rel', body).value;
        if (!p.name) return toast('Enter the holder name');
        var dup = (S.persons || []).filter(function (o) { return o.id !== p.id && C.personKey(o.name) === C.personKey(p.name); })[0];
        if (dup) return toast('"' + dup.name + '" already exists');
        delete p.suggested;
        var i = S.persons.findIndex(function (o) { return o.id === p.id; });
        if (i >= 0) { p.profile = S.persons[i].profile || p.profile; S.persons[i] = p; } else S.persons.push(p);
        save(); closeTop(); render(true); renderDrawerScope(); toast('Saved');
        if (onSaved) onSaved(p);
      };
      if ($('#pf_del', body)) $('#pf_del', body).onclick = function () { closeTop(); deleteProfileFlow(p.id); };
    }, '', { size: 'form' });
  }

  // ---------------- profiles (sensitive; optional PIN) ----------------
  var unlockedUntil = 0;
  document.addEventListener('visibilitychange', function () { if (document.hidden) unlockedUntil = Math.min(unlockedUntil, Date.now() + 60000); });
  function bioAvailable() { return !!(window.Secure && Secure.bio.enrolled() && S.settings.pin && S.settings.pin.hash); }
  function requirePin(reason, cb, o) {
    o = o || {};
    var rec = S.settings.pin;
    if (!rec || !rec.hash || (!o.pinOnly && Date.now() < unlockedUntil)) return cb();
    var ok = function () { unlockedUntil = Date.now() + 5 * 60000; cb(); };
    pinPrompt('Enter app PIN', reason, function (pin, done) {
      Vault.checkPin(pin, rec).then(function (good) {
        if (!good) return done('Wrong PIN');
        done(); ok();
      }).catch(function (e) { done(e.message); });
    }, { bio: !o.pinOnly && bioAvailable() ? function () { return Secure.bio.verify(); } : null, autoBio: true, bioDone: ok });
  }
  // opts: { bio: fn -> Promise (fingerprint / face), autoBio, bioDone, lockScreen (full screen, cannot be dismissed) }
  function pinPrompt(title, sub, onEnter, opts) {
    opts = opts || {};
    var bg = document.createElement('div'); bg.className = 'modal-bg' + (opts.lockScreen ? ' lock-screen' : '');
    bg.innerHTML = '<div class="modal pin-modal" role="dialog" aria-modal="true">' + (opts.lockScreen ? '<img class="lock-logo" src="icons/icon-192.png" alt="">' : '<div class="pin-ic">🔒</div>') + '<h3>' + esc(title) + '</h3><div class="hint">' + esc(sub || '') + '</div>' +
      (opts.bio ? '<button class="btn block bio-btn" id="pinBio" type="button">👆 Use fingerprint / Face ID</button><div class="hint">or enter your PIN</div>' : '') +
      '<input id="pinIn" type="password" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="••••" aria-label="PIN"><div class="pin-err" id="pinErr"></div><div class="row">' + (opts.lockScreen ? '' : '<button class="btn ghost grow" id="pinCancel" type="button">Cancel</button>') + '<button class="btn grow" id="pinOk" type="button">Unlock</button></div>' +
      (opts.lockScreen ? '<div class="lock-help">Forgot the PIN? Clearing this site\'s data in the browser removes the lock and the data on this device; restore it from your backup.</div>' : '') + '</div>';
    document.body.appendChild(bg);
    var entry = { modal: true, close: function () { bg.remove(); } };
    if (!opts.lockScreen) sheetStack.push(entry);
    function close() { var i = sheetStack.indexOf(entry); if (i >= 0) sheetStack.splice(i, 1); bg.remove(); }
    var input = $('#pinIn', bg); setTimeout(function () { if (!opts.bio) input.focus(); }, 50);
    function go() {
      var v = input.value.trim(); if (!/^\d{4,8}$/.test(v)) { $('#pinErr', bg).textContent = 'PIN is 4–8 digits'; return; }
      $('#pinOk', bg).disabled = true;
      onEnter(v, function (err) { $('#pinOk', bg).disabled = false; if (err) { $('#pinErr', bg).textContent = err; input.value = ''; input.focus(); } else close(); });
    }
    var bioBusy = false;
    function tryBio(auto) {
      if (!opts.bio || bioBusy) return;
      bioBusy = true; $('#pinErr', bg).textContent = '';
      opts.bio().then(function () { bioBusy = false; close(); if (opts.bioDone) opts.bioDone(); }, function (e) {
        bioBusy = false;
        if (!document.body.contains(bg)) return;
        $('#pinErr', bg).textContent = auto && /cancel|timed out/i.test(e.message) ? 'Tap 👆 to try again, or enter your PIN' : e.message + ' · use your PIN';
        input.focus();
      });
    }
    if (opts.bio) { $('#pinBio', bg).onclick = function () { tryBio(false); }; if (opts.autoBio) setTimeout(function () { tryBio(true); }, 250); }
    $('#pinOk', bg).onclick = go;
    input.onkeydown = function (e) { if (e.key === 'Enter') go(); };
    if (!opts.lockScreen) { $('#pinCancel', bg).onclick = close; bg.onclick = function (e) { if (e.target === bg) close(); }; }
    return { close: close, el: bg };
  }
  // 2.6: optional lock when the app opens (and after 5 minutes in the background). PIN always works; fingerprint optional.
  var appLocked = false, hiddenAt = 0;
  function showAppLock() {
    if (appLocked || !(S.settings.lockOnOpen && S.settings.pin && S.settings.pin.hash)) return;
    appLocked = true; document.body.classList.add('app-locked');
    var unlock = function () { appLocked = false; document.body.classList.remove('app-locked'); unlockedUntil = Date.now() + 5 * 60000; };
    pinPrompt('Dugar Portfolio is locked', bioAvailable() ? 'Use your fingerprint / Face ID or enter the app PIN' : 'Enter your app PIN', function (pin, done) {
      Vault.checkPin(pin, S.settings.pin).then(function (good) { if (!good) return done('Wrong PIN'); done(); unlock(); }).catch(function (e) { done(e.message); });
    }, { bio: bioAvailable() ? function () { return Secure.bio.verify(); } : null, autoBio: true, bioDone: unlock, lockScreen: true });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 5 * 60000 && S && S.settings.lockOnOpen) showAppLock();
  });
  // generic passphrase / text prompt. opts: { confirm, min, placeholder, bio, autoBio, bioDone, okText, note }
  function passPrompt(title, sub, opts, onEnter) {
    opts = opts || {};
    var bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal text-modal" role="dialog" aria-modal="true"><div class="pin-ic">🔑</div><h3>' + esc(title) + '</h3><div class="hint">' + esc(sub || '') + '</div>' +
      (opts.bio ? '<button class="btn block bio-btn" id="ppBio" type="button">👆 Use fingerprint / Face ID</button>' : '') +
      '<input id="ppIn" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' + esc(opts.placeholder || 'Passphrase') + '" aria-label="Passphrase">' +
      (opts.confirm ? '<input id="ppIn2" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Same passphrase again" aria-label="Confirm passphrase">' : '') +
      (opts.note ? '<div class="hint">' + opts.note + '</div>' : '') +
      '<div class="pin-err" id="ppErr"></div><div class="row"><button class="btn ghost grow" id="ppCancel" type="button">Cancel</button><button class="btn grow" id="ppOk" type="button">' + esc(opts.okText || 'OK') + '</button></div></div>';
    document.body.appendChild(bg);
    var entry = { modal: true, close: function () { bg.remove(); } };
    sheetStack.push(entry);
    function close() { var i = sheetStack.indexOf(entry); if (i >= 0) sheetStack.splice(i, 1); bg.remove(); }
    var input = $('#ppIn', bg), err = $('#ppErr', bg); setTimeout(function () { if (!opts.bio) input.focus(); }, 50);
    function go() {
      var v = input.value, min = opts.min || 1;
      if (v.length < min) { err.textContent = 'At least ' + min + ' characters'; return; }
      if (opts.confirm && $('#ppIn2', bg).value !== v) { err.textContent = 'The two passphrases do not match'; return; }
      $('#ppOk', bg).disabled = true; err.textContent = '…';
      onEnter(v, function (e) { $('#ppOk', bg).disabled = false; if (e) { err.textContent = e; input.select(); } else close(); });
    }
    if (opts.bio) {
      var run = function (auto) { err.textContent = ''; opts.bio().then(function () { close(); if (opts.bioDone) opts.bioDone(); }, function (e) { if (document.body.contains(bg)) err.textContent = auto && /cancel|timed out/i.test(e.message) ? 'Tap 👆 to try again, or type the passphrase' : e.message; }); };
      $('#ppBio', bg).onclick = function () { run(false); };
      if (opts.autoBio) setTimeout(function () { run(true); }, 250);
    }
    $('#ppOk', bg).onclick = go;
    input.onkeydown = function (e) { if (e.key === 'Enter' && !opts.confirm) go(); };
    if (opts.confirm) $('#ppIn2', bg).onkeydown = function (e) { if (e.key === 'Enter') go(); };
    $('#ppCancel', bg).onclick = function () { close(); if (opts.onCancel) opts.onCancel(); };
    bg.onclick = function (e) { if (e.target === bg) close(); };
  }
  // unlock the API-key vault (passphrase, or fingerprint when linked), then cb()
  function unlockKeys(cb) {
    if (!window.Secure) return toast('Encryption is not available in this browser');
    if (Secure.vault.isUnlocked()) return cb && cb();
    if (!Secure.vault.exists()) { setTab('apikeys'); return; }
    var bio = Secure.vault.hasBio() && Secure.bio.enrolled();
    passPrompt('Unlock API keys', 'Your API keys are encrypted on this device. Enter the key-vault passphrase' + (bio ? ' or use your fingerprint' : '') + '.', { bio: bio ? function () { return Secure.vault.unlockWithBio(); } : null, autoBio: bio, bioDone: function () { toast('API keys unlocked'); if (cb) cb(); }, okText: 'Unlock' }, function (pass, done) {
      Secure.vault.unlock(pass).then(function () { done(); toast('API keys unlocked'); if (cb) cb(); }, function (e) { done(e.message); });
    });
  }
  function maskVal(v, kind) {
    v = String(v || ''); if (!v) return '';
    var s = v.replace(/\s+/g, '');
    if (kind === 'aadhaar') return '•••• •••• ' + s.slice(-4);
    if (kind === 'pan') return '•••••' + s.slice(-5);
    return '••••' + s.slice(-4);
  }
  function maskedHtml(v, kind) {
    if (!v) return '<span class="muted">—</span>';
    return '<button type="button" class="mask" data-full="' + esc(v) + '" data-masked="' + esc(maskVal(v, kind)) + '" aria-label="Tap to reveal">' + esc(maskVal(v, kind)) + ' <span class="eye">👁</span></button>';
  }
  function bindMasks(el) {
    $$('.mask', el).forEach(function (b) {
      b.onclick = function () {
        var on = b.classList.toggle('shown');
        b.innerHTML = esc(on ? b.getAttribute('data-full') : b.getAttribute('data-masked')) + ' <span class="eye">' + (on ? '🙈' : '👁') + '</span>';
        clearTimeout(b._t); if (on) b._t = setTimeout(function () { if (b.classList.contains('shown')) b.click(); }, 20000);
      };
    });
  }
  function kv(label, val) { return '<div class="kv"><small>' + esc(label) + '</small><div>' + val + '</div></div>'; }
  function txt(v) { return v ? esc(v) : '<span class="muted">—</span>'; }
  function fmtSize(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function openProfile(pid) {
    requirePin('Profiles hold PAN, Aadhaar and bank details.', function () {
      var p = person(pid); if (!p) return;
      openSheet(p.name + ' · profile', function (body, entry) {
        function draw() {
          p = person(pid); if (!p) return closeTop();
          var f = p.profile || {};
          var x = '<div class="card prof-head"><div class="avatar lg" style="background:' + esc(p.color || '#999') + '">' + esc(initials(p.name)) + '</div><div class="grow"><div class="li-title">' + esc(f.fullName || p.name) + entityBadge(p) + '</div><div class="li-sub">' + esc([p.entity, p.relation].filter(Boolean).join(' · ')) + '</div></div><button class="btn sm" id="pr_edit">✎ Edit</button><button class="btn sm ghost" id="pr_scan">📷 Scan PAN / Aadhaar</button><input type="file" id="pr_scanIn" accept="application/pdf,image/*" hidden></div>';
          x += '<div class="card"><h3>Personal</h3><div class="kvs">' + kv('Full name', txt(f.fullName)) + kv('Father’s name', txt(f.fatherName)) + kv('Gender', txt(f.gender)) + kv('Entity type', txt(p.entity)) + kv('Relation', txt(p.relation)) + kv(p.entity === 'HUF' ? 'Karta' : 'Date of birth', txt(p.entity === 'HUF' ? f.karta : (f.dob ? C.fmtDate(f.dob) : ''))) + kv('Phone', f.phone ? '<a href="tel:' + esc(f.phone) + '">' + esc(f.phone) + '</a>' : txt('')) + kv('Email', f.email ? '<a href="mailto:' + esc(f.email) + '">' + esc(f.email) + '</a>' : txt('')) + '</div>' + kv('Address', txt(f.address)) + '</div>';
          x += '<div class="card"><h3>IDs <span class="muted small">tap to reveal</span></h3><div class="kvs">' + kv('PAN', maskedHtml(f.pan, 'pan')) + kv('Aadhaar', maskedHtml(f.aadhaar, 'aadhaar')) + (f.ckyc ? kv('CKYC', maskedHtml(f.ckyc)) : '') + '</div></div>';
          x += '<div class="card"><h3>Bank accounts</h3>' + ((f.banks || []).length ? f.banks.map(function (b) { return '<div class="sub-card"><b>' + esc(b.bank || 'Bank') + '</b>' + (b.type ? ' <span class="badge">' + esc(b.type) + '</span>' : '') + '<div class="kvs">' + kv('Account no.', maskedHtml(b.acct)) + kv('IFSC', txt(b.ifsc)) + kv('Branch', txt(b.branch)) + '</div></div>'; }).join('') : '<div class="muted small">None added.</div>') + '</div>';
          x += '<div class="card"><h3>Demat / broker accounts</h3>' + ((f.demats || []).length ? f.demats.map(function (d) { return '<div class="sub-card"><b>' + esc(d.broker || 'Broker') + '</b><div class="kvs">' + kv('Client ID', maskedHtml(d.clientId)) + kv('DP / BO ID', maskedHtml(d.boId)) + kv('Depository', txt(d.dp)) + '</div></div>'; }).join('') : '<div class="muted small">None added.</div>') + '</div>';
          var n = f.nominee || {};
          x += '<div class="card"><h3>Nominee</h3><div class="kvs">' + kv('Name', txt(n.name)) + kv('Relation', txt(n.relation)) + kv('Phone', txt(n.phone)) + kv('Share', txt(n.share)) + '</div></div>';
          x += '<div class="card"><h3>Insurance &amp; notes</h3>' + kv('Insurance', '<div class="pre">' + txt(f.insurance) + '</div>') + kv('Other notes', '<div class="pre">' + txt(f.notes) + '</div>') + '</div>';
          x += '<div class="card"><h3>Documents <span class="muted small">stored only on this device</span></h3><div id="docList" class="muted small">Loading…</div><button class="btn ghost block mt" id="docAdd">📎 Attach image / PDF</button><input type="file" id="docIn" accept="image/*,application/pdf" multiple hidden></div>';
          x += '<p class="hint">🔒 Profile details and documents never leave this device. ' + (S.settings.pin ? 'Protected by your app PIN (locks again after 5 minutes).' : 'Set an app PIN in Settings → Security to require it before profiles open.') + '</p>';
          body.innerHTML = x;
          bindMasks(body);
          $('#pr_edit', body).onclick = function () { profileForm(pid); };
          $('#pr_scan', body).onclick = function () { $('#pr_scanIn', body).click(); };
          $('#pr_scanIn', body).onchange = function (e) { var fl = (e.target.files || [])[0]; e.target.value = ''; if (fl) scanIdCard(pid, fl); };
          $('#docAdd', body).onclick = function () { $('#docIn', body).click(); };
          $('#docIn', body).onchange = function (e) { addDocs(pid, Array.prototype.slice.call(e.target.files || [])).then(loadDocs); e.target.value = ''; };
          loadDocs();
        }
        function loadDocs() {
          var box = $('#docList', body); if (!box) return;
          if (!window.Vault) { box.textContent = 'Document storage unavailable.'; return; }
          Vault.listDocs(pid).then(function (l) {
            if (!document.body.contains(box)) return;
            box.classList.remove('muted', 'small');
            box.innerHTML = l.length ? l.map(function (d) { return '<div class="doc"><div class="doc-ic">' + (/^image\//.test(d.type) ? '🖼️' : (/pdf/.test(d.type) ? '📄' : '📎')) + '</div><div class="grow"><div class="li-title">' + esc(d.name) + '</div><div class="li-sub">' + fmtSize(d.size || 0) + ' · ' + fmtDay(d.added) + '</div></div><button class="icon-btn sm" data-doc-view="' + esc(d.id) + '" aria-label="View">👁</button><button class="icon-btn sm" data-doc-dl="' + esc(d.id) + '" aria-label="Download">⬇</button><button class="icon-btn sm danger" data-doc-del="' + esc(d.id) + '" aria-label="Delete">🗑</button></div>'; }).join('') : '<div class="muted small">No documents yet (PAN card, Aadhaar, passbook, policy…).</div>';
            $$('[data-doc-view]', box).forEach(function (b) { b.onclick = function () { viewDoc(b.getAttribute('data-doc-view')); }; });
            $$('[data-doc-dl]', box).forEach(function (b) { b.onclick = function () { downloadDoc(b.getAttribute('data-doc-dl')); }; });
            $$('[data-doc-del]', box).forEach(function (b) { b.onclick = function () { confirmBox('Delete this document from the device?', function () { Vault.delDoc(b.getAttribute('data-doc-del')).then(function () { toast('Document deleted'); loadDocs(); }); }); }; });
          }).catch(function (e) { box.textContent = 'Could not open document storage: ' + e.message; });
        }
        entry.refresh = draw; draw();
      }, '', { size: 'wide' });
    });
  }
  function addDocs(pid, files) {
    if (!files.length) return Promise.resolve();
    Vault.persist();
    return files.reduce(function (ch, f) {
      return ch.then(function () {
        if (f.size > 25 * 1048576) { toast(f.name + ' is over 25 MB, skipped'); return; }
        return Vault.putDoc({ id: 'd_' + C.uid(), personId: pid, name: f.name || 'document', type: f.type || 'application/octet-stream', size: f.size, added: Date.now(), blob: f });
      });
    }, Promise.resolve()).then(function () { toast(files.length + ' document' + (files.length > 1 ? 's' : '') + ' saved on this device'); }).catch(function (e) { toast('Could not save: ' + e.message); });
  }
  function viewDoc(id) {
    Vault.getDoc(id).then(function (d) {
      if (!d) return;
      var url = URL.createObjectURL(d.blob);
      openSheet(d.name, function (body, entry) {
        body.innerHTML = /^image\//.test(d.type) ? '<img class="doc-img" src="' + url + '" alt="">' : (/pdf/.test(d.type) ? '<iframe class="doc-frame" src="' + url + '" title="document"></iframe><p class="hint">If the PDF does not show here, use Download or Open.</p>' : '<p class="hint">Preview not available.</p>');
        body.innerHTML += '<div class="row mt"><button class="btn ghost grow" id="dv_open">Open in new tab</button><button class="btn grow" id="dv_dl">⬇ Download</button></div>';
        $('#dv_open', body).onclick = function () { window.open(url, '_blank', 'noopener'); };
        $('#dv_dl', body).onclick = function () { downloadDoc(id); };
        entry.onClose = function () { setTimeout(function () { URL.revokeObjectURL(url); }, 60000); };
      }, '', { size: 'wide' });
    });
  }
  function downloadDoc(id) {
    Vault.getDoc(id).then(function (d) {
      if (!d) return;
      var url = URL.createObjectURL(d.blob), a = document.createElement('a'); a.href = url; a.download = d.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
    });
  }
  function profileForm(pid) {
    var p = person(pid); if (!p) return;
    var f = JSON.parse(JSON.stringify(p.profile || {}));
    f.banks = f.banks || []; f.demats = f.demats || []; f.nominee = f.nominee || {};
    openSheet('Edit profile · ' + p.name, function (body) {
      function rowsHtml() {
        var x = '<div class="section-title">Bank accounts</div>' + f.banks.map(function (b, i) {
          return '<div class="sub-card" data-bank="' + i + '"><div class="grid2">' + fld('Bank', inp('b_bank' + i, b.bank, 'text', 'data-bk="bank"')) + fld('Account type', inp('b_type' + i, b.type, 'text', 'data-bk="type" placeholder="Savings / Current"')) + '</div><div class="grid2">' + fld('Account number', inp('b_acct' + i, b.acct, 'text', 'data-bk="acct" inputmode="numeric" autocomplete="off"')) + fld('IFSC', inp('b_ifsc' + i, b.ifsc, 'text', 'data-bk="ifsc" autocapitalize="characters"')) + '</div>' + fld('Branch', inp('b_br' + i, b.branch, 'text', 'data-bk="branch"')) + '<button type="button" class="btn sm danger" data-rm-bank="' + i + '">Remove</button></div>';
        }).join('') + '<button type="button" class="btn sm ghost" id="addBank">+ Add bank account</button>';
        x += '<div class="section-title">Demat / broker accounts</div>' + f.demats.map(function (d, i) {
          return '<div class="sub-card" data-demat="' + i + '"><div class="grid2">' + fld('Broker', inp('d_br' + i, d.broker, 'text', 'data-dk="broker" list="brokerList"')) + fld('Depository', '<select data-dk="dp"><option value="">—</option><option' + (d.dp === 'CDSL' ? ' selected' : '') + '>CDSL</option><option' + (d.dp === 'NSDL' ? ' selected' : '') + '>NSDL</option></select>') + '</div><div class="grid2">' + fld('Client ID', inp('d_cid' + i, d.clientId, 'text', 'data-dk="clientId" autocomplete="off"')) + fld('DP / BO ID', inp('d_bo' + i, d.boId, 'text', 'data-dk="boId" autocomplete="off"')) + '</div><button type="button" class="btn sm danger" data-rm-demat="' + i + '">Remove</button></div>';
        }).join('') + '<button type="button" class="btn sm ghost" id="addDemat">+ Add demat account</button>';
        return x;
      }
      function collect() {
        $$('[data-bank]', body).forEach(function (c) { var b = f.banks[+c.getAttribute('data-bank')]; $$('[data-bk]', c).forEach(function (i) { b[i.getAttribute('data-bk')] = i.value.trim(); }); });
        $$('[data-demat]', body).forEach(function (c) { var d = f.demats[+c.getAttribute('data-demat')]; $$('[data-dk]', c).forEach(function (i) { d[i.getAttribute('data-dk')] = i.value.trim(); }); });
      }
      function draw() {
        var x = '<datalist id="brokerList">' + C.brokerLabels().map(function (b) { return '<option value="' + esc(b) + '">'; }).join('') + '</datalist>';
        x += '<div class="card soft scan-box"><b>📷 Fill from PAN / Aadhaar</b><div class="hint">Photo or PDF of the card. Read on this device (nothing is uploaded); you check every field before it is saved.</div><button type="button" class="btn sm mt" id="pr_scanF">Choose photo / PDF</button><input type="file" id="pr_scanFIn" accept="application/pdf,image/*" hidden></div>';
        x += fld('Full name', inp('pr_full', f.fullName || p.name));
        x += '<div class="grid2">' + fld('Father’s name', inp('pr_father', f.fatherName)) + fld('Gender', '<select id="pr_gender"><option value="">—</option>' + ['Male', 'Female', 'Transgender'].map(function (o) { return '<option' + (f.gender === o ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select>') + '</div>';
        x += '<div class="grid2">' + (p.entity === 'HUF' ? fld('Karta', inp('pr_karta', f.karta)) : fld('Date of birth', inp('pr_dob', f.dob, 'date'))) + fld('Phone', inp('pr_phone', f.phone, 'tel')) + '</div>';
        x += fld('Email', inp('pr_email', f.email, 'email'));
        x += fld('Address', '<textarea id="pr_addr" class="short">' + esc(f.address || '') + '</textarea>');
        x += '<div class="grid2">' + fld('PAN', inp('pr_pan', f.pan, 'text', 'autocapitalize="characters" autocomplete="off" maxlength="10"')) + fld('Aadhaar', inp('pr_aad', f.aadhaar, 'text', 'inputmode="numeric" autocomplete="off" maxlength="14"')) + '</div>';
        x += rowsHtml();
        x += '<div class="section-title">Nominee</div><div class="grid2">' + fld('Name', inp('pr_nn', f.nominee.name)) + fld('Relation', inp('pr_nr', f.nominee.relation)) + '</div><div class="grid2">' + fld('Phone', inp('pr_np', f.nominee.phone, 'tel')) + fld('Share %', inp('pr_ns', f.nominee.share)) + '</div>';
        x += fld('Insurance (policies, insurer, policy no., sum assured, renewal)', '<textarea id="pr_ins" class="short">' + esc(f.insurance || '') + '</textarea>');
        x += fld('Other notes', '<textarea id="pr_notes" class="short">' + esc(f.notes || '') + '</textarea>');
        x += '<div class="sticky-save"><button class="btn block" id="pr_save">Save profile</button></div>';
        body.innerHTML = x;
        $('#addBank', body).onclick = function () { collect(); f.banks.push({}); keep(); };
        $('#pr_scanF', body).onclick = function () { $('#pr_scanFIn', body).click(); };
        $('#pr_scanFIn', body).onchange = function (e) {
          var fl = (e.target.files || [])[0]; e.target.value = ''; if (!fl) return;
          collect(); top();
          // scan into this unsaved form: the review sheet writes to the profile, then the form reloads from it
          var before = JSON.stringify(p.profile || {});
          scanIdCard(pid, fl);
          var iv = setInterval(function () { if (!document.body.contains(body)) return clearInterval(iv); if (JSON.stringify(p.profile || {}) !== before) { clearInterval(iv); ['fullName', 'fatherName', 'dob', 'gender', 'pan', 'aadhaar', 'address'].forEach(function (k) { if (p.profile[k]) f[k] = p.profile[k]; }); keep(); } }, 500);
          setTimeout(function () { clearInterval(iv); }, 10 * 60000);
        };
        $('#addDemat', body).onclick = function () { collect(); f.demats.push({}); keep(); };
        $$('[data-rm-bank]', body).forEach(function (b) { b.onclick = function () { collect(); f.banks.splice(+b.getAttribute('data-rm-bank'), 1); keep(); }; });
        $$('[data-rm-demat]', body).forEach(function (b) { b.onclick = function () { collect(); f.demats.splice(+b.getAttribute('data-rm-demat'), 1); keep(); }; });
        $('#pr_save', body).onclick = function () {
          collect(); top();
          var pan = (f.pan || '').toUpperCase();
          if (pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) return toast('PAN looks wrong (format ABCDE1234F)');
          var aad = (f.aadhaar || '').replace(/\D/g, '');
          if (aad && aad.length !== 12) return toast('Aadhaar must be 12 digits');
          f.pan = pan; f.aadhaar = aad ? aad.replace(/(\d{4})(?=\d)/g, '$1 ') : '';
          f.banks = f.banks.filter(function (b) { return b.bank || b.acct; }); f.demats = f.demats.filter(function (d) { return d.broker || d.clientId || d.boId; });
          p.profile = f; save(); closeTop(); toast('Profile saved on this device');
          var tp = sheetStack[sheetStack.length - 1]; if (tp && tp.refresh) tp.refresh();
        };
      }
      function top() {
        var g = function (id) { var e = $('#' + id, body); return e ? e.value.trim() : undefined; };
        f.fullName = g('pr_full'); if (g('pr_father') !== undefined) f.fatherName = g('pr_father'); if (g('pr_gender') !== undefined) f.gender = g('pr_gender'); if (g('pr_dob') !== undefined) f.dob = g('pr_dob'); if (g('pr_karta') !== undefined) f.karta = g('pr_karta');
        f.phone = g('pr_phone'); f.email = g('pr_email'); f.address = g('pr_addr'); f.pan = g('pr_pan'); f.aadhaar = g('pr_aad');
        f.nominee = { name: g('pr_nn'), relation: g('pr_nr'), phone: g('pr_np'), share: g('pr_ns') }; f.insurance = g('pr_ins'); f.notes = g('pr_notes');
      }
      function keep() { top(); var y = body.scrollTop; draw(); body.scrollTop = y; }
      draw();
    }, '', { size: 'form' });
  }

  // ---------------- install (Android / iOS / desktop) ----------------
  function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function doInstall() {
    if (isStandalone()) return toast('Dugar Portfolio is already installed');
    if (installEvt) {
      var ev = installEvt; installEvt = null;
      ev.prompt();
      (ev.userChoice || Promise.resolve()).then(function (c) { if (c && c.outcome === 'accepted') toast('Installing Dugar Portfolio…'); renderInstall(); });
      return;
    }
    showInstallHelp();
  }
  function showInstallHelp() {
    var ua = navigator.userAgent, ios = isIOS(), android = /android/i.test(ua), edge = /Edg\//.test(ua), firefox = /firefox|fxios/i.test(ua), safariMac = !ios && /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua);
    openSheet('Install Dugar Portfolio', function (body) {
      var x = '<div class="install-hero"><img src="icons/icon-192.png" alt=""><div><b>Dugar Portfolio</b><div class="hint">Opens full-screen like an app, works offline for viewing. Data stays on this device.</div></div></div>';
      if (ios) x += '<div class="card"><h3>iPhone / iPad</h3><ol class="steps"><li>Open this page in <b>Safari</b>' + (/CriOS|FxiOS|EdgiOS/.test(ua) ? ' (on iOS 16.4+ Chrome/Edge also work via their Share menu)' : '') + '.</li><li>Tap the <b>Share</b> button <span class="kbd">⬆︎</span> (bottom bar, or top on iPad).</li><li>Scroll and tap <b>Add to Home Screen</b> <span class="kbd">＋</span>.</li><li>Keep the name <b>Dugar Portfolio</b> and tap <b>Add</b>.</li></ol></div>';
      else if (android) x += '<div class="card"><h3>Android</h3><ol class="steps"><li>Open in <b>Chrome</b> (or Edge / Samsung Internet).</li><li>Tap the menu <span class="kbd">⋮</span>.</li><li>Tap <b>Install app</b> (or <b>Add to Home screen</b> → Install).</li></ol><p class="hint">If the option is missing, reload the page once and wait a few seconds.</p></div>';
      else if (safariMac) x += '<div class="card"><h3>Mac · Safari</h3><ol class="steps"><li>Menu <b>File → Add to Dock…</b> (Safari 17+).</li><li>Or use Chrome / Edge for the Install button.</li></ol></div>';
      else if (firefox) x += '<div class="card"><h3>Firefox</h3><p class="hint">Firefox on desktop cannot install web apps. Open this page in <b>Chrome</b> or <b>Edge</b> and use Install.</p></div>';
      else x += '<div class="card"><h3>' + (edge ? 'Microsoft Edge' : 'Chrome') + ' on PC / Mac</h3><ol class="steps"><li>Click the install icon <span class="kbd">⊕</span> at the right end of the address bar,</li><li>or open the menu <span class="kbd">' + (edge ? '…' : '⋮') + '</span> → <b>' + (edge ? 'Apps → Install this site as an app' : 'Cast, save and share → Install page as app') + '</b>.</li><li>Click <b>Install</b>. It appears in the Start menu / Applications.</li></ol></div>';
      x += '<details class="card"><summary><b>Other devices</b></summary><div class="hint mt">iPhone/iPad: Safari → Share → Add to Home Screen.<br>Android: Chrome menu ⋮ → Install app.<br>Windows/Mac/Linux: Chrome or Edge → install icon in the address bar.</div></details>';
      body.innerHTML = x;
    }, '', { size: 'form' });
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


  // =====================================================================
  // v2.2: scanner (PDF text / OCR), FD receipts, maturity reminders,
  //       Profiles & Documents screens, Analysis (sector-wise etc.)
  // =====================================================================
  var DAYMS = 86400000;
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function isoDay(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function compactDay(d) { return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()); }
  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 4000);
  }

  // ---------------- scanner ----------------
  // OCR engine (tesseract.js) is bundled in lib/ocr and loaded only when you scan; cached for offline use after the first scan
  var OCR_DIR = 'lib/ocr/', ocrLoad = null, ocrWorker = null, ocrProg = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (ocrLoad) return ocrLoad;
    ocrLoad = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = OCR_DIR + 'tesseract.min.js'; s.async = true;
      s.onload = function () { window.Tesseract ? res(window.Tesseract) : rej(new Error('Scanner failed to start')); };
      s.onerror = function () { ocrLoad = null; rej(new Error('Could not load the scanner')); };
      document.head.appendChild(s);
    });
    return ocrLoad;
  }
  function getOcrWorker() {
    if (ocrWorker) return ocrWorker;
    ocrWorker = loadTesseract().then(function (T) {
      var base = new URL(OCR_DIR, location.href).href;
      return T.createWorker('eng', 1, {
        workerPath: base + 'worker.min.js', corePath: base, langPath: base.replace(/\/$/, ''), gzip: true,
        logger: function (m) { if (ocrProg && m.status === 'recognizing text') ocrProg(Math.round(m.progress * 100)); }
      }).then(function (w) { return Promise.resolve(w.setParameters && w.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' })).then(function () { return w; }, function () { return w; }); });
    });
    ocrWorker.catch(function () { ocrWorker = null; });
    return ocrWorker;
  }
  // shrink big phone photos before OCR (faster, same accuracy)
  function imageToCanvas(file, maxW) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var sc = Math.min(1, (maxW || 2200) / Math.max(img.width, img.height));
        var c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('Could not open the image')); };
      img.src = url;
    });
  }
  // v2.7.4: second OCR pass in sparse-text mode (finds table cells like 'Maturity Amount | INR 6,01,609' that block mode skips)
  function ocrSparse(file) {
    return imageToCanvas(file).then(function (c) {
      var g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height), a = d.data;
      for (var i = 0; i < a.length; i += 4) { var y = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]; y = y > 170 ? 255 : (y < 110 ? 0 : (y - 110) * 255 / 60); a[i] = a[i + 1] = a[i + 2] = y; }
      g.putImageData(d, 0, 0);
      return getOcrWorker().then(function (w) {
        return w.setParameters({ tessedit_pageseg_mode: '11' }).then(function () { return w.recognize(c); }).then(function (r) {
          return w.setParameters({ tessedit_pageseg_mode: '3' }).then(function () { return (r && r.data && r.data.text) || ''; });
        });
      });
    });
  }
  function ocrCanvas(c, onProg) {
    return getOcrWorker().then(function (w) { ocrProg = onProg; return w.recognize(c); }).then(function (r) { ocrProg = null; return (r && r.data && r.data.text) || ''; });
  }
  function pdfToCanvases(file, maxPages) {
    var lib = window.pdfjsLib; if (!lib) return Promise.reject(new Error('PDF reader not loaded'));
    lib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    return readAsArrayBuffer(file).then(function (buf) {
      var task = lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false });
      task.onPassword = function (cb) { var pw = window.prompt('This PDF is password-protected. Enter the password:'); if (pw === null) { task.destroy(); return; } cb(pw); };
      return task.promise;
    }).then(function (pdf) {
      var out = [], n = Math.min(pdf.numPages, maxPages || 3), ch = Promise.resolve();
      for (var i = 1; i <= n; i++) (function (k) {
        ch = ch.then(function () { return pdf.getPage(k); }).then(function (pg) {
          var vp = pg.getViewport({ scale: 2 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
          return pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function () { out.push(c); });
        });
      })(i);
      return ch.then(function () { return out; });
    });
  }
  // text of a PDF (text layer, or OCR when it is a scanned PDF) or of a photo (OCR)
  function fileToText(file, onStatus) {
    onStatus = onStatus || function () { };
    var isPdf = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name || '');
    if (isPdf) {
      onStatus('Reading PDF…');
      return readPdf(file).then(function (lines) {
        var t = (lines || []).join('\n');
        if (t.replace(/\s/g, '').length >= 40) return t;
        onStatus('Scanned PDF · starting scanner…');
        return pdfToCanvases(file, 3).then(function (cs) {
          var all = '', ch = Promise.resolve();
          cs.forEach(function (c, i) { ch = ch.then(function () { return ocrCanvas(c, function (p) { onStatus('Scanning page ' + (i + 1) + ' / ' + cs.length + ' · ' + p + '%'); }); }).then(function (tx) { all += tx + '\n'; }); });
          return ch.then(function () { return all; });
        });
      });
    }
    onStatus('Starting scanner…');
    return imageToCanvas(file).then(function (c) { return ocrCanvas(c, function (p) { onStatus('Scanning photo · ' + p + '%'); }); });
  }

  // ---------------- FD receipt parsing ----------------
  var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
  var DATE_RE = /(\d{1,2})[\/\-. ](\d{1,2}|jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*[\/\-., ]+(\d{4}|\d{2})\b|\b(\d{4})-(\d{2})-(\d{2})\b/ig;
  function mkDate(d, m, y) {
    y = +y; if (y < 100) y += 2000;
    var mm = isNaN(+m) ? MONTHS[String(m).toLowerCase().slice(0, 4)] : (+m - 1);
    if (mm === undefined) mm = MONTHS[String(m).toLowerCase().slice(0, 3)];
    if (mm === undefined || mm < 0 || mm > 11 || +d < 1 || +d > 31 || y < 1990 || y > 2100) return null;
    return new Date(y, mm, +d);
  }
  function allDates(s) {
    var out = [], m; DATE_RE.lastIndex = 0;
    while ((m = DATE_RE.exec(s))) { var d = m[4] ? mkDate(m[6], m[5], m[4]) : mkDate(m[1], m[2], m[3]); if (d) out.push({ d: d, i: m.index }); }
    return out;
  }
  function dateAfter(s, labelRe) {
    var m = labelRe.exec(s); if (!m) return null;
    var tail = s.slice(m.index + m[0].length, m.index + m[0].length + 40);
    var ds = allDates(tail); return ds.length ? ds[0].d : null;
  }
  function amountAfter(s, labelRe) {
    var m = labelRe.exec(s); if (!m) return NaN;
    var tail = s.slice(m.index + m[0].length, m.index + m[0].length + 45);
    var a = tail.match(/(?:rs\.?|inr|₹|`)?\s*([\d,]{3,}(?:\.\d{1,2})?)/i);
    return a ? parseFloat(a[1].replace(/,/g, '')) : NaN;
  }
  var BANKS = ['State Bank of India', 'SBI', 'HDFC Bank', 'ICICI Bank', 'Axis Bank', 'Kotak Mahindra Bank', 'Punjab National Bank', 'PNB', 'Bank of Baroda', 'Canara Bank', 'Union Bank of India', 'Bank of India', 'IndusInd Bank', 'Yes Bank', 'IDFC First Bank', 'IDBI Bank', 'Federal Bank', 'Indian Bank', 'Indian Overseas Bank', 'Central Bank of India', 'UCO Bank', 'Bank of Maharashtra', 'Punjab & Sind Bank', 'AU Small Finance Bank', 'Equitas Small Finance Bank', 'Ujjivan Small Finance Bank', 'Suryoday Small Finance Bank', 'Utkarsh Small Finance Bank', 'Jana Small Finance Bank', 'RBL Bank', 'Bandhan Bank', 'DCB Bank', 'Karur Vysya Bank', 'South Indian Bank', 'City Union Bank', 'Karnataka Bank', 'Tamilnad Mercantile Bank', 'Saraswat Bank', 'Cosmos Bank', 'TJSB', 'SVC Bank', 'Kalupur Commercial Co-operative Bank', 'Ahmedabad Mercantile Co-operative Bank', 'Nutan Nagarik Sahakari Bank', 'Ahmedabad District Co-operative Bank', 'Gujarat State Co-operative Bank', 'Post Office', 'India Post', 'Bajaj Finance', 'Shriram Finance', 'Mahindra Finance', 'LIC Housing Finance', 'PNB Housing Finance', 'Sundaram Finance', 'ICICI Home Finance', 'HDFC Ltd'];
  function parseFdText(raw) {
    var s = String(raw || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ');
    var flat = s.replace(/\n/g, ' ');
    var r = { raw: s };
    var low = flat.toLowerCase();
    for (var i = 0; i < BANKS.length; i++) { var b = BANKS[i]; var re = new RegExp('\\b' + b.replace(/[.*+?^${}()|[\]\\&]/g, function (c) { return c === '&' ? '(?:&|and)' : '\\' + c; }) + '\\b', 'i'); if (re.test(flat)) { r.bank = b === 'SBI' ? 'State Bank of India' : (b === 'PNB' ? 'Punjab National Bank' : b); break; } }
    if (!r.bank) { var AL = [[/\bunion\s*bank\b|\bubin0?\d|\bvyom\b|\bdric[\s-]*dep/i, 'Union Bank of India'], [/\bsbin0?\d|\bstate\s*bank\b/i, 'State Bank of India'], [/\bbarb0?\d|\bbob\b/i, 'Bank of Baroda'], [/\bhdfc0?\d/i, 'HDFC Bank'], [/\bicic0?\d/i, 'ICICI Bank'], [/\bpunb0?\d/i, 'Punjab National Bank'], [/\bcnrb0?\d/i, 'Canara Bank'], [/\bkkbk0?\d/i, 'Kotak Mahindra Bank'], [/\butib0?\d/i, 'Axis Bank']];
      for (var ai = 0; ai < AL.length; ai++) if (AL[ai][0].test(flat)) { r.bank = AL[ai][1]; break; }
      if (!r.bank) { var gb = flat.match(/\b([A-Z][A-Za-z]{2,20}(?:\s+[A-Z][A-Za-z]{1,20}){0,2}\s+Bank(?:\s+of\s+[A-Z][a-z]+)?)\b/); if (gb && !/^(the|your|our|nominee|branch)\b/i.test(gb[1])) r.bank = gb[1]; } }
    r.maturityAmount = amountAfter(flat, /(maturity\s*(amount|value|amt)|amount\s*(on|at|payable on)\s*maturity|maturity\s*proceeds)\s*(\(\s*(rs|inr|₹)\.?\s*\))?\s*[:\-]?/i);
    var noMat = flat.replace(/(maturity\s*(amount|value|amt)|amount\s*(on|at|payable on)\s*maturity)[^\d]{0,25}[\d,]+(\.\d+)?/ig, ' ');
    r.principal = amountAfter(noMat, /(principal(\s*amount)?|deposit\s*amount|amount\s*of\s*(the\s*)?deposit|deposit\s*amt|amount\s*deposited|investment\s*amount|fd\s*amount|term\s*deposit\s*amount|amount\s*\(?(rs|inr|₹)|\bamount)\s*(\(\s*(rs|inr|₹)\.?\s*\))?\s*[:\-]?/i);
    var rm = flat.match(/(rate\s*of\s*interest|interest\s*rate|\broi\b|int\.?\s*rate|\brate)\s*(\(\s*%?\s*p\.?\s*a\.?\s*\))?\s*(%|p\.?a\.?)?\s*[:\-]?\s*(\d{1,2}(?:\.\d{1,3})?)\s*%?/i);
    if (rm && +rm[4] > 0 && +rm[4] < 20) r.rate = +rm[4];
    else { var pm = flat.match(/(\d{1,2}\.\d{1,3})\s*%/); if (pm && +pm[1] < 20) r.rate = +pm[1]; }
    r.startDate = dateAfter(flat, /(date\s*of\s*(deposit|issue|opening|investment)|deposit\s*date|start\s*date|value\s*date|opening\s*date|issue\s*date|booking\s*date|effective\s*date|period\s*from|\bfrom\b)/i);
    r.maturityDate = dateAfter(flat, /(maturity\s*date|date\s*of\s*maturity|due\s*date|matur(es|ing|ity)\s*on|period\s*to|\bto\b)/i);
    var ds = allDates(flat).map(function (x) { return x.d; }).sort(function (a, b) { return a - b; });
    if (!r.startDate && ds.length >= 2) r.startDate = ds[0];
    if (!r.maturityDate && ds.length >= 2) r.maturityDate = ds[ds.length - 1];
    if (r.startDate && r.maturityDate && r.maturityDate <= r.startDate) { if (ds.length >= 2) { r.startDate = ds[0]; r.maturityDate = ds[ds.length - 1]; } }
    var tm = flat.match(/(?:period|tenure|term)\s*[:\-]?\s*(?:(\d{1,3})\s*(?:years?|yrs?|y)\b)?\s*(?:(\d{1,3})\s*(?:months?|mths?|m)\b)?\s*(?:(\d{1,4})\s*(?:days?|d)\b)?/i);
    if (tm && (tm[1] || tm[2] || tm[3])) { r.tenureMonths = (+tm[1] || 0) * 12 + (+tm[2] || 0); r.tenureDays = +tm[3] || 0; }
    var fm = flat.match(/(fdr?|deposit|term\s*deposit|account|a\/c|receipt|certificate|td)\s*(no|number|num|#)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/]{4,24})/i);
    if (fm) r.fdNo = fm[3];
    if (/monthly\s*(compound|interest\s*compound)/i.test(flat)) r.compounding = 'monthly';
    else if (/half[\s-]*yearly/i.test(flat)) r.compounding = 'half-yearly';
    else if (/(simple\s*interest|interest\s*pay\s*out|payout|non[\s-]*cumulative)/i.test(flat)) r.compounding = 'simple';
    else if (/(yearly|annual)\s*compound/i.test(flat)) r.compounding = 'yearly';
    else if (/quarter/i.test(flat)) r.compounding = 'quarterly';
    var nre = /nominee(?:'?s)?[ \t]*(?:name)?[ \t]*[:\-]?[ \t]*([A-Za-z][A-Za-z .]{2,40}?)(?=\s+(?:branch|type|mobile|relation|address|email|city|pin|fd|account|a\/c|date|dob|age|share)\b|\s*[:|]|[ \t]*\n|$)/ig, nmm;
    while ((nmm = nre.exec(s))) { if (!/^(name|details|not|nil|none|na|n a)\b/i.test(nmm[1].trim())) { r.nominee = nmm[1].trim().replace(/\s{2,}/g, ' ').replace(/\b([a-z])([a-z]*)/gi, function (_, f, rest) { return f.toUpperCase() + rest.toLowerCase(); }); break; } }
    var nm = s.match(/(name\s*of\s*(the\s*)?(depositor|holder|customer|applicant|investor)s?|depositor\s*name|customer\s*name|account\s*holder|first\s*holder|name)\s*[:\-]?\s*([A-Za-z][A-Za-z .]{2,40})/i);
    if (nm) r.holder = nm[4].trim().replace(/\s{2,}/g, ' ');
    // tenure from dates
    if (r.startDate && r.maturityDate) { var t = tenureBetween(r.startDate, r.maturityDate); r.tenureMonths = t.m; r.tenureDays = t.d; }
    // rate from amounts when the receipt did not show it
    if (!r.rate && r.principal > 0 && r.maturityAmount > r.principal && r.startDate && r.maturityDate) r.rate = solveRate(r.principal, r.maturityAmount, (r.maturityDate - r.startDate) / (365 * DAYMS), r.compounding || 'quarterly');
    // principal missing on the receipt: work it out from maturity amount + rate + dates (bank style: full quarters compounded, leftover days simple). Editable in the form.
    if (!(r.principal > 0) && r.maturityAmount > 0 && r.rate > 0 && r.startDate && r.maturityDate) {
      var cmp = r.compounding || 'quarterly', f1;
      if (cmp === 'simple') f1 = 1 + r.rate / 100 * ((r.maturityDate - r.startDate) / DAYMS) / 365;
      else { var nper = { monthly: 12, quarterly: 4, 'half-yearly': 2, yearly: 1 }[cmp] || 4, step = 12 / nper, k = 0, d0 = r.startDate;
        while (true) { var nx = new Date(r.startDate.getFullYear(), r.startDate.getMonth() + step * (k + 1), r.startDate.getDate()); if (nx > r.maturityDate) break; k++; d0 = nx; }
        f1 = Math.pow(1 + r.rate / 100 / nper, k) * (1 + r.rate / 100 * ((r.maturityDate - d0) / DAYMS) / 365); }
      if (f1 > 1) { r.principal = Math.round(r.maturityAmount / f1); r.principalDerived = true; }
    }
    if (isNaN(r.principal)) delete r.principal; if (isNaN(r.maturityAmount)) delete r.maturityAmount;
    return r;
  }
  function tenureBetween(a, b) {
    var m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
    if (b.getDate() < a.getDate()) m--;
    var base = new Date(a.getFullYear(), a.getMonth() + m, a.getDate());
    if (base.getDate() !== a.getDate()) base = new Date(a.getFullYear(), a.getMonth() + m + 1, 0);
    return { m: Math.max(0, m), d: Math.max(0, Math.round((b - base) / DAYMS)) };
  }
  function solveRate(P, M, yrs, comp) {
    var f = function (r) { return amountAt(P, r, yrs, comp) - M; }, lo = 0.01, hi = 25;
    for (var i = 0; i < 60; i++) { var mid = (lo + hi) / 2; if (f(mid) > 0) hi = mid; else lo = mid; }
    return Math.round((lo + hi) / 2 * 100) / 100;
  }
  function amountAt(P, ratePct, yrs, comp) {
    var r = ratePct / 100, n = { monthly: 12, quarterly: 4, 'half-yearly': 2, yearly: 1 }[comp];
    if (comp === 'simple' || !n) return P * (1 + r * yrs);
    return P * Math.pow(1 + r / n, n * yrs);
  }

  // FD form scanner block (called from openForm for type 'fd')
  function fdScanHtml(h) {
    return '<div class="card soft scan-box"><b>📷 Scan FD receipt</b><div class="hint">PDF or photo of the FD receipt / advice. It is read on this device and the details are filled in below; the file is saved in Documents › FD receipts.</div>' +
      '<div class="row mt"><button type="button" class="btn sm grow" id="fd_pick">📄 Choose PDF / photo</button><button type="button" class="btn sm ghost grow" id="fd_camb">📷 Camera</button></div>' +
      '<input type="file" id="fd_file" accept="application/pdf,image/*" hidden><input type="file" id="fd_cam" accept="image/*" capture="environment" hidden>' +
      '<div id="fd_scan_out" class="hint mt"></div><div id="fd_docs" class="mt"></div></div>';
  }
  function bindFdScan(body, h, st) {
    var out = $('#fd_scan_out', body);
    var setV = function (id, v) { var e = $('#' + id, body); if (e && v !== undefined && v !== null && v !== '' && !(typeof v === 'number' && isNaN(v))) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } };
    function handle(file) {
      if (!file) return;
      if (file.size > 25 * 1048576) return toast('File is over 25 MB');
      st.files.push(file);
      out.innerHTML = '⏳ Reading ' + esc(file.name || 'file') + '…';
      fileToText(file, function (msg) { out.textContent = '⏳ ' + msg; }).then(function (text) {
        var r0 = parseFdText(text);
        if (/^image\//.test(file.type || '') && !(r0.maturityAmount > 0 && r0.rate > 0)) { out.textContent = '⏳ Reading the table again…'; return ocrSparse(file).then(function (t2) { return t2 + '\n' + text; }, function () { return text; }); }
        return text;
      }).then(function (text) {
        var r = parseFdText(text), got = [];
        if (r.bank) { setV('f_bank', r.bank); got.push('bank'); }
        if (r.principal) { setV('f_p', r.principal); got.push((r.principalDerived ? 'principal (calculated, edit if different) ' : 'principal ') + C.fmtINR(r.principal, 0)); }
        if (r.rate) { setV('f_rate', r.rate); got.push(r.rate + '%'); }
        if (r.startDate) { setV('f_start', isoDay(r.startDate)); got.push('start ' + fmtLocal(r.startDate)); }
        if (r.maturityDate) { setV('f_mdate', isoDay(r.maturityDate)); got.push('maturity ' + fmtLocal(r.maturityDate)); }
        if (r.tenureMonths !== undefined) { setV('f_tm', r.tenureMonths); setV('f_td', r.tenureDays || 0); }
        if (r.compounding) { var sc = $('#f_comp', body); if (sc) { sc.value = r.compounding; sc.dispatchEvent(new Event('change', { bubbles: true })); } }
        if (r.fdNo) { setV('f_fdno', r.fdNo); got.push('FD no. ' + r.fdNo); }
        if (r.nominee) { setV('f_nominee', r.nominee); got.push('nominee ' + r.nominee); }
        if (r.maturityAmount) { setV('f_mamt', r.maturityAmount); got.push('maturity amount ' + C.fmtINR(r.maturityAmount, 0)); }
        out.innerHTML = got.length ? '✅ Found: ' + esc(got.join(' · ')) + '. <b>Please check the fields before saving.</b>' + (r.holder ? '<br>Holder on receipt: ' + esc(r.holder) : '') :
          '⚠️ Could not read FD details from this file. The file will still be saved with the FD; fill the fields by hand.';
        out.innerHTML += '<details class="mt"><summary>Text read from the file</summary><div class="pre small">' + esc(text.slice(0, 3000)) + '</div></details>';
        // v2.7.5: name on the receipt vs the folder picked -> warn and offer the right person's folder
        (function () {
          var low = ' ' + String(text).toLowerCase().replace(/[^a-z]+/g, ' ') + ' ', best = null;
          (S.persons || []).forEach(function (pp) {
            var nm = String(pp.name || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim(); if (nm.split(' ').length < 2) return;
            var re = new RegExp(' ' + nm + ' ', 'g'), m;
            while ((m = re.exec(low))) { var pre = low.slice(Math.max(0, m.index - 22), m.index); if (/(nominee( name)?|c o|co|s o|w o|d o|guardian)\s*$/.test(pre)) continue; if (!best || m.index < best.at || (m.index === best.at && nm.length > best.len)) best = { p: pp, at: m.index, len: nm.length }; break; }
          });
          var sel = $('#f_member', body); if (!best || !sel) return;
          var cur = personOf(sel.value); if (cur && cur.id === best.p.id) return;
          var fs = personFolders(best.p.id); if (!fs.length) return;
          var tgt = fs.filter(function (m) { return m.kind === 'fd'; })[0] || fs.filter(function (m) { return /bank|fd/i.test(m.name); })[0] || fs[0];
          var w = document.createElement('div'); w.className = 'card soft mt'; w.style.border = '1px solid var(--loss)';
          w.innerHTML = '⚠️ <b>Name on receipt: ' + esc(best.p.name) + '</b>, but the folder picked is <b>' + esc(cur ? cur.name : (member(sel.value) || {}).name || '—') + '</b>.<div class="row mt"><button type="button" class="btn sm grow" id="fd_fixmem">Move to ' + esc(tgt.name) + '</button><button type="button" class="btn sm ghost grow" id="fd_keepmem">Keep as is</button></div>';
          out.appendChild(w);
          $('#fd_fixmem', w).onclick = function () { sel.value = tgt.id; sel.dispatchEvent(new Event('change', { bubbles: true })); w.innerHTML = '✅ Folder changed to <b>' + esc(tgt.name) + '</b>.'; };
          $('#fd_keepmem', w).onclick = function () { w.remove(); };
          toast('Receipt name: ' + best.p.name + ' — check the folder');
        })();
        drawDocs();
      }).catch(function (e) { out.textContent = '⚠️ ' + e.message + ' · the file will still be saved with the FD.'; drawDocs(); });
    }
    function drawDocs() {
      var box = $('#fd_docs', body); if (!box) return;
      var pend = st.files.map(function (f) { return '<div class="doc"><div class="doc-ic">' + (/pdf/i.test(f.type) ? '📄' : '🖼️') + '</div><div class="grow"><div class="li-title">' + esc(f.name || 'scan') + '</div><div class="li-sub">will be saved with this FD</div></div></div>'; }).join('');
      if (!window.Vault) { box.innerHTML = pend; return; }
      Vault.listDocs().then(function (l) {
        var mine = l.filter(function (d) { return d.holdingId === h.id; });
        box.innerHTML = mine.map(function (d) { return '<div class="doc"><div class="doc-ic">' + (/pdf/i.test(d.type) ? '📄' : '🖼️') + '</div><div class="grow"><div class="li-title">' + esc(d.name) + '</div><div class="li-sub">saved · ' + fmtLocal(new Date(d.added)) + '</div></div><button type="button" class="btn sm ghost" data-fdv="' + esc(d.id) + '">View</button></div>'; }).join('') + pend;
        $$('[data-fdv]', box).forEach(function (b) { b.onclick = function () { viewDoc(b.getAttribute('data-fdv')); }; });
      }).catch(function () { box.innerHTML = pend; });
    }
    $('#fd_pick', body).onclick = function () { $('#fd_file', body).click(); };
    $('#fd_camb', body).onclick = function () { $('#fd_cam', body).click(); };
    ['fd_file', 'fd_cam'].forEach(function (id) { $('#' + id, body).onchange = function (e) { handle((e.target.files || [])[0]); e.target.value = ''; }; });
    // maturity date <-> tenure
    var md = $('#f_mdate', body);
    if (md) md.addEventListener('change', function () {
      var a = C.parseDate($('#f_start', body).value), b = C.parseDate(md.value);
      if (a && b && b > a) { var t = tenureBetween(a, b); $('#f_tm', body).value = t.m; $('#f_td', body).value = t.d; $('#f_tm', body).dispatchEvent(new Event('input', { bubbles: true })); }
    });
    // calendar buttons when editing an existing FD
    var cg = $('#fd_gcal', body); if (cg) cg.onclick = function () { var u = fdGcalUrl(h); if (u) window.open(u, '_blank', 'noopener'); else toast('Save the FD with dates first'); };
    var ci = $('#fd_ics', body); if (ci) ci.onclick = function () { exportFdIcs([h]); };
    drawDocs();
  }
  function fmtLocal(d) { return d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; }
  function saveFdDocs(h, files) {
    if (!files || !files.length || !window.Vault) return Promise.resolve();
    var m = member(h.memberId), pid = m && m.personId;
    Vault.persist();
    var base = ('FD ' + (h.bank || '') + ' ' + (h.fdNo || '') + ' ' + (h.startDate || '')).replace(/\s+/g, ' ').trim();
    return files.reduce(function (ch, f, i) {
      return ch.then(function () {
        var ext = (/pdf/i.test(f.type) ? '.pdf' : ((f.name || '').match(/\.\w+$/) || ['.jpg'])[0]);
        return Vault.putDoc({ id: 'd_' + C.uid(), personId: pid || '', holdingId: h.id, folder: 'FD receipts', name: base + (files.length > 1 ? ' (' + (i + 1) + ')' : '') + ext, type: f.type || 'application/octet-stream', size: f.size, added: Date.now(), blob: f });
      });
    }, Promise.resolve()).then(function () { toast('FD receipt saved in Documents › FD receipts'); }).catch(function (e) { toast('Could not save receipt: ' + e.message); });
  }

  // ---------------- FD maturity reminders ----------------
  function remCfg() { var r = S.settings.fdRemind || (S.settings.fdRemind = { on: true, days: [30, 7, 1], notify: false }); r.days = r.days || [30, 7, 1]; return r; }
  function allFdRows() { return C.summarize(S, ctx(), {}).rows.filter(function (r) { return r.type === 'fd' && r.m.fd && r.m.fd.maturityDate && r.h.remind !== false; }); }
  function dueFds() {
    var cfg = remCfg(); if (!cfg.on) return [];
    var maxD = Math.max.apply(null, cfg.days.concat([0])), now = Date.now();
    return allFdRows().filter(function (r) { var f = r.m.fd; return (!f.matured && f.daysLeft <= maxD) || (f.matured && now - f.maturityDate < 10 * DAYMS); })
      .sort(function (a, b) { return a.m.fd.maturityDate - b.m.fd.maturityDate; });
  }
  function reminderCardHtml() {
    var due = dueFds(); if (!due.length) return '';
    return '<div class="card span2 rem-card"><h3>⏰ FD maturity reminders <span class="muted small">next ' + Math.max.apply(null, remCfg().days) + ' days</span></h3>' + due.map(function (r) {
      var f = r.m.fd, p = person((member(r.memberId) || {}).personId);
      return '<div class="list-item" data-id="' + esc(r.id) + '"><div class="rem-d ' + (f.matured ? 'past' : (f.daysLeft <= 7 ? 'soon' : '')) + '"><b>' + (f.matured ? '✓' : f.daysLeft) + '</b><span>' + (f.matured ? 'matured' : (f.daysLeft === 1 ? 'day' : 'days')) + '</span></div><div class="grow"><div class="li-title">' + esc(r.name) + (r.h.fdNo ? ' · ' + esc(r.h.fdNo) : '') + '</div><div class="li-sub">' + esc(p ? p.name : r.member) + ' · ' + C.fmtDate(f.maturityDate) + '</div></div><div class="li-right"><b>' + C.fmtINR(r.h.maturityAmount || f.maturity, 0) + '</b><span class="muted">' + (+r.h.rate || 0) + '%</span></div></div>';
    }).join('') + '<button type="button" class="btn ghost sm" data-act="remset">Reminder settings ›</button></div>';
  }
  function notifyDueFds() {
    var cfg = remCfg(); if (!cfg.on || !cfg.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    var sent = S.settings.fdNotified || (S.settings.fdNotified = {}), changed = false;
    allFdRows().forEach(function (r) {
      var f = r.m.fd, thr = cfg.days.slice().sort(function (a, b) { return a - b; }).filter(function (d) { return f.daysLeft <= d; })[0];
      if (f.matured) thr = 0; if (thr === undefined) return;
      var key = r.id + '|' + compactDay(f.maturityDate) + '|' + thr; if (sent[key]) return;
      sent[key] = Date.now(); changed = true;
      var title = f.matured ? 'FD matured: ' + r.name : 'FD matures in ' + f.daysLeft + ' day' + (f.daysLeft === 1 ? '' : 's');
      var bodyT = r.name + (r.h.fdNo ? ' (' + r.h.fdNo + ')' : '') + ' · ' + C.fmtINR(r.h.maturityAmount || f.maturity, 0) + ' on ' + C.fmtDate(f.maturityDate) + ' · ' + r.member;
      var opt = { body: bodyT, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'fd-' + r.id };
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) navigator.serviceWorker.getRegistration().then(function (reg) { if (reg) reg.showNotification(title, opt); else new Notification(title, opt); }).catch(function () { });
      else try { new Notification(title, opt); } catch (e) { }
    });
    if (changed) save();
  }
  function fdGcalUrl(h) {
    var f = C.fdValue(h); if (!f.maturityDate) return '';
    var d = f.maturityDate, d2 = new Date(+d + DAYMS), m = member(h.memberId);
    return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent('FD maturity: ' + (h.bank || 'FD') + (h.fdNo ? ' ' + h.fdNo : '')) +
      '&dates=' + compactDay(d) + '/' + compactDay(d2) + '&details=' + encodeURIComponent((m ? m.name + '\n' : '') + 'Principal ' + C.fmtINR(+h.principal || 0, 0) + ' @ ' + (+h.rate || 0) + '%\nMaturity value ' + C.fmtINR(h.maturityAmount || f.maturity, 0) + '\n(Dugar Portfolio)');
  }
  function exportFdIcs(list) {
    var cfg = remCfg(), lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dugar Portfolio//FD reminders//EN', 'CALSCALE:GREGORIAN'], n = 0;
    var esc2 = function (t) { return String(t).replace(/[\\;,]/g, function (c) { return '\\' + c; }).replace(/\n/g, '\\n'); };
    list.forEach(function (h) {
      var f = C.fdValue(h); if (!f.maturityDate) return; n++;
      var m = member(h.memberId), d = f.maturityDate;
      lines.push('BEGIN:VEVENT', 'UID:fd-' + h.id + '@dugar-portfolio', 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z',
        'DTSTART;VALUE=DATE:' + compactDay(d), 'DTEND;VALUE=DATE:' + compactDay(new Date(+d + DAYMS)),
        'SUMMARY:' + esc2('FD maturity: ' + (h.bank || 'FD') + (h.fdNo ? ' ' + h.fdNo : '') + ' · ' + C.fmtINR(h.maturityAmount || f.maturity, 0)),
        'DESCRIPTION:' + esc2((m ? m.name + '\n' : '') + 'Principal ' + C.fmtINR(+h.principal || 0, 0) + ' @ ' + (+h.rate || 0) + '%\nMaturity value ' + C.fmtINR(h.maturityAmount || f.maturity, 0)));
      cfg.days.forEach(function (dd) { lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc2('FD matures ' + (dd ? 'in ' + dd + ' days' : 'today')), 'TRIGGER:-P' + dd + 'DT-9H', 'END:VALARM'); });
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    if (!n) return toast('No FDs with a maturity date');
    downloadBlob(new Blob([lines.join('\r\n')], { type: 'text/calendar' }), n === 1 ? 'fd-maturity.ics' : 'fd-maturities.ics');
    toast(n + ' FD reminder' + (n > 1 ? 's' : '') + ' exported · open the file to add to your calendar');
  }
  function openReminderSettings() {
    openSheet('FD maturity reminders', function (body) {
      function draw() {
        var cfg = remCfg(), perm = ('Notification' in window) ? Notification.permission : 'unsupported';
        var x = '<div class="row between toggle-row"><div><b>Show maturity reminders</b><div class="hint">On the dashboard, before each FD matures.</div></div><label class="switch"><input type="checkbox" id="rm_on"' + (cfg.on ? ' checked' : '') + '><span></span></label></div>';
        x += '<div class="field"><label>Remind me (days before maturity)</label><div class="chips" id="rm_days">' + [90, 60, 30, 15, 7, 3, 1, 0].map(function (d) { return '<button type="button" class="chip' + (cfg.days.indexOf(d) >= 0 ? ' on' : '') + '" data-d="' + d + '">' + (d ? d + ' d' : 'On the day') + '</button>'; }).join('') + '</div></div>';
        x += '<div class="row between toggle-row"><div><b>Phone notifications</b><div class="hint">' + (perm === 'denied' ? 'Blocked in browser settings. Allow notifications for this site to use it.' : (perm === 'unsupported' ? 'Not supported in this browser.' : 'Shown when you open the app on or after a reminder day. Install the app for best results.')) + '</div></div><label class="switch"><input type="checkbox" id="rm_nt"' + (cfg.notify && perm === 'granted' ? ' checked' : '') + (perm === 'denied' || perm === 'unsupported' ? ' disabled' : '') + '><span></span></label></div>';
        x += '<div class="card soft"><b>📅 Reminders that ring even when the app is closed</b><div class="hint">Add FD maturities to your phone calendar, with alerts on the days chosen above.</div><button type="button" class="btn block mt" id="rm_ics">Export all FD maturities (.ics)</button><div class="hint mt">Or open an FD and tap “Google Calendar”.</div></div>';
        var up = allFdRows().filter(function (r) { return !r.m.fd.matured; }).sort(function (a, b) { return a.m.fd.maturityDate - b.m.fd.maturityDate; }).slice(0, 12);
        x += '<div class="section-title">Upcoming maturities</div>' + (up.length ? up.map(function (r) { return '<div class="list-item" data-id="' + esc(r.id) + '"><div class="grow"><div class="li-title">' + esc(r.name) + '</div><div class="li-sub">' + esc(r.member) + ' · in ' + r.m.fd.daysLeft + ' days</div></div><div class="li-right"><b>' + C.fmtINR(r.h.maturityAmount || r.m.fd.maturity, 0) + '</b><span class="muted">' + C.fmtDate(r.m.fd.maturityDate) + '</span></div></div>'; }).join('') : '<div class="muted small">No upcoming FD maturities.</div>');
        body.innerHTML = x;
        $('#rm_on', body).onchange = function () { cfg.on = this.checked; save(); render(true); };
        $$('#rm_days .chip', body).forEach(function (b) { b.onclick = function () { var d = +b.getAttribute('data-d'), i = cfg.days.indexOf(d); if (i >= 0) { if (cfg.days.length > 1) cfg.days.splice(i, 1); } else cfg.days.push(d); cfg.days.sort(function (a, b2) { return b2 - a; }); save(); draw(); }; });
        var nt = $('#rm_nt', body); nt.onchange = function () {
          var on = this.checked;
          if (!on) { cfg.notify = false; save(); return; }
          Notification.requestPermission().then(function (p) { cfg.notify = p === 'granted'; save(); draw(); if (p === 'granted') { toast('Notifications on'); notifyDueFds(); } else toast('Notifications not allowed'); });
        };
        $('#rm_ics', body).onclick = function () { exportFdIcs(S.holdings.filter(function (h) { return h.type === 'fd' && !C.fdInactive(h); })); };
        $$('[data-id]', body).forEach(function (n) { n.onclick = function () { openHolding(n.getAttribute('data-id')); }; });
      }
      draw();
    }, '', { size: 'form' });
  }

  // ---------------- Profiles screen ----------------
  function maskMid(v, keepA, keepB) { v = String(v || ''); if (!v) return ''; if (v.length <= keepA + keepB) return v; return v.slice(0, keepA) + '••••' + v.slice(v.length - keepB); }
  function renderProfiles(el) {
    var x = '<div class="card soft hint">🔒 Personal profiles: name, date of birth, PAN, Aadhaar, bank & demat accounts, nominee and documents for every person. Stored only on this device' + (S.settings.pin ? ', opened with your app PIN.' : '. Set an app PIN in Settings › Security to lock them.') + '</div><div class="dgrid">';
    (S.persons || []).forEach(function (p) {
      var f = p.profile || {}, banks = (f.banks || []).length;
      var filled = ['fullName', 'dob', 'pan', 'aadhaar', 'phone'].filter(function (k) { return f[k]; }).length + (banks ? 1 : 0);
      x += '<div class="card prof-card"><div class="pc-head"><div class="avatar lg" style="background:' + esc(p.color || '#999') + '">' + esc(initials(p.name)) + '</div><div class="grow"><div class="li-title">' + esc(f.fullName || p.name) + '</div><div class="li-sub">' + esc([p.relation, p.entity && p.entity !== 'Individual' ? p.entity : ''].filter(Boolean).join(' · ') || 'Person') + '</div>' +
        '<div class="prog mt"><i style="width:' + Math.round(filled / 6 * 100) + '%"></i></div><small class="muted">Profile ' + Math.round(filled / 6 * 100) + '% complete</small></div></div>' +
        '<div class="kvs">' + kv('Date of birth', f.dob ? '••/••/' + String(f.dob).slice(0, 4) : '<span class="muted">—</span>') + kv('PAN', f.pan ? esc(maskMid(f.pan, 2, 1)) : '<span class="muted">—</span>') + kv('Aadhaar', f.aadhaar ? '•••• ' + esc(String(f.aadhaar).replace(/\D/g, '').slice(-4)) : '<span class="muted">—</span>') + kv('Bank accounts', banks ? String(banks) : '<span class="muted">—</span>') + '</div>' +
        '<div class="pc-actions"><button class="btn sm" data-pf-open="' + esc(p.id) + '">🔒 Open</button><button class="btn sm ghost" data-pf-edit="' + esc(p.id) + '">✏️ Edit</button><button class="btn sm ghost" data-pf-scan="' + esc(p.id) + '">📷 Scan PAN / Aadhaar</button></div></div>';
    });
    x += '</div><button class="btn ghost block" id="pfAdd">+ Add person / entity</button><input type="file" id="pfScanIn" accept="application/pdf,image/*" hidden>';
    el.innerHTML = x;
    $$('[data-pf-open]', el).forEach(function (b) { b.onclick = function () { openProfile(b.getAttribute('data-pf-open')); }; });
    $$('[data-pf-edit]', el).forEach(function (b) { b.onclick = function () { var id = b.getAttribute('data-pf-edit'); requirePin('Profiles hold PAN, Aadhaar and bank details.', function () { profileForm(id); }); }; });
    var scanFor = null, inp2 = $('#pfScanIn', el);
    $$('[data-pf-scan]', el).forEach(function (b) { b.onclick = function () { scanFor = b.getAttribute('data-pf-scan'); requirePin('Scanning adds ID details to the profile.', function () { inp2.click(); }); }; });
    inp2.onchange = function (e) { var f = (e.target.files || [])[0]; e.target.value = ''; if (f && scanFor) scanIdCard(scanFor, f); };
    $('#pfAdd', el).onclick = function () { personForm(null, function () { render(); }); };
  }
  function parseIdText(t) {
    var s = String(t || ''), flat = s.replace(/\s+/g, ' '), r = {};
    var pan = flat.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').match(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/); if (pan) r.pan = pan[0];
    var aad = flat.match(/\b[2-9]\d{3}\s?\d{4}\s?\d{4}\b/); if (aad) r.aadhaar = aad[0].replace(/\D/g, '');
    var dob = flat.match(/(DOB|D\.O\.B|Date of Birth|Birth|जन्म)[^0-9]{0,20}(\d{2})[\/\-.](\d{2})[\/\-.](\d{4})/i) || flat.match(/\b(\d{2})\/(\d{2})\/(19\d{2}|20\d{2})\b/);
    if (dob) { var d = dob.length === 5 ? [dob[2], dob[3], dob[4]] : [dob[1], dob[2], dob[3]]; r.dob = d[2] + '-' + d[1] + '-' + d[0]; }
    var yob = !r.dob && flat.match(/(Year of Birth|YOB)[^0-9]{0,6}(\d{4})/i); if (yob) r.yob = yob[2];
    return r;
  }
  function scanIdCard(pid, file) {
    var p = person(pid); if (!p) return;
    toast('Reading ' + (file.name || 'ID card') + '…');
    var save2 = function () {
      if (!window.Vault) return Promise.resolve();
      Vault.persist();
      return Vault.putDoc({ id: 'd_' + C.uid(), personId: pid, folder: 'ID proofs', name: (p.name + ' ID ' + fmtLocal(new Date())).replace(/\s+/g, ' ') + (/pdf/i.test(file.type) ? '.pdf' : ((file.name || '').match(/\.\w+$/) || ['.jpg'])[0]), type: file.type, size: file.size, added: Date.now(), blob: file });
    };
    fileToText(file, function (m) { toast(m); }).then(function (text) {
      var r = parseIdDoc(text);
      if (!r.pan && !r.aadhaar && !r.name && !r.dob) toast('Could not read the card clearly · fill the details by hand or try a sharper photo');
      openIdReview(pid, r, text, file, save2);
    }).catch(function (e) { save2().then(function () { toast(e.message + ' · card saved in Documents'); }); });
  }

  // ---------------- Documents screen ----------------
  var DOC_FOLDERS = ['FD receipts', 'ID proofs', 'Bank', 'Insurance', 'Tax / ITR', 'Property', 'Statements', 'Other'];
  var docFilter = { folder: '', person: '' }, docsUnlocked = false;
  function docFolderOf(d) { return d.folder || (d.holdingId ? 'FD receipts' : 'Profile documents'); }
  function renderDocs(el) {
    if (S.settings.pin && S.settings.pin.hash && !docsUnlocked) {
      el.innerHTML = '<div class="card empty"><div class="em">🔒</div><b>Documents are locked</b><p>FD receipts, ID proofs and other files are protected by your app PIN.</p><button class="btn" id="docUnlock">Unlock</button></div>';
      $('#docUnlock', el).onclick = function () { requirePin('Documents hold ID proofs and receipts.', function () { docsUnlocked = true; setTimeout(function () { docsUnlocked = false; }, 5 * 60000); render(); }); };
      return;
    }
    el.innerHTML = '<div class="card"><div class="muted small">Loading documents…</div></div>';
    if (!window.Vault) { el.innerHTML = '<div class="card">Document storage is not available in this browser.</div>'; return; }
    Vault.listDocs().then(function (all) {
      if (tab !== 'docs') return;
      all = all.filter(function (d) { return !d.trashAt; });
      var folders = {}; all.forEach(function (d) { var k = docFolderOf(d); (folders[k] = folders[k] || []).push(d); });
      var names = Object.keys(folders).sort(function (a, b) { return (DOC_FOLDERS.indexOf(a) + 99) % 99 - (DOC_FOLDERS.indexOf(b) + 99) % 99 || a.localeCompare(b); });
      var list = all.filter(function (d) { return (!docFilter.folder || docFolderOf(d) === docFilter.folder) && (!docFilter.person || d.personId === docFilter.person); });
      var total = all.reduce(function (s, d) { return s + (d.size || 0); }, 0);
      var x = '<div class="card hero"><div class="lbl">Documents · stored only on this device</div><div class="big">' + all.length + ' file' + (all.length === 1 ? '' : 's') + '</div><div class="hero-status"><div class="pstat">' + (total / 1048576).toFixed(1) + ' MB · ' + names.length + ' folder' + (names.length === 1 ? '' : 's') + '</div></div></div>';
      x += '<div class="folder-grid">' + ['<button type="button" class="folder-tile' + (!docFilter.folder ? ' on' : '') + '" data-df=""><span>🗂️</span><b>All</b><small>' + all.length + '</small></button>'].concat(names.map(function (n) { return '<button type="button" class="folder-tile' + (docFilter.folder === n ? ' on' : '') + '" data-df="' + esc(n) + '"><span>' + (n === 'FD receipts' ? '🏦' : n === 'ID proofs' ? '🪪' : '📁') + '</span><b>' + esc(n) + '</b><small>' + folders[n].length + '</small></button>'; })).join('') + '</div>';
      x += '<div class="chips mt"><button type="button" class="chip' + (!docFilter.person ? ' on' : '') + '" data-dp="">Everyone</button>' + (S.persons || []).map(function (p) { return '<button type="button" class="chip' + (docFilter.person === p.id ? ' on' : '') + '" data-dp="' + esc(p.id) + '">' + esc(p.name) + '</button>'; }).join('') + '</div>';
      x += '<div class="card mt">' + (list.length ? list.map(function (d) {
        var p = person(d.personId), hh = d.holdingId && S.holdings.filter(function (q) { return q.id === d.holdingId; })[0];
        return '<div class="doc"><div class="doc-ic">' + (/^image\//.test(d.type) ? '🖼️' : (/pdf/.test(d.type) ? '📄' : '📎')) + '</div><div class="grow"><div class="li-title">' + esc(d.name) + '</div><div class="li-sub">' + esc(docFolderOf(d)) + (p ? ' · ' + esc(p.name) : '') + (hh ? ' · FD ' + esc(hh.bank || '') : '') + ' · ' + ((d.size || 0) / 1024).toFixed(0) + ' KB · ' + fmtLocal(new Date(d.added)) + '</div></div>' +
          '<button class="icon-btn" data-dv="' + esc(d.id) + '" aria-label="View">👁</button><button class="icon-btn" data-dm="' + esc(d.id) + '" aria-label="More">⋯</button></div>';
      }).join('') : '<div class="muted small">No documents here yet.</div>') + '</div>';
      x += '<div class="row wrap-gap"><button class="btn" id="docUp">📎 Add document</button><button class="btn ghost" id="docCam">📷 Camera</button></div><input type="file" id="docIn2" accept="application/pdf,image/*" multiple hidden><input type="file" id="docCam2" accept="image/*" capture="environment" hidden>';
      el.innerHTML = x;
      $$('[data-df]', el).forEach(function (b) { b.onclick = function () { docFilter.folder = b.getAttribute('data-df'); render(true); }; });
      $$('[data-dp]', el).forEach(function (b) { b.onclick = function () { docFilter.person = b.getAttribute('data-dp'); render(true); }; });
      $$('[data-dv]', el).forEach(function (b) { b.onclick = function () { viewDoc(b.getAttribute('data-dv')); }; });
      $$('[data-dm]', el).forEach(function (b) {
        b.onclick = function () {
          var id = b.getAttribute('data-dm');
          picker('Document', [{ label: '⬇ Download', value: 'dl' }, { label: '📁 Move to folder…', value: 'mv' }, { label: '🗑 Delete', value: 'del' }], function (v) {
            if (v === 'dl') downloadDoc(id);
            else if (v === 'del') confirmBox('Delete this document from the device?', function () { Vault.delDoc(id).then(function () { toast('Deleted'); render(true); }); });
            else if (v === 'mv') picker('Move to', DOC_FOLDERS.map(function (f) { return { label: f, value: f }; }), function (f) { Vault.getDoc(id).then(function (d) { d.folder = f; return Vault.putDoc(d); }).then(function () { toast('Moved to ' + f); render(true); }); });
          });
        };
      });
      var upload = function (files) {
        if (!files.length) return;
        picker('Save in folder', DOC_FOLDERS.map(function (f) { return { label: f, value: f, on: f === (docFilter.folder || 'Other') }; }), function (folder) {
          var pickPerson = function (cb) { if (docFilter.person) return cb(docFilter.person); picker('Whose document?', [{ label: 'Family / general', value: '' }].concat((S.persons || []).map(function (p) { return { label: p.name, value: p.id }; })), cb); };
          pickPerson(function (pid) {
            Vault.persist();
            files.reduce(function (ch, f) { return ch.then(function () { if (f.size > 25 * 1048576) { toast(f.name + ' is over 25 MB, skipped'); return; } return Vault.putDoc({ id: 'd_' + C.uid(), personId: pid || '', folder: folder, name: f.name || 'scan.jpg', type: f.type || 'application/octet-stream', size: f.size, added: Date.now(), blob: f }); }); }, Promise.resolve())
              .then(function () { toast(files.length + ' saved in ' + folder); render(true); }).catch(function (e) { toast('Could not save: ' + e.message); });
          });
        });
      };
      $('#docUp', el).onclick = function () { $('#docIn2', el).click(); };
      $('#docCam', el).onclick = function () { $('#docCam2', el).click(); };
      ['docIn2', 'docCam2'].forEach(function (id) { $('#' + id, el).onchange = function (e) { var fs = Array.prototype.slice.call(e.target.files || []); e.target.value = ''; upload(fs); }; });
    }).catch(function (e) { el.innerHTML = '<div class="card">Could not open document storage: ' + esc(e.message) + '</div>'; });
  }

  // ---------------- Analysis: sector-wise and more ----------------
  var anSec = 'sector', secJob = null;
  var AN_SECTIONS = [['sector', '🏭 Sector-wise'], ['industry', '🔧 Industry'], ['mcap', '📏 Market cap'], ['conc', '🎯 Concentration'], ['mix', '🧩 Asset mix'], ['fd', '🏦 FD ladder'], ['income', '💰 Income'], ['tax', '🧾 Tax view']];
  // 2.6: your choice > bundled NSE/BSE map (js/sectors.js) > Yahoo (if it answered) > company-name keywords
  function holdingBySym(ys) { for (var i = 0; i < S.holdings.length; i++) { var h = S.holdings[i]; if (h.type === 'stock' && h.symbol && C.yahooSymbol(h.symbol, h.exchange) === ys) return h; } return null; }
  function sectorOf(ys, sym, h) {
    var key = C.cleanSymbol(sym || '').toUpperCase();
    var o = (S.sectorOverride || {})[key] || (S.sectorOverride || {})[String(sym).toUpperCase()];
    if (o) return typeof o === 'string' ? { sector: o, industry: o, manual: true } : { sector: o.sector, industry: o.industry || o.sector, manual: true };
    h = h || holdingBySym(ys);
    var q = CACHE.quotes[ys] || {};
    var names = h ? [C.stockLabel(h), h.name, C.knownName(h.isin), C.knownName(h.symbol), q.name] : [q.name];
    var st = window.Sectors ? Sectors.lookup(key, names.filter(Boolean)) : null;
    if (st && !st.guess) return st;
    var c = (CACHE.sectors || {})[ys]; if (c && c.sector) return c;
    return st || null;
  }
  function mfCatOf(h) {
    var o = (S.sectorOverride || {})['MF:' + (h.schemeCode || h.name)];
    if (o) return { sector: o.sector || o, industry: o.industry || o.sector || o, manual: true };
    return window.Sectors ? Sectors.mfCategory(h.name, h.category) : { sector: 'Mutual funds', industry: 'Mutual funds' };
  }
  function sectorLineHtml(h) {
    if (!h) return '';
    if (h.type === 'stock') {
      var s = sectorOf(C.yahooSymbol(h.symbol, h.exchange), h.symbol, h);
      return '<div class="sec-line">🏭 <b>' + esc(s ? s.sector : 'Unclassified') + '</b>' + (s && s.industry && s.industry !== s.sector ? ' · ' + esc(s.industry) : '') + (s && s.manual ? ' <span class="badge">set by you</span>' : (s && s.guess ? ' <span class="badge">from name</span>' : '')) + ' <button type="button" class="btn sm ghost" data-setsec="' + esc(h.symbol) + '">✎ Sector</button></div>';
    }
    if (h.type === 'mf') { var c = mfCatOf(h); return '<div class="sec-line">🧺 <b>' + esc(c.sector) + '</b> · ' + esc(c.industry) + '</div>'; }
    return '';
  }
  function ensureSectors() {
    if (secJob) return secJob;
    CACHE.sectors = CACHE.sectors || {};
    var need = stockSymbols().filter(function (ys) { var st = sectorOf(ys, ys.replace(/\.(NS|BO)$/, '')); if (st && !st.guess) return false; var c = CACHE.sectors[ys]; return !c || (!c.sector && Date.now() - (c.t || 0) > 7 * DAYMS); }).slice(0, 40);
    if (!need.length) return Promise.resolve();
    secJob = pool(need, 3, function (ys) {
      return yahoo('/v1/finance/search?q=' + encodeURIComponent(ys) + '&quotesCount=3&newsCount=0').then(function (t) {
        var j = JSON.parse(t), q = (j.quotes || []).filter(function (x) { return x.symbol === ys; })[0] || (j.quotes || [])[0] || {};
        CACHE.sectors[ys] = { sector: q.sectorDisp || q.sector || '', industry: q.industryDisp || q.industry || '', t: Date.now() };
      }).catch(function () { CACHE.sectors[ys] = { sector: '', industry: '', t: Date.now() }; });
    }).then(function () { secJob = null; saveCache(); if (tab === 'analysis' || tab === 'dashboard') render(true); });
    return secJob;
  }
  function groupStocks(agg, key) {
    var g = {}, list = [];
    agg.forEach(function (a) {
      var s = sectorOf(a.ys, a.symbol), k = s ? (key === 'industry' ? (s.industry || s.sector) : s.sector) : 'Unclassified';
      var x = g[k]; if (!x) { x = g[k] = { name: k, value: 0, invested: 0, pnl: 0, day: 0, items: [] }; list.push(x); }
      x.value += a.value; x.invested += a.invested; x.pnl += a.pnl; x.day += a.dayChange || 0; x.items.push(a);
    });
    return list.sort(function (a, b) { return b.value - a.value; });
  }
  function renderAnalysis(el) {
    var t = C.summarize(S, ctx(), scopeOpts());
    var agg = A.aggregateStocks(t.rows, CACHE.quotes, CACHE.stats).filter(function (a) { return a.value > 0; }).sort(function (a, b) { return b.value - a.value; });
    var eqTot = agg.reduce(function (s, a) { return s + a.value; }, 0);
    var x = '<div class="chips an-tabs">' + AN_SECTIONS.map(function (s) { return '<button type="button" class="chip' + (anSec === s[0] ? ' on' : '') + '" data-an="' + s[0] + '">' + s[1] + '</button>'; }).join('') + '</div>';
    var after = [];
    if (anSec === 'sector' || anSec === 'industry') {
      ensureSectors();
      var groups = groupStocks(agg, anSec), unc = groups.filter(function (g) { return g.name === 'Unclassified'; })[0];
      var items = groups.map(function (g, i) { return { label: g.name, value: g.value, color: g.name === 'Unclassified' ? '#999' : Charts.PALETTE[i % Charts.PALETTE.length] }; });
      x += '<div class="dgrid"><div class="card"><h3>' + (anSec === 'sector' ? 'Sector' : 'Industry') + ' allocation <span class="muted small">' + esc(scopeName()) + ' · stocks ' + C.fmtShort(eqTot) + '</span></h3>' + (agg.length ? '<div class="donut-wrap"><canvas id="anDonut"></canvas>' + legend(items.slice(0, 12)) + '</div>' : '<div class="muted small">No stocks in this view.</div>') + (secJob ? '<div class="pstat">⏳ Loading sector data…</div>' : '') + '</div>';
      x += '<div class="card"><h3>By value</h3>' + barsHtml(items.map(function (it) { return { label: it.label, value: it.value, color: it.color, sub: (it.value / (eqTot || 1) * 100).toFixed(1) + '%' }; })) + '</div>';
      x += '<div class="card span2"><h3>Details <span class="muted small">tap a ' + (anSec === 'sector' ? 'sector' : 'industry') + '</span></h3>' + groups.map(function (g) {
        return '<details class="dv-row"><summary><div class="grow"><div class="li-title">' + esc(g.name) + ' <span class="muted small">' + g.items.length + ' stock' + (g.items.length === 1 ? '' : 's') + '</span></div><div class="li-sub"><span class="' + cls(g.pnl) + '">P&amp;L ' + moneyS(g.pnl) + '</span> · <span class="' + cls(g.day) + '">today ' + moneyS(g.day) + '</span></div></div><div class="li-right"><b>' + C.fmtShort(g.value) + '</b><span class="muted">' + (g.value / (eqTot || 1) * 100).toFixed(1) + '%</span></div></summary><div class="dv-detail">' +
          g.items.map(function (a) { var s = sectorOf(a.ys, a.symbol); return '<div class="dv-ev" data-sym="' + esc(a.ys) + '"><span><b>' + esc(a.label || a.symbol) + '</b>' + (anSec === 'sector' && s && s.industry ? ' <small class="muted">' + esc(s.industry) + '</small>' : '') + '</span><span class="' + cls(a.dayPct) + '">' + (isFinite(a.dayPct) ? C.fmtPct(a.dayPct) : '') + '</span><b>' + C.fmtShort(a.value) + '</b></div>'; }).join('') +
          '<button type="button" class="btn ghost sm" data-setsec="' + esc(g.name) + '">✏️ Set sector for a stock</button></div></details>';
      }).join('') + '</div></div>';
      if (unc) x += '<p class="hint">' + unc.items.length + ' stock(s) have no sector from Yahoo yet. Use “Set sector for a stock” to classify them yourself.</p>';
      if (anSec === 'sector') { x += indicesCard(); loadIndices(); after.push(function () { bindIndexTiles(el); }); }
      after.push(function () {
        var c = $('#anDonut', el); if (c) Charts.donut(c, items, { size: 130 });
        $$('[data-setsec]', el).forEach(function (b) { b.onclick = function () { setSectorFlow(agg); }; });
      });
    } else if (anSec === 'mcap') {
      if (!agg.length) x += '<div class="card empty"><div class="em">📏</div>No stocks in this view.</div>';
      else {
        var cg = capGroups(agg);
        x += '<div class="dgrid">' + capCardHtml(agg, 'anCap');
        x += '<div class="card"><h3>By value</h3>' + barsHtml(cg.map(function (g) { return { label: g.name, value: g.value, color: C.CAP_COLOR[g.key], sub: (g.value / (eqTot || 1) * 100).toFixed(1) + '%' }; })) + '</div>';
        x += '<div class="card span2"><h3>Stocks by bucket <span class="muted small">tap a bucket · ✏️ to change a stock</span></h3>' + cg.map(function (g) {
          return '<details class="dv-row"' + (g.key === 'none' ? ' open' : '') + '><summary><div class="grow"><div class="li-title"><i class="dot" style="background:' + C.CAP_COLOR[g.key] + '"></i>' + esc(g.name) + ' <span class="muted small">' + g.items.length + ' stock' + (g.items.length === 1 ? '' : 's') + '</span></div><div class="li-sub"><span class="' + cls(g.pnl) + '">P&amp;L ' + moneyS(g.pnl) + '</span> · ' + (g.value / (eqTot || 1) * 100).toFixed(1) + '%</div></div><b>' + C.fmtShort(g.value) + '</b></summary>' +
            g.items.sort(function (a, b) { return b.value - a.value; }).map(function (a) { return '<div class="dv-ev"><span data-sym="' + esc(a.ys) + '"><b>' + esc(a.label || a.symbol) + '</b> <small class="muted">' + C.fmtShort(a.value) + '</small></span><span class="' + cls(a.pnl) + '">' + C.fmtPct(a.invested ? a.pnl / a.invested * 100 : 0) + ' <button type="button" class="icon-btn sm" data-capset="' + esc(a.symbol) + '" aria-label="Change bucket">✏️</button></span></div>'; }).join('') + '</details>';
        }).join('') + '</div></div>';
        after.push(function () { bindCapCard(el, agg, 'anCap'); $$('[data-capset]', el).forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); setCapFor(b.getAttribute('data-capset')); }; }); });
      }
    } else if (anSec === 'conc') {
      var w = agg.map(function (a) { return a.value / (eqTot || 1); });
      var top = function (n) { return w.slice(0, n).reduce(function (s, v) { return s + v; }, 0) * 100; };
      var hhi = w.reduce(function (s, v) { return s + v * v; }, 0), eff = hhi ? 1 / hhi : 0;
      x += '<div class="kpis"><div class="kpi k1"><small>Stocks</small><b>' + agg.length + '</b><span>' + esc(scopeName()) + '</span></div><div class="kpi k2"><small>Top 5 weight</small><b>' + top(5).toFixed(1) + '%</b><span>of stock value</span></div><div class="kpi k3"><small>Top 10 weight</small><b>' + top(10).toFixed(1) + '%</b><span>of stock value</span></div><div class="kpi k4"><small>Effective no. of stocks</small><b>' + eff.toFixed(1) + '</b><span>diversification (1/HHI)</span></div></div>';
      x += '<div class="card"><h3>Biggest positions</h3>' + barsHtml(agg.slice(0, 15).map(function (a, i) { return { label: a.label || a.symbol, value: a.value, color: (a.value / (eqTot || 1)) > 0.1 ? 'var(--loss)' : Charts.PALETTE[i % Charts.PALETTE.length], sub: (a.value / (eqTot || 1) * 100).toFixed(1) + '%', attr: ' data-sym="' + esc(a.ys) + '"' }; })) + '<p class="hint">Red bars: a single stock above 10% of your stock portfolio.</p></div>';
      var gs = groupStocks(agg, 'sector').filter(function (g) { return g.name !== 'Unclassified'; });
      if (gs[0]) x += '<div class="card soft">Largest sector: <b>' + esc(gs[0].name) + '</b> at ' + (gs[0].value / (eqTot || 1) * 100).toFixed(1) + '% of stocks.</div>';
      ensureSectors();
    } else if (anSec === 'mix') {
      var all = C.summarize(S, ctx(), {}), clsSet = {}; all.rows.forEach(function (r) { clsSet[r.cls] = 1; }); var classes = Object.keys(clsSet);
      x += '<div class="card"><h3>Asset mix by person</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Person</th>' + classes.map(function (k) { return '<th class="num">' + esc(C.CLASS_LABEL[k] || k) + '</th>'; }).join('') + '<th class="num">Total</th></tr></thead><tbody>' +
        (S.persons || []).map(function (p) { var pt = personTotals(p.id); if (!pt.rows.length) return ''; return '<tr><td><b>' + esc(p.name) + '</b></td>' + classes.map(function (k) { var v = pt.byClass[k] || 0; return '<td class="num">' + (v ? C.fmtShort(v) + '<small>' + (v / (pt.value || 1) * 100).toFixed(0) + '%</small>' : '—') + '</td>'; }).join('') + '<td class="num"><b>' + C.fmtShort(pt.value) + '</b></td></tr>'; }).join('') +
        '</tbody></table></div></div>';
      var ci = classes.map(function (k) { return { label: C.CLASS_LABEL[k] || k, value: all.byClass[k] || 0, color: CLASS_COLOR[k] || '#999' }; }).sort(function (a, b) { return b.value - a.value; });
      x += '<div class="card"><h3>Whole family</h3><div class="donut-wrap"><canvas id="anMix"></canvas>' + legend(ci) + '</div></div>';
      after.push(function () { var c = $('#anMix', el); if (c) Charts.donut(c, ci, { size: 130 }); });
    } else if (anSec === 'fd') {
      var fds = t.rows.filter(function (r) { return r.type === 'fd' && r.m.fd; });
      var live = fds.filter(function (r) { return !r.m.fd.matured; }), P = live.reduce(function (s, r) { return s + (+r.h.principal || 0); }, 0);
      var wr = P ? live.reduce(function (s, r) { return s + (+r.h.principal || 0) * (+r.h.rate || 0); }, 0) / P : 0;
      x += '<div class="kpis"><div class="kpi k1"><small>Active FDs</small><b>' + live.length + '</b><span>' + esc(scopeName()) + '</span></div><div class="kpi k2"><small>Principal</small><b>' + C.fmtShort(P) + '</b><span>value ' + C.fmtShort(live.reduce(function (s, r) { return s + r.value; }, 0)) + '</span></div><div class="kpi k3"><small>Avg rate</small><b>' + wr.toFixed(2) + '%</b><span>weighted</span></div><div class="kpi k4"><small>Maturing in 90 d</small><b>' + live.filter(function (r) { return r.m.fd.daysLeft <= 90; }).length + '</b><span>' + C.fmtShort(live.filter(function (r) { return r.m.fd.daysLeft <= 90; }).reduce(function (s, r) { return s + (r.h.maturityAmount || r.m.fd.maturity); }, 0)) + '</span></div></div>';
      var byY = {}; live.forEach(function (r) { var y = r.m.fd.maturityDate.getFullYear(); byY[y] = (byY[y] || 0) + (r.h.maturityAmount || r.m.fd.maturity); });
      x += '<div class="card"><h3>Maturity ladder <span class="muted small">maturity value by year</span></h3>' + barsHtml(Object.keys(byY).sort().map(function (y) { return { label: y, value: byY[y], color: 'var(--accent)' }; })) + '</div>';
      var bank = {}; live.forEach(function (r) { var p = (member(r.memberId) || {}).personId || '', k = (r.h.bank || 'Unknown') + '|' + p; bank[k] = (bank[k] || 0) + r.value; });
      x += '<div class="card"><h3>Bank-wise exposure <span class="muted small">per person</span></h3>' + Object.keys(bank).sort(function (a, b) { return bank[b] - bank[a]; }).map(function (k) { var parts = k.split('|'), pp = person(parts[1]); var over = bank[k] > 500000; return '<div class="list-item"><div class="grow"><div class="li-title">' + esc(parts[0]) + (over ? ' <span class="badge warn">ABOVE ₹5 L</span>' : '') + '</div><div class="li-sub">' + esc(pp ? pp.name : '—') + '</div></div><div class="li-right"><b>' + C.fmtShort(bank[k]) + '</b></div></div>'; }).join('') + '<p class="hint">DICGC deposit insurance covers up to ₹5 lakh per depositor per bank (principal + interest). Amounts above that in one bank are flagged.</p></div>';
      x += '<div class="card span2"><h3>All FDs by maturity</h3>' + live.sort(function (a, b) { return a.m.fd.maturityDate - b.m.fd.maturityDate; }).map(function (r) { return '<div class="list-item" data-id="' + esc(r.id) + '"><div class="grow"><div class="li-title">' + esc(r.name) + (r.h.fdNo ? ' · ' + esc(r.h.fdNo) : '') + '</div><div class="li-sub">' + esc(r.member) + ' · ' + (+r.h.rate || 0) + '% · ' + r.m.fd.daysLeft + ' days left</div></div><div class="li-right"><b>' + C.fmtINR(r.h.maturityAmount || r.m.fd.maturity, 0) + '</b><span class="muted">' + C.fmtDate(r.m.fd.maturityDate) + '</span></div></div>'; }).join('') + '<div class="row mt"><button class="btn ghost sm" data-act="remset">⏰ Reminder settings</button><button class="btn ghost sm" id="anIcs">📅 Export to calendar</button></div></div>';
      after.push(function () { var b = $('#anIcs', el); if (b) b.onclick = function () { exportFdIcs(live.map(function (r) { return r.h; })); }; });
    } else if (anSec === 'income') {
      var dv = divIncome(), ids = scopeIds();
      var div12 = dv ? dv.items.filter(function (i) { return !ids || ids.indexOf(i.memberId) >= 0; }).reduce(function (s, i) { return s + i.amount; }, 0) : NaN;
      var fdRows = t.rows.filter(function (r) { return r.type === 'fd' && r.m.fd && !r.m.fd.matured; });
      var fdInt = fdRows.reduce(function (s, r) { var P0 = +r.h.principal || 0; var nowV = r.value, yrs = Math.min(1, r.m.fd.daysLeft / 365); return s + Math.max(0, C.fdValue(r.h, new Date(Date.now() + yrs * 365 * DAYMS)).current - nowV); }, 0);
      x += '<div class="kpis"><div class="kpi k4 tap" data-kpi="dividends"><small>Dividends · last 12 m</small><b>' + (isFinite(div12) ? C.fmtShort(div12) : '—') + '</b><span>' + (dv ? 'NSE ex-dates' : 'loading calendar…') + '</span></div><div class="kpi k2"><small>FD interest · next 12 m</small><b>' + C.fmtShort(fdInt) + '</b><span>accrual estimate</span></div></div>';
      x += '<p class="hint">Dividend = current quantity × dividend per share for NSE ex-dates in the last 12 months. FD interest = estimated accrual on active FDs over the next 12 months (or until maturity). Interest is taxable at your slab; TDS applies above ₹40,000 a year per bank (₹50,000 for seniors).</p>';
      if (!dv) ensureEvents().then(function () { if (tab === 'analysis') render(true); });
      after.push(function () { $$('[data-kpi="dividends"]', el).forEach(function (n) { n.onclick = openDividends; }); });
    } else if (anSec === 'tax') {
      var now2 = Date.now(), lt = { g: 0, l: 0, n: 0 }, st = { g: 0, l: 0, n: 0 }, nodate = 0, rowsT = [];
      t.rows.filter(function (r) { return (r.type === 'stock' || r.type === 'mf') && r.h.position !== 'short'; }).forEach(function (r) {
        var bd = C.parseDate(r.h.buyDate); if (!bd) { nodate++; return; }
        var days = (now2 - bd) / DAYMS, isLt = days > 365, b = isLt ? lt : st;
        if (r.pnl >= 0) b.g += r.pnl; else b.l += r.pnl; b.n++;
        rowsT.push({ r: r, days: days, lt: isLt });
      });
      x += '<div class="kpis"><div class="kpi k2"><small>Long-term (&gt; 1 yr)</small><b>' + moneyS(lt.g + lt.l) + '</b><span>' + lt.n + ' holdings · tax 12.5% above ₹1.25 L</span></div><div class="kpi k3"><small>Short-term (≤ 1 yr)</small><b>' + moneyS(st.g + st.l) + '</b><span>' + st.n + ' holdings · tax 20%</span></div></div>';
      var soon = rowsT.filter(function (x2) { return !x2.lt && x2.r.pnl > 0 && x2.days > 300; }).sort(function (a, b) { return b.days - a.days; });
      x += '<div class="card"><h3>Turning long-term soon <span class="muted small">in profit, within 65 days</span></h3>' + (soon.length ? soon.map(function (o) { return '<div class="list-item" data-id="' + esc(o.r.id) + '"><div class="grow"><div class="li-title">' + esc(o.r.name) + '</div><div class="li-sub">' + esc(o.r.member) + ' · long-term in ' + Math.ceil(366 - o.days) + ' days</div></div><div class="li-right"><b class="gain">' + moneyS(o.r.pnl) + '</b></div></div>'; }).join('') : '<div class="muted small">None.</div>') + '</div>';
      var lossH = rowsT.filter(function (o) { return o.r.pnl < 0; }).sort(function (a, b) { return a.r.pnl - b.r.pnl; }).slice(0, 10);
      x += '<div class="card"><h3>Unrealised losses <span class="muted small">could offset gains</span></h3>' + (lossH.length ? lossH.map(function (o) { return '<div class="list-item" data-id="' + esc(o.r.id) + '"><div class="grow"><div class="li-title">' + esc(o.r.name) + '</div><div class="li-sub">' + esc(o.r.member) + ' · ' + (o.lt ? 'long-term' : 'short-term') + '</div></div><div class="li-right"><b class="loss">' + moneyS(o.r.pnl) + '</b></div></div>'; }).join('') : '<div class="muted small">None.</div>') + '</div>';
      x += '<p class="hint">Estimate on unrealised gains of listed equity / equity funds using buy dates (rates for transfers from 23 Jul 2024). ' + (nodate ? nodate + ' holding(s) without a buy date are not included. ' : '') + 'Not tax advice; debt funds and FDs are taxed at your slab.</p>';
    }
    el.innerHTML = x;
    $$('[data-an]', el).forEach(function (b) { b.onclick = function () { anSec = b.getAttribute('data-an'); render(); }; });
    $$('[data-sym]', el).forEach(function (n) { n.onclick = function () { openStockBySym(n.getAttribute('data-sym')); }; });
    $$('[data-id]', el).forEach(function (n) { n.onclick = function () { openHolding(n.getAttribute('data-id')); }; });
    $$('[data-act="remset"]', el).forEach(function (n) { n.onclick = openReminderSettings; });
    after.forEach(function (f) { f(); });
  }
  function setSectorFlow(agg) {
    var list = agg.slice().sort(function (a, b) { var x = sectorOf(a.ys, a.symbol), y = sectorOf(b.ys, b.symbol); return (x && !x.guess ? 1 : 0) - (y && !y.guess ? 1 : 0) || b.value - a.value; });
    picker('Which stock?', list.map(function (a) { var s = sectorOf(a.ys, a.symbol); return { label: a.label || a.symbol, sub: s ? s.sector + (s.industry && s.industry !== s.sector ? ' · ' + s.industry : '') + (s.manual ? ' (set by you)' : (s.guess ? ' (guessed from name)' : '')) : 'Unclassified', value: a.symbol }; }), function (sym) { setSectorFor(sym); });
  }
  function setSectorFor(sym, onDone) {
    var key = C.cleanSymbol(sym).toUpperCase();
    var known = {}; (window.Sectors ? Sectors.LIST : []).forEach(function (s) { known[s] = 1; });
    Object.keys(CACHE.sectors || {}).forEach(function (k) { var s = CACHE.sectors[k].sector; if (s) known[s] = 1; });
    picker('Sector for ' + key, Object.keys(known).sort().map(function (s) { return { label: s, value: s }; }).concat([{ label: '↺ Automatic (built-in list)', value: '__clear' }]), function (sec) {
      S.sectorOverride = S.sectorOverride || {};
      if (sec === '__clear') { delete S.sectorOverride[key]; save(); toast(key + ': automatic sector'); if (onDone) onDone(); render(true); return; }
      var inds = {};
      stockSymbols().forEach(function (ys) { var s = sectorOf(ys, ys.replace(/\.(NS|BO)$/, '')); if (s && s.sector === sec && s.industry) inds[s.industry] = 1; });
      var opts = Object.keys(inds).sort().map(function (n) { return { label: n, value: n }; });
      var fin = function (ind) { S.sectorOverride[key] = { sector: sec, industry: ind || sec }; save(); toast(key + ': ' + sec + (ind && ind !== sec ? ' · ' + ind : '')); if (onDone) onDone(); render(true); };
      if (!opts.length) return fin(sec);
      picker('Industry for ' + key, opts.concat([{ label: 'Same as sector (' + sec + ')', value: '' }]), fin);
    });
  }


  // =====================================================================
  // v2.3: "whose holdings and where" step for imports, brokers & banks
  // =====================================================================
  function titleCase(s) { return String(s || '').toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }).replace(/\bHuf\b/g, 'HUF'); }
  function nameTokens(s) { return C.normKey ? C.normKey(s).split(' ').filter(Boolean) : String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); }
  // best person for a statement: PAN on profile > folder client / BO id > holder name
  function guessPerson(meta) {
    var ps = S.persons || [];
    if (meta.pan) { var a = ps.filter(function (p) { return p.profile && String(p.profile.pan || '').toUpperCase() === meta.pan; })[0]; if (a) return { p: a, why: 'PAN matches profile' }; }
    var ids = [meta.clientId, meta.boid].filter(Boolean).map(String);
    if (ids.length) { var m = S.members.filter(function (x) { return (x.clientId && ids.indexOf(String(x.clientId)) >= 0) || (x.boid && ids.indexOf(String(x.boid)) >= 0); })[0]; if (m && person(m.personId)) return { p: person(m.personId), m: m, why: 'client ID matches folder' }; }
    if (meta.holder) {
      var ht = nameTokens(meta.holder), huf = /\bhuf\b/i.test(meta.holder), best = null, bs = 0;
      ps.forEach(function (p) {
        if ((p.entity === 'HUF') !== huf) return;
        var pt = nameTokens((p.profile && p.profile.fullName) || p.name), hit = pt.filter(function (t) { return ht.indexOf(t) >= 0; }).length;
        var sc = pt.length ? hit / pt.length : 0; if (hit && sc > bs) { bs = sc; best = p; }
      });
      if (best) return { p: best, why: 'name on statement' };
    }
    return null;
  }
  function whoWhereStep(res, cb) {
    var meta = res.meta || {}, g = guessPerson(meta), src = res.detected || '';
    var pid = g ? g.p.id : '', mid = '';
    function foldersOf(p) { return S.members.filter(function (m) { return m.personId === p; }); }
    function pickFolder() {
      var fs = foldersOf(pid); if (!fs.length) return '__new';
      if (g && g.m && g.m.personId === pid) return g.m.id;
      var ids = [meta.clientId, meta.boid].filter(Boolean).map(String);
      var byId = fs.filter(function (m) { return ids.indexOf(String(m.clientId || '')) >= 0 || ids.indexOf(String(m.boid || '')) >= 0; })[0]; if (byId) return byId.id;
      var bySrc = src && fs.filter(function (m) { return (m.broker || '').toLowerCase() === src.toLowerCase() || (m.name || '').toLowerCase().indexOf(src.split(' ')[0].toLowerCase()) >= 0; })[0];
      return bySrc ? bySrc.id : '__new';
    }
    mid = pid ? pickFolder() : '__new';
    openSheet('Whose holdings are these?', function (body) {
      function draw() {
        var x = '<div class="card soft"><b>📄 ' + esc(res.fileName || 'Statement') + '</b><div class="kvs mt">' +
          kv('Name on statement', meta.holder ? esc(meta.holder) : '<span class="muted">not found</span>') +
          kv('Broker / source', src ? esc(src) + ' <span class="badge pos">detected</span>' : '<span class="muted">not detected</span>') +
          (meta.pan ? kv('PAN', esc(meta.pan.slice(0, 2) + '••••' + meta.pan.slice(-1))) : '') +
          (meta.clientId || meta.boid ? kv('Client / BO ID', esc([meta.clientId, meta.boid].filter(Boolean).join(' · '))) : '') +
          (meta.asOn ? kv('Holdings as on', esc(meta.asOn)) : '') + kv('Rows found', String(res.drafts.length)) + '</div>' +
          (g ? '<div class="hint mt">Suggested <b>' + esc(g.p.name) + '</b> (' + esc(g.why) + '). Change it if wrong.</div>' : '<div class="hint mt">Choose whose holdings these are.</div>') + '</div>';
        x += '<div class="section-title">1 · Whose holdings</div><div class="opts-list" id="ww_p">' + (S.persons || []).map(function (p) { return '<button type="button" class="opt-card' + (pid === p.id ? ' on' : '') + '" data-p="' + esc(p.id) + '"><b>' + esc(p.name) + (p.entity === 'HUF' ? ' <span class="badge">HUF</span>' : '') + '</b><small>' + foldersOf(p.id).map(function (m) { return esc(m.broker || m.name); }).join(' · ') + '</small></button>'; }).join('') +
          '<button type="button" class="opt-card' + (pid === '__new' ? ' on' : '') + '" data-p="__new"><b>+ New person' + (meta.holder ? ': ' + esc(titleCase(meta.holder)) : '') + '</b></button></div>';
        if (pid) {
          x += '<div class="section-title">2 · Which account</div><div class="opts-list" id="ww_m">' + (pid === '__new' ? [] : foldersOf(pid)).map(function (m) { return '<button type="button" class="opt-card' + (mid === m.id ? ' on' : '') + '" data-m="' + esc(m.id) + '"><b>' + esc(m.name) + '</b><small>' + esc((m.broker || kindLabel(m.kind)) + (m.clientId ? ' · ' + m.clientId : '')) + ' · ' + S.holdings.filter(function (h) { return h.memberId === m.id; }).length + ' holdings</small></button>'; }).join('') +
            '<button type="button" class="opt-card' + (mid === '__new' ? ' on' : '') + '" data-m="__new"><b>+ New account</b><small>' + esc(src || 'choose broker below') + '</small></button></div>';
          x += fld('Broker / source of this statement', inp('ww_src', src, 'text', 'list="wwList" placeholder="e.g. Upstox, ICICI Direct, Mehta Equities, IFA Planet"') + '<datalist id="wwList">' + C.brokerLabels().map(function (b) { return '<option value="' + esc(b) + '">'; }).join('') + '</datalist>');
        }
        x += '<div class="sticky-save"><button class="btn block" id="ww_go"' + (pid ? '' : ' disabled') + '>Continue · check differences ›</button></div>';
        body.innerHTML = x;
        $$('[data-p]', body).forEach(function (b) { b.onclick = function () { pid = b.getAttribute('data-p'); mid = pid === '__new' ? '__new' : pickFolder(); draw(); }; });
        $$('[data-m]', body).forEach(function (b) { b.onclick = function () { mid = b.getAttribute('data-m'); var m = member(mid); if (m && m.broker && !$('#ww_src', body).value.trim()) src = m.broker; draw(); }; });
        if ($('#ww_src', body)) $('#ww_src', body).oninput = function () { src = this.value.trim(); };
        $('#ww_go', body).onclick = function () {
          src = ($('#ww_src', body) || {}).value ? $('#ww_src', body).value.trim() : src;
          if (!src) return toast('Enter the broker / source (e.g. Upstox)');
          var p = person(pid);
          if (pid === '__new') {
            var nm = titleCase(meta.holder || '') || 'New person';
            p = { id: 'p_' + C.uid(), name: nm, entity: C.entityGuess(nm), relation: '', color: Charts.PALETTE[(S.persons || []).length % Charts.PALETTE.length], profile: {} };
            S.persons.push(p);
          }
          var m = member(mid);
          if (!m) {
            m = { id: C.uid(), name: p.name + ' · ' + src, relation: p.relation || '', color: Charts.PALETTE[S.members.length % Charts.PALETTE.length], personId: p.id, kind: C.brokerKind(src) || C.folderKindGuess(src), broker: src };
            S.members.push(m);
          }
          if (!m.broker) m.broker = src;
          if (meta.clientId && !m.clientId) m.clientId = meta.clientId;
          if (meta.boid && !m.boid) m.boid = meta.boid;
          delete p.suggested; p.profile = p.profile || {};
          var notes = [];
          if (meta.pan && !p.profile.pan) { p.profile.pan = meta.pan; notes.push('PAN saved to profile'); }
          else if (meta.pan && p.profile.pan && p.profile.pan.toUpperCase() !== meta.pan) notes.push('⚠️ PAN on statement differs from ' + p.name + '’s profile');
          if (meta.holder && !p.profile.fullName) p.profile.fullName = titleCase(meta.holder);
          save(); closeTop(); if (notes.length) toast(notes.join(' · '));
          cb(m.id, src);
        };
      }
      draw();
    }, '', { size: 'form' });
  }

  // ---------------- brokers & banks ----------------
  function applyCustomBrokers() { C.setCustomBrokers(S.customBrokers || []); }
  var BK_KINDS = [['demat', 'Demat / broker'], ['mf', 'Mutual funds'], ['fd', 'Bank / FDs'], ['other', 'Other']];
  function openBrokers() {
    openSheet('Brokers, banks & accounts', function (body) {
      function draw() {
        var x = '<p class="hint">Fix which broker or bank each account is with, and add new ones whenever you open an account somewhere new. Statements from these are recognised automatically.</p>';
        x += '<div class="section-title">Your accounts</div>' + (S.persons || []).map(function (p) {
          var fs = personFolders(p.id); if (!fs.length) return '';
          return '<div class="card"><b>' + esc(p.name) + '</b>' + fs.map(function (m) {
            return '<div class="grid2 mt"><div class="field"><label>' + esc(m.name) + '</label><input data-bm="' + esc(m.id) + '" value="' + esc(m.broker || '') + '" list="bkAll" placeholder="Broker / bank"></div><div class="field"><label>Type</label><select data-bk="' + esc(m.id) + '">' + BK_KINDS.map(function (k) { return '<option value="' + k[0] + '"' + ((m.kind || 'demat') === k[0] ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select></div></div>';
          }).join('') + '</div>';
        }).join('');
        x += '<datalist id="bkAll">' + C.brokerLabels().concat(BANKS).map(function (b) { return '<option value="' + esc(b) + '">'; }).join('') + '</datalist>';
        x += '<div class="section-title">Brokers / banks you added</div><div class="card">' + ((S.customBrokers || []).length ? S.customBrokers.map(function (b, i) { return '<div class="list-item"><div class="grow"><div class="li-title">' + esc(b.name) + '</div><div class="li-sub">' + esc((BK_KINDS.filter(function (k) { return k[0] === b.kind; })[0] || BK_KINDS[0])[1]) + '</div></div><button class="icon-btn" data-bdel="' + i + '">🗑</button></div>'; }).join('') : '<div class="muted small">None yet.</div>') +
          '<div class="grid2 mt"><div class="field"><label>New broker / bank</label><input id="bk_new" placeholder="e.g. Mehta Equities, Kotak Bank"></div><div class="field"><label>Type</label><select id="bk_kind">' + BK_KINDS.map(function (k) { return '<option value="' + k[0] + '">' + k[1] + '</option>'; }).join('') + '</select></div></div><button class="btn ghost block" id="bk_add">+ Add</button></div>';
        x += '<p class="hint">Built in: ' + esc(C.brokerLabels().filter(function (b) { return !(S.customBrokers || []).some(function (c) { return c.name === b; }); }).join(', ')) + '.</p>';
        x += '<div class="sticky-save"><button class="btn block" id="bk_save">Save</button></div>';
        body.innerHTML = x;
        $$('[data-bdel]', body).forEach(function (b) { b.onclick = function () { S.customBrokers.splice(+b.getAttribute('data-bdel'), 1); save(); applyCustomBrokers(); draw(); }; });
        $('#bk_add', body).onclick = function () {
          var n = $('#bk_new', body).value.trim(); if (!n) return toast('Type the broker or bank name');
          S.customBrokers = S.customBrokers || [];
          if (C.brokerLabels().some(function (b) { return b.toLowerCase() === n.toLowerCase(); })) return toast(n + ' is already in the list');
          S.customBrokers.push({ name: n, kind: $('#bk_kind', body).value }); save(); applyCustomBrokers(); draw(); toast(n + ' added');
        };
        $('#bk_save', body).onclick = function () {
          $$('[data-bm]', body).forEach(function (i) {
            var m = member(i.getAttribute('data-bm')); if (!m) return;
            var nb = i.value.trim(), ob = m.broker || '';
            if (nb !== ob) {
              var p = person(m.personId);
              if (p && (m.name === p.name + ' · ' + ob || !ob)) m.name = p.name + ' · ' + (nb || kindLabel(m.kind));
              S.holdings.forEach(function (h) { if (h.memberId === m.id && h.source === ob && ob) h.source = nb; });
              m.broker = nb;
            }
          });
          $$('[data-bk]', body).forEach(function (s) { var m = member(s.getAttribute('data-bk')); if (m) m.kind = s.value; });
          save(); closeTop(); render(true); renderDrawerScope(); toast('Accounts updated');
        };
      }
      draw();
    }, '', { size: 'form' });
  }

  // dashboard: extra allocation views next to Asset allocation
  var DASH_ALLOC = [['sector', '🏭 Sector'], ['industry', '🔧 Industry'], ['person', '👪 Person'], ['broker', '🏦 Broker / account'], ['equity', '📈 Stocks vs funds vs FD'], ['mcap', '📏 Market cap'], ['fdbank', '🏛 FD by bank']];
  var dashAlloc = 'sector';
  // 2.6: per-card asset-class chips (unset = follow the menu's Asset type filter)
  function cardCls(k) { var cc = S.settings.cardCls || {}; return cc[k] !== undefined && cc[k] !== null ? cc[k] : (clsApplies() ? clsFilter : ''); }
  function cardSummary(k, tDefault) { var c = cardCls(k), g = clsApplies() ? clsFilter : ''; return c === g ? tDefault : C.summarize(S, ctx(), scopeOpts(c)); }
  function clsChipsHtml(k) { var cur = cardCls(k); return '<div class="chips cls-chips" data-ccard="' + k + '">' + VIEW_CLS.map(function (c) { return '<button type="button" class="chip sm' + (cur === c[0] ? ' on' : '') + '" data-ccls="' + c[0] + '">' + (c[0] ? c[1] : '🧩 All') + '</button>'; }).join('') + '</div>'; }
  function clsTitle(k) { var c = cardCls(k); return c ? ' · ' + esc(viewClsLabel(c)) : ''; }
  function topHoldingItems(tt, aggPre) {
    var out = [], agg = aggPre || A.aggregateStocks(tt.rows, CACHE.quotes, CACHE.stats);
    agg.forEach(function (a) { out.push({ label: a.label || a.symbol, value: a.value, attr: ' data-sym="' + esc(a.ys) + '"' }); });
    var mf = {};
    tt.rows.forEach(function (r) {
      if (r.type === 'stock' || !(r.value > 0)) return;
      if (r.type === 'mf') { var k = 'mf:' + (r.h.schemeCode || r.name); if (!mf[k]) { mf[k] = { label: '🧺 ' + r.name, value: 0, attr: ' data-topid="' + esc(r.id) + '"' }; out.push(mf[k]); } mf[k].value += r.value; }
      else out.push({ label: (r.type === 'fd' ? '🏦 ' + (r.h.bank || 'FD') + (r.m.fd && r.m.fd.maturityDate ? ' · ' + C.fmtDate(r.m.fd.maturityDate) : '') : (CLASS_ICON[r.cls] || '💼') + ' ' + r.name) + ' · ' + r.member, value: r.value, attr: ' data-topid="' + esc(r.id) + '"' });
    });
    return out.sort(function (a, b) { return b.value - a.value; });
  }
  function dashAllocItems(t, agg) {
    var map = {}, add = function (k, v) { if (v > 0) map[k] = (map[k] || 0) + v; };
    if (dashAlloc === 'sector' || dashAlloc === 'industry') {
      ensureSectors();
      var ind = dashAlloc === 'industry';
      agg.forEach(function (a) { var s = sectorOf(a.ys, a.symbol); add(s ? (ind ? (s.industry || s.sector) : s.sector) : 'Unclassified', a.value); });
      // 2.6: funds by category (equity / debt / hybrid…), FDs and other assets get their own slices instead of "Unclassified"
      t.rows.forEach(function (r) {
        if (r.type === 'stock') return;
        if (r.type === 'mf') { var c = mfCatOf(r.h); add(ind ? 'MF · ' + c.industry : c.sector, r.value); }
        else if (r.type === 'fd') add(ind ? 'FD · ' + (r.h.bank || 'Bank') : 'Fixed deposits', r.value);
        else add(C.CLASS_LABEL[r.cls] || 'Other', r.value);
      });
    } else if (dashAlloc === 'person') {
      t.rows.forEach(function (r) { var m = member(r.memberId), p = m && person(m.personId); add(p ? p.name : 'Unassigned', r.value); });
    } else if (dashAlloc === 'broker') {
      t.rows.forEach(function (r) { var m = member(r.memberId); add(m ? (m.broker || kindLabel(m.kind)) : 'Unassigned', r.value); });
    } else if (dashAlloc === 'equity') {
      t.rows.forEach(function (r) { add(r.type === 'stock' ? 'Stocks' : r.type === 'mf' ? 'Mutual funds' : r.type === 'fd' ? 'Fixed deposits' : 'Other', r.value); });
    } else if (dashAlloc === 'mcap') {
      agg.forEach(function (a) { add(C.CAP_LABEL[capOfH({ symbol: a.symbol, isin: a.isin, name: a.name })], a.value); });
      var cm = {}; C.CAP_ORDER.forEach(function (k) { cm[C.CAP_LABEL[k]] = C.CAP_COLOR[k]; });
      return C.CAP_ORDER.map(function (k) { return C.CAP_LABEL[k]; }).filter(function (l) { return map[l] > 0; }).map(function (l) { return { label: l, value: map[l], color: cm[l] }; });
    } else if (dashAlloc === 'fdbank') {
      t.rows.forEach(function (r) { if (r.type === 'fd') add(r.h.bank || 'FD', r.value); });
    }
    return Object.keys(map).map(function (k) { return { label: k, value: map[k] }; }).sort(function (a, b) { return b.value - a.value; })
      .map(function (it, i) { it.color = it.label === 'Unclassified' ? '#999' : (it.label === 'Fixed deposits' ? CLASS_COLOR.fd : Charts.PALETTE[i % Charts.PALETTE.length]); return it; });
  }


  // =====================================================================
  // v2.5.0: market-cap split, period returns, heatmaps, Stocks / MF / FD menus, hero banner, ID review
  // =====================================================================

  // ---------------- market cap (Large / Mid / Small / Micro, SEBI / AMFI ranks) ----------------
  function capOfH(h) { return C.capOf(h, S.capOverride || {}); }
  function capGroups(agg) {
    var g = {}; C.CAP_ORDER.forEach(function (k) { g[k] = { key: k, name: C.CAP_LABEL[k], value: 0, invested: 0, pnl: 0, day: 0, items: [] }; });
    agg.forEach(function (a) {
      var k = capOfH({ symbol: a.symbol, isin: a.isin, name: a.name });
      var x = g[k]; x.value += a.value; x.invested += a.invested; x.pnl += a.pnl; x.day += a.dayChange || 0; x.items.push(a);
    });
    return C.CAP_ORDER.map(function (k) { return g[k]; }).filter(function (x) { return x.items.length; });
  }
  function capItems(groups) { return groups.map(function (g) { return { label: g.name, value: Math.max(0, g.value), color: C.CAP_COLOR[g.key] }; }).filter(function (i) { return i.value > 0; }); }
  function capBadge(h) { var k = capOfH(h); return '<span class="badge cap cap-' + k + '">' + esc(k === 'none' ? 'Unclassified' : C.CAP_LABEL[k].replace(' cap', '')) + '</span>'; }
  // allocation card: donut + table with value / weight / P&L per bucket
  function capCardHtml(agg, canvasId, extraCls) {
    var tot = agg.reduce(function (s, a) { return s + Math.max(0, a.value); }, 0), groups = capGroups(agg);
    if (!groups.length) return '';
    var h = '<div class="card ' + (extraCls || '') + '"><h3>Market cap split <span class="muted small">Large · Mid · Small · Micro</span></h3>';
    h += '<div class="donut-wrap"><canvas id="' + canvasId + '"></canvas>' + legend(capItems(groups)) + '</div>';
    h += '<div class="tbl-wrap mt"><table class="tbl cap-tbl"><thead><tr><th>Bucket</th><th class="num">Stocks</th><th class="num">Value</th><th class="num">Weight</th><th class="num">P&amp;L</th></tr></thead><tbody>' + groups.map(function (g) {
      return '<tr data-capk="' + g.key + '"><td><i class="dot" style="background:' + C.CAP_COLOR[g.key] + '"></i>' + esc(g.name) + '</td><td class="num">' + g.items.length + '</td><td class="num">' + C.fmtShort(g.value) + '</td><td class="num">' + (g.value / (tot || 1) * 100).toFixed(1) + '%</td><td class="num ' + cls(g.pnl) + '">' + sgn(g.pnl, C.fmtShort) + '<small>' + C.fmtPct(g.invested ? g.pnl / g.invested * 100 : 0) + '</small></td></tr>';
    }).join('') + '</tbody></table></div>';
    h += '<p class="hint">SEBI / AMFI ranks: top 100 by market cap = Large, 101–250 = Mid, 251–500 = Small, the rest = Micro. Built-in list (approx. AMFI H2 2025); ' + (groups.some(function (g) { return g.key === 'none'; }) ? 'stocks not in it show as Unclassified. ' : '') + '<a href="#" data-act="setcap">Set the bucket for a stock</a>.</p></div>';
    return h;
  }
  function setCapFlow(agg, onDone) {
    picker('Which stock?', agg.map(function (a) { var k = capOfH({ symbol: a.symbol, isin: a.isin, name: a.name }); var o = (S.capOverride || {})[String(a.symbol).toUpperCase()]; return { label: a.label || a.symbol, sub: C.CAP_LABEL[k] + (o ? ' (set by you)' : ''), value: a.symbol }; }), function (sym) { setCapFor(sym, onDone); });
  }
  function setCapFor(sym, onDone) {
    var key = C.cleanSymbol(sym).toUpperCase();
    picker('Market cap for ' + key, ['large', 'mid', 'small', 'micro', 'etf'].map(function (k) { return { label: C.CAP_LABEL[k], value: k, on: (S.capOverride || {})[key] === k }; }).concat([{ label: '↺ Use the built-in list', value: '__clear' }]), function (v) {
      S.capOverride = S.capOverride || {};
      if (v === '__clear') delete S.capOverride[key]; else S.capOverride[key] = v;
      save(); toast(key + ': ' + (v === '__clear' ? 'built-in classification' : C.CAP_LABEL[v])); if (onDone) onDone(); else render(true);
    });
  }
  function bindCapCard(el, agg, canvasId) {
    var c = $('#' + canvasId, el); if (c) Charts.donut(c, capItems(capGroups(agg)), { size: 120 });
    $$('[data-act="setcap"]', el).forEach(function (a) { a.onclick = function (e) { e.preventDefault(); setCapFlow(agg); }; });
    $$('[data-capk]', el).forEach(function (r) { r.onclick = function () { stockFilter.cap = r.getAttribute('data-capk'); setTab('stocks'); }; });
  }

  // ---------------- returns: this year (YTD), this quarter (QTD), yearly (XIRR / CAGR) ----------------
  // Start-of-period values: stocks = monthly close of the month before (Yahoo spark, cached in CACHE.stats),
  // mutual funds = NAV on the last day before the period (mfapi.in history, cached in CACHE.mfRef), FDs = accrued value
  // on that day (calculated). Holdings bought inside the period start at cost. PPF / EPF / other assets have no history
  // and are left out (the coverage line says how much of net worth the figure covers).
  var mfRefJob = null;
  function ensureMfRefs() {
    if (mfRefJob) return mfRefJob;
    CACHE.mfRef = CACHE.mfRef || {};
    var ref = A.periodRefs(), today = istDayKey();
    var codes = {}; S.holdings.forEach(function (h) { if (h.type === 'mf' && h.schemeCode) codes[h.schemeCode] = 1; });
    var need = Object.keys(codes).filter(function (c) { var r = CACHE.mfRef[c]; return !r || r.qeKey !== ref.qeKey || (r.fail && istDayKey(r.ts) !== today); });
    if (!need.length) return Promise.resolve();
    mfRefJob = pool(need, 2, function (code) {
      return httpGet('https://api.mfapi.in/mf/' + encodeURIComponent(code)).then(function (t) {
        var j = JSON.parse(t), d = (j && j.data) || [], ye = NaN, qe = NaN;
        for (var i = 0; i < d.length; i++) { // newest first: first NAV dated before the period start
          var dt = C.parseDate(d[i].date); if (!dt) continue; var ms = +dt - 5.5 * 3600000;
          if (isNaN(qe) && ms < ref.qStart) qe = parseFloat(d[i].nav);
          if (isNaN(ye) && ms < ref.yStart) { ye = parseFloat(d[i].nav); break; }
        }
        CACHE.mfRef[code] = { ts: Date.now(), yeKey: ref.yeKey, qeKey: ref.qeKey, ye: ye, qe: qe };
      }).catch(function () { CACHE.mfRef[code] = { ts: Date.now(), fail: 1 }; });
    }).then(function () { mfRefJob = null; saveCache(); if (tab === 'dashboard' || tab === 'mfs') render(true); });
    return mfRefJob;
  }
  function periodReturn(rows, which) {
    var ref = A.periodRefs(), start = which === 'ytd' ? ref.yStart : ref.qStart, key = which === 'ytd' ? ref.yeKey : ref.qeKey;
    var v0 = 0, v1 = 0, covered = 0, total = 0;
    rows.forEach(function (r) {
      if (r.type === 'stock' && r.h.position === 'short') return;
      total += Math.max(0, r.value);
      var bd = C.parseDate(r.h.buyDate || r.h.startDate), boughtIn = bd && +bd >= start, s0 = NaN;
      if (r.type === 'stock') {
        if (boughtIn) s0 = r.invested;
        else { var st = (CACHE.stats || {})[C.yahooSymbol(r.h.symbol, r.h.exchange)]; var px = st && (which === 'ytd' ? (st.yeKey === key ? st.yeClose : NaN) : (st.qeKey === key ? st.qeClose : NaN)); if (px > 0 && r.m.priceSource !== 'cost') s0 = (+r.h.qty || 0) * px; }
      } else if (r.type === 'mf') {
        if (boughtIn) s0 = r.invested;
        else { var mr = (CACHE.mfRef || {})[r.h.schemeCode]; var nv = mr && !mr.fail && (which === 'ytd' ? (mr.yeKey === key ? mr.ye : NaN) : (mr.qeKey === key ? mr.qe : NaN)); if (nv > 0 && r.m.hasPrice) s0 = (+r.h.units || 0) * nv; }
      } else if (r.type === 'fd') {
        var f = r.m.fd; if (!f || !f.maturityDate) return;
        if (+f.maturityDate <= start) return; // matured before the period: no change inside it
        s0 = boughtIn ? (+r.h.principal || 0) : C.fdValue(r.h, new Date(start)).current;
      }
      if (isFinite(s0) && s0 > 0) { v0 += s0; v1 += r.value; covered += Math.max(0, r.value); }
    });
    return { gain: v1 - v0, pct: v0 ? (v1 - v0) / v0 * 100 : NaN, cover: total ? covered / total * 100 : 0, label: which === 'ytd' ? 'This year (' + ref.year + ')' : 'This quarter (Q' + ref.quarter + ')' };
  }
  function yearlyReturn(rows) {
    var xr = A.portfolioXirr(rows.filter(function (r) { return !(r.type === 'stock' && r.h.position === 'short'); }));
    if (isFinite(xr.rate)) return { pct: xr.rate * 100, label: 'XIRR', sub: 'per year, from buy dates' };
    var inv = 0, val = 0; rows.forEach(function (r) { if (r.invested > 0) { inv += r.invested; val += r.value; } });
    if (xr.avgDays >= 365 && inv > 0 && val > 0) return { pct: (Math.pow(val / inv, 365 / xr.avgDays) - 1) * 100, label: 'CAGR', sub: 'approx., avg holding ' + (xr.avgDays / 365).toFixed(1) + ' yrs' };
    return { pct: inv ? (val - inv) / inv * 100 : NaN, label: 'Total return', sub: 'simple (no buy dates)' };
  }
  function returnsSet(rows) { return { ytd: periodReturn(rows, 'ytd'), qtd: periodReturn(rows, 'qtd'), yr: yearlyReturn(rows) }; }
  function retCell(label, pct, sub, gain) {
    return '<div><small>' + esc(label) + '</small><b>' + (isFinite(pct) ? C.fmtPct(pct) : '—') + '</b>' + (isFinite(gain) && gain ? '<small>' + sgn(gain, C.fmtShort) + '</small>' : '') + '<small>' + esc(sub || '') + '</small></div>';
  }
  function heroReturnsHtml(rows) {
    var R = returnsSet(rows), loading = !!statsJob || !!mfRefJob;
    var cov = function (p) { return isFinite(p.pct) ? (p.cover < 99 ? 'covers ' + Math.round(p.cover) + '%' : 'all holdings') : (loading ? 'loading…' : 'no history yet'); };
    return '<div class="grid3 ret3">' + retCell(R.ytd.label, R.ytd.pct, cov(R.ytd), R.ytd.gain) + retCell(R.qtd.label, R.qtd.pct, cov(R.qtd), R.qtd.gain) + retCell('Yearly · ' + R.yr.label, R.yr.pct, R.yr.sub) + '</div>';
  }
  // v2.7.8: split of net worth by asset class (stocks / mutual funds / FDs / other: PPF, EPF, NPS, gold, bonds...)
  function classSplit(t) {
    var o = { stock: 0, mf: 0, fd: 0, other: 0 };
    (t.rows || []).forEach(function (r) { var k = r.type === 'stock' || r.type === 'mf' || r.type === 'fd' ? r.type : 'other'; o[k] += r.value || 0; });
    return o;
  }
  function personReturnsCardHtml() {
    var ps = (S.persons || []).filter(function (p) { return personFolders(p.id).length; });
    var all = C.summarize(S, ctx(), {}), R0 = returnsSet(all.rows), A0 = classSplit(all);
    var showOther = Math.abs(A0.other) >= 1;
    var cols = ['stock', 'mf', 'fd'].concat(showOther ? ['other'] : []);
    var splitTds = function (sp, bold) { return cols.map(function (k) { var v = sp[k]; return '<td class="num">' + (Math.abs(v) >= 1 ? (bold ? '<b>' + C.fmtShort(v) + '</b>' : C.fmtShort(v)) : '<span class="muted">—</span>') + '</td>'; }).join(''); };
    var retTds = function (R) { return ['ytd', 'qtd'].map(function (k) { return '<td class="num ' + cls(R[k].pct) + '" style="' + heatBg(R[k].pct, 15) + '">' + (isFinite(R[k].pct) ? C.fmtPct(R[k].pct) : '—') + '</td>'; }).join('') + '<td class="num ' + cls(R.yr.pct) + '">' + (isFinite(R.yr.pct) ? C.fmtPct(R.yr.pct) : '—') + '<small>' + esc(R.yr.label) + '</small></td>'; };
    var rowsH = '<tr class="fam-row"><td><b>👪 Whole family</b></td><td class="num"><b>' + C.fmtShort(all.value) + '</b></td>' + splitTds(A0, true) + retTds(R0) + '</tr>';
    var inPerson = {};
    ps.forEach(function (p) {
      personFolders(p.id).forEach(function (m) { inPerson[m.id] = 1; });
      var t = personTotals(p.id); if (!t.rows.length) return; var R = returnsSet(t.rows);
      rowsH += '<tr data-person="' + esc(p.id) + '"><td><i class="dot" style="background:' + esc(p.color || '#999') + '"></i>' + esc(p.name) + '</td><td class="num">' + C.fmtShort(t.value) + '</td>' + splitTds(classSplit(t)) + retTds(R) + '</tr>';
    });
    // holdings in no person's folder (no folder, or a folder not under a main name) still count in the family total: show them so the rows add up
    var loose = all.rows.filter(function (r) { return !inPerson[r.memberId]; });
    if (loose.length) {
      var lt = { rows: loose, value: loose.reduce(function (s, r) { return s + (r.value || 0); }, 0) };
      if (Math.abs(lt.value) >= 1) rowsH += '<tr><td><i class="dot" style="background:#999"></i>Not under a name <small>' + loose.length + ' holding' + (loose.length > 1 ? 's' : '') + ' · Menu › Check accounts</small></td><td class="num">' + C.fmtShort(lt.value) + '</td>' + splitTds(classSplit(lt)) + retTds(returnsSet(loose)) + '</tr>';
    }
    var ref = A.periodRefs();
    var head = '<th>Person</th><th class="num">Net worth</th><th class="num">Stocks</th><th class="num">MF</th><th class="num">FD</th>' + (showOther ? '<th class="num">Other</th>' : '') + '<th class="num">This year</th><th class="num">Q' + ref.quarter + '</th><th class="num">Yearly</th>';
    return '<div class="card span2"><h3>Net worth &amp; returns <span class="muted small">family and each person</span></h3><div class="tbl-wrap"><table class="tbl ret-tbl"><thead><tr>' + head + '</tr></thead><tbody>' + rowsH + '</tbody></table></div>' +
      '<p class="hint">Net worth = Stocks + MF + FD' + (showOther ? ' + Other (PPF, EPF, NPS, gold, bonds, property…)' : '') + '. FDs count at today\'s value with interest accrued so far. This year = since 1 Jan ' + ref.year + ', this quarter = since the start of Q' + ref.quarter + ' (calendar). Start values: stock month-end closes, fund NAVs and FD accrual on that day; holdings bought later start at cost; PPF / EPF and other assets without history are left out. Yearly = XIRR when buy dates exist, else CAGR / simple return.</p></div>';
  }

  // ---------------- heatmaps: whole family / one person, green = gain, red = loss ----------------
  var heatMode = 'day'; // 'day' (today's % change) | 'pnl' (overall P&L %)
  var heatScope = 'stocks'; // 'stocks' | 'all' (every asset)
  function heatItemsFor(rows, mode, scope, n) {
    var out = [];
    if (scope === 'all' || scope === 'mf' || scope === 'fd') {
      rows.forEach(function (r) {
        if (scope === 'mf' && r.type !== 'mf') return; if (scope === 'fd' && r.type !== 'fd') return;
        if (r.type === 'stock' || !(r.value > 0)) return;
        var pct = mode === 'day' ? (r.type === 'mf' && r.m.hasPrice ? r.dayChangePct : NaN) : r.pnlPct;
        out.push({ hid: r.id, label: r.type === 'fd' ? (r.h.bank || 'FD') + ' FD' : r.name, value: r.value, pct: pct });
      });
    }
    if (scope === 'all' || scope === 'stocks') {
      A.aggregateStocks(rows, CACHE.quotes, CACHE.stats).forEach(function (a) {
        if (!(a.value > 0)) return;
        var pct = a.priceSource === 'cost' ? NaN : (mode === 'day' ? a.dayPct : (a.invested ? a.pnl / a.invested * 100 : NaN));
        out.push({ ys: a.ys, label: a.label || a.symbol, value: a.value, pct: pct });
      });
    }
    return out.sort(function (a, b) { return b.value - a.value; }).slice(0, n || 80);
  }
  function heatCap(mode) { return mode === 'day' ? 4 : 40; }
  function heatCardHtml(id, scopeLock) {
    var segs = '<div class="seg heat-seg"><button type="button" data-hm="day" class="' + (heatMode === 'day' ? 'on' : '') + '">Today</button><button type="button" data-hm="pnl" class="' + (heatMode === 'pnl' ? 'on' : '') + '">Overall P&amp;L %</button></div>';
    if (!scopeLock) segs += '<div class="seg heat-seg"><button type="button" data-hs="stocks" class="' + (heatScope === 'stocks' ? 'on' : '') + '">Stocks</button><button type="button" data-hs="all" class="' + (heatScope === 'all' ? 'on' : '') + '">All assets</button></div>';
    var cap = heatCap(heatMode);
    return '<div class="card span2 heat-card"><h3>Heatmap · ' + esc(scopeName()) + ' <span class="muted small">size = value · red = loss, green = gain</span></h3><div class="heat-ctl">' + segs + '</div><div class="treemap" id="' + id + '"></div><div class="heat-legend"><span>-' + cap + '%</span><i></i><span>+' + cap + '%</span></div></div>';
  }
  function bindHeatCard(el, id, rows, scopeLock) {
    drawTreemap($('#' + id, el), heatItemsFor(rows, heatMode, scopeLock || heatScope, 80), heatCap(heatMode));
    $$('[data-hm]', el).forEach(function (b) { b.onclick = function () { heatMode = b.getAttribute('data-hm'); S.settings.heatMode = heatMode; save(); render(true); }; });
    $$('[data-hs]', el).forEach(function (b) { b.onclick = function () { heatScope = b.getAttribute('data-hs'); S.settings.heatScope = heatScope; save(); render(true); }; });
  }
  // family heatmap: one tile per person (size = net worth, colour = overall P&L %, or today's change)
  function familyHeatHtml() {
    var ps = (S.persons || []).filter(function (p) { return personFolders(p.id).length; });
    if (ps.length < 1) return '';
    return '<div class="card span2"><h3>Family heatmap <span class="muted small">each person · ' + (heatMode === 'day' ? 'today' : 'overall P&amp;L %') + ' · tap to open</span></h3><div class="treemap fam-tm" id="famTm"></div></div>';
  }
  function drawFamilyHeat(el) {
    var box = $('#famTm', el); if (!box) return;
    var items = (S.persons || []).map(function (p) {
      var t = personTotals(p.id); if (!(t.value > 0)) return null;
      var prev = t.value - t.dayChange;
      return { pid: p.id, label: p.name, value: t.value, pct: heatMode === 'day' ? (prev ? t.dayChange / prev * 100 : NaN) : t.pnlPct };
    }).filter(Boolean);
    drawTreemap(box, items, heatMode === 'day' ? 2 : 40);
  }

  // ---------------- Stocks / Mutual funds menus (own list + totals + charts) ----------------
  var stockFilter = { cls: 'stock', q: '', pnl: '', position: '', cap: 'all' };
  var mfFilter = { cls: 'mf', q: '', pnl: '', position: '' };
  function assetSummaryHtml(rows, label) {
    var inv = 0, val = 0, pnl = 0, day = 0;
    rows.forEach(function (r) { inv += r.invested; val += r.value; pnl += r.pnl; day += r.dayChange; });
    var prev = val - day;
    return '<div class="kpis asset-kpis"><div class="kpi k1"><small>' + esc(label) + ' value</small><b>' + C.fmtShort(val) + '</b><span>' + rows.length + ' holdings · ' + esc(scopeName()) + '</span></div>' +
      '<div class="kpi k2"><small>Invested</small><b>' + C.fmtShort(inv) + '</b><span>cost</span></div>' +
      '<div class="kpi ' + (pnl >= 0 ? 'k2' : 'k5') + '"><small>Total P&amp;L</small><b>' + sgn(pnl, C.fmtShort) + '</b><span>' + C.fmtPct(inv ? pnl / inv * 100 : 0) + '</span></div>' +
      '<div class="kpi ' + (day >= 0 ? 'k3' : 'k5') + '"><small>Today</small><b>' + sgn(day, C.fmtShort) + '</b><span>' + C.fmtPct(prev ? day / prev * 100 : 0) + '</span></div></div>';
  }
  function renderStocks(el) {
    var t = C.summarize(S, ctx(), scopeOpts());
    var rows = t.rows.filter(function (r) { return r.type === 'stock'; });
    var agg = A.aggregateStocks(rows, CACHE.quotes, CACHE.stats).filter(function (a) { return a.value > 0; });
    var top = '<div class="dgrid">' + assetSummaryHtml(rows, 'Stocks').replace('class="kpis asset-kpis"', 'class="kpis asset-kpis span2"');
    if (rows.length) {
      top += capCardHtml(agg, 'stCap');
      top += '<div class="card"><h3>Returns · stocks</h3>' + '<div class="hero-mini">' + heroReturnsHtml(rows) + '</div></div>';
      top += heatCardHtml('stTm', 'stocks');
    }
    top += '</div>';
    renderHoldings(el, { lock: 'stock', filter: stockFilter, top: top, after: function () {
      bindCapCard(el, agg, 'stCap'); bindHeatCard(el, 'stTm', rows, 'stocks');
    } });
    if (Date.now() - (renderDashboard._st || 0) > 10 * 60000) { renderDashboard._st = Date.now(); ensureStats(); }
  }
  function renderMfs(el) {
    var t = C.summarize(S, ctx(), scopeOpts());
    var rows = t.rows.filter(function (r) { return r.type === 'mf'; });
    var top = '<div class="dgrid">' + assetSummaryHtml(rows, 'Mutual funds').replace('class="kpis asset-kpis"', 'class="kpis asset-kpis span2"');
    if (rows.length) {
      top += '<div class="card"><h3>Returns · mutual funds</h3><div class="hero-mini">' + heroReturnsHtml(rows) + '</div></div>';
      var byP = {}; rows.forEach(function (r) { var m = member(r.memberId), p = m && person(m.personId); var k = p ? p.name : 'Unassigned'; byP[k] = (byP[k] || 0) + r.value; });
      var pi = Object.keys(byP).map(function (k, i) { return { label: k, value: byP[k], color: Charts.PALETTE[i % Charts.PALETTE.length] }; }).sort(function (a, b) { return b.value - a.value; });
      top += '<div class="card"><h3>By person</h3><div class="donut-wrap"><canvas id="mfP"></canvas>' + legend(pi) + '</div></div>';
      top += heatCardHtml('mfTm', 'mf');
    }
    top += '</div>';
    renderHoldings(el, { lock: 'mf', filter: mfFilter, top: top, after: function () {
      var c = $('#mfP', el); if (c) Charts.donut(c, pi, { size: 120 });
      bindHeatCard(el, 'mfTm', rows, 'mf');
    } });
    ensureMfRefs();
  }

  // ---------------- Fixed deposits menu (calculator view) ----------------
  var fdShowMatured = false, fdShowClosed = false;
  // 2.7.9: matured FD -> Closed (paid out) or Renewed; both leave net worth and totals
  function fdMaturityValue(h) { var f = C.fdValue(h); return +h.maturityAmount > 0 ? +h.maturityAmount : Math.round(f.maturity || +h.principal || 0); }
  function setFdStatus(id, st) {
    var h = S.holdings.filter(function (x) { return x.id === id && x.type === 'fd'; })[0]; if (!h) return;
    var md = C.fdValue(h).maturityDate, nm = (h.bank || 'FD') + (h.fdNo ? ' #' + h.fdNo : '');
    doChange((st ? (st === 'closed' ? 'Close' : 'Renew') : 'Reopen') + ' FD ' + nm, function () {
      if (st) { h.fdStatus = st; h.closedDate = h.closedDate || (md ? isoDay(md) : C.isoDate(new Date())); }
      else { delete h.fdStatus; delete h.closedDate; }
    }, st ? nm + (st === 'closed' ? ' marked closed' : ' marked renewed') + ' · out of net worth' : nm + ' is active again');
  }
  function openRenewedFd(id) {
    var o = S.holdings.filter(function (x) { return x.id === id && x.type === 'fd'; })[0]; if (!o) return;
    var md = C.fdValue(o).maturityDate;
    var d = { id: C.uid(), type: 'fd', memberId: o.memberId, source: o.source || 'Manual', bank: o.bank || '', nominee: o.nominee || '', principal: fdMaturityValue(o),
      startDate: md ? isoDay(md) : C.isoDate(new Date()), tenureMonths: o.tenureMonths || 0, tenureDays: o.tenureDays || 0, compounding: o.compounding || 'quarterly', remind: o.remind !== false, renewedFrom: o.id };
    openForm('fd', d, { isNew: true, title: 'Add renewed FD' });
  }
  function fdCompLabel(c) { return { quarterly: 'quarterly', monthly: 'monthly', 'half-yearly': 'half-yearly', yearly: 'yearly', simple: 'simple interest' }[c || 'quarterly'] || 'quarterly'; }
  function renderFds(el) {
    var t = C.summarize(S, ctx(), Object.assign(scopeOpts(), { includeClosed: true }));
    var all0 = t.rows.filter(function (r) { return r.type === 'fd'; });
    var closed = all0.filter(function (r) { return C.fdInactive(r.h); }), all = all0.filter(function (r) { return !C.fdInactive(r.h); });
    var live = all.filter(function (r) { return !(r.m.fd && r.m.fd.matured); }), matured = all.filter(function (r) { return r.m.fd && r.m.fd.matured; });
    var P = 0, cur = 0, mat = 0, accr = 0, wr = 0;
    live.forEach(function (r) { var f = r.m.fd || {}; var p0 = +r.h.principal || 0; P += p0; cur += r.value; mat += (f.maturity || p0); accr += f.interestEarned || 0; wr += p0 * (f.rate || 0); });
    var x = '<div class="dgrid">';
    x += '<div class="kpis span2 asset-kpis"><div class="kpi k1"><small>Active FDs</small><b>' + live.length + '</b><span>' + esc(scopeName()) + '</span></div>' +
      '<div class="kpi k2"><small>Principal</small><b>' + C.fmtShort(P) + '</b><span>avg rate ' + (P ? (wr / P).toFixed(2) : '0') + '%</span></div>' +
      '<div class="kpi k3"><small>Value today</small><b>' + C.fmtShort(cur) + '</b><span>interest so far ' + C.fmtShort(accr) + '</span></div>' +
      '<div class="kpi k4"><small>At maturity</small><b>' + C.fmtShort(mat) + '</b><span>interest ' + C.fmtShort(mat - P) + '</span></div></div>';
    x += '<div class="card span2"><div class="row between wrap gap"><h3 style="margin:0">Fixed deposits <span class="muted small">calculated · compounding quarterly unless set</span></h3><div class="row gap"><button class="btn sm" data-act="addfd">+ Add / scan FD</button></div></div>';
    if (!all0.length) x += '<div class="empty"><div class="em">🏦</div>No FDs yet. Add one, or scan an FD receipt (PDF / photo): with the principal known, the maturity amount, interest and today’s value are calculated.</div>';
    var list = live.slice().sort(function (a, b) { return ((a.m.fd && a.m.fd.daysLeft) || 9e9) - ((b.m.fd && b.m.fd.daysLeft) || 9e9); });
    if (fdShowMatured) list = list.concat(matured);
    if (matured.length && !fdShowMatured) list = matured.filter(function (r) { return Date.now() - r.m.fd.maturityDate < 60 * DAYMS; }).concat(list); // recently matured stay visible so they can be closed / renewed
    function fdCard(r) {
      var f = r.m.fd || {}, h = r.h, p0 = +h.principal || 0, inact = C.fdInactive(h);
      var prog = f.totalDays ? Math.min(100, f.elapsedDays / f.totalDays * 100) : 0;
      var miss = [];
      if (!h.startDate) miss.push('start date'); if (!(h.tenureMonths || h.tenureDays)) miss.push('tenure / maturity date'); if (!(f.rate > 0)) miss.push('rate (or maturity amount)');
      var diff = +h.maturityAmount > 0 && f.maturity ? +h.maturityAmount - f.maturity : 0;
      return '<div class="fd-card' + (f.matured ? ' matured' : '') + (inact ? ' closed' : '') + '" data-id="' + esc(r.id) + '"><div class="row between"><div><b>' + esc(h.bank || 'FD') + '</b>' + (h.fdNo ? ' <small class="muted">#' + esc(h.fdNo) + '</small>' : '') + (h.nominee ? ' <small class="muted">· Nominee: ' + esc(h.nominee) + '</small>' : '') + (inact ? ' <span class="badge">' + (h.fdStatus === 'renewed' ? 'RENEWED' : 'CLOSED') + '</span>' : (f.matured ? ' <span class="badge">MATURED</span>' : '')) + '<div class="li-sub">' + esc(r.member) + '</div></div><div class="fd-rate">' + (f.rate ? (+f.rate).toFixed(2) + '%' : '—') + '<small>' + (f.rateDerived ? 'from maturity amt' : fdCompLabel(f.compounding)) + '</small></div></div>' +
        '<div class="fd-kv"><div><small>Principal</small><b>' + C.fmtINR(p0, 0) + '</b></div><div><small>Value today</small><b>' + C.fmtINR(r.value, 0) + '</b></div><div><small>Interest so far</small><b class="gain">' + C.fmtINR(f.interestEarned || 0, 0) + '</b></div>' +
        '<div><small>Maturity amount</small><b>' + C.fmtINR(f.maturity || p0, 0) + '</b></div><div><small>Interest at maturity</small><b class="gain">' + C.fmtINR(f.interestAtMaturity || 0, 0) + '</b></div><div><small>Effective yield</small><b>' + (f.yield ? f.yield.toFixed(2) + '%' : '—') + '</b></div></div>' +
        '<div class="fd-prog"><i style="width:' + prog.toFixed(1) + '%"></i></div><div class="row between small muted"><span>' + (h.startDate ? C.fmtDate(h.startDate) : '—') + '</span><span>' + (f.matured ? 'matured' : (f.maturityDate ? f.daysLeft + ' days left' : '')) + '</span><span>' + (f.maturityDate ? C.fmtDate(f.maturityDate) : '—') + '</span></div>' +
        (miss.length ? '<div class="warn-t small mt">Add ' + esc(miss.join(', ')) + ' to calculate.</div>' : '') +
        (Math.abs(diff) >= 2 ? '<div class="small muted mt">Receipt says ' + C.fmtINR(+h.maturityAmount, 0) + ' (' + (diff > 0 ? '+' : '') + C.fmtINR(diff, 0) + ' vs calculated: bank day-count / compounding may differ)</div>' : '') +
        (inact ? '<div class="row wrap gap mt fd-acts"><span class="small muted grow">' + (h.fdStatus === 'renewed' ? 'Renewed' : 'Closed') + (h.closedDate ? ' on ' + C.fmtDate(h.closedDate) : '') + ' · not in net worth</span>' + (h.fdStatus === 'renewed' && !h.renewedTo ? '<button type="button" class="btn sm" data-fdact="renewadd" data-fid="' + esc(r.id) + '">+ Add renewed FD</button>' : '') + '<button type="button" class="btn sm ghost" data-fdact="reopen" data-fid="' + esc(r.id) + '">Mark active</button></div>'
          : (f.matured ? '<div class="row wrap gap mt fd-acts"><span class="small muted grow">Matured: still counted in net worth until you close or renew it.</span><button type="button" class="btn sm ghost" data-fdact="closed" data-fid="' + esc(r.id) + '">Mark closed</button><button type="button" class="btn sm" data-fdact="renewed" data-fid="' + esc(r.id) + '">Renewed</button></div>' : '')) + '</div>';
    }
    var seenFd = {};
    x += '<div class="fd-grid">' + list.filter(function (r) { if (seenFd[r.id]) return false; seenFd[r.id] = 1; return true; }).map(fdCard).join('') + '</div>';
    if (matured.length) x += '<button class="btn ghost sm mt" data-act="fdmat">' + (fdShowMatured ? 'Hide' : 'Show') + ' ' + matured.length + ' matured FD' + (matured.length === 1 ? '' : 's') + (fdShowMatured ? '' : ' · still in net worth: mark closed / renewed') + '</button>';
    if (closed.length) {
      var cv = closed.reduce(function (sm, r) { return sm + fdMaturityValue(r.h); }, 0);
      x += ' <button class="btn ghost sm mt" data-act="fdclosed">' + (fdShowClosed ? 'Hide' : 'Show') + ' closed / renewed (' + closed.length + ')</button>';
      if (fdShowClosed) x += '<div class="section-title" style="margin:14px 0 6px">Closed / renewed <span class="muted small">' + closed.length + ' · paid out ' + C.fmtShort(cv) + ' · not counted in net worth</span></div><div class="fd-grid">' + closed.sort(function (a, b) { return String(b.h.closedDate || '').localeCompare(String(a.h.closedDate || '')); }).map(fdCard).join('') + '</div>';
    }
    x += '</div>';
    if (live.length) {
      var byY = {}; live.forEach(function (r) { if (r.m.fd && r.m.fd.maturityDate) { var y = r.m.fd.maturityDate.getFullYear(); byY[y] = (byY[y] || 0) + r.m.fd.maturity; } });
      x += '<div class="card"><h3>Maturity ladder <span class="muted small">maturity value by year</span></h3>' + barsHtml(Object.keys(byY).sort().map(function (y) { return { label: y, value: byY[y], color: 'var(--accent)' }; })) + '</div>';
      var bank = {}; live.forEach(function (r) { var k = r.h.bank || 'Unknown'; bank[k] = (bank[k] || 0) + r.value; });
      var bi = Object.keys(bank).map(function (k, i) { return { label: k, value: bank[k], color: Charts.PALETTE[i % Charts.PALETTE.length] }; }).sort(function (a, b) { return b.value - a.value; });
      x += '<div class="card"><h3>By bank</h3><div class="donut-wrap"><canvas id="fdBank"></canvas>' + legend(bi) + '</div></div>';
    }
    x += '</div><p class="hint">Maturity = P × (1 + r/n)^(n×years), n = 4 for quarterly (the Indian bank default), 12 monthly, 2 half-yearly, 1 yearly; simple interest for payout FDs. Value today = the same formula up to today. When only the maturity amount is known, the rate is worked out from it. Banks may round or count days slightly differently.</p>';
    x += '<button class="fab" data-act="addfd">+</button>';
    el.innerHTML = x;
    var c = $('#fdBank', el); if (c) Charts.donut(c, bi, { size: 120 });
    $$('[data-id]', el).forEach(function (n) { n.onclick = function () { openHolding(n.getAttribute('data-id')); }; });
    $$('[data-act="addfd"]', el).forEach(function (n) { n.onclick = function () { openForm('fd'); }; });
    $$('[data-act="fdmat"]', el).forEach(function (n) { n.onclick = function () { fdShowMatured = !fdShowMatured; render(true); }; });
    $$('[data-act="fdclosed"]', el).forEach(function (n) { n.onclick = function () { fdShowClosed = !fdShowClosed; render(true); }; });
    $$('[data-fdact]', el).forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var a = b.getAttribute('data-fdact'), id = b.getAttribute('data-fid');
        if (a === 'closed') setFdStatus(id, 'closed');
        else if (a === 'renewed') { setFdStatus(id, 'renewed'); openRenewedFd(id); }
        else if (a === 'renewadd') openRenewedFd(id);
        else if (a === 'reopen') setFdStatus(id, '');
      };
    });
  }

  // ---------------- stock-market hero banner (Home only; bundled SVG, no hotlink) ----------------
  function heroBannerHtml() {
    var d = new Date(), open = C.isMarketOpen();
    return '<div class="mkt-hero span2" role="img" aria-label="Stock market chart illustration"><img src="img/market-hero.svg" alt="" class="mkt-hero-img" width="1200" height="360">' +
      '<div class="mkt-hero-txt"><div class="mh-name">Dugar Portfolio</div><div class="mh-sub">Dugar Family Portfolio</div><div class="mh-meta"><span class="mh-dot' + (open ? ' on' : '') + '"></span>' + (open ? 'Market open' : 'Market closed') + ' · ' + esc(d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })) + '</div></div></div>';
  }

  // ---------------- PAN / Aadhaar: extract, review and edit before saving ----------------
  function cleanOcrLine(l) { return String(l || '').replace(/[|\\_~`"“”‘’<>{}\[\]]/g, ' ').replace(/\s{2,}/g, ' ').trim(); }
  function isNameLine(l) { return /^[A-Z][A-Za-z.' ]{2,40}$/.test(l) && !/(INCOME|TAX|DEPARTMENT|GOVT|GOVERNMENT|INDIA|PERMANENT|ACCOUNT|NUMBER|CARD|SIGNATURE|FATHER|NAME|DATE|BIRTH|UNIQUE|AUTHORITY|AADHAAR|ENROL|MALE|FEMALE|DOB|YEAR|ADDRESS|HELP|WWW|VID|ISSUE)/i.test(l) && l.replace(/[^A-Za-z]/g, '').length >= 3; }
  function parseIdDoc(text) {
    var s = String(text || ''), lines = s.split(/\r?\n/).map(cleanOcrLine).filter(Boolean), flat = lines.join(' '), r = parseIdText(s);
    var up = flat.toUpperCase();
    r.kind = /INCOME\s*TAX|PERMANENT\s*ACCOUNT/.test(up) || (r.pan && !r.aadhaar) ? 'pan' : (/AADHAAR|UNIQUE\s*IDENTIFICATION|आधार|ENROL/.test(up) || r.aadhaar ? 'aadhaar' : '');
    // PAN: O/0 and I/1 mix-ups in the number part
    if (!r.pan) { var pm = up.replace(/[^A-Z0-9 ]/g, ' ').match(/\b([A-Z]{5})([0-9OIL]{4})([A-Z])\b/); if (pm) r.pan = pm[1] + pm[2].replace(/O/g, '0').replace(/[IL]/g, '1') + pm[3]; }
    var g = up.match(/\b(FEMALE|MALE|TRANSGENDER)\b|\/\s*(FEMALE|MALE)\b|महिला|पुरुष/); if (g) r.gender = /FEMALE|महिला/.test(g[0]) ? 'Female' : (/TRANS/.test(g[0]) ? 'Transgender' : 'Male');
    var idx = function (re) { for (var i = 0; i < lines.length; i++) if (re.test(lines[i])) return i; return -1; };
    var after = function (i) { if (i < 0) return ''; for (var k = i + 1; k < Math.min(lines.length, i + 4); k++) { var v = lines[k].replace(/[^A-Za-z.' ]/g, ' ').replace(/\s{2,}/g, ' ').trim(); if (isNameLine(v)) return v; } return ''; };
    var inl = function (re) { var m = flat.match(re); return m ? m[1].replace(/[^A-Za-z.' ]/g, ' ').replace(/\s{2,}/g, ' ').trim() : ''; };
    if (r.kind === 'pan') {
      // new PAN: "Name" / "Father's Name" labels; old PAN: name line, father line, then DOB
      r.name = inl(/\bName\s*[:\-]?\s*([A-Z][A-Z .']{2,40})(?=\s+(?:Father|पिता|Date|\d))/) || after(idx(/^(?:नाम\s*\/\s*)?Name\b/i));
      r.father = inl(/Father'?s?\s*Name\s*[:\-]?\s*([A-Z][A-Z .']{2,40})(?=\s+(?:Date|जन्म|\d))/i) || after(idx(/Father/i));
      if (!r.name || !r.father) {
        var gi = idx(/INCOME\s*TAX|GOVT|GOVERNMENT/i), cand = [];
        for (var i = Math.max(0, gi + 1); i < lines.length && cand.length < 3; i++) { var v = lines[i].replace(/[^A-Za-z.' ]/g, ' ').replace(/\s{2,}/g, ' ').trim(); if (/\d{2}[\/\-.]\d{2}[\/\-.]\d{4}/.test(lines[i])) break; if (isNameLine(v) && v === v.toUpperCase()) cand.push(v); }
        if (!r.name && cand[0]) r.name = cand[0]; if (!r.father && cand[1] && cand[1] !== r.name) r.father = cand[1];
      }
    } else if (r.kind === 'aadhaar') {
      // front: name is the English line just above "DOB / Year of Birth"; S/O, D/O, W/O, C/O give the father / guardian
      var di = idx(/(DOB|D\.O\.B|Date of Birth|Year of Birth|YOB|जन्म)/i);
      for (var j = di - 1; j >= Math.max(0, di - 3); j--) { var v2 = lines[j].replace(/[^A-Za-z.' ]/g, ' ').replace(/\s{2,}/g, ' ').trim(); if (isNameLine(v2)) { r.name = v2; break; } }
      var so = flat.match(/\b(S\/O|D\/O|W\/O|C\/O|Son of|Daughter of|Wife of|Care of)\s*[:,]?\s*([A-Z][A-Za-z .']{2,40}?)(?=,|\s{2}|\s\d|$)/i); if (so) { r.father = so[2].trim(); r.relWord = so[1].toUpperCase(); }
      // back: Address: … up to the PIN code
      var am = flat.match(/Address\s*[:\-]?\s*(.{10,260}?\b\d{6}\b)/i);
      if (am) r.address = am[1].replace(/\b(S\/O|D\/O|W\/O|C\/O)\s*[:,]?\s*[A-Za-z .']+,\s*/i, '').replace(/\s{2,}/g, ' ').replace(/\s+,/g, ',').trim();
    }
    var stripLbl = function (v) { return String(v || '').replace(/\s+(date|of birth|birth|father'?s?|name|signature|dob|permanent|account|number|card|gender|male|female)\b.*$/i, '').trim(); };
    r.name = stripLbl(r.name); r.father = stripLbl(r.father);
    if (r.name) r.name = titleCase(r.name); else delete r.name; if (r.father) r.father = titleCase(r.father); else delete r.father;
    return r;
  }
  function maskAadhaar(a) { var d = String(a || '').replace(/\D/g, ''); return d.length === 12 ? 'XXXX XXXX ' + d.slice(-4) : a || ''; }
  function fmtAadhaar(a) { var d = String(a || '').replace(/\D/g, ''); return d ? d.replace(/(\d{4})(?=\d)/g, '$1 ') : ''; }
  // review sheet: every field editable, a tick per field to choose what goes into the profile
  function openIdReview(pid, r, text, file, saveDoc) {
    var p = person(pid); if (!p) return;
    var f = p.profile || {};
    openSheet('Check details · ' + (r.kind === 'pan' ? 'PAN card' : (r.kind === 'aadhaar' ? 'Aadhaar card' : 'ID card')), function (body) {
      var fields = [
        ['fullName', 'Name (as on card)', r.name || '', 'text'],
        ['fatherName', r.relWord && r.relWord !== 'S/O' && r.relWord !== 'D/O' ? 'Guardian / spouse name (' + r.relWord + ')' : 'Father’s name', r.father || '', 'text'],
        ['dob', 'Date of birth', r.dob || '', 'date'],
        ['gender', 'Gender', r.gender || '', 'select'],
        ['pan', 'PAN', r.pan || '', 'text'],
        ['aadhaar', 'Aadhaar number', r.aadhaar || '', 'aadhaar'],
        ['address', 'Address', r.address || '', 'textarea']
      ];
      if (p.entity === 'HUF') fields = fields.filter(function (x) { return x[0] !== 'dob' && x[0] !== 'gender' && x[0] !== 'aadhaar'; });
      var x = '<div class="card soft hint">🔒 Read on this device only, nothing was uploaded. Check each field, correct anything the scanner misread, untick what should not be saved.</div>';
      fields.forEach(function (fd) {
        var k = fd[0], v = fd[2], had = f[k] ? String(f[k]) : '', on = !!v;
        var input;
        if (fd[3] === 'select') input = '<select data-idf="' + k + '"><option value="">—</option>' + ['Male', 'Female', 'Transgender'].map(function (o) { return '<option' + (v === o ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select>';
        else if (fd[3] === 'textarea') input = '<textarea class="short" data-idf="' + k + '">' + esc(v) + '</textarea>';
        else if (fd[3] === 'aadhaar') input = '<div class="row gap"><input type="text" class="grow" data-idf="aadhaar" data-real="' + esc(v) + '" value="' + esc(maskAadhaar(v)) + '" inputmode="numeric" autocomplete="off" readonly><button type="button" class="btn sm ghost" id="aadShow">👁 Show</button></div>';
        else input = '<input type="' + fd[3] + '" data-idf="' + k + '" value="' + esc(v) + '"' + (k === 'pan' ? ' autocapitalize="characters" maxlength="10"' : '') + ' autocomplete="off">';
        x += '<div class="field id-f"><label><input type="checkbox" data-idon="' + k + '"' + (on ? ' checked' : '') + '> ' + esc(fd[1]) + (had && v && had.replace(/\s/g, '') !== String(v).replace(/\s/g, '') ? ' <span class="badge warn">replaces saved</span>' : '') + (!v ? ' <span class="muted small">not found, type it if you like</span>' : '') + '</label>' + input + '</div>';
      });
      x += '<details class="mt"><summary>Text read from the card</summary><div class="pre small">' + esc(String(text || '').slice(0, 2500)) + '</div></details>';
      x += '<div class="sticky-save row gap"><button class="btn ghost grow" id="idDocOnly">Only save the card</button><button class="btn grow" id="idSave">Save to profile</button></div>';
      body.innerHTML = x;
      var ai = $('[data-idf="aadhaar"]', body), shown = false;
      if (ai) {
        $('#aadShow', body).onclick = function () {
          shown = !shown;
          if (shown) { ai.readOnly = false; ai.value = fmtAadhaar(ai.getAttribute('data-real')); this.textContent = '🙈 Hide'; }
          else { ai.setAttribute('data-real', ai.value.replace(/\D/g, '')); ai.value = maskAadhaar(ai.getAttribute('data-real')); ai.readOnly = true; this.textContent = '👁 Show'; }
        };
        ai.addEventListener('input', function () { ai.setAttribute('data-real', ai.value.replace(/\D/g, '')); var cb = $('[data-idon="aadhaar"]', body); if (cb) cb.checked = true; });
      }
      $$('[data-idf]', body).forEach(function (i) { if (i !== ai) i.addEventListener('input', function () { var cb = $('[data-idon="' + i.getAttribute('data-idf') + '"]', body); if (cb) cb.checked = !!i.value.trim(); }); });
      $('#idDocOnly', body).onclick = function () { closeTop(); saveDoc().then(function () { toast('Card saved in Documents › ID proofs'); render(true); }); };
      $('#idSave', body).onclick = function () {
        var out = {};
        $$('[data-idon]', body).forEach(function (cb) { if (!cb.checked) return; var k = cb.getAttribute('data-idon'), i = $('[data-idf="' + k + '"]', body); if (!i) return; out[k] = k === 'aadhaar' ? String(i.getAttribute('data-real') || i.value).replace(/\D/g, '') : i.value.trim(); });
        if (out.pan) { out.pan = out.pan.toUpperCase().replace(/\s/g, ''); if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(out.pan)) return toast('PAN looks wrong (format ABCDE1234F)'); }
        if (out.aadhaar !== undefined && out.aadhaar !== '') { if (out.aadhaar.length !== 12) return toast('Aadhaar must be 12 digits'); out.aadhaar = fmtAadhaar(out.aadhaar); }
        var keys = Object.keys(out).filter(function (k) { return out[k]; });
        if (!keys.length) return toast('Nothing ticked to save');
        p.profile = p.profile || {}; keys.forEach(function (k) { p.profile[k] = out[k]; });
        save(); closeTop();
        saveDoc().then(function () { toast('Profile updated (' + keys.length + ' field' + (keys.length === 1 ? '' : 's') + ') · card saved in Documents › ID proofs'); render(true); var tp = sheetStack[sheetStack.length - 1]; if (tp && tp.refresh) tp.refresh(); });
      };
    }, '', { size: 'form' });
  }

  // ================= 2.7.9: Themes section (Menu › Themes and the top of Settings) =================
  var THEME_KITS = [['auto', 'Default', 'Classic look, light or dark with your phone'], ['mint', 'Mint', 'Light fintech: mint-to-teal cards, charcoal top bar'], ['navy', 'Midnight', 'Navy side menu, green cards, orange chips']];
  function themesPickerHtml() {
    var cur = S.settings.theme || 'auto';
    return '<div class="thp-grid">' + THEME_KITS.map(function (k) {
      return '<button type="button" class="thp thp-' + (k[0] === 'auto' ? 'default' : k[0]) + (cur === k[0] ? ' on' : '') + '" data-thk="' + k[0] + '" aria-pressed="' + (cur === k[0]) + '"><span class="thp-m"><i class="h"></i><i class="c"></i><i class="l1"></i><i class="l2"></i><i class="s"></i></span><b>' + esc(k[1]) + (cur === k[0] ? ' ✓' : '') + '</b><small>' + esc(k[2]) + '</small></button>';
    }).join('') + '</div>';
  }
  function bindThemesPicker(root, after) {
    $$('[data-thk]', root).forEach(function (b) { b.onclick = function () { S.settings.theme = b.getAttribute('data-thk'); save(); applyTheme(); toast(themeInfo(S.settings.theme)[0] === 'auto' ? 'Default theme' : themeInfo(S.settings.theme)[1] + ' theme'); if (after) after(); }; });
  }
  function openThemes() {
    openSheet('🎨 Themes', function (body, entry) {
      function draw() {
        var cur = S.settings.theme || 'auto', other = THEME_KITS.every(function (k) { return k[0] !== cur; });
        body.innerHTML = '<p class="hint" style="margin-top:0">Tap a theme: it changes colours, cards, fonts, the side menu, buttons and icon tiles at once. Saved on this device.</p>' + themesPickerHtml() +
          (other ? '<p class="hint">Now using <b>' + esc(themeInfo(cur)[1]) + '</b>.</p>' : '') + '<button type="button" class="btn ghost block mt" id="thMore">More colour themes & layout…</button>';
        bindThemesPicker(body, function () { draw(); if (tab === 'settings') render(true); });
        $('#thMore', body).onclick = function () { openAppearance(); };
      }
      entry.refresh = draw; draw();
    }, '', { size: 'form' });
  }

  // ================= 2.7.9: side panel ("Shortcuts"): 5 slots on the right edge =================
  // Destinations come from the drawer menu (#tabbar) plus the menu actions below, so the list follows the menu.
  var SP_SLOTS = 5;
  var SP_ACTIONS = [['act:themes', '🎨', 'Themes', 'Themes'], ['act:check', '🩺', 'Check accounts', 'Accounts'], ['act:nottrading', '💤', 'Not trading', 'Not trading'], ['act:newlist', '🆕', 'New listings', 'New listings'], ['act:manage', '👥', 'Manage profiles', 'Profiles']];
  var SET_DEST = { themes: 'act:themes', check: 'act:check', manage: 'act:manage', nottrading: 'act:nottrading', newlist: 'act:newlist' };
  function navDests() {
    var icon = { dashboard: ['🏠', 'Home'] };
    QUICK_TILES.forEach(function (q) { icon[q[0]] = [q[1], q[2]]; });
    var out = $$('#tabbar button[data-tab]').map(function (b) {
      var t = b.getAttribute('data-tab'), sp = b.querySelector('span'), lbl = sp ? sp.textContent.trim() : t, ic = icon[t] || ['•', lbl];
      return { id: 'tab:' + t, icon: ic[0], label: lbl, short: ic[1] };
    });
    SP_ACTIONS.forEach(function (a) { out.push({ id: a[0], icon: a[1], label: a[2], short: a[3] }); });
    return out;
  }
  function destById(id) { return navDests().filter(function (d) { return d.id === id; })[0]; }
  function goDest(id) {
    while (sheetStack.length) closeTop();
    if (drawerIsOverlay()) closeDrawer();
    document.body.classList.remove('sp-open');
    if (/^tab:/.test(id)) return setTab(id.slice(4));
    if (id === 'act:themes') return openThemes();
    if (id === 'act:check') return openAccountsCheck();
    if (id === 'act:manage') return openManageProfiles();
    if (id === 'act:nottrading') return openNotTrading();
    if (id === 'act:newlist') { rpSec = 'newlist'; return setTab('reports'); }
  }
  function spItems() {
    var l = Array.isArray(S.settings.sidePanelItems) ? S.settings.sidePanelItems.slice(0, SP_SLOTS) : [];
    while (l.length < SP_SLOTS) l.push(null);
    return l.map(function (id) { return id && destById(id) ? id : null; });
  }
  function spSet(i, id) { var l = spItems(); l[i] = id || null; S.settings.sidePanelItems = l; save(); renderSidePanel(); refreshSheets(); }
  function pinToPanel(id) {
    var l = spItems(), d = destById(id); if (!d) return;
    if (l.indexOf(id) >= 0) return toast(d.label + ' is already in the side panel');
    var i = l.indexOf(null); if (i < 0) return toast('Side panel is full (5 slots): long-press a slot to replace it');
    spSet(i, id);
    if (!S.settings.sidePanel) { S.settings.sidePanel = true; save(); renderSidePanel(); }
    toast('📌 ' + d.label + ' added to the side panel');
  }
  function pinHtml(id) { return '<span class="pin-btn" role="button" tabindex="0" data-pin="' + esc(id) + '" title="Add to side panel" aria-label="Add to side panel">📌</span>'; }
  function bindPins(root) {
    $$('[data-pin]', root).forEach(function (p) {
      var go = function (e) { e.preventDefault(); e.stopPropagation(); pinToPanel(p.getAttribute('data-pin')); };
      p.onclick = go; p.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') go(e); };
    });
  }
  function spPick(i) {
    var cur = spItems(), opts = navDests().filter(function (d) { return cur.indexOf(d.id) < 0 || cur[i] === d.id; }).map(function (d) { return { label: d.icon + '  ' + d.label, value: d.id, on: cur[i] === d.id }; });
    picker('Shortcut ' + (i + 1) + ' of ' + SP_SLOTS, opts, function (v) { spSet(i, v); });
  }
  function spEdit(i) {
    var d = destById(spItems()[i]); if (!d) return spPick(i);
    picker(d.icon + ' ' + d.label, [{ label: '🔁 Replace with…', value: 'rep' }, { label: '✕ Remove from side panel', value: 'del' }, { label: 'Cancel', value: '' }], function (v) { if (v === 'rep') spPick(i); else if (v === 'del') spSet(i, null); });
  }
  var spEditMode = false;
  function renderSidePanel() {
    var on = !!S.settings.sidePanel;
    document.body.classList.toggle('has-sidepanel', on);
    var box = $('#sidePanel');
    if (!on) { if (box) box.remove(); document.body.classList.remove('sp-open'); return; }
    if (!box) {
      box = document.createElement('aside'); box.id = 'sidePanel'; box.className = 'side-panel'; box.setAttribute('aria-label', 'Shortcuts');
      box.addEventListener('click', function (e) { e.stopPropagation(); }); // the panel redraws itself on tap: keep the outside-tap closer away
      ($('#app') || document.body).appendChild(box);
    }
    var items = spItems();
    var x = '<button type="button" class="sp-tab" id="spTab" aria-label="Shortcuts" aria-expanded="' + document.body.classList.contains('sp-open') + '"><span>⋮</span></button><div class="sp-rail">';
    x += items.map(function (id, i) {
      var d = id && destById(id);
      return d ? '<button type="button" class="sp-slot' + (('tab:' + tab) === id ? ' on' : '') + (spEditMode ? ' editing' : '') + '" data-sp="' + i + '" title="' + esc(d.label) + '"><span class="sp-ic">' + d.icon + '</span><span class="sp-l">' + esc(d.short) + '</span>' + (spEditMode ? '<i class="sp-x">✕</i>' : '') + '</button>'
        : '<button type="button" class="sp-slot empty" data-sp="' + i + '" aria-label="Add shortcut ' + (i + 1) + '"><span class="sp-ic">+</span></button>';
    }).join('');
    x += '<button type="button" class="sp-edit' + (spEditMode ? ' on' : '') + '" id="spEdit" aria-pressed="' + spEditMode + '" title="Edit shortcuts">' + (spEditMode ? '✓' : '✎') + '</button></div>';
    box.innerHTML = x;
    $('#spTab', box).onclick = function () { document.body.classList.toggle('sp-open'); renderSidePanel(); };
    $('#spEdit', box).onclick = function () { spEditMode = !spEditMode; renderSidePanel(); };
    $$('[data-sp]', box).forEach(function (b) {
      var i = +b.getAttribute('data-sp'), t = null, long = false;
      var start = function () { long = false; clearTimeout(t); t = setTimeout(function () { long = true; if (items[i]) spEdit(i); }, 550); };
      var stop = function () { clearTimeout(t); };
      b.addEventListener('touchstart', start, { passive: true }); b.addEventListener('touchend', stop); b.addEventListener('touchmove', stop, { passive: true });
      b.addEventListener('mousedown', start); b.addEventListener('mouseup', stop); b.addEventListener('mouseleave', stop);
      b.addEventListener('contextmenu', function (e) { e.preventDefault(); if (items[i]) { long = true; spEdit(i); } });
      b.onclick = function () { if (long) { long = false; return; } if (!items[i]) return spPick(i); if (spEditMode) return spEdit(i); goDest(items[i]); };
    });
  }
  function initSidePanel() {
    // a pin on every drawer menu item (shown only while the side panel is on)
    $$('#tabbar button[data-tab]').forEach(function (b) { if (!b.querySelector('.pin-btn')) b.insertAdjacentHTML('beforeend', pinHtml('tab:' + b.getAttribute('data-tab'))); });
    bindPins($('#tabbar'));
    document.addEventListener('click', function (e) { if (document.body.classList.contains('sp-open') && e.target.isConnected && !e.target.closest('#sidePanel') && !e.target.closest('.modal-bg')) { document.body.classList.remove('sp-open'); renderSidePanel(); } });
    renderSidePanel();
  }
  function openSidePanelSettings() {
    openSheet('Side panel (shortcuts)', function (body, entry) {
      function draw() {
        var items = spItems();
        var x = '<div class="row between toggle-row"><div><b>Show side panel</b><div class="hint">A slim rail with 5 shortcuts on the right edge: a small pull tab on phones, docked on wide screens.</div></div><label class="switch"><input type="checkbox" id="spOn"' + (S.settings.sidePanel ? ' checked' : '') + '><span></span></label></div>';
        x += '<div class="section-title">Slots</div><div class="mh-list">' + items.map(function (id, i) { var d = id && destById(id); return '<div class="mh-row"><span class="grow"><b>' + (i + 1) + '. ' + (d ? d.icon + ' ' + esc(d.label) : '<span class="muted">Empty</span>') + '</b></span><button type="button" class="btn sm ghost" data-sps="' + i + '">' + (d ? 'Change' : '+ Add') + '</button>' + (d ? '<button type="button" class="btn sm ghost" data-spd="' + i + '">Remove</button>' : '') + '</div>'; }).join('') + '</div>';
        x += '<p class="hint">Also: tap 📌 next to a menu item to put it in the first empty slot; long-press a slot (or tap ✎ on the panel) to replace or remove it.</p>';
        body.innerHTML = x;
        $('#spOn', body).onchange = function () { S.settings.sidePanel = this.checked; save(); renderSidePanel(); render(true); };
        $$('[data-sps]', body).forEach(function (b) { b.onclick = function () { spPick(+b.getAttribute('data-sps')); }; });
        $$('[data-spd]', body).forEach(function (b) { b.onclick = function () { spSet(+b.getAttribute('data-spd'), null); draw(); }; });
      }
      entry.refresh = draw; draw();
    }, '', { size: 'form' });
  }

  // ---------------- boot ----------------
  function boot() {
    load(); applyTheme(); applyLayout(); setTimeout(purgeTrash, 5000);
    var sp = $('#splash'); if (sp) { sp.onclick = function () { hideSplash(true); }; }
    $$('#bottomNav [data-bn]').forEach(function (b) { b.onclick = function () { var t = b.getAttribute('data-bn'); while (sheetStack.length) closeTop(); if (t === 'menu') { if (document.body.classList.contains('drawer-open')) closeDrawer(); else openDrawer(); return; } closeDrawer(); setTab(t); }; });
    var dx = $('#drawerExit'); if (dx) dx.onclick = function () { closeDrawer(); askExit(); };
    if (S.settings.dashAlloc) dashAlloc = S.settings.dashAlloc;
    if (S.settings.heatMode === 'pnl') heatMode = 'pnl';
    if (S.settings.heatScope === 'all') heatScope = 'all';
    $$('#tabbar button').forEach(function (b) { b.onclick = function () { while (sheetStack.length) closeTop(); if (drawerIsOverlay()) closeDrawer(); setTab(b.getAttribute('data-tab')); }; });
    initSidePanel();
    $('#menuBtn').onclick = function () { if (document.body.classList.contains('drawer-open')) closeDrawer(); else openDrawer(); };
    $('#drawerClose').onclick = closeDrawer;
    $('#scrim').onclick = closeDrawer;
    $('#drawerVer').textContent = 'Dugar Portfolio ' + APP_VERSION + (WEB ? ' · web' : '');
    // swipe the drawer closed
    var dx0 = null, drw = $('#drawer');
    drw.addEventListener('touchstart', function (e) { dx0 = e.touches[0].clientX; }, { passive: true });
    drw.addEventListener('touchend', function (e) { if (dx0 !== null && dx0 - ((e.changedTouches[0] || {}).clientX || dx0) > 60 && drawerIsOverlay()) closeDrawer(); dx0 = null; });
    $('#btnRefresh').onclick = function () { if (tab === 'news') { CACHE.news = {}; renderNews($('#main')); } refreshAll({ force: true }); };
    $('#memberChip').onclick = chooseMember;
    if (window.matchMedia) { var mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', applyTheme); }
    setupPTR();
    var wasWide = isWide(), rzT;
    window.addEventListener('resize', function () { clearTimeout(rzT); rzT = setTimeout(function () { var w = isWide(); if (w !== wasWide) { wasWide = w; closeDrawer(); render(true); } else if (tab === 'dashboard' || tab === 'reports') render(true); }, 200); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && (sheetStack.length || $('.modal-bg') || document.body.classList.contains('drawer-open'))) window.__onBack(); });
    var qt = (location.search.match(/[?&]tab=(\w+)/) || [])[1];
    if (qt && /^(dashboard|holdings|stocks|mfs|fds|reports|news|import|settings|family|analysis|profiles|docs|apikeys)$/.test(qt)) tab = qt;
    setTab(tab); renderDrawerScope(); renderInstallTop();
    showAppLock(); // 2.6: optional lock when the app opens (PIN always works, fingerprint optional)
    hideSplash();
    document.addEventListener('click', function (e) { var b = e.target && e.target.closest && e.target.closest('[data-act="unlockkeys"]'); if (b) { e.preventDefault(); unlockKeys(function () { refreshAll({ force: true }); }); } });
    if (/[?&]code=/.test(location.search)) setTimeout(finishDropboxAuth, appLocked ? 0 : 300);
    setupBack();
    setTimeout(notifyDueFds, 2500);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) notifyDueFds(); });
    var du = $('#drawerUpdate'); if (du) du.onclick = function () { if (drawerIsOverlay()) closeDrawer(); if (updateInfo) openUpdateSheet(); else checkForUpdate(true); };
    renderUpdateBadge();
    var lastChk = +(localStorage.getItem('fp_upd_check') || 0);
    setTimeout(function () { checkForUpdate(false); }, 4000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - (+(localStorage.getItem('fp_upd_check') || 0)) > 6 * 3600000) checkForUpdate(false); });
    var stale = !CACHE.lastRefresh || Date.now() - CACHE.lastRefresh > 60000;
    if (stale) refreshAll();
    setTimeout(function () { resolveStockNames().catch(function () { }); }, 3000);
    setInterval(function () {
      updateHeader();
      if (S.settings.autoRefresh && C.isMarketOpen() && !document.hidden) refreshAll();
    }, 60000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && CACHE.lastRefresh && Date.now() - CACHE.lastRefresh > 60000 && (C.isMarketOpen() || Date.now() - CACHE.lastRefresh > 3600000)) refreshAll();
    });
  }
  // ================= 2.7.1: accounts check, broker tags, profile management, undo snapshots =================
  // Broker tags a sub-folder can carry: [canonical source label (matches statement detection), short display name, folder kind]
  var BROKER_TAGS = [['Kotak Securities', 'Kotak', 'demat'], ['ICICI Direct', 'ICICI', 'demat'], ['Mehta Equities', 'Mehta', 'demat'], ['Angel One', 'Angel One', 'demat'], ['Zerodha', 'Zerodha', 'demat'], ['IFA Planet', 'IFA Planet', 'mf'], ['Bank/FD', 'Bank / FD', 'fd'], ['Other', 'Other', 'demat']];
  function brokerTag(b) { var c = C.brokerCanon(b); return BROKER_TAGS.filter(function (t) { return t[0] === c; })[0] || null; }
  function brokerShort(b) { var t = brokerTag(b); if (t) return t[1]; var c = C.brokerCanon(b); return c || ''; }
  // The name shown for a sub-folder under its main name: "Kotak", "ICICI", "Mehta", "IFA Planet"...
  function folderLabel(m, p) {
    p = p || person(m.personId);
    var s = shortFolderName(m, p);
    if (m.broker && s && C.sameSource(s, m.broker)) s = brokerShort(m.broker);
    if (!s || (p && C.personKey(s) === C.personKey(p.name))) s = m.broker ? brokerShort(m.broker) : 'Main account';
    return s;
  }
  function folderPath(m) { var p = person(m.personId); return (p ? p.name + ' › ' : '') + folderLabel(m, p); }
  function isTradable(h) { return h.type === 'stock' || h.type === 'mf'; }
  function srcKey(s) { return C.brokerCanon(s) || ''; }

  // ---- undo snapshots (localStorage fp_state_v1_snaps, last 6 changes) ----
  var SNAP_KEY = STATE_KEY + '_snaps';
  function snapList() { try { return JSON.parse(localStorage.getItem(SNAP_KEY)) || []; } catch (e) { return []; } }
  function snapWrite(list) {
    list = list.slice();
    while (true) {
      try { if (list.length) localStorage.setItem(SNAP_KEY, JSON.stringify(list)); else localStorage.removeItem(SNAP_KEY); return true; }
      catch (e) { if (list.length <= 1) return false; list.shift(); }
    }
  }
  function snapPush(label) {
    var rec = { at: Date.now(), label: label, appVersion: APP_VERSION, docs: [], state: JSON.parse(JSON.stringify(S)) };
    var l = snapList(); l.push(rec); if (l.length > 6) l = l.slice(-6);
    if (!snapWrite(l)) toast('Note: no space left for an undo copy');
    return rec;
  }
  function snapCommit(rec) { var l = snapList(); for (var i = l.length - 1; i >= 0; i--) if (l[i].at === rec.at && l[i].label === rec.label) { l[i] = rec; snapWrite(l); return; } }
  function restoreDocs(docs) {
    if (!window.Vault || !docs || !docs.length) return;
    docs.forEach(function (d) { Vault.getDoc(d.id).then(function (doc) { if (doc) { doc.personId = d.from; delete doc.trashAt; delete doc.trashFrom; Vault.putDoc(doc); } }).catch(function () { }); });
  }
  function undoLast(skipConfirm) {
    var l = snapList(), rec = l[l.length - 1];
    if (!rec) return undoLegacy();
    var go = function () {
      l.pop(); snapWrite(l); restoreDocs(rec.docs);
      var keep = S.settings; S = C.migrate(rec.state); S.settings = keep;
      memberFilter = ''; personFilter = '';
      try { localStorage.removeItem(STATE_KEY + '_pre_org'); } catch (e) { }
      while (sheetStack.length) closeTop();
      refreshAfterOrg('Undone: ' + rec.label);
    };
    if (skipConfirm) go(); else confirmBox('Undo "' + rec.label + '" (' + fmtTime(rec.at) + ')? Names, folders and holdings go back to how they were just before it.', go);
  }
  function toastUndo(msg) {
    var t = $('#toast'); t.innerHTML = '<span>' + esc(msg) + '</span> <button type="button" class="toast-undo">Undo</button>';
    t.classList.add('show', 'has-btn');
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove('show', 'has-btn'); }, 7000);
    $('.toast-undo', t).onclick = function () { clearTimeout(t._h); t.classList.remove('show', 'has-btn'); undoLast(true); };
  }
  function refreshSheets() { sheetStack.forEach(function (e) { if (e.refresh) try { e.refresh(); } catch (er) { } }); }
  // Every structural change goes through here: snapshot first, then change, save, redraw, Undo toast.
  function doChange(label, fn, msg) {
    var rec = snapPush(label);
    var p = fn(rec);
    save(); render(true); renderDrawerScope(); refreshSheets();
    toastUndo(msg || label);
    if (p && p.then) p.then(function () { snapCommit(rec); }, function () { snapCommit(rec); });
    return rec;
  }
  function moveDocs(fromPid, toPid, rec) {
    if (!window.Vault) return Promise.resolve();
    return Vault.listDocs(fromPid).then(function (l) { return Promise.all(l.map(function (d) { rec.docs.push({ id: d.id, from: fromPid }); d.personId = toPid; return Vault.putDoc(d); })); }).catch(function () { });
  }
  // documents of a deleted profile go to a hidden trash for 7 days so Undo can bring them back
  function trashDocs(pid, rec) {
    if (!window.Vault) return Promise.resolve();
    return Vault.listDocs(pid).then(function (l) { return Promise.all(l.map(function (d) { rec.docs.push({ id: d.id, from: pid }); d.personId = '__trash__'; d.trashAt = Date.now(); d.trashFrom = pid; return Vault.putDoc(d); })); }).catch(function () { });
  }
  function purgeTrash() {
    if (!window.Vault) return;
    Vault.listDocs('__trash__').then(function (l) { l.forEach(function (d) { if (Date.now() - (d.trashAt || 0) > 7 * 86400000) Vault.delDoc(d.id); }); }).catch(function () { });
  }

  // ---- operations (no UI) ----
  function retagTo(h, m) { if (isTradable(h) && m && m.broker && C.brokerCanon(m.broker) !== 'Other' && C.brokerCanon(m.broker) !== 'Bank/FD') h.source = C.brokerCanon(m.broker); }
  function uniqueFolderName(m, dstPid, prefix) {
    var lbl = C.personKey(folderLabel(m)), clash = personFolders(dstPid).some(function (o) { return o.id !== m.id && C.personKey(folderLabel(o)) === lbl; });
    if (clash && prefix && C.personKey(m.name).indexOf(C.personKey(prefix)) < 0) m.name = prefix + ' · ' + m.name;
  }
  function opMoveFolder(mid, dstPid) {
    var m = member(mid), src = person(m.personId);
    if (!m || m.personId === dstPid) return;
    if (!m.fromName && src) m.fromName = src.name;
    if (src && C.personKey(m.name) === C.personKey(src.name)) m.name = src.name + (m.broker ? ' · ' + brokerShort(m.broker) : '');
    uniqueFolderName(m, dstPid, src ? src.name : '');
    m.personId = dstPid;
    if (memberFilter === mid) personFilter = '';
  }
  function opRemovePerson(pid, aliasTo) {
    var p = person(pid); if (!p) return;
    var dst = aliasTo && person(aliasTo);
    if (dst) { if (!Array.isArray(dst.aliases)) dst.aliases = []; [p.name].concat(p.aliases || []).forEach(function (a) { if (dst.aliases.indexOf(a) < 0) dst.aliases.push(a); }); }
    S.persons = S.persons.filter(function (o) { return o.id !== pid; });
    if (personFilter === pid) personFilter = '';
  }
  function opDeleteProfile(pid, mode, dstPid, rec) {
    var fs = personFolders(pid), ids = fs.map(function (m) { return m.id; }), p = person(pid);
    if (mode === 'move' && person(dstPid)) {
      fs.forEach(function (m) { opMoveFolder(m.id, dstPid); });
      opRemovePerson(pid, dstPid);
      return moveDocs(pid, dstPid, rec);
    }
    S.holdings = S.holdings.filter(function (h) { return ids.indexOf(h.memberId) < 0; });
    S.members = S.members.filter(function (m) { return ids.indexOf(m.id) < 0; });
    if (ids.indexOf(memberFilter) >= 0) memberFilter = '';
    opRemovePerson(pid);
    return trashDocs(pid, rec);
  }
  function opDeleteFolder(mid, mode, dstMid) {
    var dst = member(dstMid);
    if (mode === 'move' && dst) S.holdings.forEach(function (h) { if (h.memberId === mid) { h.memberId = dstMid; retagTo(h, dst); } });
    else S.holdings = S.holdings.filter(function (h) { return h.memberId !== mid; });
    S.members = S.members.filter(function (m) { return m.id !== mid; });
    if (memberFilter === mid) memberFilter = '';
  }
  function opMoveHoldings(ids, dstMid, retag) {
    var dst = member(dstMid); if (!dst) return 0; var n = 0;
    S.holdings.forEach(function (h) { if (ids.indexOf(h.id) >= 0) { h.memberId = dstMid; if (retag) retagTo(h, dst); n++; } });
    return n;
  }
  function opFolderToProfile(mid, name, entity) {
    var m = member(mid); if (!m) return null;
    var ex = (S.persons || []).filter(function (o) { return C.personKey(o.name) === C.personKey(name); })[0];
    var np = ex || newMainPerson(name); if (entity) np.entity = entity;
    opMoveFolder(mid, np.id);
    return np;
  }
  function opAddProfile(o) {
    var np = newMainPerson(o.name); np.entity = o.entity || C.entityGuess(o.name); if (o.color) np.color = o.color;
    (o.subs || []).forEach(function (t) {
      var used = {}; S.members.forEach(function (x) { used[x.color] = 1; });
      var col = Charts.PALETTE.filter(function (c) { return !used[c]; })[0] || Charts.PALETTE[S.members.length % Charts.PALETTE.length];
      S.members.push({ id: C.uid(), name: np.name + ' · ' + t[1], relation: '', color: col, personId: np.id, kind: t[2], broker: t[0], fromName: np.name });
    });
    return np;
  }
  // holdings of one folder grouped by canonical source ('' = untagged / manual)
  function folderSources(mid) {
    var out = {};
    S.holdings.forEach(function (h) { if (h.memberId !== mid || !isTradable(h)) return; var k = h.source && h.source !== 'Manual' ? srcKey(h.source) : ''; out[k] = (out[k] || 0) + 1; });
    return out;
  }
  function opSplitBySource(mid) {
    var m = member(mid); if (!m) return 0;
    var src = folderSources(mid), keys = Object.keys(src).filter(function (k) { return k; });
    if (keys.length < 2) return 0;
    var keep = m.broker && keys.some(function (k) { return C.sameSource(k, m.broker); }) ? keys.filter(function (k) { return C.sameSource(k, m.broker); })[0] : keys.sort(function (a, b) { return src[b] - src[a]; })[0];
    if (!m.broker) m.broker = keep;
    var p = person(m.personId), made = 0;
    keys.forEach(function (k) {
      if (C.sameSource(k, keep)) return;
      var tgt = personFolders(m.personId).filter(function (o) { return o.id !== mid && C.sameSource(o.broker, k); })[0];
      if (!tgt) {
        var t = brokerTag(k), used = {}; S.members.forEach(function (x) { used[x.color] = 1; });
        tgt = { id: C.uid(), name: (p ? p.name + ' · ' : '') + (t ? t[1] : k), relation: m.relation || '', color: Charts.PALETTE.filter(function (c) { return !used[c]; })[0] || m.color, personId: m.personId, kind: t ? t[2] : C.folderKindGuess(k), broker: t ? t[0] : k, fromName: m.fromName || (p ? p.name : '') };
        S.members.push(tgt); made++;
      }
      S.holdings.forEach(function (h) { if (h.memberId === mid && isTradable(h) && h.source && C.sameSource(h.source, k)) h.memberId = tgt.id; });
    });
    return made || 1;
  }

  // ---- audit for the Accounts check screen ----
  function accountsAudit(withValues) {
    var ps = S.persons || [], out = { persons: [], orphanHoldings: [], orphanFolders: [], issues: 0 };
    var memberIds = {}; S.members.forEach(function (m) { memberIds[m.id] = 1; });
    out.orphanHoldings = S.holdings.filter(function (h) { return !memberIds[h.memberId]; });
    out.orphanFolders = S.members.filter(function (m) { return !person(m.personId); });
    var keyOf = function (p) { return C.personKey(p.name); };
    var hBy = {}; S.holdings.forEach(function (h) { (hBy[h.memberId] = hBy[h.memberId] || []).push(h); });
    ps.forEach(function (p) {
      var pk = keyOf(p), fs = personFolders(p.id), rec = { p: p, folders: [], flags: [], value: 0, candidates: [] };
      var labels = {}; fs.forEach(function (m) { var l = C.personKey(folderLabel(m, p)); labels[l] = (labels[l] || 0) + 1; });
      fs.forEach(function (m) {
        var hs = hBy[m.id] || [], counts = { stock: 0, mf: 0, fd: 0, other: 0 };
        hs.forEach(function (h) { counts[C.viewClass(h)]++; });
        var f = { m: m, label: folderLabel(m, p), counts: counts, n: hs.length, flags: [], sources: folderSources(m.id), value: 0 };
        if (withValues) { f.value = C.summarize(S, ctx(), { memberId: m.id }).value; rec.value += f.value; }
        if (!hs.length) f.flags.push({ k: 'empty', t: 'Empty folder' });
        if (!m.broker && m.kind !== 'other') f.flags.push({ k: 'nobroker', t: 'No broker tag' });
        if (labels[C.personKey(f.label)] > 1) f.flags.push({ k: 'dup', t: 'Duplicate name' });
        var sk = Object.keys(f.sources).filter(function (k) { return k; });
        if (sk.length > 1) f.flags.push({ k: 'mixed', t: 'Holdings from ' + sk.length + ' brokers: ' + sk.map(function (k) { return brokerShort(k) + ' ' + f.sources[k]; }).join(', ') });
        else if (sk.length === 1 && m.broker && !C.sameSource(sk[0], m.broker)) f.flags.push({ k: 'tag', t: 'Holdings tagged ' + brokerShort(sk[0]) + ', folder tag is ' + brokerShort(m.broker), src: sk[0] });
        else if (sk.length === 1 && !m.broker) f.flags.push({ k: 'settag', t: 'Holdings come from ' + brokerShort(sk[0]), src: sk[0] });
        var nk = C.personKey(m.name);
        ps.forEach(function (q) {
          if (q.id === p.id) return; var qk = keyOf(q);
          if (qk.length >= 5 && nk.indexOf(qk) >= 0 && (nk.indexOf(pk) < 0 || (qk.length > pk.length && qk.indexOf(pk) >= 0))) f.flags.push({ k: 'other', t: 'Name looks like ' + q.name, pid: q.id });
        });
        out.issues += f.flags.filter(function (x) { return x.k !== 'settag'; }).length + (f.flags.some(function (x) { return x.k === 'settag'; }) && !f.flags.some(function (x) { return x.k === 'nobroker'; }) ? 1 : 0);
        rec.folders.push(f);
      });
      if (!fs.length) { rec.flags.push({ k: 'nofolder', t: 'No sub-folders yet' }); out.issues++; }
      // entries elsewhere that look like they belong to this main name
      ps.forEach(function (q) {
        if (q.id === p.id) return; var qk = keyOf(q);
        if (qk.indexOf(pk + ' ') === 0 && !(/\bhuf\b/.test(qk) && !/\bhuf\b/.test(pk)) && (C.orgBase(q.name) ? C.personKey(C.orgBase(q.name)) === pk : true)) rec.candidates.push({ kind: 'p', id: q.id, name: q.name, sub: personFolders(q.id).length + ' sub-folder(s) · separate main name' });
        personFolders(q.id).forEach(function (m) {
          var nk = C.personKey(m.name);
          if (pk.length >= 5 && nk.indexOf(pk) >= 0 && (nk.indexOf(qk) < 0 || (pk.length > qk.length && pk.indexOf(qk) >= 0)) && qk.indexOf(pk + ' ') !== 0) rec.candidates.push({ kind: 'f', id: m.id, name: m.name, sub: 'now under ' + q.name + ' · ' + (hBy[m.id] || []).length + ' holdings' });
        });
      });
      out.persons.push(rec);
    });
    out.issues += out.orphanHoldings.length ? 1 : 0;
    out.issues += out.orphanFolders.length;
    return out;
  }
  function issueCount() { try { return accountsAudit(false).issues; } catch (e) { return 0; } }

  // ---- UI: choose a folder (grouped by main name) ----
  function chooseFolder(title, excludeId, cb, extra) {
    var opts = [];
    (S.persons || []).forEach(function (p) {
      var fs = personFolders(p.id).filter(function (m) { return m.id !== excludeId; });
      fs.forEach(function (m) { opts.push({ label: p.name + ' › ' + folderLabel(m, p), sub: (m.broker ? brokerShort(m.broker) : 'no broker tag') + ' · ' + S.holdings.filter(function (h) { return h.memberId === m.id; }).length + ' holdings', value: m.id, dot: p.color }); });
    });
    (extra || []).forEach(function (e) { opts.push(e); });
    if (!opts.length) return toast('No other sub-folder yet. Add one first.');
    picker(title, opts, cb);
  }
  function folderSelectHtml(id, excludeId, sel) {
    return '<select id="' + id + '">' + (S.persons || []).map(function (p) {
      var fs = personFolders(p.id).filter(function (m) { return m.id !== excludeId; });
      return fs.length ? '<optgroup label="' + esc(p.name) + '">' + fs.map(function (m) { return '<option value="' + esc(m.id) + '"' + (m.id === sel ? ' selected' : '') + '>' + esc(p.name + ' › ' + folderLabel(m, p)) + '</option>'; }).join('') + '</optgroup>' : '';
    }).join('') + '</select>';
  }
  function personSelectHtml(id, excludeId, sel) {
    return '<select id="' + id + '">' + (S.persons || []).filter(function (p) { return p.id !== excludeId; }).map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === sel ? ' selected' : '') + '>' + esc(p.name) + (p.entity && p.entity !== 'Individual' ? ' (' + esc(p.entity) + ')' : '') + '</option>'; }).join('') + '</select>';
  }
  function brokerChipsHtml(cur, multi) {
    return '<div class="bk-chips">' + BROKER_TAGS.map(function (t) { var on = multi ? (cur || []).indexOf(t[0]) >= 0 : C.sameSource(cur, t[0]); return '<button type="button" class="bk-chip' + (on ? ' on' : '') + '" data-bk="' + esc(t[0]) + '" aria-pressed="' + on + '">' + esc(t[1]) + '</button>'; }).join('') + '</div>';
  }

  // ---- UI: sub-folder name + broker (rename "Bank" -> "ICICI" in one step) ----
  function editSubFolder(mid) {
    var m = member(mid); if (!m) return;
    var p = person(m.personId), broker = C.brokerCanon(m.broker) || '', lbl0 = folderLabel(m, p), touched = false;
    openSheet('Sub-folder · ' + (p ? p.name : ''), function (body) {
      var tagged = function (b) { return S.holdings.filter(function (h) { return h.memberId === mid && isTradable(h) && (!h.source || h.source === 'Manual' || (m.broker && C.sameSource(h.source, m.broker))) && !(b && C.sameSource(h.source, b)); }).length; };
      function draw() {
        var nRe = broker && !C.sameSource(broker, m.broker || '') ? tagged(broker) : 0;
        var x = fld('Broker / source', brokerChipsHtml(broker));
        x += fld('Name shown under ' + esc(p ? p.name : 'the main name'), inp('sf_name', $('#sf_name', body) ? $('#sf_name', body).value : lbl0, 'text', 'autocomplete="off" placeholder="e.g. Kotak, ICICI, Mehta"'));
        x += '<p class="hint" style="margin-top:-6px">Statements from ' + esc(broker ? brokerShort(broker) : 'this broker') + ' for ' + esc(p ? p.name : 'this name') + ' will update this sub-folder.</p>';
        x += fld('Main name', personSelectHtml('sf_person', '', m.personId));
        if (nRe) x += '<label class="row check-row"><input type="checkbox" id="sf_retag" checked> <span>Re-tag ' + nRe + ' holding' + (nRe > 1 ? 's' : '') + ' here as ' + esc(brokerShort(broker)) + ' <small class="muted">(so the next ' + esc(brokerShort(broker)) + ' statement updates them instead of adding copies)</small></span></label>';
        x += '<button class="btn block" id="sf_save" type="button">Save</button>';
        body.innerHTML = x;
        $('#sf_name', body).oninput = function () { touched = true; };
        $$('[data-bk]', body).forEach(function (b) {
          b.onclick = function () {
            var nb = b.getAttribute('data-bk'), cur = $('#sf_name', body).value.trim();
            if (!touched || !cur || cur === lbl0 || cur === 'Main account' || BROKER_TAGS.some(function (t) { return t[1] === cur; })) { $('#sf_name', body).value = brokerTag(nb) ? brokerTag(nb)[1] : nb; }
            broker = nb; var keep = $('#sf_name', body).value; draw(); $('#sf_name', body).value = keep;
          };
        });
        $('#sf_save', body).onclick = function () {
          var nm = $('#sf_name', body).value.trim().replace(/\s+/g, ' '), dst = $('#sf_person', body).value, retag = $('#sf_retag', body) && $('#sf_retag', body).checked;
          if (!nm) return toast('Enter a name');
          closeTop();
          doChange('Edit sub-folder', function () {
            var dp = person(dst) || p;
            var oldBroker = m.broker;
            if (broker && !C.sameSource(broker, oldBroker || '')) {
              if (retag) S.holdings.forEach(function (h) { if (h.memberId === mid && isTradable(h) && (!h.source || h.source === 'Manual' || (oldBroker && C.sameSource(h.source, oldBroker)))) h.source = C.brokerCanon(broker); });
              m.broker = C.brokerCanon(broker); var t = brokerTag(broker); if (t && (t[2] !== 'demat' || m.kind === 'fd' || m.kind === 'mf')) m.kind = t[2];
            }
            if (dp && dp.id !== m.personId) opMoveFolder(mid, dp.id);
            m.name = dp && C.personKey(nm).indexOf(C.personKey(dp.name)) < 0 ? dp.name + ' · ' + nm : nm;
          }, 'Saved ' + nm);
        };
      }
      draw();
    }, '', { size: 'form' });
  }

  // ---- UI: add a profile ----
  function addProfileForm(onDone) {
    var ent = 'Individual', col = null, subs = [];
    var used = {}; S.persons.forEach(function (o) { used[o.color] = 1; }); col = Charts.PALETTE.filter(function (c) { return !used[c]; })[0] || Charts.PALETTE[0];
    openSheet('Add new profile', function (body) {
      function draw() {
        var nm = $('#ap_name', body) ? $('#ap_name', body).value : '';
        var x = fld('Main name (exact holder name, as on statements)', inp('ap_name', nm, 'text', 'autocomplete="off" placeholder="e.g. Indra Devi Dugar or Rajiv Dugar HUF"'));
        x += fld('Type', '<div class="seg" id="ap_ent">' + [['Individual', 'Individual'], ['HUF', 'HUF'], ['Other', 'Other']].map(function (e) { return '<button type="button" data-v="' + e[0] + '" class="' + (ent === e[0] ? 'on' : '') + '">' + e[1] + '</button>'; }).join('') + '</div>');
        x += fld('Colour', '<div class="swatches">' + Charts.PALETTE.map(function (c) { return '<button type="button" data-c="' + c + '" class="sw' + (col === c ? ' on' : '') + '" style="background:' + c + '" aria-label="colour ' + c + '"></button>'; }).join('') + '</div>');
        x += fld('Sub-folders to create now (optional)', brokerChipsHtml(subs, true));
        x += '<p class="hint" style="margin-top:-6px">' + (subs.length ? 'Creates: ' + subs.map(function (s) { return esc(brokerShort(s)); }).join(', ') + '. ' : '') + 'You can add more later.</p>';
        x += '<button class="btn block" id="ap_save" type="button">Add profile</button>';
        body.innerHTML = x;
        $('#ap_name', body).oninput = function () { if (/\bHUF\b/i.test(this.value) && ent !== 'HUF') { ent = 'HUF'; draw(); var i = $('#ap_name', body); i.focus(); i.setSelectionRange(i.value.length, i.value.length); } };
        $$('#ap_ent [data-v]', body).forEach(function (b) { b.onclick = function () { ent = b.getAttribute('data-v'); draw(); }; });
        $$('[data-c]', body).forEach(function (b) { b.onclick = function () { col = b.getAttribute('data-c'); draw(); }; });
        $$('[data-bk]', body).forEach(function (b) { b.onclick = function () { var k = b.getAttribute('data-bk'), i = subs.indexOf(k); if (i >= 0) subs.splice(i, 1); else subs.push(k); draw(); }; });
        $('#ap_save', body).onclick = function () {
          var n = $('#ap_name', body).value.trim().replace(/\s+/g, ' ');
          if (!n) return toast('Enter the main name');
          var dup = (S.persons || []).filter(function (o) { return C.personKey(o.name) === C.personKey(n); })[0];
          if (dup) return toast('"' + dup.name + '" already exists');
          closeTop();
          var np;
          doChange('Add profile ' + n, function () { np = opAddProfile({ name: n, entity: ent, color: col, subs: subs.map(function (k) { return brokerTag(k); }) }); }, 'Added ' + n + (subs.length ? ' with ' + subs.length + ' sub-folder' + (subs.length > 1 ? 's' : '') : ''));
          if (onDone) onDone(np);
        };
      }
      draw();
    }, '', { size: 'form' });
  }

  // ---- UI: delete profile / sub-folder ----
  function deleteProfileFlow(pid) {
    var p = person(pid); if (!p) return;
    var fs = personFolders(pid), ids = fs.map(function (m) { return m.id; });
    var nh = S.holdings.filter(function (h) { return ids.indexOf(h.memberId) >= 0; }).length;
    var others = (S.persons || []).filter(function (o) { return o.id !== pid; });
    var mode = others.length && (fs.length || nh) ? 'move' : 'all';
    openSheet('Delete profile · ' + p.name, function (body) {
      function draw(nd) {
        var x = '<div class="card soft"><b>' + esc(p.name) + '</b><div class="hint">' + fs.length + ' sub-folder' + (fs.length === 1 ? '' : 's') + ' · ' + nh + ' holding' + (nh === 1 ? '' : 's') + ' · ' + C.fmtINR(C.summarize(S, ctx(), { memberIds: ids }).value, 0) + ' · <span id="dp_docs">' + (nd === undefined ? '…' : nd) + '</span> document(s)</div></div>';
        if (others.length) x += '<label class="radio-card' + (mode === 'move' ? ' on' : '') + '"><input type="radio" name="dp_m" value="move"' + (mode === 'move' ? ' checked' : '') + '> <span class="grow"><b>Move its sub-folders, holdings and documents to</b>' + personSelectHtml('dp_dst', pid, '') + '<small>They become sub-folders there. Future statements with the old name still land in them.</small></span></label>';
        x += '<label class="radio-card danger' + (mode === 'all' ? ' on' : '') + '"><input type="radio" name="dp_m" value="all"' + (mode === 'all' ? ' checked' : '') + '> <span class="grow"><b>Delete everything</b><small>Sub-folders, holdings, profile details and documents.</small></span></label>';
        x += '<p class="hint">A copy is kept first: tap Undo right after, or Menu › Manage profiles › Undo last change.</p>';
        x += '<div class="row gap"><button class="btn ghost grow" id="dp_cancel" type="button">Cancel</button><button class="btn danger grow" id="dp_go" type="button">Delete ' + esc(p.name) + '</button></div>';
        body.innerHTML = x;
        $$('[name=dp_m]', body).forEach(function (r) { r.onchange = function () { mode = r.value; var d = $('#dp_dst', body), v = d && d.value; draw(nd); if (v && $('#dp_dst', body)) $('#dp_dst', body).value = v; }; });
        $('#dp_cancel', body).onclick = function () { closeTop(); };
        $('#dp_go', body).onclick = function () {
          var dst = mode === 'move' && $('#dp_dst', body) ? $('#dp_dst', body).value : '';
          var run = function () { closeTop(); doChange('Delete profile ' + p.name, function (rec) { return opDeleteProfile(pid, mode, dst, rec); }, mode === 'move' ? p.name + ' moved under ' + person(dst).name : p.name + ' deleted'); };
          if (mode === 'all') confirmBox('Delete ' + p.name + ' with ' + nh + ' holdings and all documents?', run); else run();
        };
      }
      draw();
      if (window.Vault) Vault.listDocs(pid).then(function (l) { var s = $('#dp_docs', body); if (s) s.textContent = l.length; }).catch(function () { });
    }, '', { size: 'form' });
  }
  function deleteFolderFlow(mid) {
    var m = member(mid); if (!m) return;
    var p = person(m.personId), nh = S.holdings.filter(function (h) { return h.memberId === mid; }).length, lbl = folderPath(m);
    if (!nh) return confirmBox('Delete empty sub-folder ' + lbl + '?', function () { doChange('Delete sub-folder ' + lbl, function () { opDeleteFolder(mid, 'all'); }, 'Deleted ' + lbl); });
    var mode = S.members.length > 1 ? 'move' : 'all';
    openSheet('Delete sub-folder · ' + folderLabel(m, p), function (body) {
      function draw() {
        var x = '<div class="card soft"><b>' + esc(lbl) + '</b><div class="hint">' + nh + ' holding' + (nh === 1 ? '' : 's') + ' · ' + C.fmtINR(C.summarize(S, ctx(), { memberId: mid }).value, 0) + '</div></div>';
        if (S.members.length > 1) x += '<label class="radio-card' + (mode === 'move' ? ' on' : '') + '"><input type="radio" name="df_m" value="move"' + (mode === 'move' ? ' checked' : '') + '> <span class="grow"><b>Move its holdings to</b>' + folderSelectHtml('df_dst', mid, (personFolders(m.personId).filter(function (o) { return o.id !== mid; })[0] || {}).id) + '<small>Their source tag follows the new sub-folder\'s broker.</small></span></label>';
        x += '<label class="radio-card danger' + (mode === 'all' ? ' on' : '') + '"><input type="radio" name="df_m" value="all"' + (mode === 'all' ? ' checked' : '') + '> <span class="grow"><b>Delete the sub-folder and its holdings</b></span></label>';
        x += '<div class="row gap"><button class="btn ghost grow" id="df_cancel" type="button">Cancel</button><button class="btn danger grow" id="df_go" type="button">Delete sub-folder</button></div>';
        body.innerHTML = x;
        $$('[name=df_m]', body).forEach(function (r) { r.onchange = function () { mode = r.value; draw(); }; });
        $('#df_cancel', body).onclick = function () { closeTop(); };
        $('#df_go', body).onclick = function () {
          var dst = mode === 'move' && $('#df_dst', body) ? $('#df_dst', body).value : '';
          var run = function () { closeTop(); doChange('Delete sub-folder ' + lbl, function () { opDeleteFolder(mid, mode, dst); }, mode === 'move' ? 'Holdings moved to ' + folderPath(member(dst)) : 'Deleted ' + lbl); };
          if (mode === 'all') confirmBox('Delete ' + lbl + ' and its ' + nh + ' holdings?', run); else run();
        };
      }
      draw();
    }, '', { size: 'form' });
  }

  // ---- UI: moves ----
  function afterFolderLeft(srcPid, dstPid) {
    var src = person(srcPid);
    if (src && !personFolders(srcPid).length) setTimeout(function () {
      confirmBox(src.name + ' has no sub-folders now. Remove this empty main name? (Statements with that name will go to ' + (person(dstPid) || {}).name + '.)', function () { opRemovePerson(srcPid, dstPid); moveDocs(srcPid, dstPid, { docs: [] }); refreshAfterOrg('Removed ' + src.name); refreshSheets(); });
    }, 350);
  }
  function moveFolderFlow(mid) {
    var m = member(mid); if (!m) return;
    var from = m.personId;
    chooseMain('Move ' + folderPath(m) + ' to…', m.personId, function (dst) {
      doChange('Move ' + folderLabel(m), function () { opMoveFolder(mid, dst); }, folderLabel(member(mid)) + ' moved under ' + person(dst).name);
      afterFolderLeft(from, dst);
    });
  }
  function folderToProfileFlow(mid) {
    var m = member(mid); if (!m) return;
    var from = m.personId, sugg = m.fromName && !(S.persons || []).some(function (o) { return C.personKey(o.name) === C.personKey(m.fromName); }) ? m.fromName : folderLabel(m);
    renameForm('Make it its own main profile', sugg, 'A main name is created (or the existing one with this exact name is used) and this sub-folder moves under it.', function (n) {
      var np; doChange('Make ' + n + ' a main profile', function () { np = opFolderToProfile(mid, n); }, n + ' is now a main profile');
      afterFolderLeft(from, np ? np.id : '');
    });
  }
  function movePersonFlow(pid) {
    var p = person(pid); if (!p) return;
    chooseMain('Move ' + p.name + ' under…', pid, function (dst) {
      doChange('Move ' + p.name + ' under ' + person(dst).name, function (rec) { var pr = mergePersonInto(pid, dst, rec.docs); return pr; }, p.name + ' is now sub-folder(s) of ' + person(dst).name);
    });
  }
  function moveHoldingsFlow(mid) {
    var m = member(mid); if (!m) return;
    var sel = {};
    openSheet('Move holdings · ' + folderPath(m), function (body, entry) {
      function draw() {
        var hs = S.holdings.filter(function (h) { return h.memberId === mid; });
        var rows = C.summarize(S, ctx(), { memberId: mid }).rows.sort(function (a, b) { return b.value - a.value; });
        var nSel = hs.filter(function (h) { return sel[h.id]; }).length;
        var x = '<label class="row check-row mh-all"><input type="checkbox" id="mh_all"' + (nSel && nSel === hs.length ? ' checked' : '') + '> <span><b>Select all</b> <small class="muted">' + hs.length + ' holdings</small></span></label><div class="mh-list">';
        x += rows.map(function (r) { return '<label class="mh-row"><input type="checkbox" data-mh="' + esc(r.id) + '"' + (sel[r.id] ? ' checked' : '') + '><span class="grow"><b>' + esc(r.type === 'stock' ? C.stockLabel(r.h) : r.name) + '</b><small>' + esc(C.CLASS_LABEL[r.cls] || r.cls) + (r.h.source ? ' · ' + esc(r.h.source) : ' · untagged') + '</small></span><span class="num">' + C.fmtShort(r.value) + '</span></label>'; }).join('') + '</div>';
        x += fld('Move to', folderSelectHtml('mh_dst', mid, (personFolders(m.personId).filter(function (o) { return o.id !== mid; })[0] || {}).id));
        x += '<label class="row check-row"><input type="checkbox" id="mh_retag" checked> <span>Tag them with the new sub-folder\'s broker <small class="muted">(keeps statement sync right)</small></span></label>';
        x += '<div class="sticky-save row"><button class="btn ghost grow" id="mh_cancel" type="button">Cancel</button><button class="btn grow" id="mh_go" type="button"' + (nSel ? '' : ' disabled') + '>Move ' + nSel + '</button></div>';
        var keepDst = $('#mh_dst', body) && $('#mh_dst', body).value;
        body.innerHTML = x;
        if (keepDst) $('#mh_dst', body).value = keepDst;
        $('#mh_all', body).onchange = function () { var on = this.checked; hs.forEach(function (h) { sel[h.id] = on; }); draw(); };
        $$('[data-mh]', body).forEach(function (c) { c.onchange = function () { sel[c.getAttribute('data-mh')] = c.checked; draw(); }; });
        $('#mh_cancel', body).onclick = function () { closeTop(); };
        $('#mh_go', body).onclick = function () {
          var ids = hs.filter(function (h) { return sel[h.id]; }).map(function (h) { return h.id; }), dst = $('#mh_dst', body).value, rt = $('#mh_retag', body).checked;
          if (!ids.length || !dst) return;
          closeTop(); doChange('Move ' + ids.length + ' holdings', function () { opMoveHoldings(ids, dst, rt); }, ids.length + ' moved to ' + folderPath(member(dst)));
        };
      }
      entry.refresh = draw; draw();
    }, '', { size: 'form' });
  }
  function splitFlow(mid) {
    var m = member(mid); if (!m) return;
    var src = folderSources(mid), ks = Object.keys(src).filter(function (k) { return k; });
    if (ks.length < 2) return toast('All holdings here come from one broker');
    confirmBox('Split ' + folderPath(m) + ' into one sub-folder per broker (' + ks.map(function (k) { return brokerShort(k) + ' ' + src[k]; }).join(', ') + ')?', function () {
      doChange('Split ' + folderLabel(m) + ' by broker', function () { opSplitBySource(mid); }, 'Split into ' + ks.map(brokerShort).join(', '));
    });
  }
  function reassignOrphansFlow(ids) {
    chooseFolder('Put ' + ids.length + ' holding' + (ids.length > 1 ? 's' : '') + ' without folder into…', '', function (dst) {
      doChange('Reassign ' + ids.length + ' holdings', function () { opMoveHoldings(ids, dst, false); }, ids.length + ' moved to ' + folderPath(member(dst)));
    });
  }

  // ---- Accounts check screen ----
  function openAccountsCheck(focusPid) {
    var onlyIssues = false, firstPid = focusPid || '';
    openSheet('Check accounts', function (body, entry) {
      function draw() {
        var A0 = accountsAudit(true);
        var x = '<div class="ac-sum card soft"><div><b>' + (S.persons || []).length + '</b><small>main names</small></div><div><b>' + S.members.length + '</b><small>sub-folders</small></div><div><b>' + S.holdings.length + '</b><small>holdings</small></div><div class="' + (A0.issues ? 'warn-t' : 'gain') + '"><b>' + A0.issues + '</b><small>to check</small></div></div>';
        x += '<div class="row wrap gap ac-tools"><button type="button" class="chip' + (onlyIssues ? ' on' : '') + '" id="ac_only">Only with issues</button><button type="button" class="btn sm ghost" id="ac_manage">👥 Manage profiles</button>' + (snapList().length ? '<button type="button" class="btn sm ghost" id="ac_undo">↩ Undo last change</button>' : '') + '</div>';
        if (A0.orphanHoldings.length) {
          var ov = C.summarize({ members: S.members, holdings: A0.orphanHoldings }, ctx(), {});
          x += '<div class="card ac-warn"><h3>⚠ Holdings without a folder <span class="badge warn">' + A0.orphanHoldings.length + '</span></h3><p class="hint">Their sub-folder was deleted or never existed, so they are counted in Whole family but shown under no name. ' + C.fmtINR(ov.value, 0) + ' in total.</p>' +
            ov.rows.slice(0, 12).map(function (r) { return '<div class="ac-h"><span class="grow"><b>' + esc(r.type === 'stock' ? C.stockLabel(r.h) : r.name) + '</b><small>' + esc(C.CLASS_LABEL[r.cls] || r.cls) + (r.h.source ? ' · ' + esc(r.h.source) : '') + '</small></span><span class="num">' + C.fmtShort(r.value) + '</span><button type="button" class="btn sm ghost" data-orph1="' + esc(r.id) + '">Move</button></div>'; }).join('') +
            '<button type="button" class="btn sm block mt" id="ac_orph">Reassign all ' + A0.orphanHoldings.length + ' to a sub-folder…</button></div>';
        }
        if (A0.orphanFolders.length) x += '<div class="card ac-warn"><h3>⚠ Sub-folders without a main name</h3>' + A0.orphanFolders.map(function (m) { return '<div class="ac-h"><span class="grow"><b>' + esc(m.name) + '</b></span><button type="button" class="btn sm ghost" data-acmove="' + esc(m.id) + '">Assign…</button></div>'; }).join('') + '</div>';
        var list = A0.persons.slice();
        if (firstPid) list.sort(function (a, b) { return (b.p.id === firstPid) - (a.p.id === firstPid); });
        list.forEach(function (rec) {
          var p = rec.p, bad = rec.flags.length + rec.folders.reduce(function (s, f) { return s + f.flags.length; }, 0);
          if (onlyIssues && !bad && !rec.candidates.length) return;
          x += '<div class="card ac-p" id="ac_p_' + esc(p.id) + '"><div class="ac-ph"><i class="dot" style="background:' + esc(p.color || '#999') + '"></i><b class="grow">' + esc(p.name) + entityBadge(p) + '</b><span class="num"><b>' + C.fmtShort(rec.value) + '</b></span><button type="button" class="btn sm ghost" data-pact="' + esc(p.id) + '" aria-label="Options for ' + esc(p.name) + '">⋯</button></div>';
          rec.flags.forEach(function (fl) { x += '<div class="ac-flag warn">⚠ ' + esc(fl.t) + ' <button type="button" class="btn sm ghost" data-addsub2="' + esc(p.id) + '">+ Sub-folder</button></div>'; });
          rec.folders.forEach(function (f) {
            var m = f.m, c = f.counts, parts = [['stock', 'Stocks'], ['mf', 'MF'], ['fd', 'FD'], ['other', 'Other']].filter(function (k) { return c[k[0]]; }).map(function (k) { return k[1] + ' ' + c[k[0]]; });
            x += '<div class="ac-f' + (f.flags.length ? ' has-flag' : '') + '"><div class="ac-fh"><span class="ds-tree">└</span><b class="grow">' + esc(f.label) + '</b>' + (m.broker ? '<span class="ac-tag">' + esc(brokerShort(m.broker)) + '</span>' : '<span class="ac-tag warn">no broker</span>') + '<span class="num">' + C.fmtShort(f.value) + '</span></div>';
            x += '<div class="ac-fs">' + (parts.length ? parts.join(' · ') : '0 holdings') + ' · ' + (m.lastImport ? 'last import ' + fmtDay(m.lastImport) : 'no import yet') + (C.personKey(m.name) !== C.personKey(f.label) && C.personKey(shortFolderName(m, p)) !== C.personKey(f.label) ? ' · <span class="muted">' + esc(m.name) + '</span>' : '') + '</div>';
            if (f.flags.length) x += '<div class="ac-flags">' + f.flags.map(function (fl) {
              var act = '';
              if (fl.k === 'mixed') act = '<button type="button" class="btn sm" data-acsplit="' + esc(m.id) + '">Split by broker</button>';
              else if (fl.k === 'tag' || fl.k === 'settag') act = '<button type="button" class="btn sm" data-acsettag="' + esc(m.id) + '|' + esc(fl.src) + '">Tag as ' + esc(brokerShort(fl.src)) + '</button>';
              else if (fl.k === 'other') act = '<button type="button" class="btn sm" data-acto="' + esc(m.id) + '|' + esc(fl.pid) + '">Move to ' + esc((person(fl.pid) || {}).name || '') + '</button>';
              else if (fl.k === 'empty') act = '<button type="button" class="btn sm ghost" data-acdel="' + esc(m.id) + '">Delete</button>';
              else if (fl.k === 'nobroker' || fl.k === 'dup') act = '<button type="button" class="btn sm ghost" data-acedit="' + esc(m.id) + '">Set broker / name</button>';
              return '<div class="ac-flag ' + (fl.k === 'settag' ? 'info' : 'warn') + '"><span class="grow">' + (fl.k === 'settag' ? 'ℹ ' : '⚠ ') + esc(fl.t) + '</span>' + act + '</div>';
            }).join('') + '</div>';
            x += '<div class="ac-act"><button type="button" class="btn sm ghost" data-acedit="' + esc(m.id) + '">✎ Name / broker</button><button type="button" class="btn sm ghost" data-acmove="' + esc(m.id) + '">⤴ Move</button><button type="button" class="btn sm ghost" data-fact="' + esc(m.id) + '" aria-label="More options for ' + esc(f.label) + '">⋯</button></div></div>';
          });
          if (rec.candidates.length) x += '<div class="ac-cand"><div class="ac-cand-h">Not yet linked: entries that look like they belong to ' + esc(p.name) + '</div>' + rec.candidates.map(function (cd) { return '<div class="ac-h"><span class="grow"><b>' + esc(cd.name) + '</b><small>' + esc(cd.sub) + '</small></span><button type="button" class="btn sm" data-aclink="' + cd.kind + '|' + esc(cd.id) + '|' + esc(p.id) + '">Move here</button></div>'; }).join('') + '</div>';
          x += '<button type="button" class="ds-addsub" data-addsub2="' + esc(p.id) + '">+ Sub-folder for ' + esc(p.name) + '</button></div>';
        });
        body.innerHTML = x;
        var on = function (sel, fn) { $$(sel, body).forEach(function (b) { b.onclick = function () { fn(b); }; }); };
        $('#ac_only', body).onclick = function () { onlyIssues = !onlyIssues; draw(); };
        $('#ac_manage', body).onclick = function () { openManageProfiles(); };
        if ($('#ac_undo', body)) $('#ac_undo', body).onclick = function () { undoLast(); };
        if ($('#ac_orph', body)) $('#ac_orph', body).onclick = function () { reassignOrphansFlow(A0.orphanHoldings.map(function (h) { return h.id; })); };
        on('[data-orph1]', function (b) { reassignOrphansFlow([b.getAttribute('data-orph1')]); });
        on('[data-pact]', function (b) { scopeActions('p:' + b.getAttribute('data-pact')); });
        on('[data-fact]', function (b) { scopeActions('f:' + b.getAttribute('data-fact')); });
        on('[data-acedit]', function (b) { editSubFolder(b.getAttribute('data-acedit')); });
        on('[data-acmove]', function (b) { moveFolderFlow(b.getAttribute('data-acmove')); });
        on('[data-achold]', function (b) { moveHoldingsFlow(b.getAttribute('data-achold')); });
        on('[data-acsplit]', function (b) { splitFlow(b.getAttribute('data-acsplit')); });
        on('[data-acdel]', function (b) { deleteFolderFlow(b.getAttribute('data-acdel')); });
        on('[data-addsub2]', function (b) { addSubFolderQuick(b.getAttribute('data-addsub2')); });
        on('[data-acsettag]', function (b) {
          var v = b.getAttribute('data-acsettag').split('|'), m = member(v[0]);
          doChange('Tag ' + folderLabel(m) + ' as ' + brokerShort(v[1]), function () { var p = person(m.personId), wasLbl = folderLabel(m, p); m.broker = C.brokerCanon(v[1]); var t = brokerTag(v[1]); if (t) m.kind = t[2]; if (wasLbl === 'Main account' || (p && C.personKey(shortFolderName(m, p)) === C.personKey(p.name))) m.name = (p ? p.name + ' · ' : '') + brokerShort(v[1]); }, folderLabel(m) + ' tagged ' + brokerShort(v[1]));
        });
        on('[data-acto]', function (b) { var v = b.getAttribute('data-acto').split('|'), m = member(v[0]), from = m.personId; doChange('Move ' + folderLabel(m), function () { opMoveFolder(v[0], v[1]); }, 'Moved to ' + person(v[1]).name); afterFolderLeft(from, v[1]); });
        on('[data-aclink]', function (b) {
          var v = b.getAttribute('data-aclink').split('|');
          if (v[0] === 'p') { var q = person(v[1]); doChange('Move ' + q.name + ' under ' + person(v[2]).name, function (rec) { return mergePersonInto(v[1], v[2], rec.docs); }, q.name + ' is now under ' + person(v[2]).name); }
          else { var m = member(v[1]), from = m.personId; doChange('Move ' + m.name, function () { opMoveFolder(v[1], v[2]); }, 'Moved under ' + person(v[2]).name); afterFolderLeft(from, v[2]); }
        });
        if (focusPid) { var el = $('#ac_p_' + focusPid, body); focusPid = ''; if (el && el.scrollIntoView) setTimeout(function () { try { el.scrollIntoView({ block: 'start' }); } catch (e) { } }, 30); }
      }
      entry.refresh = draw; draw();
    }, '', { size: 'wide' });
  }
  function addSubFolderQuick(pid) {
    var p = person(pid); if (!p) return;
    picker('New sub-folder for ' + p.name, BROKER_TAGS.map(function (t) { return { label: t[1], sub: t[0] === 'Other' ? 'Any other broker / account' : t[0], value: t[0] }; }).concat([{ label: '⚙ More options (type, colour, custom broker)…', value: '__form' }]), function (v) {
      if (v === '__form') return memberForm(null, null, pid);
      var t = brokerTag(v);
      doChange('Add sub-folder ' + t[1], function () {
        var used = {}; S.members.forEach(function (x) { used[x.color] = 1; });
        S.members.push({ id: C.uid(), name: p.name + ' · ' + t[1], relation: p.relation || '', color: Charts.PALETTE.filter(function (c) { return !used[c]; })[0] || p.color, personId: pid, kind: t[2], broker: t[0], fromName: p.name });
        delete p.suggested;
      }, 'Added ' + p.name + ' › ' + t[1]);
    });
  }

  // ---- Manage profiles screen ----
  function openManageProfiles() {
    openSheet('Manage profiles', function (body, entry) {
      function draw() {
        var nIss = issueCount();
        var x = '<div class="row wrap gap mp-tools"><button type="button" class="btn sm" id="mp_add">+ Add new profile</button><button type="button" class="btn sm ghost" id="mp_check">🩺 Check accounts' + (nIss ? ' <b class="mp-badge">' + nIss + '</b>' : '') + '</button>' + (snapList().length ? '<button type="button" class="btn sm ghost" id="mp_undo">↩ Undo last change</button>' : '') + '</div>';
        x += '<p class="hint">Main names in menu order. ⋯ for rename, move, delete. In the menu, long-press any name for the same options.</p>';
        (S.persons || []).forEach(function (p, i) {
          var fs = personFolders(p.id), v = C.summarize(S, ctx(), { memberIds: fs.map(function (m) { return m.id; }) }).value;
          x += '<div class="card mp-p"><div class="mp-ph"><div class="avatar" style="background:' + esc(p.color || '#999') + '">' + esc(initials(p.name)) + '</div><div class="grow"><div class="li-title">' + esc(p.name) + entityBadge(p) + '</div><div class="li-sub">' + fs.length + ' sub-folder' + (fs.length === 1 ? '' : 's') + ' · ' + C.fmtShort(v) + '</div></div>' +
            '<button type="button" class="btn sm ghost" data-mpmv="' + esc(p.id) + ':-1"' + (i > 0 ? '' : ' disabled') + ' aria-label="Move ' + esc(p.name) + ' up">↑</button><button type="button" class="btn sm ghost" data-mpmv="' + esc(p.id) + ':1"' + (i < S.persons.length - 1 ? '' : ' disabled') + ' aria-label="Move ' + esc(p.name) + ' down">↓</button><button type="button" class="btn sm ghost" data-pact="' + esc(p.id) + '" aria-label="Options for ' + esc(p.name) + '">⋯</button></div>';
          x += '<div class="mp-subs">' + fs.map(function (m) { var n = S.holdings.filter(function (h) { return h.memberId === m.id; }).length; return '<div class="mp-f"><span class="ds-tree">└</span><button type="button" class="mp-fn grow" data-acedit="' + esc(m.id) + '"><b>' + esc(folderLabel(m, p)) + '</b><small>' + (m.broker ? esc(brokerShort(m.broker)) : '<span class="warn-t">no broker tag</span>') + ' · ' + n + ' holding' + (n === 1 ? '' : 's') + '</small></button><button type="button" class="btn sm ghost" data-fact="' + esc(m.id) + '" aria-label="Options for ' + esc(folderLabel(m, p)) + '">⋯</button></div>'; }).join('') + (fs.length ? '' : '<div class="hint">No sub-folders yet.</div>') + '</div>';
          x += '<div class="mp-act"><button type="button" class="btn sm ghost" data-addsub2="' + esc(p.id) + '">+ Sub-folder</button><button type="button" class="btn sm ghost" data-mpmove="' + esc(p.id) + '">⤵ Move under…</button><button type="button" class="btn sm ghost danger-t" data-mpdel="' + esc(p.id) + '">🗑 Delete</button></div></div>';
        });
        body.innerHTML = x;
        var on = function (sel, fn) { $$(sel, body).forEach(function (b) { b.onclick = function () { fn(b); }; }); };
        $('#mp_add', body).onclick = function () { addProfileForm(); };
        $('#mp_check', body).onclick = function () { openAccountsCheck(); };
        if ($('#mp_undo', body)) $('#mp_undo', body).onclick = function () { undoLast(); };
        on('[data-mpmv]', function (b) { var v = b.getAttribute('data-mpmv').split(':'); movePerson(v[0], +v[1]); draw(); });
        on('[data-pact]', function (b) { scopeActions('p:' + b.getAttribute('data-pact')); });
        on('[data-fact]', function (b) { scopeActions('f:' + b.getAttribute('data-fact')); });
        on('[data-acedit]', function (b) { editSubFolder(b.getAttribute('data-acedit')); });
        on('[data-addsub2]', function (b) { addSubFolderQuick(b.getAttribute('data-addsub2')); });
        on('[data-mpmove]', function (b) { movePersonFlow(b.getAttribute('data-mpmove')); });
        on('[data-mpdel]', function (b) { deleteProfileFlow(b.getAttribute('data-mpdel')); });
      }
      entry.refresh = draw; draw();
    }, '', { size: 'wide' });
  }

  window.__app = { secure: function () { return window.Secure; }, live: function () { return LIVE; }, setCls: function (c) { setClsFilter(c); }, sectorOf: function (ys, sym) { return sectorOf(ys, sym); }, appLocked: function () { return appLocked; }, unlockKeys: function (cb) { unlockKeys(cb); }, state: function () { return S; }, openForm: function (t, h) { openForm(t, h); }, refreshAll: refreshAll, httpGet: httpGet, exchangeQuote: exchangeQuote, EX: EX, setScope: setScope, setTab: function (t) { setTab(t); }, openProfile: function (id) { openProfile(id); }, openSyncPreview: openSyncPreview, openPreview: function (r) { openPreview(r); }, openStockSheet: function (id, o) { openStockSheet(id, o); }, setHoldView: function (v) { S.settings.holdView = v; render(); }, cache: function () { return CACHE; } };
  Object.assign(window.__app, { openAccountsCheck: function (pid) { openAccountsCheck(pid); }, openManageProfiles: function () { openManageProfiles(); }, addProfile: function () { addProfileForm(); }, audit: function () { return accountsAudit(true); }, undoLast: function (q) { undoLast(q); }, snaps: function () { return snapList().map(function (r) { return r.label; }); }, editSubFolder: function (id) { editSubFolder(id); }, deleteProfile: function (id) { deleteProfileFlow(id); }, deleteFolder: function (id) { deleteFolderFlow(id); }, moveHoldings: function (id) { moveHoldingsFlow(id); }, folderLabel: function (id) { return folderLabel(member(id)); } });
  Object.assign(window.__app, { openNotTrading: function () { openNotTrading(); }, openRenewedFd: function (id) { openRenewedFd(id); }, goDest: function (id) { goDest(id); }, pinToPanel: function (id) { pinToPanel(id); }, navDests: function () { return navDests(); } });
  Object.assign(window.__app, { openOrganise: function () { openOrganise(); }, scopeActions: function (v) { scopeActions(v); }, undoOrganise: function () { undoLast(); }, openAppearance: function () { openAppearance(); }, suggestions: function () { return organiseSuggestions(); }, drawerEdit: function (on) { drawerEdit = !!on; renderDrawerScope(); } });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();

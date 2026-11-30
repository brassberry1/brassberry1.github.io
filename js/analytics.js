/* Dugar Portfolio - analytics (pure functions, no DOM): reports, insights, events, shareholding, XIRR, treemap.
 * Browser: window.Analytics. Node: module.exports. Depends on Core (window.Core / require('./core.js')). */
(function (root) {
  'use strict';
  var C = root.Core || (typeof require !== 'undefined' ? require('./core.js') : null);
  var DAY = 86400000;
  function fin(v) { return typeof v === 'number' && isFinite(v); }


  // ---------- period references (IST): start of this calendar year and of this calendar quarter ----------
  function monthKeyIST(ms) { var d = new Date(ms + 5.5 * 3600000 + 12 * 3600000); return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2); }
  function periodRefs(now) {
    var d = new Date((now || Date.now()) + 5.5 * 3600000), y = d.getUTCFullYear(), m = d.getUTCMonth(), q = Math.floor(m / 3);
    var qm = q * 3 - 1, qy = y; if (qm < 0) { qm = 11; qy = y - 1; }
    return {
      year: y, quarter: q + 1,
      yeKey: String(y), qeKey: y + 'Q' + (q + 1),
      yeMonth: (y - 1) + '-12', qeMonth: qy + '-' + ('0' + (qm + 1)).slice(-2),
      yStart: Date.UTC(y, 0, 1) - 5.5 * 3600000, qStart: Date.UTC(y, q * 3, 1) - 5.5 * 3600000
    };
  }

  // ---------- Yahoo v7 spark (range=max&interval=1mo): all-time high/low on monthly closes ----------
  // Shape: { spark: { result: [ { symbol, response: [ { meta, timestamp:[..], indicators:{quote:[{close:[..]}]} } ] } ] } }
  function parseSparkStats(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json, out = {};
    var res = (j && j.spark && j.spark.result) || [];
    res.forEach(function (r) {
      var c = r.response && r.response[0]; if (!c) return;
      var m = c.meta || {}, ts = c.timestamp || [];
      var cl = (c.indicators && c.indicators.quote && c.indicators.quote[0] && c.indicators.quote[0].close) || [];
      var hi = -Infinity, lo = Infinity, hiT = 0, loT = 0;
      for (var i = 0; i < cl.length; i++) {
        var v = cl[i]; if (!fin(v) || v <= 0) continue;
        if (v > hi) { hi = v; hiT = ts[i]; }
        if (v < lo) { lo = v; loT = ts[i]; }
      }
      var s = {
        symbol: r.symbol, high52: m.fiftyTwoWeekHigh, low52: m.fiftyTwoWeekLow,
        athClose: hi > -Infinity ? hi : NaN, atlClose: lo < Infinity ? lo : NaN,
        athDate: hiT ? hiT * 1000 : 0, atlDate: loT ? loT * 1000 : 0,
        firstTrade: m.firstTradeDate ? m.firstTradeDate * 1000 : 0, price: m.regularMarketPrice
      };
      // monthly closes miss intraday extremes: widen with the 52-week range
      s.ath = Math.max(fin(s.athClose) ? s.athClose : -Infinity, fin(s.high52) ? s.high52 : -Infinity);
      s.atl = Math.min(fin(s.atlClose) ? s.atlClose : Infinity, fin(s.low52) ? s.low52 : Infinity);
      if (!isFinite(s.ath)) s.ath = NaN; if (!isFinite(s.atl)) s.atl = NaN;
      if (fin(s.high52) && s.high52 >= s.athClose) s.athDate = 0; // within the last year (exact day unknown)
      if (fin(s.low52) && s.low52 <= s.atlClose) s.atlDate = 0;
      // closes at the start of this calendar year / quarter (monthly bar of the month before) for YTD / QTD returns
      var ref = periodRefs();
      for (var k = 0; k < cl.length; k++) {
        if (!fin(cl[k]) || cl[k] <= 0 || !ts[k]) continue;
        var mk = monthKeyIST(ts[k] * 1000);
        if (mk === ref.yeMonth) s.yeClose = cl[k];
        if (mk === ref.qeMonth) s.qeClose = cl[k];
      }
      s.yeKey = ref.yeKey; s.qeKey = ref.qeKey;
      // 2.7.9: first monthly close (approximate listing price) and the close one bar before the latest (1-month return)
      var valid = [];
      for (var v2 = 0; v2 < cl.length; v2++) if (fin(cl[v2]) && cl[v2] > 0) valid.push(cl[v2]);
      s.listClose = valid.length ? valid[0] : NaN;
      s.m1Close = valid.length >= 2 ? valid[valid.length - 2] : NaN;
      out[r.symbol] = s;
    });
    return out;
  }

  // ---------- per-stock aggregation across portfolios ----------
  // rows: Core.summarize(...).rows ; quotes: CACHE.quotes ; stats: CACHE.stats
  function aggregateStocks(rows, quotes, stats) {
    var by = {}, list = [];
    (rows || []).forEach(function (r) {
      if (r.type !== 'stock') return;
      var ys = C.yahooSymbol(r.h.symbol, r.h.exchange);
      var a = by[ys];
      if (!a) {
        var q = (quotes || {})[ys] || {}, st = (stats || {})[ys] || {};
        a = by[ys] = {
          ys: ys, symbol: r.h.symbol, label: C.stockLabel(r.h), isin: r.h.isin || '', exchange: r.h.exchange || 'NSE', name: r.name, qty: 0, invested: 0, value: 0, pnl: 0, dayChange: 0, cost: 0,
          price: r.m.price, prevClose: r.m.prevClose, hasPrice: r.m.hasPrice, priceSource: r.m.priceSource,
          dayPct: r.m.hasPrice ? r.dayChangePct : NaN,
          dayHigh: q.dayHigh, dayLow: q.dayLow, volume: q.volume,
          high52: fin(q.high52) ? q.high52 : st.high52, low52: fin(q.low52) ? q.low52 : st.low52,
          ath: st.ath, atl: st.atl, athDate: st.athDate, atlDate: st.atlDate, athClose: st.athClose,
          members: [], memberIds: [], rowIds: [], short: false
        };
        list.push(a);
      }
      a.qty += (+r.h.qty || 0) * (r.h.position === 'short' ? -1 : 1);
      a.invested += r.invested; a.value += r.value; a.pnl += r.pnl; a.dayChange += r.dayChange; a.cost += r.m.exposure || 0;
      if (r.h.position === 'short') a.short = true;
      if (a.memberIds.indexOf(r.memberId) < 0) { a.memberIds.push(r.memberId); a.members.push(r.member); }
      a.rowIds.push(r.id);
    });
    list.forEach(function (a) {
      a.pnlPct = a.cost ? a.pnl / a.cost * 100 : 0;
      var p = a.price;
      // if today's price is outside the cached ATH/ATL (new high today) extend them
      if (fin(p)) {
        if (fin(a.dayHigh) && (!fin(a.ath) || a.dayHigh > a.ath)) { a.ath = a.dayHigh; a.athDate = Date.now(); }
        if (fin(a.dayLow) && a.dayLow > 0 && (!fin(a.atl) || a.dayLow < a.atl)) { a.atl = a.dayLow; a.atlDate = Date.now(); }
      }
      a.fromAth = fin(p) && fin(a.ath) && a.ath ? (p - a.ath) / a.ath * 100 : NaN;
      a.fromAtl = fin(p) && fin(a.atl) && a.atl ? (p - a.atl) / a.atl * 100 : NaN;
      a.from52h = fin(p) && fin(a.high52) && a.high52 ? (p - a.high52) / a.high52 * 100 : NaN;
      a.from52l = fin(p) && fin(a.low52) && a.low52 ? (p - a.low52) / a.low52 * 100 : NaN;
      a.rangePos = fin(p) && fin(a.high52) && fin(a.low52) && a.high52 > a.low52 ? (p - a.low52) / (a.high52 - a.low52) * 100 : NaN;
      a.dayRangePos = fin(p) && fin(a.dayHigh) && fin(a.dayLow) && a.dayHigh > a.dayLow ? (p - a.dayLow) / (a.dayHigh - a.dayLow) * 100 : NaN;
      a.turnover = fin(a.volume) && fin(p) ? a.volume * p : NaN;
    });
    return list;
  }

  function topBy(list, key, dir, n, filt) {
    var l = list.filter(function (a) { return fin(a[key]) && (!filt || filt(a)); });
    l.sort(function (x, y) { return dir === 'asc' ? x[key] - y[key] : y[key] - x[key]; });
    return n ? l.slice(0, n) : l;
  }

  var NEAR = 5; // % band for "near 52w / all-time high or low"
  function buildReports(rows, quotes, stats, n) {
    n = n || 15;
    var agg = aggregateStocks(rows, quotes, stats);
    var priced = function (a) { return a.hasPrice && a.priceSource !== 'cost'; };
    var R = {
      stocks: agg,
      gainers: topBy(agg, 'dayPct', 'desc', n, function (a) { return priced(a) && a.dayPct > 0; }),
      losers: topBy(agg, 'dayPct', 'asc', n, function (a) { return priced(a) && a.dayPct < 0; }),
      topVolume: topBy(agg, 'volume', 'desc', n, function (a) { return a.volume > 0; }),
      lowVolume: topBy(agg, 'volume', 'asc', n, function (a) { return a.volume > 0; }),
      dayRange: topBy(agg, 'dayRangePos', 'desc', 0),
      near52h: topBy(agg, 'from52h', 'desc', 0, function (a) { return a.from52h >= -NEAR; }),
      near52l: topBy(agg, 'from52l', 'asc', 0, function (a) { return a.from52l <= NEAR; }),
      atAth: topBy(agg, 'fromAth', 'desc', 0, function (a) { return a.fromAth >= -NEAR; }),
      atAtl: topBy(agg, 'fromAtl', 'asc', 0, function (a) { return a.fromAtl <= NEAR * 2; }),
      farFromAth: topBy(agg, 'fromAth', 'asc', n),
      nonPerformers: topBy(agg, 'pnlPct', 'asc', 0, function (a) { return priced(a) && !a.short && a.pnl < 0; }),
      below52l: topBy(agg, 'from52l', 'asc', 0, function (a) { return priced(a) && a.from52l <= 2; }),
      biggest: topBy(agg, 'value', 'desc', n)
    };
    return R;
  }

  // Portfolio-wise summary (Yahoo "portfolio view"): one line per member + total.
  function portfolioTable(state, ctx) {
    var out = (state.members || []).map(function (m) {
      var t = C.summarize(state, ctx, { memberId: m.id });
      return { id: m.id, name: m.name, color: m.color, count: t.rows.length, invested: t.invested, value: t.value, pnl: t.pnl, pnlPct: t.pnlPct, day: t.dayChange, dayPct: t.dayChangePct, unpriced: t.unpriced, stale: t.stale };
    });
    var all = C.summarize(state, ctx, {});
    out.total = { name: 'Total', count: all.rows.length, invested: all.invested, value: all.value, pnl: all.pnl, pnlPct: all.pnlPct, day: all.dayChange, dayPct: all.dayChangePct, unpriced: all.unpriced, stale: all.stale };
    return out;
  }

  // ---------- NSE corporate data (www.nseindia.com/api via relay) ----------
  var MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  function parseNseDate(s) {
    var m = String(s || '').match(/(\d{1,2})-([A-Za-z]{3})-(\d{4})/);
    if (!m || MON[m[2].toLowerCase()] === undefined) return 0;
    return Date.UTC(+m[3], MON[m[2].toLowerCase()], +m[1]); // calendar day (UTC midnight)
  }
  function nseDateParam(d) { var x = new Date(d); return ('0' + x.getUTCDate()).slice(-2) + '-' + ('0' + (x.getUTCMonth() + 1)).slice(-2) + '-' + x.getUTCFullYear(); }
  // "Interim Dividend - Rs 11 Per Share", "Dividend - Re 0.50 Per Share", "Final Dividend - Rs 5.5 Per Share And Special Dividend - Rs 10 Per Share"
  function dividendAmount(subject) {
    var s = String(subject || ''), tot = 0, re = /dividend[^-]*-\s*(?:rs|re|inr)\.?\s*([\d.]+)/gi, m, any = false;
    while ((m = re.exec(s))) { var v = parseFloat(m[1]); if (isFinite(v)) { tot += v; any = true; } }
    return any ? tot : NaN;
  }
  function actionType(subject) {
    var s = String(subject || '').toLowerCase();
    if (/dividend/.test(s)) return 'dividend';
    if (/bonus/.test(s)) return 'bonus';
    if (/split|sub-division|subdivision/.test(s)) return 'split';
    if (/rights/.test(s)) return 'rights';
    if (/buy ?back/.test(s)) return 'buyback';
    if (/demerger|scheme of arrangement/.test(s)) return 'demerger';
    return 'other';
  }
  // symSet: { NSE symbol: 1 } of the user's stocks
  function parseNseActions(json, symSet) {
    var j = typeof json === 'string' ? JSON.parse(json) : json;
    return (Array.isArray(j) ? j : (j && j.data) || []).filter(function (x) { return x && x.symbol && (!symSet || symSet[x.symbol]); }).map(function (x) {
      var type = actionType(x.subject);
      return { sym: x.symbol, date: parseNseDate(x.exDate), recDate: parseNseDate(x.recDate), type: type, text: String(x.subject || '').trim(), amount: type === 'dividend' ? dividendAmount(x.subject) : NaN, src: 'nse-ca' };
    }).filter(function (e) { return e.date; });
  }
  function parseNseEvents(json, symSet) {
    var j = typeof json === 'string' ? JSON.parse(json) : json;
    return (Array.isArray(j) ? j : (j && j.data) || []).filter(function (x) { return x && x.symbol && (!symSet || symSet[x.symbol]); }).map(function (x) {
      var p = String(x.purpose || '');
      return { sym: x.symbol, date: parseNseDate(x.date), type: /financial result/i.test(p) ? 'results' : 'board', text: p + (x.bm_desc && x.bm_desc !== p ? ' — ' + String(x.bm_desc).slice(0, 160) : ''), purpose: p, src: 'nse-ev' };
    }).filter(function (e) { return e.date; });
  }
  function dedupeEvents(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (e) { var k = e.sym + '|' + e.date + '|' + e.type + '|' + e.text; if (!seen[k]) { seen[k] = 1; out.push(e); } });
    return out.sort(function (a, b) { return a.date - b.date; });
  }
  // Dividend income per member: qty x per-share dividend for ex-dates in (from, to]. Holdings bought on/after an ex-date get nothing for it.
  function dividendIncome(holdings, events, opts) {
    opts = opts || {};
    var to = opts.to || Date.now(), from = opts.from || (to - 365 * DAY);
    var divs = {};
    (events || []).forEach(function (e) { if (e.type === 'dividend' && fin(e.amount) && e.date > from && e.date <= to) (divs[e.sym] = divs[e.sym] || []).push(e); });
    var by = {}, items = [];
    (holdings || []).forEach(function (h) {
      if (h.type !== 'stock' || h.position === 'short' || (h.exchange && h.exchange !== 'NSE')) return;
      var list = divs[String(h.symbol).toUpperCase()]; if (!list) return;
      var bd = opts.sinceBuy && h.buyDate ? (C.parseDate(h.buyDate) || 0) : 0;
      list.forEach(function (e) {
        if (bd && e.date <= +bd) return;
        var amt = (+h.qty || 0) * e.amount;
        by[h.memberId] = (by[h.memberId] || 0) + amt;
        items.push({ memberId: h.memberId, sym: h.symbol, date: e.date, perShare: e.amount, qty: +h.qty || 0, amount: amt });
      });
    });
    var total = 0; Object.keys(by).forEach(function (k) { total += by[k]; });
    return { byMember: by, total: total, items: items.sort(function (a, b) { return b.date - a.date; }) };
  }

  // ---------- screener.in company page (text via r.jina.ai): shareholding pattern ----------
  function parseScreenerShareholding(text) {
    var lines = String(text || '').split(/\r?\n/);
    var hdrRe = /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4})/g;
    for (var i = 0; i < lines.length; i++) {
      var L = lines[i];
      var qs = L.match(hdrRe);
      if (!qs || qs.length < 2 || L.replace(hdrRe, '').trim().length > 4) continue;
      // the shareholding block: header line followed by "Promoters +  x% y% ..." lines
      var rows = {}, k = i + 1, found = false;
      for (; k < Math.min(lines.length, i + 10); k++) {
        var m = lines[k].match(/^\s*(Promoters|FIIs|DIIs|Government|Public|Others)\s*\+?\s+((?:-?[\d.]+%\s*)+)/);
        if (m) { found = true; rows[m[1].toLowerCase()] = (m[2].match(/-?[\d.]+(?=%)/g) || []).map(parseFloat); }
        else if (found && lines[k].trim()) break;
      }
      if (rows.promoters || rows.fiis) {
        var n = qs.length, fix = function (a) { a = a || []; return a.length === n ? a : (a.length > n ? a.slice(a.length - n) : Array(n - a.length).fill(NaN).concat(a)); };
        return { quarters: qs, promoters: fix(rows.promoters), fiis: fix(rows.fiis), diis: fix(rows.diis), government: fix(rows.government), public: fix(rows.public) };
      }
    }
    return null;
  }
  // Latest quarter vs the one before, with flags.
  function shareholdingChange(sh, threshold) {
    if (!sh || !sh.quarters || sh.quarters.length < 2) return null;
    threshold = threshold === undefined ? 0.5 : threshold;
    var n = sh.quarters.length - 1;
    function d(a) { return a && fin(a[n]) && fin(a[n - 1]) ? +(a[n] - a[n - 1]).toFixed(2) : NaN; }
    var c = {
      quarter: sh.quarters[n], prevQuarter: sh.quarters[n - 1],
      promoter: sh.promoters[n], fii: sh.fiis[n], dii: sh.diis[n], public: sh.public[n],
      dPromoter: d(sh.promoters), dFii: d(sh.fiis), dDii: d(sh.diis), dPublic: d(sh.public), flags: []
    };
    if (c.dPromoter <= -threshold) c.flags.push({ k: 'promoter-sell', t: 'Promoters sold ' + Math.abs(c.dPromoter) + ' pts', bad: true });
    if (c.dPromoter >= threshold) c.flags.push({ k: 'promoter-buy', t: 'Promoters added ' + c.dPromoter + ' pts' });
    if (c.dFii >= threshold) c.flags.push({ k: 'fii-buy', t: 'FIIs bought ' + c.dFii + ' pts' });
    if (c.dFii <= -threshold) c.flags.push({ k: 'fii-sell', t: 'FIIs sold ' + Math.abs(c.dFii) + ' pts', bad: true });
    if (c.dDii >= threshold) c.flags.push({ k: 'dii-buy', t: 'DIIs bought ' + c.dDii + ' pts' });
    if (c.dDii <= -threshold) c.flags.push({ k: 'dii-sell', t: 'DIIs sold ' + Math.abs(c.dDii) + ' pts', bad: true });
    return c;
  }

  // ---------- XIRR ----------
  // flows: [{t: ms, v: amount}] (investments negative, current value positive). Returns annual rate (0.12 = 12%) or NaN.
  function xirr(flows) {
    if (!flows || flows.length < 2) return NaN;
    var pos = flows.some(function (f) { return f.v > 0; }), neg = flows.some(function (f) { return f.v < 0; });
    if (!pos || !neg) return NaN;
    var t0 = Math.min.apply(null, flows.map(function (f) { return f.t; }));
    function npv(r) { return flows.reduce(function (s, f) { return s + f.v / Math.pow(1 + r, (f.t - t0) / (365 * DAY)); }, 0); }
    var lo = -0.9999, hi = 100, flo = npv(lo), fhi = npv(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return NaN;
    for (var i = 0; i < 200; i++) {
      var mid = (lo + hi) / 2, fm = npv(mid);
      if (Math.abs(fm) < 1e-6) return mid;
      if (fm * flo > 0) { lo = mid; flo = fm; } else hi = mid;
    }
    return (lo + hi) / 2;
  }
  // XIRR for a set of summarized rows; null when buy dates are missing/too recent to be meaningful.
  function portfolioXirr(rows, now) {
    now = now || Date.now();
    var flows = [], wDays = 0, wSum = 0, missing = 0;
    rows.forEach(function (r) {
      if (!r.invested) return;
      var d = r.h && C.parseDate(r.h.buyDate || r.h.startDate);
      if (!d) { missing++; return; }
      flows.push({ t: +d, v: -r.invested });
      wDays += r.invested * (now - d) / DAY; wSum += r.invested;
    });
    var value = rows.reduce(function (s, r) { return s + (r.invested ? r.value : 0); }, 0);
    var avgDays = wSum ? wDays / wSum : 0;
    if (!flows.length || missing > rows.length / 2 || avgDays < 180) return { rate: NaN, avgDays: avgDays, reason: !flows.length || missing > rows.length / 2 ? 'Buy dates missing' : 'Buy dates are too recent (imported holdings use their import date)' };
    flows.push({ t: now, v: value });
    return { rate: xirr(flows), avgDays: avgDays };
  }

  // ---------- insights (rule-based, not advice) ----------
  function insights(state, ctx, opts) {
    opts = opts || {};
    var t = C.summarize(state, ctx, { memberId: opts.memberId, memberIds: opts.memberIds });
    var R = buildReports(t.rows, ctx.quotes, ctx.stats);
    var out = [], val = t.value || 1;
    var fmt = C.fmtShort;
    // concentration
    R.biggest.forEach(function (a) { var w = a.value / val * 100; if (w > 15) out.push({ level: 'warn', icon: '⚖️', title: 'Concentration: ' + (a.label || a.symbol) + ' is ' + w.toFixed(1) + '% of ' + (opts.memberId || opts.memberIds ? 'this portfolio' : 'the family portfolio'), detail: 'A single stock above 15% adds concentration risk.', sym: a.ys }); });
    // big losers vs cost
    var deep = R.nonPerformers.filter(function (a) { return a.pnlPct <= -30; });
    if (deep.length) out.push({ level: 'warn', icon: '📉', title: deep.length + ' stock' + (deep.length > 1 ? 's are' : ' is') + ' down more than 30% from cost', detail: deep.slice(0, 8).map(function (a) { return (a.label || a.symbol) + ' ' + C.fmtPct(a.pnlPct); }).join(', ') + (deep.length > 8 ? '…' : ''), list: deep.map(function (a) { return a.ys; }) });
    if (R.near52l.length) out.push({ level: 'info', icon: '🔻', title: R.near52l.length + ' near their 52-week low (within 5%)', detail: R.near52l.slice(0, 8).map(function (a) { return (a.label || a.symbol); }).join(', ') });
    if (R.near52h.length) out.push({ level: 'good', icon: '🚀', title: R.near52h.length + ' near their 52-week high (within 5%)', detail: R.near52h.slice(0, 8).map(function (a) { return (a.label || a.symbol); }).join(', ') });
    // duplicates across portfolios
    if (!opts.memberId && !opts.memberIds) {
      var dup = R.stocks.filter(function (a) { return a.memberIds.length > 1; }).sort(function (a, b) { return b.memberIds.length - a.memberIds.length; });
      if (dup.length) out.push({ level: 'info', icon: '🔁', title: dup.length + ' stocks are held in more than one portfolio', detail: dup.slice(0, 8).map(function (a) { return (a.label || a.symbol) + ' (' + a.memberIds.length + ')'; }).join(', ') + (dup.length > 8 ? '…' : '') });
    }
    // tiny positions
    var tiny = t.rows.filter(function (r) { return r.type === 'stock' && r.value > 0 && r.value < 5000 && r.h.position !== 'short'; });
    if (tiny.length) out.push({ level: 'info', icon: '🧩', title: tiny.length + ' tiny positions worth under ₹5,000 each', detail: 'Together ' + fmt(tiny.reduce(function (s, r) { return s + r.value; }, 0)) + '. Small positions add tracking effort without moving the portfolio.' });
    // events
    var ev = (opts.events || []), now = opts.now || Date.now();
    var syms = {}; t.rows.forEach(function (r) { if (r.type === 'stock') syms[String(r.h.symbol).toUpperCase()] = 1; });
    var res = ev.filter(function (e) { return e.type === 'results' && syms[e.sym] && e.date >= now - DAY && e.date <= now + 30 * DAY; });
    if (res.length) out.push({ level: 'info', icon: '📅', title: res.length + ' holding' + (res.length > 1 ? 's announce' : ' announces') + ' results in the next 30 days', detail: res.slice(0, 8).map(function (e) { return e.sym + ' ' + new Date(e.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }); }).join(', ') });
    var acts = ev.filter(function (e) { return (e.type === 'bonus' || e.type === 'split' || e.type === 'demerger') && syms[e.sym] && e.date >= now - DAY && e.date <= now + 60 * DAY; });
    acts.forEach(function (e) { out.push({ level: 'warn', icon: '✂️', title: e.sym + ': ' + e.text, detail: 'Ex-date ' + new Date(e.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) + '. Update the quantity and average price after the ex-date so P&L stays right.' }); });
    if (opts.dividends && opts.dividends.total > 0) {
      var payers = {}; opts.dividends.items.forEach(function (i) { if ((!opts.memberId || i.memberId === opts.memberId) && (!opts.memberIds || opts.memberIds.indexOf(i.memberId) >= 0)) payers[i.sym] = (payers[i.sym] || 0) + i.amount; });
      var top = Object.keys(payers).sort(function (a, b) { return payers[b] - payers[a]; });
      if (top.length) out.push({ level: 'good', icon: '💰', title: top.length + ' dividend payers in the last 12 months', detail: 'Top: ' + top.slice(0, 6).map(function (s) { return s + ' ' + fmt(payers[s]); }).join(', ') });
    }
    if (t.unpriced) out.push({ level: 'warn', icon: '⏳', title: t.unpriced + ' holdings have no live price', detail: 'They are counted at cost until a price loads.' });
    return out;
  }

  // ---------- treemap (squarified) ----------
  // items: [{value, ...}] -> [{x,y,w,h,item}] in a w x h box
  function squarify(items, W, H) {
    var data = items.filter(function (i) { return i.value > 0; }).sort(function (a, b) { return b.value - a.value; });
    var total = data.reduce(function (s, i) { return s + i.value; }, 0), out = [];
    if (!total) return out;
    var scale = W * H / total, x = 0, y = 0, w = W, h = H, row = [], i = 0;
    function worst(r, side) {
      var s = r.reduce(function (a, b) { return a + b.value * scale; }, 0), mx = 0, mn = Infinity;
      r.forEach(function (it) { var v = it.value * scale; if (v > mx) mx = v; if (v < mn) mn = v; });
      return Math.max(side * side * mx / (s * s), s * s / (side * side * mn));
    }
    function layout(r) {
      var s = r.reduce(function (a, b) { return a + b.value * scale; }, 0);
      if (w >= h) { var cw = s / h, cy = y; r.forEach(function (it) { var ch = it.value * scale / cw; out.push({ x: x, y: cy, w: cw, h: ch, item: it }); cy += ch; }); x += cw; w -= cw; }
      else { var rh = s / w, cx = x; r.forEach(function (it) { var cw2 = it.value * scale / rh; out.push({ x: cx, y: y, w: cw2, h: rh, item: it }); cx += cw2; }); y += rh; h -= rh; }
    }
    while (i < data.length) {
      var side = Math.min(w, h), it = data[i];
      if (!row.length || worst(row.concat([it]), side) <= worst(row, side)) { row.push(it); i++; }
      else { layout(row); row = []; }
    }
    if (row.length) layout(row);
    return out;
  }

  // green/red heat colour for a % change (clamped at +-cap)
  function heatColor(pct, cap, dark) {
    cap = cap || 4;
    if (!fin(pct)) return dark ? '#2a3140' : '#c9ceda';
    var a = Math.min(1, Math.abs(pct) / cap);
    var base = pct >= 0 ? [16, 163, 94] : [224, 56, 74];
    var neutral = dark ? [42, 49, 64] : [200, 206, 218];
    var c = neutral.map(function (n, k) { return Math.round(n + (base[k] - n) * (0.25 + 0.75 * a)); });
    return 'rgb(' + c.join(',') + ')';
  }

  // ---------- 2.7.9: new listings (first trade within the last 365 days) ----------
  // agg: aggregateStocks(...) ; stats: CACHE.stats (firstTrade, listClose, m1Close)
  function newListings(agg, stats, now) {
    now = now || Date.now();
    var out = [];
    (agg || []).forEach(function (a) {
      var st = (stats || {})[a.ys]; if (!st || !(st.firstTrade > 0) || st.firstTrade < now - 365 * DAY || st.firstTrade > now + DAY) return;
      var priced = a.hasPrice && a.priceSource !== 'cost' && a.priceSource !== 'manual' && fin(a.price);
      var p = priced ? a.price : NaN;
      out.push({
        ys: a.ys, symbol: a.symbol, label: a.label, name: a.name, isin: a.isin, memberIds: a.memberIds, priceSource: a.priceSource, value: a.value,
        listedOn: st.firstTrade, listPrice: st.listClose, price: p,
        m1Ret: fin(p) && st.m1Close > 0 ? (p / st.m1Close - 1) * 100 : NaN,
        sinceList: fin(p) && st.listClose > 0 ? (p / st.listClose - 1) * 100 : NaN,
        yourRet: priced && a.cost ? a.pnlPct : NaN
      });
    });
    return out.sort(function (x, y) { return y.listedOn - x.listedOn; });
  }

  // ---------- 2.7.9: stocks that are not trading ----------
  // Yahoo spark / chart (range=3mo) -> { SYM: { sum: total volume, bars: bars with a volume value } }; bars 0 = no volume data
  function parseVolume3m(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json, out = {};
    function one(sym, c) {
      if (!c) return;
      var vol = (c.indicators && c.indicators.quote && c.indicators.quote[0] && c.indicators.quote[0].volume) || null;
      var sum = 0, bars = 0;
      if (Array.isArray(vol)) vol.forEach(function (v) { if (fin(v)) { sum += v; bars++; } });
      out[sym || (c.meta && c.meta.symbol)] = { sum: sum, bars: bars, last: c.meta && c.meta.regularMarketTime ? c.meta.regularMarketTime * 1000 : 0 };
    }
    if (j && j.spark && j.spark.result) j.spark.result.forEach(function (r) { one(r.symbol, r.response && r.response[0]); });
    else if (j && j.chart && j.chart.result) one(null, j.chart.result[0]);
    return out;
  }
  var NT_DAYS = 90;
  // rows: summarize rows ; quotes: CACHE.quotes ; vols: { ys: {sum, bars} } ; opts.refreshed: prices were loaded at least once
  // Returns [{ row, ys, reasons: [{ k: 'noprice'|'status'|'old'|'novol', text }] }]
  function notTrading(rows, quotes, vols, opts) {
    opts = opts || {};
    var now = opts.now || Date.now(), out = [];
    var LBL = { unlisted: 'Marked unlisted', delisted: 'Marked delisted', suspended: 'Marked suspended' };
    (rows || []).forEach(function (r) {
      if (r.type !== 'stock') return;
      var h = r.h, st = h.status || '';
      if (st === 'listed') return;
      var ys = C.yahooSymbol(h.symbol, h.exchange), q = (quotes || {})[ys], src = r.m.priceSource, reasons = [];
      if (LBL[st]) reasons.push({ k: 'status', text: LBL[st] });
      var hasQuote = q && fin(q.price);
      if (!hasQuote && opts.refreshed !== false) {
        if (src === 'manual') reasons.push({ k: 'noprice', text: 'No price found · value set by you' });
        else if (src === 'file') reasons.push({ k: 'noprice', text: 'No live price found (statement price only): unlisted / delisted / grey market?' });
        else reasons.push({ k: 'noprice', text: 'No price found: unlisted / delisted / grey market?' });
      }
      if (hasQuote && q.time && q.time < now - NT_DAYS * DAY) reasons.push({ k: 'old', text: 'Last trade ' + C.fmtDate(new Date(q.time)) });
      var v = (vols || {})[ys];
      if (hasQuote && v && v.bars > 0 && v.sum === 0) reasons.push({ k: 'novol', text: 'Zero volume for 3 months' });
      if (reasons.length) out.push({ row: r, ys: ys, reasons: reasons });
    });
    return out;
  }
  // which held stocks need the 3-month volume check: priced, but no volume today or no trade in the last week
  function volumeCandidates(rows, quotes, now) {
    now = now || Date.now();
    var set = {};
    (rows || []).forEach(function (r) {
      if (r.type !== 'stock') return;
      var ys = C.yahooSymbol(r.h.symbol, r.h.exchange), q = (quotes || {})[ys];
      if (!q || !fin(q.price)) return;
      if (!(q.volume > 0) || !q.time || q.time < now - 7 * DAY) set[ys] = 1;
    });
    return Object.keys(set);
  }

  var A = {
    newListings: newListings, parseVolume3m: parseVolume3m, notTrading: notTrading, volumeCandidates: volumeCandidates, NT_DAYS: NT_DAYS,
    parseSparkStats: parseSparkStats, aggregateStocks: aggregateStocks, buildReports: buildReports, portfolioTable: portfolioTable,
    parseNseDate: parseNseDate, nseDateParam: nseDateParam, dividendAmount: dividendAmount, actionType: actionType,
    parseNseActions: parseNseActions, parseNseEvents: parseNseEvents, dedupeEvents: dedupeEvents, dividendIncome: dividendIncome,
    parseScreenerShareholding: parseScreenerShareholding, shareholdingChange: shareholdingChange,
    xirr: xirr, portfolioXirr: portfolioXirr, periodRefs: periodRefs, monthKeyIST: monthKeyIST, insights: insights, squarify: squarify, heatColor: heatColor, NEAR: NEAR
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = A;
  else root.Analytics = A;
})(typeof window !== 'undefined' ? window : this);

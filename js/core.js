/* Family Portfolio - core logic (pure functions, no DOM). Works in browser (window.Core) and node (module.exports). */
(function (root) {
  'use strict';

  var DAY = 86400000;

  // ---------- formatting ----------
  function num(v) {
    if (v === null || v === undefined) return NaN;
    if (typeof v === 'number') return v;
    var s = String(v).trim();
    if (!s) return NaN;
    var neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /\bDr\b/i.test(s);
    s = s.replace(/(rs\.?|inr|₹|,|\s|\(|\)|cr\b|dr\b)/gi, '').replace(/^-/, '');
    if (!/^\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) return NaN;
    var n = parseFloat(s);
    return neg ? -n : n;
  }

  function fmtINR(n, dec) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    if (dec === undefined) dec = 2;
    var sign = n < 0 ? '-' : '';
    var s = Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    return sign + '₹' + s;
  }

  function fmtShort(n) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    var a = Math.abs(n), sign = n < 0 ? '-' : '';
    if (a >= 1e7) return sign + '₹' + (a / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' Cr';
    if (a >= 1e5) return sign + '₹' + (a / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' L';
    return sign + '₹' + a.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  }

  function fmtNum(n, dec) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    return Number(n).toLocaleString('en-IN', { maximumFractionDigits: dec === undefined ? 2 : dec });
  }

  function fmtPct(n) {
    if (n === null || n === undefined || isNaN(n) || !isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  // ---------- dates ----------
  function parseDate(s) {
    if (!s) return null;
    if (s instanceof Date) return isNaN(s) ? null : s;
    if (typeof s === 'number') {
      // Excel serial date
      if (s > 20000 && s < 80000) return new Date(Math.round((s - 25569) * DAY));
      return new Date(s);
    }
    s = String(s).trim();
    var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/); // dd/mm/yyyy (Indian)
    if (m) { var y = +m[3]; if (y < 100) y += 2000; return new Date(Date.UTC(y, +m[2] - 1, +m[1])); }
    var mon = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    m = s.match(/^(\d{1,2})[\s\-\/]([A-Za-z]{3})[A-Za-z]*[\s\-\/,]*(\d{2,4})$/);
    if (m && mon[m[2].toLowerCase()] !== undefined) { var yy = +m[3]; if (yy < 100) yy += 2000; return new Date(Date.UTC(yy, mon[m[2].toLowerCase()], +m[1])); }
    var d = new Date(s);
    return isNaN(d) ? null : d;
  }

  function isoDate(d) {
    d = parseDate(d);
    if (!d) return '';
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }

  function addMonths(d, months) {
    d = parseDate(d);
    var r = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, d.getUTCDate()));
    // clamp to month end (e.g. 31 Jan + 1 month)
    if (r.getUTCDate() !== d.getUTCDate()) r = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth(), 0));
    return r;
  }

  function fmtDate(d) {
    d = parseDate(d);
    if (!d) return '—';
    var m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return d.getUTCDate() + ' ' + m[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  }

  // NSE market hours check, in IST regardless of device timezone
  function istNow(now) {
    var t = (now === undefined ? Date.now() : +now) + 5.5 * 3600000;
    var d = new Date(t);
    return { day: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), date: d };
  }
  function isMarketOpen(now) {
    var i = istNow(now);
    if (i.day === 0 || i.day === 6) return false;
    return i.minutes >= 9 * 60 + 15 && i.minutes <= 15 * 60 + 30;
  }

  // ---------- symbols ----------
  function yahooSymbol(symbol, exchange) {
    if (!symbol) return '';
    var s = String(symbol).trim().toUpperCase().replace(/\s+/g, '');
    if (/\.(NS|BO)$/.test(s) || s.indexOf('^') === 0) return s;
    if (/^(NSE|BSE):/.test(s)) { exchange = s.slice(0, 3); s = s.slice(4); }
    s = s.replace(/-EQ$|-BE$/, '');
    if (/^\d{6}$/.test(s)) return s + '.BO'; // BSE scrip code
    return s + ((exchange || 'NSE').toUpperCase() === 'BSE' ? '.BO' : '.NS');
  }

  // ---------- FD ----------
  var COMP = { monthly: 12, quarterly: 4, 'half-yearly': 2, yearly: 1 };

  function fdMaturityDate(fd) {
    var start = parseDate(fd.startDate);
    if (!start) return null;
    var d = addMonths(start, Math.floor(+fd.tenureMonths || 0));
    if (fd.tenureDays) d = new Date(+d + (+fd.tenureDays) * DAY);
    return d;
  }

  function fdAmountAt(P, ratePct, years, comp) {
    var r = (+ratePct || 0) / 100;
    if (years <= 0) return P;
    if (comp === 'simple') return P * (1 + r * years);
    var n = COMP[comp] || 4;
    return P * Math.pow(1 + r / n, n * years);
  }

  function fdValue(fd, asOf) {
    var P = +fd.principal || 0;
    var start = parseDate(fd.startDate);
    var mat = fdMaturityDate(fd);
    var now = asOf ? parseDate(asOf) : new Date();
    if (!start || !mat) return { current: P, maturity: P, maturityDate: null, matured: false, interestEarned: 0 };
    var totalYears = (+fd.tenureMonths || 0) / 12 + (+fd.tenureDays || 0) / 365;
    var span = mat - start;
    var elapsedYears = span > 0 ? totalYears * Math.max(0, Math.min(now, mat) - start) / span : 0;
    var comp = fd.compounding || 'quarterly';
    var maturity = fdAmountAt(P, fd.rate, totalYears, comp);
    var current = fdAmountAt(P, fd.rate, elapsedYears, comp);
    return {
      current: current,
      maturity: maturity,
      maturityDate: mat,
      matured: now >= mat,
      interestEarned: current - P,
      daysLeft: Math.max(0, Math.ceil((mat - now) / DAY))
    };
  }

  // ---------- holdings metrics ----------
  // Returns a normalized row: {invested, value, pnl, pnlPct, dayChange, price, prevClose, exposure}
  // Short stock positions contribute only their unrealized P&L to net worth (invested 0, value = pnl),
  // while `exposure` keeps the notional qty*avg for display.
  function stockMetrics(h, q) {
    var qty = +h.qty || 0, avg = +h.avgPrice || 0;
    var price = q && isFinite(q.price) ? q.price : NaN;
    var prev = q && isFinite(q.prevClose) ? q.prevClose : NaN;
    var cost = qty * avg;
    var short = h.position === 'short';
    var hasPrice = !isNaN(price);
    var mv = hasPrice ? qty * price : cost;
    var pnl = hasPrice ? (short ? cost - mv : mv - cost) : 0;
    var day = (hasPrice && !isNaN(prev)) ? qty * (price - prev) * (short ? -1 : 1) : 0;
    // priceSource: 'live' (fresh quote), 'stale' (last known price; latest refresh failed), 'cost' (no price ever -> valued at cost)
    var src = hasPrice ? (q.stale ? 'stale' : 'live') : 'cost';
    return {
      price: price, prevClose: prev, hasPrice: hasPrice, priceSource: src, priceTime: q && q.time,
      exposure: cost, marketValue: mv,
      invested: short ? 0 : cost,
      value: short ? pnl : mv,
      pnl: pnl,
      pnlPct: cost ? (pnl / cost) * 100 : 0,
      dayChange: day,
      dayChangePct: (hasPrice && prev) ? ((price - prev) / prev) * 100 * (short ? -1 : 1) : 0
    };
  }

  function mfMetrics(h, nav) {
    var units = +h.units || 0;
    var invested = +h.invested || 0;
    var n = nav && isFinite(nav.nav) ? nav.nav : NaN;
    var value = isNaN(n) ? invested : units * n;
    var prev = nav && isFinite(nav.prevNav) ? nav.prevNav : NaN;
    return {
      price: n, hasPrice: !isNaN(n), invested: invested, value: value,
      pnl: value - invested, pnlPct: invested ? ((value - invested) / invested) * 100 : 0,
      dayChange: (!isNaN(n) && !isNaN(prev)) ? units * (n - prev) : 0,
      dayChangePct: (!isNaN(n) && prev) ? ((n - prev) / prev) * 100 : 0
    };
  }

  function otherMetrics(h) {
    var inv = +h.invested || 0;
    var val = (h.currentValue === '' || h.currentValue === undefined || h.currentValue === null) ? inv : +h.currentValue;
    if (isNaN(val)) val = inv;
    return { invested: inv, value: val, pnl: val - inv, pnlPct: inv ? ((val - inv) / inv) * 100 : 0, dayChange: 0, dayChangePct: 0 };
  }

  var CLASS_LABEL = { stock: 'Stocks', mf: 'Mutual Funds', fd: 'Fixed Deposits', ppf: 'PPF', epf: 'EPF', nps: 'NPS', gold: 'Gold', bond: 'Bonds', realestate: 'Real Estate', crypto: 'Crypto', other: 'Other' };

  function assetClass(h) {
    if (h.type === 'other') return h.subtype || 'other';
    return h.type;
  }

  function holdingRow(h, ctx, asOf) {
    var m, name, sub = '';
    if (h.type === 'stock') {
      var ys = yahooSymbol(h.symbol, h.exchange);
      m = stockMetrics(h, ctx.quotes && ctx.quotes[ys]);
      name = h.name || h.symbol;
      sub = (h.symbol || '') + ' · ' + (h.exchange || 'NSE') + (h.position === 'short' ? ' · SHORT' : '') + ' · ' + fmtNum(h.qty, 4) + ' sh';
    } else if (h.type === 'mf') {
      m = mfMetrics(h, ctx.navs && ctx.navs[h.schemeCode]);
      name = h.name || ('Scheme ' + h.schemeCode);
      sub = fmtNum(h.units, 3) + ' units';
    } else if (h.type === 'fd') {
      var f = fdValue(h, asOf);
      m = { invested: +h.principal || 0, value: f.current, pnl: f.interestEarned, pnlPct: h.principal ? f.interestEarned / h.principal * 100 : 0, dayChange: 0, dayChangePct: 0, fd: f };
      name = (h.bank || 'FD');
      sub = (+h.rate || 0) + '% · matures ' + fmtDate(f.maturityDate);
    } else {
      m = otherMetrics(h);
      name = h.name || CLASS_LABEL[assetClass(h)] || 'Investment';
      sub = CLASS_LABEL[assetClass(h)] || 'Other';
    }
    var mem = (ctx.members || []).filter(function (x) { return x.id === h.memberId; })[0];
    return {
      id: h.id, type: h.type, cls: assetClass(h), name: name, sub: sub,
      memberId: h.memberId, member: mem ? mem.name : 'Unassigned',
      invested: m.invested, value: m.value, pnl: m.pnl, pnlPct: m.pnlPct,
      dayChange: m.dayChange || 0, dayChangePct: m.dayChangePct || 0, m: m, h: h
    };
  }

  function summarize(state, ctx, opts) {
    opts = opts || {};
    var c = { members: state.members, quotes: ctx.quotes || {}, navs: ctx.navs || {} };
    var rows = (state.holdings || [])
      .filter(function (h) { return !opts.memberId || h.memberId === opts.memberId; })
      .map(function (h) { return holdingRow(h, c, opts.asOf); });
    var t = { invested: 0, value: 0, pnl: 0, dayChange: 0, byClass: {}, byMember: {}, unpriced: 0, unpricedValue: 0, stale: 0, staleValue: 0, priced: 0 };
    rows.forEach(function (r) {
      if (r.type === 'stock') {
        if (r.m.priceSource === 'cost') { t.unpriced++; t.unpricedValue += r.value; }
        else if (r.m.priceSource === 'stale') { t.stale++; t.staleValue += r.value; }
        else t.priced++;
      }
      t.invested += r.invested; t.value += r.value; t.pnl += r.pnl; t.dayChange += r.dayChange;
      t.byClass[r.cls] = (t.byClass[r.cls] || 0) + Math.max(0, r.value);
      t.byMember[r.member] = (t.byMember[r.member] || 0) + Math.max(0, r.value);
    });
    t.pnlPct = t.invested ? t.pnl / t.invested * 100 : 0;
    var prevValue = t.value - t.dayChange;
    t.dayChangePct = prevValue ? t.dayChange / prevValue * 100 : 0;
    t.rows = rows;
    return t;
  }

  function sortRows(rows, key, dir) {
    var d = dir === 'asc' ? 1 : -1;
    var get = {
      name: function (r) { return (r.name || '').toLowerCase(); },
      value: function (r) { return r.value; },
      invested: function (r) { return r.invested; },
      pnl: function (r) { return r.pnl; },
      pnlPct: function (r) { return r.pnlPct; },
      day: function (r) { return r.dayChange; },
      dayPct: function (r) { return r.dayChangePct; },
      member: function (r) { return (r.member || '').toLowerCase() + '\u0000' + (r.name || '').toLowerCase(); },
      type: function (r) { return r.cls + '\u0000' + (r.name || '').toLowerCase(); }
    }[key] || function (r) { return r.value; };
    return rows.slice().sort(function (a, b) {
      var x = get(a), y = get(b);
      if (x < y) return -d; if (x > y) return d; return 0;
    });
  }

  function filterRows(rows, f) {
    f = f || {};
    var q = (f.q || '').toLowerCase();
    return rows.filter(function (r) {
      if (f.cls && f.cls !== 'all') {
        if (f.cls === 'others') { if (['stock', 'mf', 'fd'].indexOf(r.cls) >= 0) return false; }
        else if (r.cls !== f.cls) return false;
      }
      if (f.memberId && r.memberId !== f.memberId) return false;
      if (f.pnl === 'gain' && r.pnl < 0) return false;
      if (f.pnl === 'loss' && r.pnl >= 0) return false;
      if (f.position && r.type === 'stock' && (r.h.position || 'long') !== f.position) return false;
      if (f.position && r.type !== 'stock') return false;
      if (q && (r.name + ' ' + r.sub).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  // ---------- API response parsers ----------
  function parseYahooChart(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json;
    var r = j && j.chart && j.chart.result && j.chart.result[0];
    if (!r) throw new Error((j && j.chart && j.chart.error && j.chart.error.description) || 'No data');
    var m = r.meta || {};
    var closes = (r.indicators && r.indicators.quote && r.indicators.quote[0] && r.indicators.quote[0].close) || [];
    var ts = r.timestamp || [];
    var series = [];
    for (var i = 0; i < ts.length; i++) if (closes[i] !== null && closes[i] !== undefined) series.push([ts[i] * 1000, closes[i]]);
    var prev = m.chartPreviousClose !== undefined ? m.chartPreviousClose : m.previousClose;
    if (m.regularMarketChangePercent !== undefined && m.regularMarketPrice && m.range === '1d' && prev === undefined) {
      prev = m.regularMarketPrice / (1 + m.regularMarketChangePercent / 100);
    }
    return {
      symbol: m.symbol, name: m.longName || m.shortName || m.symbol, currency: m.currency,
      exchange: m.fullExchangeName || m.exchangeName,
      price: m.regularMarketPrice, prevClose: prev,
      dayHigh: m.regularMarketDayHigh, dayLow: m.regularMarketDayLow, volume: m.regularMarketVolume,
      high52: m.fiftyTwoWeekHigh, low52: m.fiftyTwoWeekLow,
      time: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now(),
      series: series
    };
  }

  function parseYahooSearch(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json;
    return ((j && j.quotes) || []).filter(function (q) {
      return q.symbol && (q.quoteType === 'EQUITY' || q.quoteType === 'ETF' || q.quoteType === 'MUTUALFUND' || q.quoteType === 'INDEX');
    }).map(function (q) {
      var sym = q.symbol, exch = /\.BO$/.test(sym) ? 'BSE' : (/\.NS$/.test(sym) ? 'NSE' : (q.exchDisp || q.exchange));
      return { yahoo: sym, symbol: sym.replace(/\.(NS|BO)$/, ''), exchange: exch, name: q.longname || q.shortname || sym, type: q.quoteType };
    });
  }

  function parseMfLatest(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json;
    var d = (j && j.data) || [];
    if (!d.length) throw new Error('No NAV');
    return {
      nav: parseFloat(d[0].nav), date: d[0].date,
      prevNav: d[1] ? parseFloat(d[1].nav) : NaN,
      name: j.meta && j.meta.scheme_name, house: j.meta && j.meta.fund_house, category: j.meta && j.meta.scheme_category
    };
  }

  function parseAmfiNav(text, codes) {
    var want = {}; (codes || []).forEach(function (c) { want[String(c)] = 1; });
    var out = {};
    String(text).split(/\r?\n/).forEach(function (line) {
      var p = line.split(';');
      if (p.length >= 6 && /^\d+$/.test(p[0]) && (!codes || want[p[0]])) {
        var nav = parseFloat(p[p.length - 2]);
        if (!isNaN(nav)) out[p[0]] = { nav: nav, date: p[p.length - 1].trim(), name: p[3], prevNav: NaN };
      }
    });
    return out;
  }

  function decodeEntities(s) {
    return String(s || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(+n); })
      .replace(/&amp;/g, '&');
  }

  function parseRss(xml) {
    var items = [];
    var re = /<item>([\s\S]*?)<\/item>/g, m;
    function tag(block, t) {
      var mm = block.match(new RegExp('<' + t + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + t + '>'));
      return mm ? decodeEntities(mm[1]).trim() : '';
    }
    while ((m = re.exec(xml))) {
      var b = m[1];
      var title = tag(b, 'title'), source = tag(b, 'source');
      if (source && title.slice(-(source.length + 3)) === ' - ' + source) title = title.slice(0, -(source.length + 3));
      items.push({ title: title, link: tag(b, 'link'), pubDate: tag(b, 'pubDate'), ts: Date.parse(tag(b, 'pubDate')) || 0, source: source });
    }
    return items;
  }

  // Yahoo v8 spark (batch, up to 20 symbols): { "TCS.NS": { close:[..], chartPreviousClose, timestamp:[..] }, ... }
  // Older shape: { spark: { result: [ { symbol, response: [ chart-result ] } ] } }
  function parseYahooSpark(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json, out = {};
    if (j && j.spark && j.spark.result) {
      j.spark.result.forEach(function (r) {
        var c = r.response && r.response[0]; if (!c) return;
        try { var q = parseYahooChart({ chart: { result: [c] } }); delete q.series; out[r.symbol] = q; } catch (e) { }
      });
      return out;
    }
    Object.keys(j || {}).forEach(function (k) {
      var r = j[k]; if (!r || typeof r !== 'object') return;
      var closes = (r.close || []).filter(function (v) { return v !== null && v !== undefined; });
      var price = r.fulldayPrice !== undefined && r.fulldayPrice !== null ? r.fulldayPrice : closes[closes.length - 1];
      if (price === undefined || price === null || isNaN(price)) return;
      var tsArr = r.timestamp || [];
      out[r.symbol || k] = {
        symbol: r.symbol || k, price: +price,
        prevClose: r.previousClose !== null && r.previousClose !== undefined ? r.previousClose : r.chartPreviousClose,
        time: tsArr.length ? tsArr[tsArr.length - 1] * 1000 : Date.now()
      };
    });
    return out;
  }

  function splitSourceFromTitle(title, source) {
    if (source && title.slice(-(source.length + 3)) === ' - ' + source) return { title: title.slice(0, -(source.length + 3)), source: source };
    var m = !source && title.match(/^(.*\S)\s+-\s+([^-]{2,60})$/);
    if (m) return { title: m[1], source: m[2].trim() };
    return { title: title, source: source || '' };
  }
  // News as JSON: rss2json.com ({status, items:[{title,link,pubDate,author}]}) or Yahoo search ({news:[...]}).
  // Returns the same item shape as parseRss.
  function parseNewsJson(json) {
    var j = typeof json === 'string' ? JSON.parse(json) : json;
    if (j && Array.isArray(j.items)) {
      return j.items.map(function (it) {
        var t = splitSourceFromTitle(decodeEntities(it.title || '').trim(), decodeEntities(it.source || '').trim());
        var pd = String(it.pubDate || '');
        var ts = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(pd) ? Date.parse(pd.replace(' ', 'T') + 'Z') : Date.parse(pd);
        return { title: t.title, link: it.link || it.guid || '', pubDate: pd, ts: ts || 0, source: t.source };
      });
    }
    if (j && Array.isArray(j.news)) {
      return j.news.map(function (n) {
        var ts = n.providerPublishTime ? n.providerPublishTime * 1000 : 0;
        return { title: n.title || '', link: n.link || '', pubDate: ts ? new Date(ts).toUTCString() : '', ts: ts, source: n.publisher || '' };
      });
    }
    return [];
  }
  function newsShortName(h) {
    return (h.name || h.symbol || '').replace(/\b(limited|ltd\.?|inc\.?|corporation|corp\.?|company|co\.?)\b/gi, '').replace(/[^\w&\s.-]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // One Google News query for several holdings: ("HDFC Bank" OR "Infosys") share
  function groupNewsUrl(list) {
    var q = '(' + list.map(function (h) { return '"' + newsShortName(h) + '"'; }).join(' OR ') + ') share';
    return 'https://news.google.com/rss/search?q=' + encodeURIComponent(q).replace(/%20/g, '+') + '&hl=en-IN&gl=IN&ceid=IN:en';
  }
  // Which holding (of list) a headline is about, by name words / symbol; '' when unknown
  function matchNewsSymbol(title, list) {
    var t = ' ' + String(title || '').toLowerCase().replace(/[^a-z0-9&]+/g, ' ') + ' ';
    for (var i = 0; i < list.length; i++) {
      var h = list[i], nm = newsShortName(h).toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim();
      var words = nm.split(' ').filter(Boolean);
      var key2 = words.slice(0, 2).join(' ');
      if (key2 && t.indexOf(' ' + key2 + ' ') >= 0) return h.symbol;
      if (h.symbol && h.symbol.length >= 3 && t.indexOf(' ' + h.symbol.toLowerCase() + ' ') >= 0) return h.symbol;
    }
    for (var k = 0; k < list.length; k++) {
      var w = newsShortName(list[k]).toLowerCase().split(' ')[0];
      if (w && w.length >= 4 && t.indexOf(' ' + w + ' ') >= 0) return list[k].symbol;
    }
    return '';
  }

  function newsQuery(h) {
    var n = (h.name || h.symbol || '').replace(/\b(limited|ltd\.?|inc\.?)\b/gi, '').replace(/\s+/g, ' ').trim();
    return n + ' share';
  }
  function newsUrl(h) {
    return 'https://news.google.com/rss/search?q=' + encodeURIComponent(newsQuery(h)).replace(/%20/g, '+') + '&hl=en-IN&gl=IN&ceid=IN:en';
  }

  // ---------- import parsing ----------
  function detectDelimiter(text) {
    var lines = String(text).split(/\r?\n/).filter(function (l) { return l.trim(); }).slice(0, 10);
    var cands = ['\t', ',', ';', '|'], best = null, bestScore = 0;
    cands.forEach(function (d) {
      var counts = lines.map(function (l) { return l.split(d).length - 1; });
      var nz = counts.filter(function (c) { return c > 0; });
      if (!nz.length) return;
      var avg = nz.reduce(function (a, b) { return a + b; }, 0) / nz.length;
      var score = avg * nz.length / lines.length;
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return bestScore >= 1 ? best : null;
  }

  function parseCSV(text, delim) {
    delim = delim || detectDelimiter(text) || ',';
    var rows = [], row = [], cur = '', q = false, s = String(text);
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (q) {
        if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cur.trim()); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i++;
        row.push(cur.trim()); cur = '';
        if (row.some(function (c) { return c !== ''; })) rows.push(row);
        row = [];
      } else cur += ch;
    }
    row.push(cur.trim());
    if (row.some(function (c) { return c !== ''; })) rows.push(row);
    return rows;
  }

  var FIELD_ALIASES = {
    symbol: ['symbol', 'trading symbol', 'tradingsymbol', 'scrip', 'scrip code', 'scrip name', 'ticker', 'stock symbol', 'nse symbol', 'bse code', 'instrument', 'stock'],
    name: ['name', 'company', 'company name', 'security', 'security name', 'stock name', 'scheme', 'scheme name', 'fund', 'fund name', 'description', 'isin description', 'particulars'],
    isin: ['isin', 'isin code', 'isin no'],
    qty: ['qty', 'quantity', 'qty.', 'shares', 'no of shares', 'no. of shares', 'units', 'balance', 'current bal', 'free bal', 'holding', 'holdings', 'quantity available', 'total qty', 'net qty', 'available qty', 'balance units', 'closing balance'],
    avg: ['avg', 'avg.', 'avg cost', 'avg. cost', 'average cost', 'avg price', 'avg. price', 'average price', 'buy price', 'buy avg', 'buy avg.', 'cost price', 'purchase price', 'avg buy price', 'average buy price', 'buy rate', 'rate', 'avg rate', 'average'],
    invested: ['invested', 'invested value', 'invested amount', 'investment', 'buy value', 'cost value', 'total cost', 'purchase value', 'cost', 'amount invested', 'amount'],
    ltp: ['ltp', 'cmp', 'current price', 'close', 'close price', 'closing price', 'market price', 'last price', 'nav', 'price'],
    value: ['current value', 'market value', 'cur. val', 'present value', 'value', 'valuation', 'mkt value'],
    exchange: ['exchange', 'exch', 'exch.', 'segment'],
    date: ['date', 'buy date', 'purchase date', 'trade date', 'investment date'],
    member: ['member', 'owner', 'holder', 'account', 'family member', 'name of holder'],
    position: ['position', 'side', 'type', 'buy/sell', 'long/short']
  };

  function normHeader(h) { return String(h || '').toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').replace(/[()₹:]/g, '').replace(/\brs\b/g, '').trim(); }

  function mapHeader(h) {
    var n = normHeader(h);
    if (!n) return null;
    var best = null, bestLen = 0;
    Object.keys(FIELD_ALIASES).forEach(function (f) {
      FIELD_ALIASES[f].forEach(function (a) {
        if (n === a) { if (a.length + 100 > bestLen) { best = f; bestLen = a.length + 100; } }
        else if ((' ' + n + ' ').indexOf(' ' + a + ' ') >= 0 && a.length > bestLen) { best = f; bestLen = a.length; }
      });
    });
    return best;
  }

  function findHeaderRow(rows) {
    var best = -1, bestScore = 1;
    for (var i = 0; i < Math.min(rows.length, 40); i++) {
      var seen = {}, score = 0;
      (rows[i] || []).forEach(function (c) {
        if (typeof c === 'number') return;
        var f = mapHeader(c);
        if (f && !seen[f]) { seen[f] = 1; score += (f === 'qty' || f === 'symbol' || f === 'name' || f === 'avg') ? 2 : 1; }
      });
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best;
  }

  function autoMapping(header) {
    var map = {}, used = {};
    header.forEach(function (h, i) {
      var f = mapHeader(h);
      if (f && used[f] === undefined) { used[f] = i; map[i] = f; }
      else map[i] = '';
    });
    return map;
  }

  var ISIN_RE = /\b(IN[EF][A-Z0-9]{8}\d)\b/;

  function guessType(r) {
    var t = (r.name || '') + ' ' + (r.symbol || '');
    if (/^INF/.test(r.isin || '') || /\b(fund|scheme|plan|growth|idcw|dividend option|direct|regular)\b/i.test(t)) return 'mf';
    return 'stock';
  }

  function cleanSymbol(s) {
    s = String(s || '').trim().toUpperCase();
    s = s.replace(/^(NSE|BSE):/, '').replace(/-(EQ|BE|BZ|SM)$/, '').replace(/\.(NS|BO)$/, '');
    return s;
  }

  // Turn a table (array of arrays) + column mapping into holdings drafts
  function tableToDrafts(rows, headerIdx, mapping) {
    var out = [];
    for (var i = headerIdx + 1; i < rows.length; i++) {
      var row = rows[i] || [], r = {};
      Object.keys(mapping).forEach(function (ci) { var f = mapping[ci]; if (f && r[f] === undefined) r[f] = row[ci]; });
      var qty = num(r.qty);
      var label = String(r.symbol || r.name || '').trim();
      if (!label || isNaN(qty) || qty === 0) continue;
      if (/^(total|grand total|sub ?total|net)/i.test(label)) continue;
      var avg = num(r.avg), inv = num(r.invested), ltp = num(r.ltp), val = num(r.value);
      if (isNaN(avg) && !isNaN(inv) && qty) avg = inv / qty;
      var d = {
        symbol: r.symbol ? cleanSymbol(r.symbol) : '',
        name: r.name ? String(r.name).trim() : '',
        isin: r.isin ? String(r.isin).trim() : ((label.match(ISIN_RE) || [])[1] || ''),
        qty: Math.abs(qty),
        avgPrice: isNaN(avg) ? 0 : avg,
        invested: !isNaN(inv) ? inv : (isNaN(avg) ? 0 : avg * Math.abs(qty)),
        ltp: isNaN(ltp) ? null : ltp,
        exchange: /bse/i.test(String(r.exchange || '')) ? 'BSE' : 'NSE',
        date: r.date ? isoDate(r.date) : '',
        position: (/short|sell/i.test(String(r.position || '')) || qty < 0) ? 'short' : 'long',
        memberName: r.member ? String(r.member).trim() : ''
      };
      if (!d.symbol && d.name && /^[A-Z0-9&\-]{2,20}$/.test(d.name.trim())) d.symbol = d.name.trim();
      d.type = guessType(d);
      if (isNaN(val)) val = null;
      d.value = val;
      out.push(d);
    }
    return out;
  }

  function tableAuto(rows) {
    var hi = findHeaderRow(rows);
    if (hi < 0) return { headerIdx: -1, mapping: {}, drafts: [] };
    var mapping = autoMapping(rows[hi]);
    return { headerIdx: hi, header: rows[hi], mapping: mapping, drafts: tableToDrafts(rows, hi, mapping) };
  }

  var STOP = { 'TOTAL': 1, 'QTY': 1, 'NSE': 1, 'BSE': 1, 'EQ': 1, 'INR': 1, 'RS': 1, 'AVG': 1, 'BUY': 1, 'SELL': 1, 'LTP': 1, 'CMP': 1, 'NAV': 1, 'DATE': 1, 'PAGE': 1, 'LONG': 1, 'SHORT': 1, 'SHARES': 1, 'UNITS': 1, 'PRICE': 1, 'VALUE': 1, 'NIL': 1 };

  // Heuristic parser for pasted text / PDF text lines.
  function parsePlainText(text) {
    var lines = String(text).split(/\r?\n/);
    // If it looks like a delimited table with a header, use the table parser first.
    var delim = detectDelimiter(text);
    if (delim) {
      var t = tableAuto(parseCSV(text, delim));
      if (t.drafts.length) return t.drafts;
    }
    var out = [];
    lines.forEach(function (raw) {
      var line = raw.replace(/\u00a0/g, ' ').trim();
      if (!line || line.length > 300) return;
      if (/^(total|grand total|statement|page \d|summary)/i.test(line)) return;
      var short = /\b(short|sell|sold short)\b/i.test(line);
      var exch = /\bBSE\b/.test(line) ? 'BSE' : 'NSE';
      var isin = (line.match(ISIN_RE) || [])[1] || '';
      var work = line.replace(ISIN_RE, ' ');
      // dates out of the way
      var dateM = work.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s\-,]+\d{2,4})\b/i);
      if (dateM) work = work.replace(dateM[0], ' ');
      // explicit "qty 10" / "avg 1500" / "@ 1500"
      var qtyKw = work.match(/\b(?:qty|quantity|shares|units)\s*[:=]?\s*([\d,]+(?:\.\d+)?)/i);
      var avgKw = work.match(/(?:@|\bavg(?:\.|\s*price|\s*cost)?|\bat|\bbuy\s*price|\bprice)\s*[:=]?\s*(?:rs\.?|₹|inr)?\s*([\d,]+(?:\.\d+)?)/i);
      var numsRaw = work.replace(/(?:rs\.?|₹|inr)\s*/gi, ' ').match(/(?:^|[\s,:@x×(])(-?[\d,]*\.?\d+)(?=$|[\s,)%])/g) || [];
      var nums = numsRaw.map(function (s) { return num(s.replace(/^[\s,:@x×(]/, '')); }).filter(function (n) { return !isNaN(n); });
      // label: the text before the first number
      var labelPart = work.split(/(?:\s|^)(?:qty|quantity|@|-?[\d,]*\.?\d+(?:\s|$))/i)[0] || '';
      labelPart = labelPart.replace(/\b(buy|sell|short|long|nse|bse|eq|equity|shares?|of)\b/gi, ' ').replace(/[,:;|]+/g, ' ').replace(/\s+/g, ' ').trim();
      var bseCode = '';
      if (!labelPart && nums.length >= 2 && /^\d{6}$/.test(String(nums[0]))) { bseCode = String(nums.shift()); labelPart = bseCode; }
      if (!labelPart && !isin) return;
      if (labelPart && STOP[labelPart.toUpperCase()]) return;
      if (labelPart && !bseCode && !/[A-Za-z]/.test(labelPart)) return;
      var qty = qtyKw ? num(qtyKw[1]) : NaN, avg = avgKw ? num(avgKw[1]) : NaN;
      var rest = nums.slice();
      if (!isNaN(qty)) { var qi = rest.indexOf(qty); if (qi >= 0) rest.splice(qi, 1); }
      if (!isNaN(avg)) { var ai = rest.indexOf(avg); if (ai >= 0) rest.splice(ai, 1); }
      var ltp = null, value = null;
      if (isNaN(qty) && rest.length) qty = rest.shift();
      if (isNaN(avg) && rest.length) {
        // pattern: qty price value  -> check product; CAS style: qty value -> price unknown
        if (rest.length >= 2 && Math.abs(qty * rest[0] - rest[1]) <= Math.max(1, 0.02 * rest[1])) { avg = rest[0]; value = rest[1]; }
        else if (rest.length === 1 && isin && rest[0] > qty * 1.0 && rest[0] > 1000 && !avgKw) { value = rest[0]; }
        else avg = rest[0];
      }
      if (isNaN(qty) || qty <= 0) return;
      var sym = '', name = '';
      if (bseCode) sym = bseCode;
      else if (/^[A-Z0-9&\-]{2,20}(\.(NS|BO))?$/.test(labelPart)) sym = cleanSymbol(labelPart);
      else if (/^[A-Z0-9&\-]{2,20}\s/.test(labelPart) && labelPart.split(' ').length <= 2 && labelPart === labelPart.toUpperCase() && !isin) sym = cleanSymbol(labelPart.split(' ')[0]);
      else name = labelPart;
      if (/^\d{6}$/.test(sym)) exch = 'BSE';
      var d = {
        symbol: sym, name: name, isin: isin, qty: qty, avgPrice: isNaN(avg) ? 0 : avg,
        invested: isNaN(avg) ? 0 : avg * qty, ltp: ltp, value: value, exchange: exch,
        date: dateM ? isoDate(dateM[0]) : '', position: short ? 'short' : 'long', memberName: ''
      };
      d.type = guessType(d);
      out.push(d);
    });
    return out;
  }

  // Group pdf.js text items into lines (items: {str, transform:[a,b,c,d,x,y]})
  function pdfItemsToLines(items) {
    var rows = [];
    items.forEach(function (it) {
      if (!it.str || !it.str.trim()) return;
      var x = it.transform[4], y = it.transform[5];
      var r = null;
      for (var i = 0; i < rows.length; i++) if (Math.abs(rows[i].y - y) < 3) { r = rows[i]; break; }
      if (!r) { r = { y: y, parts: [] }; rows.push(r); }
      r.parts.push({ x: x, s: it.str });
    });
    rows.sort(function (a, b) { return b.y - a.y; });
    return rows.map(function (r) {
      r.parts.sort(function (a, b) { return a.x - b.x; });
      return r.parts.map(function (p) { return p.s.trim(); }).join('  ');
    });
  }

  // ---------- misc ----------
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  function emptyState() {
    return { version: 1, members: [{ id: 'self', name: 'Me', relation: 'Self', color: '#4f7cff' }], holdings: [], settings: { theme: 'auto', autoRefresh: true, sort: 'value', sortDir: 'desc' } };
  }

  function validateBackup(obj) {
    if (!obj || typeof obj !== 'object') return 'Not a JSON object';
    var s = obj.state || obj;
    if (!Array.isArray(s.members) || !Array.isArray(s.holdings)) return 'Missing members/holdings';
    return null;
  }

  var Core = {
    num: num, fmtINR: fmtINR, fmtShort: fmtShort, fmtNum: fmtNum, fmtPct: fmtPct,
    parseDate: parseDate, isoDate: isoDate, addMonths: addMonths, fmtDate: fmtDate, isMarketOpen: isMarketOpen, istNow: istNow,
    yahooSymbol: yahooSymbol, fdValue: fdValue, fdMaturityDate: fdMaturityDate, fdAmountAt: fdAmountAt,
    stockMetrics: stockMetrics, mfMetrics: mfMetrics, otherMetrics: otherMetrics, holdingRow: holdingRow, summarize: summarize,
    sortRows: sortRows, filterRows: filterRows, CLASS_LABEL: CLASS_LABEL, assetClass: assetClass,
    parseYahooChart: parseYahooChart, parseYahooSearch: parseYahooSearch, parseMfLatest: parseMfLatest, parseAmfiNav: parseAmfiNav,
    parseRss: parseRss, newsUrl: newsUrl, parseYahooSpark: parseYahooSpark, parseNewsJson: parseNewsJson, groupNewsUrl: groupNewsUrl, matchNewsSymbol: matchNewsSymbol, newsShortName: newsShortName, newsQuery: newsQuery, decodeEntities: decodeEntities,
    detectDelimiter: detectDelimiter, parseCSV: parseCSV, mapHeader: mapHeader, findHeaderRow: findHeaderRow, autoMapping: autoMapping,
    tableToDrafts: tableToDrafts, tableAuto: tableAuto, parsePlainText: parsePlainText, pdfItemsToLines: pdfItemsToLines,
    cleanSymbol: cleanSymbol, guessType: guessType, FIELD_ALIASES: FIELD_ALIASES,
    uid: uid, emptyState: emptyState, validateBackup: validateBackup
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.Core = Core;
})(typeof window !== 'undefined' ? window : this);

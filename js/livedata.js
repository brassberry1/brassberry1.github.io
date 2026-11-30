/* Dugar Portfolio 2.6 - live prices with the user's own API keys, and Dropbox backup transport.
 *
 * Keys come decrypted from Secure.vault (in memory only) and are sent ONLY to the endpoint the user configured
 * for that key: ICICI Breeze and NSE go through the user's own relay (relay/worker.js); BSE is tried direct
 * from the browser first (works only when bseindia.com allows this origin) and then through the relay.
 * Breeze checksum (X-Checksum = "token " + SHA256(timestamp + body + secret)) is computed HERE on the device,
 * so the API secret never leaves the phone; the relay only forwards the signed request.
 *
 * Quotes come back as { price, prevClose, dayHigh, dayLow, high52, low52, time, src:'nse'|'bse', via } so the
 * app treats them like its existing exchange quotes (via = 'breeze' | 'relay' | 'direct' | 'custom').
 */
(function () {
  'use strict';
  var C = window.Core;
  var PROVIDERS = [
    ['breeze', 'ICICI Breeze', 'ICICI Direct Breeze API: app key + secret + the daily API session from the Breeze login. Goes through your relay (Breeze needs a server to forward its requests).'],
    ['nse', 'NSE India (via relay)', 'NSE has no retail API keys: quotes come from nseindia.com through your relay, which handles the NSE cookies. Key / secret fields are optional (for a paid NSE data feed behind your own relay).'],
    ['bse', 'BSE India', 'BSE quote API. Tried directly from the browser first, then through your relay if one is set. No key needed for public quotes.'],
    ['custom', 'Custom API', 'Any JSON quote API. Relay URL is a template with {symbol}, {exchange}, {isin}, {bse}; the API key goes in an X-API-Key header and the session token as Bearer. The first price / ltp / lastPrice field in the reply is used.']
  ];
  function provider(id) { return PROVIDERS.filter(function (p) { return p[0] === id; })[0] || PROVIDERS[3]; }
  function trimSlash(u) { return String(u || '').trim().replace(/\/+$/, ''); }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  // built from UTC parts (not toISOString) so the format is exact on every browser
  function utcParts(ms) { var d = new Date(ms); return { y: d.getUTCFullYear(), mo: p2(d.getUTCMonth() + 1), d: p2(d.getUTCDate()), h: p2(d.getUTCHours()), mi: p2(d.getUTCMinutes()), s: p2(d.getUTCSeconds()) }; }
  function istDay(ms) { var u = utcParts((ms || Date.now()) + 5.5 * 3600000); return u.y + '-' + u.mo + '-' + u.d; }
  function num(v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : NaN; }
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function sha256Hex(s) { return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)).then(hex); }

  function expired(k) { return !!(k.expiry && k.expiry < istDay()); }
  function daysLeft(k) { if (!k.expiry) return null; return Math.round((Date.parse(k.expiry + 'T00:00:00Z') - Date.parse(istDay() + 'T00:00:00Z')) / 86400000); }
  function usable(k) { return !!(k && k.enabled !== false && !expired(k)); }
  // which persons a key serves: 'all' (whole family) or a list of person ids
  function covers(k, personId) { return !k.scope || k.scope === 'all' || (Array.isArray(k.scope) && (!personId || k.scope.indexOf(personId) >= 0)); }
  function supports(k, item) {
    if (k.provider === 'nse') return item.exchange !== 'BSE';
    return true; // breeze, bse (needs a BSE code, resolved later), custom
  }

  // ---------- HTTP ----------
  function req(url, opt, timeoutMs) {
    opt = opt || {};
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var to = setTimeout(function () { if (ctl) ctl.abort(); }, timeoutMs || 20000);
    return fetch(url, Object.assign({ credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctl ? ctl.signal : undefined }, opt)).then(function (r) {
      return r.text().then(function (t) {
        clearTimeout(to);
        if (!r.ok) { var e = new Error('HTTP ' + r.status + (t ? ': ' + t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) : '')); e.status = r.status; throw e; }
        return t;
      });
    }, function (e) { clearTimeout(to); throw new Error(e && e.name === 'AbortError' ? 'Timed out' : 'Network / CORS blocked (' + ((e && e.message) || 'failed') + ')'); });
  }
  function relayHeaders(k, extra) { var h = Object.assign({}, extra || {}); if (k.relayToken) h['X-Relay-Token'] = k.relayToken; return h; }
  function needRelay(k) { var u = trimSlash(k.relayUrl); if (!/^https:\/\//i.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(u)) throw new Error('Set the relay URL (https://…workers.dev) for this key'); return u; }

  // small pool with spacing, so a provider's per-minute limit is respected
  function pool(items, n, gap, fn) {
    var i = 0, out = [], last = 0;
    function next() {
      if (i >= items.length) return Promise.resolve();
      var k = i++, wait = Math.max(0, last + gap - Date.now()); last = Date.now() + wait;
      return new Promise(function (r) { setTimeout(r, wait); }).then(function () { return fn(items[k]); }).then(function (v) { out[k] = v; }, function (e) { out[k] = e instanceof Error ? e : new Error(String(e)); }).then(next);
    }
    var rs = []; for (var j = 0; j < Math.min(n, items.length); j++) rs.push(next());
    return Promise.all(rs).then(function () { return out; });
  }

  // ---------- ICICI Breeze ----------
  function breezeTimestamp() { var u = utcParts(Date.now()); return u.y + '-' + u.mo + '-' + u.d + 'T' + u.h + ':' + u.mi + ':' + u.s + '.000Z'; }
  function breezeChecksum(ts, body, secret) { return sha256Hex(ts + body + secret); }
  function codeMap(k) {
    var m = {};
    String(k.codeMap || '').split(/[\n,;]+/).forEach(function (p) { var a = p.split(/[=:]/); if (a.length === 2 && a[0].trim() && a[1].trim()) m[a[0].trim().toUpperCase()] = a[1].trim().toUpperCase(); });
    return m;
  }
  // API session (from the Breeze login redirect, valid for the day) -> base64 session token via customerdetails
  function breezeSession(k, upd) {
    if (!k.apiKey) return Promise.reject(new Error('Breeze: API key missing'));
    if (!k.session) return Promise.reject(new Error('Breeze: paste today\'s API session (from the Breeze login link)'));
    if (k.sessionB64 && k.sessionFor === k.session && k.sessionDay === istDay()) return Promise.resolve(k.sessionB64);
    var relay = needRelay(k);
    return req(relay + '/breeze/session', { method: 'POST', headers: relayHeaders(k, { 'Content-Type': 'application/json' }), body: JSON.stringify({ appKey: k.apiKey, sessionToken: k.session }) }).then(function (t) {
      var j = JSON.parse(t), s = j && (j.session_token || (j.Success && j.Success.session_token));
      if (!s) throw new Error('Breeze session: ' + ((j && (j.Error || j.error)) || 'no session token (is today\'s API session correct?)'));
      upd.sessionB64 = s; upd.sessionFor = k.session; upd.sessionDay = istDay(); k.sessionB64 = s; k.sessionFor = k.session; k.sessionDay = upd.sessionDay;
      return s;
    });
  }
  function parseBreeze(t, ex) {
    var j = typeof t === 'string' ? JSON.parse(t) : t;
    if (!j || !Array.isArray(j.Success) || !j.Success.length) throw new Error('Breeze: ' + ((j && j.Error) || 'no quote'));
    var r = j.Success.filter(function (x) { return String(x.exchange_code || '').toUpperCase() === ex; })[0] || j.Success[0];
    var ltp = num(r.ltp);
    if (!isFinite(ltp) || ltp <= 0) throw new Error('Breeze: no price');
    var tm = C && C.parseIstStamp ? C.parseIstStamp(r.ltt) : NaN;
    return { price: ltp, prevClose: num(r.previous_close), dayHigh: num(r.high), dayLow: num(r.low), open: num(r.open), high52: num(r['52week_high']), low52: num(r['52week_low']), time: isFinite(tm) ? tm : Date.now(), src: ex === 'BSE' ? 'bse' : 'nse', via: 'breeze' };
  }
  function breezeQuote(k, item, session) {
    var relay = needRelay(k), map = codeMap(k);
    var code = map[String(item.symbol).toUpperCase()] || item.breezeCode || String(item.symbol).toUpperCase();
    var ex = item.exchange === 'BSE' ? 'BSE' : 'NSE';
    var body = JSON.stringify({ stock_code: code, exchange_code: ex, product_type: 'cash' });
    var ts = breezeTimestamp();
    var h = relayHeaders(k, { 'Content-Type': 'application/json', 'X-Breeze-AppKey': k.apiKey, 'X-Breeze-Session': session, 'X-Breeze-Timestamp': ts });
    var p = k.apiSecret ? breezeChecksum(ts, body, k.apiSecret).then(function (c) { h['X-Breeze-Checksum'] = 'token ' + c; }) : Promise.resolve(); // no secret on device: relay signs with its own env secret
    return p.then(function () { return req(relay + '/breeze/quotes', { method: 'POST', headers: h, body: body }); }).then(function (t) { return parseBreeze(t, ex); })
      .catch(function (e) { e.message = e.message + (code !== String(item.symbol).toUpperCase() ? '' : ' (ICICI code for ' + item.symbol + '? add it to the symbol map)'); throw e; });
  }

  // ---------- NSE through the relay ----------
  function nseQuote(k, item) {
    var relay = needRelay(k);
    return req(relay + '/nse/quote?symbol=' + encodeURIComponent(item.symbol), { headers: relayHeaders(k) }).then(function (t) { var q = C.parseNseQuote(t); q.src = 'nse'; q.via = 'relay'; return q; });
  }

  // ---------- BSE: direct where CORS allows, then relay ----------
  var bseDirect = { blockedUntil: 0 };
  function bseQuote(k, item, ctx) {
    return (ctx && ctx.bseCode ? ctx.bseCode(item) : Promise.resolve(item.bse)).then(function (code) {
      if (!code) throw new Error('BSE code unknown for ' + item.symbol);
      var path = 'https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w?Debtflag=&scripcode=' + encodeURIComponent(code) + '&seriesid=';
      var direct = Date.now() > bseDirect.blockedUntil ? req(path, { headers: { Accept: 'application/json' } }, 10000).then(function (t) { var q = C.parseBseHeader(t); q.via = 'direct'; return q; }, function (e) { bseDirect.blockedUntil = Date.now() + 30 * 60000; throw e; }) : Promise.reject(new Error('BSE direct blocked by CORS'));
      return direct.catch(function (e) {
        if (!k.relayUrl) throw new Error('BSE direct: ' + e.message + ' · add a relay URL to this key');
        return req(needRelay(k) + '/bse/quote?scripcode=' + encodeURIComponent(code), { headers: relayHeaders(k) }).then(function (t) { var q = C.parseBseHeader(t); q.via = 'relay'; return q; });
      }).then(function (q) { q.src = 'bse'; q.exCode = code; return q; });
    });
  }

  // ---------- custom JSON API ----------
  function findPrice(o, depth) {
    if (!o || typeof o !== 'object' || depth > 5) return NaN;
    var names = ['ltp', 'lastPrice', 'last_price', 'price', 'regularMarketPrice', 'close', 'LTP'];
    for (var i = 0; i < names.length; i++) { var v = num(o[names[i]]); if (isFinite(v) && v > 0) return v; }
    var ks = Object.keys(o);
    for (var j = 0; j < ks.length; j++) { var r = findPrice(o[ks[j]], (depth || 0) + 1); if (isFinite(r)) return r; }
    return NaN;
  }
  function customQuote(k, item, ctx) {
    var tpl = String(k.relayUrl || '').trim();
    if (!/^https:\/\//i.test(tpl)) return Promise.reject(new Error('Custom API: set an https URL template with {symbol}'));
    var needBse = /\{bse\}/.test(tpl);
    return (needBse && ctx && ctx.bseCode ? ctx.bseCode(item) : Promise.resolve('')).then(function (bse) {
      var url = tpl.replace(/\{symbol\}/g, encodeURIComponent(item.symbol)).replace(/\{exchange\}/g, encodeURIComponent(item.exchange || 'NSE')).replace(/\{isin\}/g, encodeURIComponent(item.isin || '')).replace(/\{bse\}/g, encodeURIComponent(bse || ''));
      var h = relayHeaders(k, { Accept: 'application/json' });
      if (k.apiKey) h['X-API-Key'] = k.apiKey;
      if (k.session) h.Authorization = 'Bearer ' + k.session;
      if (k.clientCode) h['X-Client-Code'] = k.clientCode;
      return req(url, { headers: h }).then(function (t) {
        var p = findPrice(JSON.parse(t), 0);
        if (!isFinite(p)) throw new Error('Custom API: no price field in the reply');
        return { price: p, time: Date.now(), src: item.exchange === 'BSE' ? 'bse' : 'nse', via: 'custom' };
      });
    });
  }

  // quotes(key, items, ctx) -> { quotes:{ys:q}, errors:{ys:msg}, updates:{...fields to save back on the key} }
  function quotes(k, items, ctx) {
    var out = { quotes: {}, errors: {}, updates: {} };
    if (!usable(k)) return Promise.resolve(out);
    var gap = k.provider === 'breeze' ? 650 : (k.provider === 'bse' ? 300 : 250);
    var start = k.provider === 'breeze' ? breezeSession(k, out.updates) : Promise.resolve(null);
    return start.then(function (session) {
      return pool(items, 2, gap, function (it) {
        if (k.provider === 'breeze') return breezeQuote(k, it, session);
        if (k.provider === 'nse') return nseQuote(k, it);
        if (k.provider === 'bse') return bseQuote(k, it, ctx);
        return customQuote(k, it, ctx);
      }).then(function (res) {
        res.forEach(function (r, i) { var ys = items[i].ys; if (r instanceof Error) out.errors[ys] = r.message; else out.quotes[ys] = r; });
        return out;
      });
    }, function (e) { items.forEach(function (it) { out.errors[it.ys] = e.message; }); return out; });
  }
  function test(k, ctx) {
    var sample = k.provider === 'bse' ? { ys: 'T', symbol: 'RELIANCE', exchange: 'BSE', bse: '500325' } : { ys: 'T', symbol: k.provider === 'breeze' ? (codeMap(k).RELIANCE || 'RELIND') : 'RELIANCE', exchange: 'NSE', breezeCode: 'RELIND' };
    var t0 = Date.now();
    var relayPing = k.relayUrl && k.provider !== 'custom' ? req(trimSlash(k.relayUrl) + '/health', { headers: relayHeaders(k) }, 10000).then(function (t) { return '✅ Relay reachable (' + t.slice(0, 60) + ')'; }, function (e) { return '❌ Relay: ' + e.message; }) : Promise.resolve('');
    return relayPing.then(function (ping) {
      return quotes(Object.assign({}, k, { enabled: true, expiry: '' }), [sample], ctx).then(function (r) {
        var q = r.quotes.T, line = q ? '✅ RELIANCE ' + q.price.toFixed(2) + ' (' + q.src.toUpperCase() + ' via ' + q.via + ') · ' + (Date.now() - t0) + ' ms' : '❌ ' + (r.errors.T || 'no quote');
        return { text: [ping, line].filter(Boolean).join('\n'), updates: r.updates, ok: !!q };
      });
    });
  }

  // ---------- Dropbox (the user's own app; files live in its private App folder) ----------
  var DBX_AUTH = 'https://www.dropbox.com/oauth2/authorize', DBX_TOKEN = 'https://api.dropboxapi.com/oauth2/token';
  var PK_KEY = 'fp_dbx_pkce';
  function s256(v) { return crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)).then(function (h) { return window.Secure.crypto.b64url(h); }); }
  var Dropbox = {
    redirectUri: function () { return location.origin + location.pathname.replace(/index\.html$/, ''); },
    startAuth: function (appKey) {
      if (!appKey) return Promise.reject(new Error('Enter your Dropbox app key'));
      var verifier = window.Secure.crypto.b64url(window.Secure.crypto.rand(48)), state = window.Secure.crypto.b64url(window.Secure.crypto.rand(16));
      return s256(verifier).then(function (ch) {
        sessionStorage.setItem(PK_KEY, JSON.stringify({ v: verifier, s: state, k: appKey, t: Date.now() }));
        return DBX_AUTH + '?client_id=' + encodeURIComponent(appKey) + '&response_type=code&token_access_type=offline&code_challenge_method=S256&code_challenge=' + ch + '&state=' + state + '&redirect_uri=' + encodeURIComponent(Dropbox.redirectUri());
      });
    },
    // the page came back from Dropbox with ?code=&state=
    pending: function () {
      var m = location.search.match(/[?&]code=([^&]+)/), s = location.search.match(/[?&]state=([^&]+)/), p = null;
      try { p = JSON.parse(sessionStorage.getItem(PK_KEY) || 'null'); } catch (e) { }
      if (!m || !s || !p || decodeURIComponent(s[1]) !== p.s || Date.now() - p.t > 15 * 60000) return null;
      return { code: decodeURIComponent(m[1]), verifier: p.v, appKey: p.k };
    },
    clearPending: function () { sessionStorage.removeItem(PK_KEY); try { history.replaceState(null, '', location.pathname + '?tab=settings'); } catch (e) { } },
    finishAuth: function (pend) {
      var body = 'grant_type=authorization_code&code=' + encodeURIComponent(pend.code) + '&client_id=' + encodeURIComponent(pend.appKey) + '&code_verifier=' + encodeURIComponent(pend.verifier) + '&redirect_uri=' + encodeURIComponent(Dropbox.redirectUri());
      return req(DBX_TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body }).then(function (t) {
        var j = JSON.parse(t); if (!j.access_token) throw new Error('Dropbox did not return a token');
        return { mode: 'oauth', appKey: pend.appKey, refresh: j.refresh_token || '', access: j.access_token, accessExp: Date.now() + ((j.expires_in || 14400) - 120) * 1000, account: j.account_id || '' };
      });
    },
    // -> Promise<{ token, updates }> ; refreshes a short-lived OAuth token when needed
    token: function (cfg) {
      cfg = cfg || {};
      if (cfg.mode === 'token' && cfg.token) return Promise.resolve({ token: cfg.token, updates: null });
      if (cfg.mode === 'oauth') {
        if (cfg.access && cfg.accessExp > Date.now()) return Promise.resolve({ token: cfg.access, updates: null });
        if (!cfg.refresh) return Promise.reject(new Error('Dropbox sign-in expired: connect again'));
        return req(DBX_TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(cfg.refresh) + '&client_id=' + encodeURIComponent(cfg.appKey) }).then(function (t) {
          var j = JSON.parse(t); if (!j.access_token) throw new Error('Dropbox refresh failed');
          var up = { access: j.access_token, accessExp: Date.now() + ((j.expires_in || 14400) - 120) * 1000 };
          return { token: j.access_token, updates: up };
        });
      }
      return Promise.reject(new Error('Dropbox is not connected'));
    },
    upload: function (token, path, text) {
      return req('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': JSON.stringify({ path: path, mode: 'overwrite', autorename: false, mute: true }) }, body: new Blob([text], { type: 'application/octet-stream' }) }, 120000).then(function (t) { return JSON.parse(t); });
    },
    download: function (token, path) {
      return req('https://content.dropboxapi.com/2/files/download', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Dropbox-API-Arg': JSON.stringify({ path: path }) } }, 120000);
    },
    list: function (token) {
      return req('https://api.dropboxapi.com/2/files/list_folder', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '', recursive: false }) }).then(function (t) {
        return (JSON.parse(t).entries || []).filter(function (e) { return e['.tag'] === 'file' && /\.dpbk(\.json)?$|\.json$/i.test(e.name); }).sort(function (a, b) { return String(b.server_modified).localeCompare(String(a.server_modified)); });
      });
    },
    revoke: function (token) { return req('https://api.dropboxapi.com/2/auth/token/revoke', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).catch(function () { }); }
  };

  window.LiveData = {
    PROVIDERS: PROVIDERS, provider: provider, quotes: quotes, test: test, usable: usable, expired: expired, daysLeft: daysLeft, covers: covers, supports: supports,
    breezeChecksum: breezeChecksum, breezeTimestamp: breezeTimestamp, parseBreeze: parseBreeze, codeMap: codeMap, istDay: istDay,
    Dropbox: Dropbox
  };
})();

/**
 * Dugar Portfolio live-data relay (Cloudflare Worker, free plan).
 *
 * Forwards price requests from the Dugar Portfolio app to:
 *   - ICICI Breeze  (https://api.icicidirect.com/breezeapi/api/v1/)  customerdetails + quotes
 *   - NSE India     (https://www.nseindia.com/api/...)               with the cookie warm-up NSE needs
 *   - BSE India     (https://api.bseindia.com/...)                    with the Referer BSE needs
 *
 * Locked down two ways:
 *   1. Browser origin must be in ALLOWED_ORIGINS (default https://brassberrynine.github.io and https://brassberrythree-cpu.github.io)
 *   2. Every request must carry the shared secret in the X-Relay-Token header (env RELAY_TOKEN)
 *
 * Breeze signing (per the Breeze API spec):
 *   X-Checksum  = "token " + SHA256( X-Timestamp + <exact JSON body> + <secret key> )
 *   X-Timestamp = UTC ISO-8601 with .000Z milliseconds, e.g. 2026-11-29T10:15:00.000Z
 *   X-AppKey    = app key,  X-SessionToken = base64("<user_id>:<session_key>") from customerdetails
 * The app normally signs on the phone (the secret never reaches this relay) and sends X-Breeze-Checksum.
 * If you prefer to keep the secret here instead, set env BREEZE_SECRET (and optionally BREEZE_APP_KEY) and
 * leave the API secret empty in the app: the relay then generates the timestamp + checksum itself.
 *
 * Breeze expects GET requests WITH a JSON body, which fetch() refuses to send, so those calls are written
 * as raw HTTP/1.1 over a TLS socket (cloudflare:sockets).
 *
 * Environment (Settings > Variables and Secrets):
 *   RELAY_TOKEN      (secret, required)  long random string; paste the same value into the app's key form
 *   ALLOWED_ORIGINS  (optional)          comma list, default "https://brassberrynine.github.io,https://brassberrythree-cpu.github.io" (add the origin of any other site that runs the app)
 *   BREEZE_SECRET    (secret, optional)  only if the relay should sign Breeze requests
 *   BREEZE_APP_KEY   (optional)          if set, only this Breeze app key may use the relay
 *
 * Nothing is logged or stored by this script.
 */
import { connect } from 'cloudflare:sockets';

const BREEZE = 'https://api.icicidirect.com/breezeapi/api/v1/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const PROXY_HOSTS = ['www.nseindia.com', 'api.bseindia.com', 'query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const te = new TextEncoder();
const td = new TextDecoder();

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || 'https://brassberrynine.github.io,https://brassberrythree-cpu.github.io').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
    const originOk = !origin || allowed.includes(origin);
    const cors = originOk && origin ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Relay-Token, X-Breeze-AppKey, X-Breeze-Session, X-Breeze-Timestamp, X-Breeze-Checksum',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    } : { 'Vary': 'Origin' };
    const reply = (body, status = 200, type = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

    if (!originOk) return reply({ error: 'origin not allowed' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!env.RELAY_TOKEN) return reply({ error: 'relay not configured: set the RELAY_TOKEN secret' }, 500);

    const url = new URL(request.url);
    const token = request.headers.get('X-Relay-Token') || (url.pathname === '/proxy' ? url.searchParams.get('token') : '') || '';
    if (!(await safeEqual(token, env.RELAY_TOKEN))) return reply({ error: 'bad relay token' }, 401);

    try {
      switch (url.pathname) {
        case '/':
        case '/health':
          return reply('ok dugar-relay 1.0', 200, 'text/plain');
        case '/breeze/session':
          return await breezeSession(request, env, reply);
        case '/breeze/quotes':
          return await breezeQuotes(request, env, reply);
        case '/nse/quote':
          return await nseQuote(url, reply);
        case '/bse/quote':
          return await bseQuote(url, reply);
        case '/proxy':
          return await proxy(url, reply);
        default:
          return reply({ error: 'not found' }, 404);
      }
    } catch (e) {
      return reply({ error: String((e && e.message) || e).slice(0, 300) }, 502);
    }
  }
};

// ---------------------------------------------------------------- Breeze
export async function sha256Hex(s) {
  const h = await crypto.subtle.digest('SHA-256', te.encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export function breezeTimestamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.000Z`;
}
export async function breezeChecksum(ts, body, secret) { return 'token ' + (await sha256Hex(ts + body + secret)); }

async function breezeSession(request, env, reply) {
  if (request.method !== 'POST') return reply({ error: 'POST only' }, 405);
  const j = await request.json().catch(() => null);
  if (!j || !j.appKey || !j.sessionToken) return reply({ error: 'appKey and sessionToken required' }, 400);
  if (env.BREEZE_APP_KEY && j.appKey !== env.BREEZE_APP_KEY) return reply({ error: 'app key not allowed on this relay' }, 403);
  const body = JSON.stringify({ SessionToken: String(j.sessionToken), AppKey: String(j.appKey) });
  const r = await httpsRaw('GET', BREEZE + 'customerdetails', { 'Content-Type': 'application/json' }, body);
  let data; try { data = JSON.parse(r.body); } catch (e) { return reply({ error: 'Breeze said: ' + r.body.slice(0, 200) }, 502); }
  const s = data && data.Success && data.Success.session_token;
  if (!s) return reply({ error: (data && data.Error) || 'no session token', Status: data && data.Status }, 400);
  return reply({ session_token: s }); // only the token goes back (no personal customer details)
}

async function breezeQuotes(request, env, reply) {
  if (request.method !== 'POST') return reply({ error: 'POST only' }, 405);
  const body = await request.text(); // exact bytes: the checksum covers this string
  let q; try { q = JSON.parse(body); } catch (e) { return reply({ error: 'JSON body required' }, 400); }
  if (!q || typeof q.stock_code !== 'string' || !/^(NSE|BSE|NFO|BFO|MCX|NDX)$/i.test(String(q.exchange_code || ''))) return reply({ error: 'stock_code and exchange_code required' }, 400);
  const appKey = request.headers.get('X-Breeze-AppKey') || '';
  const session = request.headers.get('X-Breeze-Session') || '';
  if (!appKey || !session) return reply({ error: 'X-Breeze-AppKey and X-Breeze-Session required' }, 400);
  if (env.BREEZE_APP_KEY && appKey !== env.BREEZE_APP_KEY) return reply({ error: 'app key not allowed on this relay' }, 403);
  let ts = request.headers.get('X-Breeze-Timestamp') || '';
  let checksum = request.headers.get('X-Breeze-Checksum') || '';
  if (!checksum) {
    if (!env.BREEZE_SECRET) return reply({ error: 'no checksum sent and BREEZE_SECRET not set on the relay' }, 400);
    ts = breezeTimestamp();
    checksum = await breezeChecksum(ts, body, env.BREEZE_SECRET);
  }
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/.test(ts)) return reply({ error: 'bad X-Breeze-Timestamp' }, 400);
  const r = await httpsRaw('GET', BREEZE + 'quotes', {
    'Content-Type': 'application/json', 'X-Checksum': checksum, 'X-Timestamp': ts, 'X-AppKey': appKey, 'X-SessionToken': session, 'User-Agent': UA
  }, body);
  return reply(r.body || '{}', r.status >= 200 && r.status < 500 ? 200 : 502);
}

// ---------------------------------------------------------------- NSE (cookie warm-up)
let nseCookie = '', nseCookieAt = 0;
async function nseCookies(force) {
  if (!force && nseCookie && Date.now() - nseCookieAt < 4 * 60 * 1000) return nseCookie;
  const r = await fetch('https://www.nseindia.com/get-quotes/equity?symbol=RELIANCE', { headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en-IN,en;q=0.9' }, redirect: 'follow' });
  const list = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  nseCookie = list.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  nseCookieAt = Date.now();
  return nseCookie;
}
async function nseGet(path, retry = true) {
  const cookie = await nseCookies(!retry);
  const r = await fetch('https://www.nseindia.com' + path, { headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-IN,en;q=0.9', Referer: 'https://www.nseindia.com/get-quotes/equity', Cookie: cookie } });
  const t = await r.text();
  if ((r.status === 401 || r.status === 403 || !t.trim().startsWith('{')) && retry) return nseGet(path, false);
  if (!r.ok || !t.trim().startsWith('{')) throw new Error('NSE ' + r.status + ' (NSE may block this relay\'s IP range)');
  return t;
}
async function nseQuote(url, reply) {
  const sym = String(url.searchParams.get('symbol') || '').toUpperCase();
  if (!/^[A-Z0-9&\-_.]{1,20}$/.test(sym)) return reply({ error: 'symbol required' }, 400);
  const s = encodeURIComponent(sym);
  try { return reply(await nseGet('/api/quote-equity?symbol=' + s)); } catch (e) {
    return reply(await nseGet('/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolData&marketType=N&series=EQ&symbol=' + s));
  }
}

// ---------------------------------------------------------------- BSE
async function bseQuote(url, reply) {
  const code = String(url.searchParams.get('scripcode') || '');
  if (!/^\d{6}$/.test(code)) return reply({ error: '6-digit scripcode required' }, 400);
  const r = await fetch('https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w?Debtflag=&scripcode=' + code + '&seriesid=', { headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://www.bseindia.com/', Origin: 'https://www.bseindia.com' } });
  const t = await r.text();
  if (!r.ok) throw new Error('BSE ' + r.status);
  return reply(t);
}

// ---------------------------------------------------------------- generic proxy (allow-listed hosts only)
async function proxy(url, reply) {
  let target; try { target = new URL(url.searchParams.get('url') || ''); } catch (e) { return reply({ error: 'url required' }, 400); }
  if (target.protocol !== 'https:' || !PROXY_HOSTS.includes(target.hostname)) return reply({ error: 'host not allowed' }, 403);
  if (target.hostname === 'www.nseindia.com') return reply(await nseGet(target.pathname + target.search));
  const h = { 'User-Agent': UA, Accept: 'application/json, text/plain, */*' };
  if (target.hostname === 'api.bseindia.com') { h.Referer = 'https://www.bseindia.com/'; h.Origin = 'https://www.bseindia.com'; }
  const r = await fetch(target.toString(), { headers: h });
  return reply(await r.text(), r.status, (r.headers.get('content-type') || 'text/plain').split(';')[0]);
}

// ---------------------------------------------------------------- helpers
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256Hex(String(a || '')), sha256Hex(String(b || ''))]);
  let d = x.length ^ y.length; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0 && !!a;
}
function cleanHeader(v) { v = String(v); if (/[\r\n]/.test(v) || !/^[\x20-\x7e]*$/.test(v)) throw new Error('bad header value'); return v; }

/** HTTP/1.1 request over TLS (lets us send GET with a body, as the Breeze API requires). */
export async function httpsRaw(method, urlStr, headers, body, opts = {}) {
  const u = new URL(urlStr);
  const open = opts.connect || connect;
  const socket = open({ hostname: u.hostname, port: Number(u.port) || 443 }, { secureTransport: 'on', allowHalfOpen: false });
  const bodyBytes = te.encode(body || '');
  let head = `${method} ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.hostname}\r\nConnection: close\r\nAccept-Encoding: identity\r\nContent-Length: ${bodyBytes.length}\r\n`;
  for (const [k, v] of Object.entries(headers || {})) { if (!/^[A-Za-z0-9-]+$/.test(k)) throw new Error('bad header name'); head += `${k}: ${cleanHeader(v)}\r\n`; }
  if (!headers || !Object.keys(headers).some((k) => k.toLowerCase() === 'accept')) head += 'Accept: application/json\r\n';
  head += '\r\n';
  const writer = socket.writable.getWriter();
  const hb = te.encode(head), all = new Uint8Array(hb.length + bodyBytes.length);
  all.set(hb, 0); all.set(bodyBytes, hb.length);
  await writer.write(all);
  writer.releaseLock();
  const raw = await readAll(socket.readable, opts.timeoutMs || 15000, 2 * 1024 * 1024);
  try { await socket.close(); } catch (e) { /* already closed */ }
  return parseHttpResponse(raw);
}
async function readAll(readable, timeoutMs, limit) {
  const reader = readable.getReader(), parts = [];
  let size = 0, timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('upstream timeout')), timeoutMs); });
  try {
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      parts.push(value); size += value.length;
      if (size > limit) throw new Error('upstream reply too large');
      // stop early once a Content-Length body is complete (some servers keep the socket open)
      const got = joinBytes(parts, size), cut = indexOfCRLF2(got);
      if (cut > 0) {
        const hdr = td.decode(got.subarray(0, cut)).toLowerCase(), m = hdr.match(/\r\ncontent-length:\s*(\d+)/);
        if (m && got.length >= cut + 4 + Number(m[1])) break;
        if (/\r\ntransfer-encoding:\s*chunked/.test(hdr) && td.decode(got.subarray(Math.max(cut, got.length - 7))).endsWith('0\r\n\r\n')) break;
      }
    }
  } finally { clearTimeout(timer); try { reader.releaseLock(); } catch (e) { /* ignore */ } }
  return joinBytes(parts, size);
}
function joinBytes(parts, size) { const o = new Uint8Array(size); let p = 0; for (const x of parts) { o.set(x, p); p += x.length; } return o; }
function indexOfCRLF2(b) { for (let i = 0; i + 3 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10 && b[i + 2] === 13 && b[i + 3] === 10) return i; return -1; }
export function parseHttpResponse(raw) {
  const cut = indexOfCRLF2(raw);
  if (cut < 0) throw new Error('bad upstream response');
  const lines = td.decode(raw.subarray(0, cut)).split('\r\n');
  const status = Number((lines[0].match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/) || [])[1] || 0);
  const headers = {};
  for (const l of lines.slice(1)) { const i = l.indexOf(':'); if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
  let body = raw.subarray(cut + 4);
  if (/chunked/i.test(headers['transfer-encoding'] || '')) {
    const out = []; let p = 0, total = 0;
    for (;;) {
      let e = p; while (e + 1 < body.length && !(body[e] === 13 && body[e + 1] === 10)) e++;
      const n = parseInt(td.decode(body.subarray(p, e)).split(';')[0].trim(), 16);
      if (!n || isNaN(n)) break;
      out.push(body.subarray(e + 2, e + 2 + n)); total += n; p = e + 2 + n + 2;
      if (p >= body.length) break;
    }
    body = joinBytes(out, total);
  } else if (headers['content-length']) body = body.subarray(0, Number(headers['content-length']));
  return { status, headers, body: td.decode(body) };
}

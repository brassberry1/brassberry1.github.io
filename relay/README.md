# Dugar Portfolio live-data relay (free Cloudflare Worker)

Browsers cannot call ICICI Breeze, NSE or (usually) BSE directly from another website: Breeze needs signed
GET-with-body requests, NSE needs cookies from its own site, and both refuse cross-site (CORS) requests.
This small Worker forwards **only** those quote calls for **your** app. It stores nothing and logs nothing.

* Accepts browser requests only from the app's own sites: `https://brassberrynine.github.io` and
  `https://brassberrythree-cpu.github.io` (default). If you open the app from any other address, add that site's
  **origin** (scheme + host only, no path: e.g. `https://brassberrythree-cpu.github.io`, not `…/brassberry2/`) to `ALLOWED_ORIGINS`.
* Every request must carry your shared secret in the `X-Relay-Token` header (`RELAY_TOKEN`).
* Breeze requests are signed on your phone (`X-Checksum = "token " + SHA256(timestamp + body + secret)`), so your
  Breeze **secret key never reaches the relay**. (Optional: keep the secret on the relay instead, see below.)

Routes: `GET /health`, `POST /breeze/session`, `POST /breeze/quotes`, `GET /nse/quote?symbol=RELIANCE`,
`GET /bse/quote?scripcode=500325`, `GET /proxy?url=…` (NSE / BSE / Yahoo hosts only).

## Deploy (free, about 5 minutes, no installs)

1. Sign up / sign in at <https://dash.cloudflare.com> (free plan is enough: 100 000 requests a day).
2. **Workers & Pages › Create › Create Worker**. Name it e.g. `dugar-relay`, press **Deploy**.
3. Press **Edit code**, delete the sample, paste the whole of `worker.js` from this folder, press **Deploy**.
4. **Settings › Variables and Secrets › Add**:
   * `RELAY_TOKEN` — type **Secret** — a long random value (e.g. 32+ characters from a password manager).
   * optional `ALLOWED_ORIGINS` — text — default `https://brassberrynine.github.io,https://brassberrythree-cpu.github.io`.
     If you set it yourself, include **every** site you open the app from, comma-separated, origin only (no path),
     e.g. `https://brassberrynine.github.io,https://brassberrythree-cpu.github.io`. A relay that answers
     `origin not allowed` means this site's origin is missing here.
   * optional `BREEZE_SECRET` — Secret — only if you want the relay (not the phone) to sign Breeze requests;
     then leave “Secret key” empty in the app.
   * optional `BREEZE_APP_KEY` — text — lock the relay to your one Breeze app key.
   Press **Deploy** again after adding variables.
5. Note the address, e.g. `https://dugar-relay.<your-name>.workers.dev`.
   Quick check (should print `ok dugar-relay 1.0`):
   `curl -H "X-Relay-Token: <your token>" https://dugar-relay.<your-name>.workers.dev/health`

Command-line alternative: `npm i -g wrangler && wrangler login`, then in this folder
`wrangler deploy worker.js --name dugar-relay --compatibility-date 2024-09-23` and
`wrangler secret put RELAY_TOKEN`.

## Use it in the app

Menu › **API keys & live data** › *Create key vault* (once) › **+ Add API key**:

| Provider | Fill in |
|---|---|
| ICICI Breeze | App key, Secret key, **Session token** = today's *API session* (see below), Relay URL, Relay token, Symbol map |
| NSE India | Relay URL + Relay token (no key needed) |
| BSE India | Nothing required; Relay URL + token make it reliable (bseindia.com normally blocks other sites) |
| Custom | Quote URL template with `{symbol}`, `{exchange}`, `{isin}`, `{bse}`; key → `X-API-Key`, session → `Bearer` |

Press **⚡ Test**: it checks the relay and fetches RELIANCE. “Use for” decides which persons' holdings the key prices
(default: whole family). Keys are tried in list order, then the public NSE / BSE / Yahoo routes as before.

### ICICI Breeze daily session
1. Create an app at <https://api.icicidirect.com/apiuser/home> (gives App key + Secret key).
2. Every trading day open `https://api.icicidirect.com/apiuser/login?api_key=<URL-encoded app key>`, log in, and copy
   the `apisession=` value from the address you are sent to. Paste it as **Session token** (Edit key). It is valid
   for that day; the app swaps it for the Breeze session token through `/breeze/session` and caches it for the day.
3. Breeze uses ICICI stock codes, not NSE symbols (RELIANCE = RELIND, INFY = INFTEC, HDFCBANK = HDFBAN …). Add any
   that differ under **Symbol map** as `NSE=ICICI` pairs; the key's Test / last-run line names stocks that failed.

## Limits worth knowing
* **NSE** blocks many cloud IP ranges; if `/nse/quote` returns 401/403 the app falls back to BSE / Yahoo automatically.
* **Breeze** rejects requests whose timestamp is off by more than a few seconds, so the phone clock must be set to
  automatic time. Breeze allows about 100 calls a minute / 5 000 a day; the app spaces calls ~0.65 s apart.
* Breeze calls are written over a raw TLS socket (`cloudflare:sockets`) because Breeze expects a JSON body on GET.
* Free Workers have a 10 ms CPU limit per request: plenty for forwarding; nothing heavy runs here.

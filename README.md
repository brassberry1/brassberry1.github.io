# Dugar Portfolio (web app) v2.7.9

**Dugar Portfolio** · Dugar Family Portfolio

Family portfolio tracker (stocks, MFs, FDs, PPF/EPF/NPS…). Static PWA: all data stays in the browser on the device.

## Features
- Family portfolio across persons and sub-folders: stocks (NSE / BSE, long and short), mutual funds, FDs, PPF, EPF, NPS, gold, bonds, property, crypto.
- Live prices from NSE / BSE with Yahoo Finance fallback; MF NAVs from mfapi.in / AMFI.
- Statement import (Excel, CSV, PDF, pasted text) for most Indian brokers and CAS; FD receipt scan.
- Dashboard, reports (movers, volume, 52-week, all-time high / low, non-performers, events, shareholding, insights), sector analysis and heatmaps.
- FD calculator with maturity reminders; PAN / Aadhaar profile scan; encrypted backup (file or Dropbox). All data stays on the device.
- **New in 2.7.9:** FDs can be marked *Closed (paid out)* or *Renewed* and then leave net worth and every total (still listed under *Closed / renewed*); one-tap *Add renewed FD*.
- **New in 2.7.9:** Reports › *New listings* (stocks you hold that listed in the last 12 months: listing date, approx. listing price = first month close, 1-month return, return since listing, your return).
- **New in 2.7.9:** *Not trading* virtual folder (Reports, Menu, side menu): stocks with no price found, no trade for 90 days or zero volume for 3 months, with the reason; optional move into a real "Not trading" sub-folder (Undo kept) and a manual value per share.
- **New in 2.7.9:** *Themes* section (Menu › Themes, top of Settings) with *Mint* and *Midnight* theme kits; optional 5-slot *Side panel* of shortcuts (Menu › Side panel); folder and person rows on Home tinted green / red by overall return (Heat data style).

## What's new in 2.5.0
- **Responsive cards and grids.** Phones (360–430 px) and computers, in all three layouts. Fixes the *Cards / grid* layout, where the layout picker's `.layout-grid` CSS class also matched `body.layout-grid` and squeezed the whole app into 150 px columns (now `.layout-pick`). Grids use `auto-fit` / `minmax`, KPI tiles are two across on phones, and nothing scrolls sideways. Tables that are not turned into cards (asset mix, returns, market cap) scroll inside their own card. Mobile card tables are marked `.tbl-wrap.cardwrap`.
- **Market cap split.** Large / Mid / Small / Micro by SEBI / AMFI rank (top 100 / 101–250 / 251–500 / rest), plus ETF. Shows as a chart, a table and filter chips in **Stocks**, in **Analysis › Market cap** and in the dashboard allocation chips. The app has no market-cap feed, so it uses a built-in snapshot of well-known NSE symbols (`Core.capOf` in `js/core.js`, approx. AMFI list H2 2025). Stocks not in it show as *Unclassified*. You can set the bucket for any stock; it is saved in `state.capOverride` and kept in backups.
- **Exit confirmation.** Menu › Exit app and back on Home both ask “Exit Dugar Portfolio?” Yes / No. Android Chrome skips history entries added without a tap, so back used to leave without asking. The guard entry is now added again after the first real tap. Yes closes the installed app; in a normal browser tab (which a page cannot close) it shows a “closed” screen. In an installed app window on a computer, closing the window gets the browser's own “Leave?” question.
- **Branding.** “Dugar Portfolio” with “Dugar Family Portfolio” below it in the header (Home), splash, side menu, page title and installed-app name.
- **Stocks, Mutual funds and Fixed deposits menus.** Each has its own entry (side menu, bottom bar, quick tiles, app shortcuts) with its own list, totals and charts. *All holdings* stays.
- **Heatmaps.** For the whole family or the person / folder picked at the top. Red = loss, green = gain, colour strength by % change: today's change (full colour at ±4 %) or overall P&L % (±40 %). Shows stocks or all assets, plus a family heatmap with one tile per person.
- **Net worth and returns.** The dashboard hero shows returns for this year (since 1 Jan), this quarter and yearly (XIRR from buy dates, else CAGR, else simple return). A table gives the whole family and each person. Start-of-period values are the stock's month-end close (Yahoo monthly spark, cached in `CACHE.stats`), the fund's NAV (mfapi.in history, `CACHE.mfRef`) and the FD's accrued value. Holdings bought later start at cost. PPF / EPF / other assets have no price history and are left out, with the coverage shown.
- **Home banner.** A stock-market illustration (`img/market-hero.svg`, bundled and pre-cached) on the Home screen only.
- **FD calculator.** Uses principal, rate, start date and tenure / maturity date. Compounding is quarterly by default (Indian bank standard). It shows the maturity amount, interest at maturity, today's value, interest so far, effective yield and days left. A missing rate is worked out from the receipt's maturity amount, and a missing principal from the rate and maturity amount. The calculation shows in the FD form, in the new Fixed deposits menu, and after scanning a receipt.
- **PAN / Aadhaar extraction.** Profiles › Scan, or inside a profile and its Edit form: photo or PDF, OCR on the device (`lib/ocr`, PDF pages rendered with pdf.js). It reads name, father's / guardian name, date of birth, gender, PAN (`[A-Z]{5}[0-9]{4}[A-Z]`), Aadhaar (12 digits, shown masked `XXXX XXXX 1234` until you tap Show) and address (Aadhaar back). A review sheet lets you edit and untick fields before saving. Nothing is uploaded. Profiles gain *Father's name* and *Gender* fields.

## What's new in 2.1.0
- 13 themes (Settings › Appearance & behaviour).
- Back button option: go back to the previous screen and exit only from Home (default), press twice on Home to exit, or always exit.
- Dashboard tiles are tappable: Advances / declines opens the list of advancing and declining stocks (heatmap or colour list, default set in Settings); Dividends opens dividend earned by each share; Holdings and In profit open the filtered holdings list.
- Update button: Menu › Check for updates (also Settings and About). The app also checks `version.json` on its own.

## What's new in 2.4.0
- **Company names instead of ISINs / numbers.** Holdings imported with only an ISIN or a numeric code (e.g. NLC India from an Upstox / broker statement, `INE589A01014` or `513683`) are shown by company name everywhere: holdings (list and combined view), dashboard tiles and treemap, advances / declines, heatmaps, reports, insights and analysis. Order: the name in the import file → names already resolved on the device (`state.names`, kept in backups) → a small built-in ISIN / BSE-code list (`Core.KNOWN_NAMES` in `js/core.js`) → the name from the price quote → a Yahoo Finance search by ISIN / code (needs network; at most 15 lookups per refresh, a miss is retried after 24 h). The ISIN stays visible as secondary detail.
- **Market indices heatmap.** Nifty 50, Sensex, Bank Nifty and the other benchmark and sector indices are shown as a heatmap tile grid (green / red intensity by today's % change, same colour scale as the advances / declines heatmap; full colour at ±2 %, India VIX coloured inversely). Benchmarks first, sectors sorted by move, up / down count, legend; tap a tile for level and previous close. On the dashboard, Reports › Heatmaps and Analysis › Sector-wise.
- **Exit confirmation is enforced.** On the Home dashboard, back always shows a Yes / No dialog "Exit Dugar Portfolio?" (browser, installed PWA and Android app). The older back-button choices (exit without asking, press twice, always exit) are retired and existing settings are migrated. Menu › Exit app asks the same. Back while the dialog is open = No.
- **Three layouts** (Settings › Appearance & behaviour › Layout, separate from colour themes, saved on the device): *Classic* (as before), *Compact* (dense lists, smaller cards, 4-across KPIs, tighter tables), *Cards / grid* (big tile dashboard with quick-access tiles, rounded large KPI tiles, bottom navigation bar; the side menu becomes a pop-out "More").
- **"Dugar Family" splash** for about 1.5 s when the app starts (app icon, current theme colours, fades out, tap to skip).

## Releasing an update
1. Change the files.
2. Bump `APP_VERSION` in `js/app.js`, `VERSION` in `sw.js`, and `version` (+ notes) in `version.json` to the same number.
3. Commit / push. Installed apps show "Update available"; tapping Update now refreshes the app files (portfolio data is kept).

## What's new in 2.3.0
- Back on Home asks before exiting (default; Settings › Back button).
- Import: asks whose holdings and which account, reads holder / PAN / client ID / as-on date from the file, shows differences and applies the latest. Upstox xlsx and Mehta Equities PDF (rotated pages) parsed; rows without a symbol keep the statement price.
- Settings › Brokers, banks & accounts.
- Holdings: Unlisted, delisted & zero-value section; per-stock Listing status.
- Advances / declines column list; dashboard allocation chips.

## What's new in 2.2.0
- Profiles (menu): per-person name, DOB, PAN, Aadhaar, banks; Scan PAN / Aadhaar fills them from a photo.
- FD scan: PDF / photo of an FD receipt fills bank, principal, rate, dates, FD no., maturity amount. OCR runs on the device (lib/ocr, tesseract.js). Receipt saved to Documents › FD receipts.
- FD maturity reminders (Settings): dashboard card, notifications, .ics / Google Calendar.
- Documents (menu): folders for FD receipts, ID proofs, etc.
- Analysis (menu): sector-wise (Yahoo sector data, editable), industry, concentration, asset mix by person, FD ladder + ₹5 L DICGC check, income, tax view.

/* Dugar Portfolio 2.6 - bundled sector / industry map for NSE & BSE stocks, mutual-fund categories.
 * Works fully offline (no Yahoo lookup needed). Sector names follow the ones the app already used
 * (Financial Services, Technology, ...), so earlier manual choices keep matching.
 * Order of use in the app: your own choice for the stock > this map (NSE symbol, then BSE code / ISIN via
 * the company name) > Yahoo (if it ever answered) > company-name keywords > "Unclassified".
 */
(function () {
  'use strict';
  var FS = 'Financial Services', TE = 'Technology', EN = 'Energy', CD = 'Consumer Defensive', CC = 'Consumer Cyclical', HC = 'Healthcare',
    IN = 'Industrials', BM = 'Basic Materials', UT = 'Utilities', RE = 'Real Estate', CS = 'Communication Services';
  // [sector, industry, 'SYM SYM ...']
  var RAW = [
    [FS, 'Banks', 'HDFCBANK ICICIBANK SBIN KOTAKBANK AXISBANK INDUSINDBK BANKBARODA PNB CANBK UNIONBANK IDFCFIRSTB FEDERALBNK BANDHANBNK AUBANK YESBANK RBLBANK IDBI INDIANB BANKINDIA CENTRALBK IOB UCOBANK MAHABANK PSB KARURVYSYA CUB DCBBANK SOUTHBANK J&KBANK KTKBANK TMB CSBBANK EQUITASBNK UJJIVANSFB SURYODAY ESAFSFB UTKARSHBNK DHANBANK'],
    [FS, 'NBFC / lending', 'BAJFINANCE BAJAJFINSV SHRIRAMFIN CHOLAFIN MUTHOOTFIN MANAPPURAM M&MFIN LICHSGFIN PNBHOUSING CANFINHOME AAVAS HOMEFIRST APTUS POONAWALLA SUNDARMFIN IIFL CREDITACC FIVESTAR SBFC ABCAPITAL L&TFH LTF PFC RECLTD IRFC HUDCO IREDA JIOFIN TATAINVEST BAJAJHLDNG CHOLAHLDNG MASFIN UGROCAP ARMANFIN SPANDANA FUSION BAJAJHFL'],
    [FS, 'Insurance', 'SBILIFE HDFCLIFE ICICIPRULI ICICIGI LICI GICRE NIACL STARHEALTH MAXFIN NIVABUPA GODIGIT'],
    [FS, 'Capital markets', 'BSE MCX CDSL CAMS KFINTECH ANGELONE MOTILALOFS IIFLSEC HDFCAMC NAM-INDIA UTIAMCCO ABSLAMC 360ONE NUVAMA ICICISEC JMFINANCL GEOJITFSL PRUDENT ANANDRATHI IEX CRISIL ICRA CARERATING'],
    [TE, 'IT services', 'TCS INFY HCLTECH WIPRO TECHM LTIM LTTS PERSISTENT COFORGE MPHASIS OFSS KPITTECH TATAELXSI CYIENT SONATSOFTW BSOFT ZENSARTECH MASTEK HAPPSTMNDS BIRLASOFT ECLERX NEWGEN INTELLECT TANLA ROUTE LATENTVIEW MAPMYINDIA RATEGAIN NAZARA AFFLE SASKEN QUICKHEAL HEXT NIITLTD 3IINFOTECH ZAGGLE'],
    [TE, 'Electronics / EMS', 'DIXON KAYNES SYRMA AMBER PGEL CENTUM AVALON DATAPATTNS MTARTECH'],
    [EN, 'Oil, gas & fuels', 'RELIANCE ONGC IOC BPCL HINDPETRO GAIL OIL PETRONET GSPL IGL MGL GUJGASLTD ATGL MRPL CASTROLIND AEGISLOGS CHENNPETRO HINDOILEXP SELAN'],
    [EN, 'Coal & mining fuels', 'COALINDIA'],
    [EN, 'Renewable energy', 'SUZLON INOXWIND WAAREEENER PREMIERENE BORORENEW INOXGREEN KPIGREEN SWSOLAR'],
    [UT, 'Power', 'NTPC POWERGRID TATAPOWER ADANIPOWER ADANIGREEN ADANIENSOL NHPC SJVN JSWENERGY TORNTPOWER CESC NLCINDIA RPOWER IEX NTPCGREEN ACMESOLAR GIPCL'],
    [CD, 'FMCG', 'HINDUNILVR ITC NESTLEIND BRITANNIA DABUR MARICO GODREJCP COLPAL TATACONSUM EMAMILTD PGHH GILLETTE JYOTHYLAB BAJAJCON HONAUA ZYDUSWELL GODFRYPHLP VBL UBL RADICO MCDOWELL-N UNITDSPR GLOBUSSPR SULA BIKAJI DOMS CCL HATSUN HERITGFOOD PATANJALI AWL KRBL LTFOODS AVANTIFEED BALRAMCHIN TRIVENI EIDPARRY RENUKA DCMSHRIRAM'],
    [CD, 'Retail (staples)', 'DMART'],
    [CC, 'Automobiles', 'MARUTI TATAMOTORS M&M BAJAJ-AUTO HEROMOTOCO EICHERMOT TVSMOTOR ASHOKLEY ESCORTS FORCEMOT OLECTRA ATULAUTO HYUNDAI OLAELEC SMLISUZU TMPV TMCV'],
    [CC, 'Auto components', 'BOSCHLTD MOTHERSON SONACOMS BHARATFORG MRF APOLLOTYRE BALKRISIND CEATLTD JKTYRE TIINDIA UNOMINDA ENDURANCE EXIDEIND ARE&M AMARAJABAT SUNDRMFAST SCHAEFFLER TIMKEN SKFINDIA ZFCVINDIA CRAFTSMAN SANSERA GABRIEL LUMAXIND SUPRAJIT MINDACORP JAMNAAUTO SUBROS VARROC FIEMIND WHEELS SHRIPISTON'],
    [CC, 'Consumer durables', 'TITAN HAVELLS VOLTAS CROMPTON WHIRLPOOL BLUESTARCO VGUARD BATAINDIA RELAXO ORIENTELEC SYMPHONY TTKPRESTIG HAWKINCOOK IFBIND BAJAJELEC CERA KAJARIACER SOMANYCERA ASIANPAINT BERGEPAINT KANSAINER INDIGOPNTS AKZOINDIA PIDILITIND CENTURYPLY GREENPLY GREENPANEL STYLAMIND ASTRAL SUPREMEIND FINPIPE PRINCEPIPE'],
    [CC, 'Retail & internet', 'TRENT ETERNAL ZOMATO SWIGGY NYKAA PAYTM POLICYBZR NAUKRI INDIAMART JUSTDIAL CARTRADE EASEMYTRIP IXIGO VMART SHOPERSTOP ABFRL PAGEIND ARVINDFASN RAYMOND RAYMONDLSL VEDL-ON METROBRAND CAMPUS MANYAVAR VEDANTFASH GOCOLORS KALYANKJIL SENCO PCJEWELLER THANGAMAYL RAJESHEXPO DEVYANI JUBLFOOD WESTLIFE SAPPHIRE RBA BARBEQUE SPECIALITY FIRSTCRY BRAINBEES HONASA'],
    [CC, 'Hotels, travel & leisure', 'INDHOTEL EIHOTEL LEMONTREE CHALET MHRIL IRCTC THOMASCOOK PVRINOX DELTACORP WONDERLA JUNIPER SAMHI'],
    [CC, 'Textiles', 'ARVIND KPRMILL WELSPUNLIV TRIDENT VTL GOKEX SIYSIL NITINSPIN RSWM'],
    [HC, 'Pharmaceuticals', 'SUNPHARMA DRREDDY CIPLA DIVISLAB LUPIN AUROPHARMA ZYDUSLIFE TORNTPHARM ALKEM GLENMARK BIOCON IPCALAB ABBOTINDIA GLAXO PFIZER SANOFI AJANTPHARM NATCOPHARM GRANULES LAURUSLABS JBCHEPHARM ERIS MANKIND PPLPHARMA WOCKPHARMA STAR ALEMBICLTD APLLTD CAPLIPOINT MARKSANS SUVENPHAR COHANCE GLAND PIRAMALPHARMA NEULANDLAB SOLARA SYNGENE BLISSGVS INDOCO JUBLPHARMA SHILPAMED SMSPHARMA LINCOLN EMCURE AKUMS'],
    [HC, 'Hospitals & diagnostics', 'APOLLOHOSP MAXHEALTH FORTIS NH MEDANTA KIMS RAINBOW ASTERDM NARAYANA YATHARTH GLOBAL LALPATHLAB METROPOLIS THYROCARE VIJAYA KRSNAA HCG POLYMED'],
    [IN, 'Construction & engineering', 'LT NCC IRB KNRCON PNCINFRA HGINFRA GPPL ASHOKA KEC KALPATPOWR JWL RVNL IRCON NBCC ENGINERSIN RITES GRINFRA AHLUCONT PSPPROJECT CAPACITE ITDCEM'],
    [IN, 'Capital goods & electricals', 'SIEMENS ABB CGPOWER BHEL CUMMINSIND THERMAX POLYCAB KEI FINCABLES HAVELLS SUZLON HONEYWELL GRINDWELL CARBORUNIV AIAENG ELGIEQUIP KIRLOSENG KIRLPNU INGERRAND TRITURBINE PRAJIND ISGEC TDPOWERSYS VOLTAMP HBLENGINE HBLPOWER APARINDS RRKABEL TRIL GENUSPOWER SCHNEIDER HITACHIENERGY POWERINDIA GVT&D GET&D BBL ESABINDIA LMW KSB JYOTICNC TEGA ACE ACTION AZAD'],
    [IN, 'Defence & aerospace', 'BEL HAL BDL COCHINSHIP MAZDOCK GRSE BEML SOLARINDS ASTRAMICRO PARAS ZENTEC DCXINDIA'],
    [IN, 'Logistics & transport', 'ADANIPORTS CONCOR INDIGO SPICEJET BLUEDART DELHIVERY TCI VRLLOG GATEWAY ALLCARGO MAHLOG GESHIP SCI JSWINFRA'],
    [IN, 'Diversified / conglomerate', 'ADANIENT GODREJIND 3MINDIA DCMSHRIRAM BAJAJHIND'],
    [BM, 'Metals & mining', 'TATASTEEL JSWSTEEL HINDALCO VEDL SAIL JINDALSTEL NMDC NATIONALUM HINDZINC HINDCOPPER JSL APLAPOLLO RATNAMANI WELCORP JINDALSAW SHYAMMETL GPIL LLOYDSME MOIL KIOCL TINPLATE SARDAEN USHAMART MSUMI SUNFLAG KALYANIST'],
    [BM, 'Cement & materials', 'ULTRACEMCO SHREECEM AMBUJACEM ACC DALBHARAT RAMCOCEM JKCEMENT JKLAKSHMI INDIACEM NUVOCO HEIDELBERG BIRLACORPN STARCEMENT ORIENTCEM SAGCEM'],
    [BM, 'Chemicals & fertilisers', 'PIDILITIND SRF UPL PIIND DEEPAKNTR AARTIIND NAVINFLUOR ATUL TATACHEM GNFC GSFC CHAMBLFERT COROMANDEL RCF FACT NFL DEEPAKFERT BAYERCROP SUMICHEM DHANUKA RALLIS CLEAN FINEORG GALAXYSURF VINATIORGA ALKYLAMINE BALAMINES ROSSARI NOCIL SUDARSCHEM LXCHEM ANURAS TATVA CHEMPLASTS JUBLINGREA SOLARINDS GUJALKALI DCW HSCL EPL POLYPLEX UFLEX SUPPETRO FLUOROCHEM PCBL HIMATSEIDE'],
    [BM, 'Paper & packaging', 'JKPAPER WSTCSTPAPR TNPL ESTER GARFIBRES'],
    [RE, 'Real estate', 'DLF GODREJPROP OBEROIRLTY PRESTIGE PHOENIXLTD BRIGADE SOBHA LODHA MAHLIFE SUNTECK KOLTEPATIL PURVA ANANTRAJ SIGNATURE RAYMONDREL'],
    [RE, 'REITs / InvITs', 'EMBASSY MINDSPACE BIRET NXST PGINVIT INDIGRID IRBINVIT'],
    [CS, 'Telecom', 'BHARTIARTL IDEA INDUSTOWER TATACOMM BHARTIHEXA ROUTE TEJASNET HFCL STLTECH GTLINFRA RAILTEL MTNL'],
    [CS, 'Media & entertainment', 'ZEEL SUNTV PVRINOX NETWORK18 TV18BRDCST NAZARA SAREGAMA TIPSMUSIC NDTV HATHWAY DBCORP JAGRAN'],
    [IN, 'Railways', 'IRFC RVNL IRCON RITES RAILTEL TITAGARH TEXRAIL JUPITERWAG RKFORGE IRCTC'],
    [IN, 'Industrial services', 'TEAMLEASE QUESS SIS FIRSTSOURCE REDINGTON'],
  ];
  var MAP = {};
  RAW.forEach(function (r) { r[2].split(/\s+/).forEach(function (s) { if (s && !MAP[s]) MAP[s] = { sector: r[0], industry: r[1] }; }); });
  // a few that live in two lists above: keep the more specific reading
  MAP.IRFC = { sector: FS, industry: 'NBFC / lending' }; MAP.IRCTC = { sector: CC, industry: 'Hotels, travel & leisure' };
  MAP.SOLARINDS = { sector: IN, industry: 'Defence & aerospace' }; MAP.HAVELLS = { sector: CC, industry: 'Consumer durables' };
  MAP.SUZLON = { sector: EN, industry: 'Renewable energy' }; MAP.IEX = { sector: FS, industry: 'Capital markets' };
  MAP.PVRINOX = { sector: CC, industry: 'Hotels, travel & leisure' }; MAP.ROUTE = { sector: TE, industry: 'IT services' };
  MAP.DCMSHRIRAM = { sector: IN, industry: 'Diversified / conglomerate' }; MAP.NAZARA = { sector: CS, industry: 'Media & entertainment' };
  MAP.PIDILITIND = { sector: BM, industry: 'Chemicals & fertilisers' }; MAP.SBICARD = { sector: FS, industry: 'NBFC / lending' };

  // company-name keywords for anything not in the list (BSE codes, ISINs, small caps)
  var KW = [
    [/\bbank\b(?!.*\bbees\b)/i, FS, 'Banks'], [/finance|financial|fincorp|capital\b|credit|leasing|housing fin/i, FS, 'NBFC / lending'], [/insurance|assurance/i, FS, 'Insurance'],
    [/securities|broking|stock exchange|asset management|amc\b/i, FS, 'Capital markets'],
    [/infotech|software|technolog|systems|infosys|\bit\b|digital|data\b|cyber/i, TE, 'IT services'], [/electronic/i, TE, 'Electronics / EMS'],
    [/pharma|laborator|drugs|life ?science|remedies|biotech|healthcare|medic/i, HC, 'Pharmaceuticals'], [/hospital|diagnostic|clinic/i, HC, 'Hospitals & diagnostics'],
    [/steel|metal|alloy|alumin|copper|zinc|iron|mining|minerals|ispat/i, BM, 'Metals & mining'], [/cement/i, BM, 'Cement & materials'],
    [/chemical|fertili[sz]er|agro ?chem|pesticide|crop|polymer|plastic|organics|dyes|paint/i, BM, 'Chemicals & fertilisers'], [/paper|pack/i, BM, 'Paper & packaging'],
    [/power|energy|electric(ity)? (supply|generation)|solar|wind|renewable/i, UT, 'Power'], [/petro|oil|gas\b|refiner/i, EN, 'Oil, gas & fuels'],
    [/motor|auto|tyre|tire|vehicle|tractor/i, CC, 'Automobiles'], [/forg|bearing|castings|components|gears/i, CC, 'Auto components'],
    [/textile|spinning|mills|fabric|garment|apparel|yarn|cotton|denim/i, CC, 'Textiles'], [/hotel|resort|travel|tour|leisure|entertainment|cinema|film/i, CC, 'Hotels, travel & leisure'],
    [/jewel|retail|fashion|footwear|stores|mart\b/i, CC, 'Retail & internet'],
    [/foods?\b|beverage|sugar|tea\b|coffee|dairy|milk|consumer|agro|edible|breweries|distiller/i, CD, 'FMCG'],
    [/realty|real estate|properties|estates|developers|housing\b|infra(?:structure)? dev|buildcon/i, RE, 'Real estate'],
    [/construction|infra|engineer|projects|contractors|builders/i, IN, 'Construction & engineering'],
    [/defen[cs]e|aero|shipyard|dynamics/i, IN, 'Defence & aerospace'], [/logistic|shipping|transport|port|airline|aviation|cargo|courier/i, IN, 'Logistics & transport'],
    [/cable|electrical|switchgear|transformer|pumps|valves|machine|equipment|industries? ltd|industrial|heavy|turbine|boiler|compressor/i, IN, 'Capital goods & electricals'],
    [/telecom|communication|broadband|tower/i, CS, 'Telecom'], [/media|broadcast|television|news|music|publish/i, CS, 'Media & entertainment']
  ];
  // common company names -> NSE symbol (for holdings imported with only an ISIN / BSE code and a name)
  var ALIAS = [
    [/^reliance industries/i, 'RELIANCE'], [/^larsen/i, 'LT'], [/^infosys/i, 'INFY'], [/^state bank of india/i, 'SBIN'], [/^tata consultancy/i, 'TCS'],
    [/^hindustan unilever/i, 'HINDUNILVR'], [/^bharat electronics/i, 'BEL'], [/^bharat heavy/i, 'BHEL'], [/^jindal stainless/i, 'JSL'], [/^(zomato|eternal)/i, 'ETERNAL'],
    [/^bajaj finance/i, 'BAJFINANCE'], [/^bajaj finserv/i, 'BAJAJFINSV'], [/^mahindra (&|and) mahindra\b(?! fin)/i, 'M&M'], [/^sun pharma/i, 'SUNPHARMA'], [/^itc\b/i, 'ITC'],
    [/^asian paints/i, 'ASIANPAINT'], [/^maruti/i, 'MARUTI'], [/^ntpc/i, 'NTPC'], [/^power grid/i, 'POWERGRID'], [/^coal india/i, 'COALINDIA'], [/^tata steel/i, 'TATASTEEL'],
    [/^tata motors/i, 'TATAMOTORS'], [/^tata power/i, 'TATAPOWER'], [/^ultratech/i, 'ULTRACEMCO'], [/^titan/i, 'TITAN'], [/^wipro/i, 'WIPRO'], [/^hcl tech/i, 'HCLTECH'],
    [/^tech mahindra/i, 'TECHM'], [/^axis bank/i, 'AXISBANK'], [/^kotak mahindra bank/i, 'KOTAKBANK'], [/^icici bank/i, 'ICICIBANK'], [/^hdfc bank/i, 'HDFCBANK'],
    [/^hdfc life/i, 'HDFCLIFE'], [/^adani enterprises/i, 'ADANIENT'], [/^adani ports/i, 'ADANIPORTS'], [/^adani power/i, 'ADANIPOWER'], [/^adani green/i, 'ADANIGREEN'],
    [/^bharti airtel/i, 'BHARTIARTL'], [/^nestle/i, 'NESTLEIND'], [/^britannia/i, 'BRITANNIA'], [/^divi/i, 'DIVISLAB'], [/^dr\.? ?reddy/i, 'DRREDDY'], [/^cipla/i, 'CIPLA'],
    [/^grasim/i, 'GRASIM'], [/^hindalco/i, 'HINDALCO'], [/^jsw steel/i, 'JSWSTEEL'], [/^oil (and|&) natural gas/i, 'ONGC'], [/^indian oil/i, 'IOC'], [/^bharat petroleum/i, 'BPCL'],
    [/^hindustan aeronautics/i, 'HAL'], [/^bse\b/i, 'BSE'], [/^vedanta/i, 'VEDL'], [/^indian railway finance/i, 'IRFC'], [/^rail vikas/i, 'RVNL'], [/^punjab national bank/i, 'PNB'],
    [/^bank of baroda/i, 'BANKBARODA'], [/^canara bank/i, 'CANBK'], [/^yes bank/i, 'YESBANK'], [/^life insurance corp/i, 'LICI'], [/^avenue supermarts/i, 'DMART'], [/^trent/i, 'TRENT'],
    [/^eicher/i, 'EICHERMOT'], [/^hero motocorp/i, 'HEROMOTOCO'], [/^bajaj auto/i, 'BAJAJ-AUTO'], [/^tvs motor/i, 'TVSMOTOR'], [/^nhpc/i, 'NHPC'], [/^gail/i, 'GAIL'],
    [/^suzlon/i, 'SUZLON'], [/^jio financial/i, 'JIOFIN'], [/^nmdc/i, 'NMDC'], [/^steel authority/i, 'SAIL'], [/^siemens/i, 'SIEMENS'], [/^abb india/i, 'ABB'], [/^polycab/i, 'POLYCAB'],
    [/^dixon/i, 'DIXON'], [/^pidilite/i, 'PIDILITIND'], [/^dabur/i, 'DABUR'], [/^marico/i, 'MARICO'], [/^godrej consumer/i, 'GODREJCP'], [/^apollo hospitals/i, 'APOLLOHOSP'],
    [/^lupin/i, 'LUPIN'], [/^mazagon/i, 'MAZDOCK'], [/^cochin shipyard/i, 'COCHINSHIP'], [/^irctc|^indian railway catering/i, 'IRCTC'], [/^dlf/i, 'DLF'], [/^idfc first/i, 'IDFCFIRSTB'],
    [/^indusind/i, 'INDUSINDBK'], [/^shriram finance/i, 'SHRIRAMFIN'], [/^sbi life/i, 'SBILIFE'], [/^sbi cards/i, 'SBICARD'], [/^interglobe/i, 'INDIGO'], [/^info edge/i, 'NAUKRI']
  ];
  function byAlias(name) { var n = String(name || '').trim(); for (var i = 0; i < ALIAS.length; i++) if (ALIAS[i][0].test(n)) return MAP[ALIAS[i][1]] || null; return null; }
  function byName(name) {
    var n = String(name || ''); if (!n) return null;
    for (var i = 0; i < KW.length; i++) if (KW[i][0].test(n)) return { sector: KW[i][1], industry: KW[i][2], guess: true };
    return null;
  }
  function clean(s) { return String(s || '').toUpperCase().replace(/\.(NS|BO)$/, '').replace(/^NSE:|^BSE:/, '').trim(); }
  // symbol + optional names (company name, label) -> {sector, industry, guess?} or null
  function lookup(symbol, names) {
    var s = clean(symbol);
    if (MAP[s]) return MAP[s];
    var s2 = s.replace(/-(EQ|BE|BZ|SM|ST)$/, '');
    if (MAP[s2]) return MAP[s2];
    for (var i = 0; i < (names || []).length; i++) { var c = clean(names[i]); if (MAP[c]) return MAP[c]; }
    for (var k = 0; k < (names || []).length; k++) { var al = byAlias(names[k]); if (al) return al; }
    for (var j = 0; j < (names || []).length; j++) { var g = byName(names[j]); if (g) return g; }
    return null;
  }

  // ---------- mutual funds: category from the scheme name ----------
  // -> { sector: 'Equity funds' | 'Debt funds' | 'Hybrid funds' | 'Gold & commodities' | 'International funds' | 'Other funds', industry: sub-category }
  var MF = [
    [/overnight/i, 'Debt funds', 'Overnight'], [/liquid/i, 'Debt funds', 'Liquid'], [/money market/i, 'Debt funds', 'Money market'],
    [/ultra short/i, 'Debt funds', 'Ultra short duration'], [/low duration/i, 'Debt funds', 'Low duration'], [/short (term|duration)/i, 'Debt funds', 'Short duration'],
    [/medium (to long )?duration|medium term/i, 'Debt funds', 'Medium duration'], [/long duration/i, 'Debt funds', 'Long duration'], [/dynamic bond/i, 'Debt funds', 'Dynamic bond'],
    [/corporate bond/i, 'Debt funds', 'Corporate bond'], [/credit risk/i, 'Debt funds', 'Credit risk'], [/banking (and|&) psu/i, 'Debt funds', 'Banking & PSU'],
    [/gilt|g-?sec|government securities|constant maturity/i, 'Debt funds', 'Gilt'], [/floater|floating/i, 'Debt funds', 'Floater'], [/target maturity|bharat bond|crisil ibx|sdl|\bpsu bond/i, 'Debt funds', 'Target maturity'],
    [/arbitrage/i, 'Hybrid funds', 'Arbitrage'], [/balanced advantage|dynamic asset/i, 'Hybrid funds', 'Balanced advantage'], [/multi[- ]?asset/i, 'Hybrid funds', 'Multi-asset'],
    [/aggressive hybrid|equity (&|and) debt|equity hybrid|balanced fund|hybrid equity/i, 'Hybrid funds', 'Aggressive hybrid'], [/conservative hybrid|debt hybrid|monthly income|\bmip\b/i, 'Hybrid funds', 'Conservative hybrid'],
    [/equity savings/i, 'Hybrid funds', 'Equity savings'], [/retirement|children|child/i, 'Hybrid funds', 'Solution-oriented'], [/hybrid/i, 'Hybrid funds', 'Hybrid'],
    [/gold|silver|commodit/i, 'Gold & commodities', 'Gold / silver'],
    [/nasdaq|s&p 500|us equity|global|international|overseas|world|emerging market|greater china|japan|europe|feeder|fof.*(us|global)/i, 'International funds', 'International / FoF'],
    [/elss|tax saver|tax ?saving|long term equity/i, 'Equity funds', 'ELSS (tax saver)'], [/small ?cap/i, 'Equity funds', 'Small cap'], [/mid ?cap/i, 'Equity funds', 'Mid cap'],
    [/large (&|and) mid/i, 'Equity funds', 'Large & mid cap'], [/multi ?cap/i, 'Equity funds', 'Multi cap'], [/flexi ?cap/i, 'Equity funds', 'Flexi cap'],
    [/focused/i, 'Equity funds', 'Focused'], [/value|contra/i, 'Equity funds', 'Value / contra'], [/dividend yield/i, 'Equity funds', 'Dividend yield'],
    [/index|nifty|sensex|etf|bees/i, 'Equity funds', 'Index / ETF'],
    [/bank|financial|pharma|health|technology|digital|infra|consumption|energy|psu|manufactur|business cycle|momentum|quant|thematic|sector|esg|innovation|transport|defen/i, 'Equity funds', 'Sectoral / thematic'],
    [/large ?cap|bluechip|top 100|blue chip/i, 'Equity funds', 'Large cap'], [/equity|growth|opportunit|advantage/i, 'Equity funds', 'Equity (other)'],
    [/debt|bond|income|accrual|duration|fixed|savings fund/i, 'Debt funds', 'Debt (other)']
  ];
  function mfCategory(name, hint) {
    var n = String(name || '') + ' ' + String(hint || '');
    for (var i = 0; i < MF.length; i++) if (MF[i][0].test(n)) return { sector: MF[i][1], industry: MF[i][2] };
    return { sector: 'Other funds', industry: 'Other funds' };
  }

  window.Sectors = {
    lookup: lookup, byName: byName, mfCategory: mfCategory, count: function () { return Object.keys(MAP).length; },
    LIST: [FS, TE, EN, CD, CC, HC, IN, BM, UT, RE, CS]
  };
})();

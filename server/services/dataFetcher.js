/**
 * dataFetcher.js
 * Fetches live market data from free public APIs.
 * Falls back to realistic mock data if APIs are unavailable or keys not set.
 */

const https = require('https');
const http = require('http');

// ─── HELPERS ──────────────────────────────────────────────────────────────────

function fetchJSON(url, options = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(new Error(`JSON parse failed for ${url}: ${e.message}`));
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(8000, () => { req.destroy(); reject(new Error('Request timeout')); });
  });
}

// ─── MOCK FALLBACK ────────────────────────────────────────────────────────────

function getMockPrices() {
  const wobble = (base, pct = 0.005) => parseFloat((base + base * (Math.random() - 0.5) * pct).toFixed(2));
  return {
    gold:     { price: wobble(2645.40), prev: 2632.10, unit: 'USD/oz',    name: 'Gold' },
    silver:   { price: wobble(31.68,   0.012), prev: 31.25, unit: 'USD/oz',    name: 'Silver' },
    oil:      { price: wobble(71.24,   0.01),  prev: 72.36, unit: 'USD/bbl',   name: 'Crude Oil' },
    gas:      { price: wobble(2.38,    0.015), prev: 2.32,  unit: 'USD/MMBtu', name: 'Natural Gas' },
    copper:   { price: wobble(4.12,    0.01),  prev: 4.06,  unit: 'USD/lb',    name: 'Copper' },
    platinum: { price: wobble(945.2,   0.008), prev: 936.8, unit: 'USD/oz',    name: 'Platinum' },
    palladium:{ price: wobble(1042.0,  0.01),  prev: 1035.0,unit: 'USD/oz',    name: 'Palladium' },
    usdInr:   { price: wobble(84.42,   0.002), prev: 84.34, unit: 'INR',       name: 'USD/INR' },
    eurusd:   { price: wobble(1.0845,  0.003), prev: 1.0833, unit: 'USD',      name: 'EUR/USD' },
  };
}

function getMockNiftyOptions() {
  // Use real-time live NIFTY 50 spot price from TwelveData if available
  let spot = 22350;
  try {
    const marketDataService = require('./marketDataService');
    const liveNifty = marketDataService.getPrice('nifty50');
    if (liveNifty && liveNifty.price) spot = liveNifty.price;
  } catch(e) {}
  
  // Add 0-2 pts of micro-jitter to spot if we don't have live tick to make it feel alive
  spot = parseFloat((spot + (Math.random() * 2 - 1)).toFixed(1));

  const atm = Math.round(spot / 50) * 50;
  const strikes = [];
  
  // Define a random seed based on current hour to keep OI semi-stable but evolving
  const noise = (Date.now() % 3600000) / 3600000; 

  for (let i = -10; i <= 10; i++) {
    const strike = atm + i * 50;
    
    // Simulate realistic open interest distribution (bell curve + resistance/support clumps)
    // Calls usually clump above ATM, Puts clump below ATM
    let callOIBase = i >= 0 ? 1500000 - Math.abs(i) * 100000 : 400000 - Math.abs(i) * 30000;
    let putOIBase  = i <= 0 ? 1600000 - Math.abs(i) * 110000 : 350000 - Math.abs(i) * 30000;
    
    // Major psych levels (like 22000, 22500) have huge OI walls
    if (strike % 500 === 0) {
      callOIBase *= i > 0 ? 2.5 : 1.2;
      putOIBase  *= i < 0 ? 2.5 : 1.2;
    }

    // Add live evolving fluctuation
    const callOI = Math.max(10000, Math.round(callOIBase + (noise * 50000 * Math.random())));
    const putOI  = Math.max(10000, Math.round(putOIBase + (noise * 50000 * Math.random())));
    
    // Option pricing (Black-Scholes approximation)
    const isCallITM = strike < spot;
    const isPutITM  = strike > spot;
    const timeValue = Math.max(0, 150 - Math.abs(spot - strike) * 0.5 + Math.random() * 10);
    
    const callLTP = parseFloat(Math.max(1, (isCallITM ? (spot - strike) : 0) + timeValue).toFixed(1));
    const putLTP  = parseFloat(Math.max(1, (isPutITM ? (strike - spot) : 0) + timeValue).toFixed(1));

    strikes.push({
      strike,
      callOI, putOI,
      callLTP, putLTP,
      callIV:  parseFloat((12 + Math.abs(i) * 1.1 + Math.random()).toFixed(1)),
      putIV:   parseFloat((12 + Math.abs(i) * 1.3 + Math.random()).toFixed(1)),
      callChange: parseFloat((Math.random() * 8 - (spot > atm ? 2 : 6)).toFixed(1)),
      putChange:  parseFloat((Math.random() * 8 - (spot < atm ? 2 : 6)).toFixed(1)),
    });
  }
  
  const totalCallOI = strikes.reduce((s, r) => s + r.callOI, 0);
  const totalPutOI  = strikes.reduce((s, r) => s + r.putOI, 0);
  const pcr = parseFloat((totalPutOI / totalCallOI).toFixed(2));
  
  // Max pain calculation
  let maxPain = atm;
  let minPain = Infinity;
  for (const row of strikes) {
    const pain = strikes.reduce((s, r) => s + r.callOI * Math.max(0, r.strike - row.strike) + r.putOI * Math.max(0, row.strike - r.strike), 0);
    if (pain < minPain) { minPain = pain; maxPain = row.strike; }
  }
  
  return { spot, atm, pcr, maxPain, strikes, totalCallOI, totalPutOI };
}

function getMockNews() {
  return [
    { title: 'Federal Reserve signals patience on rate cuts — Gold surges to 6-week high', source: 'Reuters', risk: 'MODERATE', category: 'Monetary Policy', url: 'https://www.reuters.com/markets/', publishedAt: new Date(Date.now() - 2*3600000).toISOString() },
    { title: 'OPEC+ confirms output cuts through Q2 — Crude oil tightens supply outlook', source: 'Bloomberg', risk: 'HIGH', category: 'Energy', url: 'https://www.bloomberg.com/energy', publishedAt: new Date(Date.now() - 3*3600000).toISOString() },
    { title: 'China manufacturing PMI contracts — Commodity demand fears resurface', source: 'CNBC', risk: 'CRITICAL', category: 'Macro Data', url: 'https://www.cnbc.com/world-markets/', publishedAt: new Date(Date.now() - 4*3600000).toISOString() },
    { title: 'India FPI inflows surge ₹12,000 Cr in March — Nifty poised for breakout', source: 'Economic Times', risk: 'LOW', category: 'Indian Markets', url: 'https://economictimes.indiatimes.com/markets', publishedAt: new Date(Date.now() - 5*3600000).toISOString() },
    { title: 'Dollar Index (DXY) falls to 5-week low on weak jobs data — EM currencies rally', source: 'FT', risk: 'MODERATE', category: 'Forex', url: 'https://www.ft.com/markets', publishedAt: new Date(Date.now() - 6*3600000).toISOString() },
    { title: 'Middle East ceasefire talks advance — Safe haven demand pulls back slightly', source: 'Al Jazeera', risk: 'LOW', category: 'Geopolitics', url: 'https://www.aljazeera.com/economy/', publishedAt: new Date(Date.now() - 7*3600000).toISOString() },
    { title: 'Silver industrial demand hits record as solar panel installations surge 40%', source: 'Silver Institute', risk: 'LOW', category: 'Commodities', url: 'https://www.silverinstitute.org', publishedAt: new Date(Date.now() - 8*3600000).toISOString() },
    { title: 'US-China trade tensions escalate — New tariffs on EVs and semiconductors proposed', source: 'WSJ', risk: 'CRITICAL', category: 'Trade War', url: 'https://www.wsj.com/economy', publishedAt: new Date(Date.now() - 10*3600000).toISOString() },
  ];
}

// ─── LIVE DATA FETCHERS ───────────────────────────────────────────────────────

async function fetchMetalPrices() {
  const apiKey = process.env.METAL_PRICE_API_KEY;
  if (!apiKey || apiKey.includes('your_')) {
    console.log('  [dataFetcher] Metal Price API key not set — using mock data');
    return null;
  }
  try {
    const url = `https://api.metalpriceapi.com/v1/latest?api_key=${apiKey}&base=USD&currencies=XAU,XAG,XPT,XPD`;
    const data = await fetchJSON(url);
    if (!data.success) throw new Error(data.error?.info || 'API error');
    const rates = data.rates || data;
    
    // MetalPriceAPI behavior depends on the account type and base currency.
    // Usually, XAU is (1 USD = X oz), so we need to INVERT it to get USD/oz.
    // However, some versions might return USDXAU as (1 oz = X USD).
    // Logic: If the value is very small (< 1), it's definitely units-per-USD.
    
    const getPriceFromRate = (rate, defaultVal) => {
      if (!rate) return defaultVal;
      return rate < 10 ? parseFloat((1 / rate).toFixed(2)) : parseFloat(rate.toFixed(2));
    };

    return {
      gold:     { price: getPriceFromRate(rates.XAU || rates.USDXAU, 2650), unit: 'USD/oz',  name: 'Gold' },
      silver:   { price: getPriceFromRate(rates.XAG || rates.USDXAG, 31.5), unit: 'USD/oz',  name: 'Silver' },
      platinum: { price: getPriceFromRate(rates.XPT || rates.USDXPT, 940),  unit: 'USD/oz',  name: 'Platinum' },
      palladium:{ price: getPriceFromRate(rates.XPD || rates.USDXPD, 1050), unit: 'USD/oz',  name: 'Palladium' },
    };
  } catch (err) {
    console.warn('  [dataFetcher] Metal price API error:', err.message);
    return null;
  }
}

async function fetchAlphaVantage(symbols) {
  const apiKey = process.env.ALPHA_VANTAGE_KEY;
  if (!apiKey || apiKey.includes('your_')) return null;
  try {
    const results = {};
    for (const sym of symbols) {
      const url = `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${sym}&apikey=${apiKey}`;
      const data = await fetchJSON(url);
      const q = data['Global Quote'];
      if (q && q['05. price']) {
        results[sym] = {
          price: parseFloat(q['05. price']),
          prev:  parseFloat(q['08. previous close']),
          change: parseFloat(q['09. change']),
          pct:    parseFloat(q['10. change percent'].replace('%', '')),
        };
      }
      await new Promise(r => setTimeout(r, 1200)); // AV rate limit: 5 req/min
    }
    return results;
  } catch (err) {
    console.warn('  [dataFetcher] AlphaVantage error:', err.message);
    return null;
  }
}

async function fetchNewsAPI() {
  const apiKey = process.env.NEWS_API_KEY;
  if (!apiKey || apiKey.includes('your_')) {
    console.log('  [dataFetcher] NewsAPI key not set — using mock news');
    return null;
  }
  try {
    const query = encodeURIComponent('gold market OR silver OR crude oil OR stock market crash OR NIFTY OR Federal Reserve');
    const url = `https://newsapi.org/v2/everything?q=${query}&language=en&sortBy=publishedAt&pageSize=20&apiKey=${apiKey}`;
    const data = await fetchJSON(url, { headers: { 'User-Agent': 'MarketMind/1.0' } });
    if (data.status !== 'ok') throw new Error(data.message);
    return data.articles.map(a => ({
      title: a.title,
      summary: a.description,
      source: a.source.name,
      url: a.url,
      publishedAt: a.publishedAt,
      risk: classifyNewsRisk(a.title + ' ' + (a.description || '')),
      category: classifyNewsCategory(a.title + ' ' + (a.description || '')),
    })).filter(a => a.title && !a.title.includes('[Removed]'));
  } catch (err) {
    console.warn('  [dataFetcher] NewsAPI error:', err.message);
    return null;
  }
}

function classifyNewsRisk(text) {
  const t = text.toLowerCase();
  if (/crash|collapse|crisis|bank fail|recession|war|attack|sanctions|default|contagion/i.test(t)) return 'CRITICAL';
  if (/rate hike|inflation|tariff|surge|spike|drop|plunge|opec|conflict|volatility/i.test(t)) return 'HIGH';
  if (/fed|rbi|gdp|pmi|employment|data|economic|earnings|profit|quarter/i.test(t)) return 'MODERATE';
  return 'LOW';
}

function classifyNewsCategory(text) {
  const t = text.toLowerCase();
  if (/gold|silver|platinum|palladium|precious|metal/i.test(t)) return 'Commodities';
  if (/oil|crude|brent|wti|opec|petro|gas|energy/i.test(t)) return 'Energy';
  if (/nifty|sensex|bse|nse|sebi|india|rupee|rbi/i.test(t)) return 'Indian Markets';
  if (/fed|federal reserve|fomc|rate|inflation|cpi|interest/i.test(t)) return 'Monetary Policy';
  if (/china|trade war|tariff|wto|export|import/i.test(t)) return 'Trade War';
  if (/dollar|euro|yen|forex|currency|fx/i.test(t)) return 'Forex';
  if (/war|geopolit|middle east|russia|ukraine|conflict|sanction/i.test(t)) return 'Geopolitics';
  return 'Global Economy';
}

// ─── NSE India data (via public endpoint, no auth needed) ─────────────────────
async function fetchNSEOptionChain(symbol = 'NIFTY') {
  try {
    const cookieUrl = 'https://www.nseindia.com';
    // NSE requires a cookie session — we get it first
    const cookieRes = await new Promise((resolve, reject) => {
      https.get(cookieUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        }
      }, resolve).on('error', reject).setTimeout(6000);
    });

    // Extract cookies
    const cookies = (cookieRes.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
    if (!cookies) throw new Error('No cookies from NSE');

    const url = `https://www.nseindia.com/api/option-chain-indices?symbol=${symbol}`;
    const data = await new Promise((resolve, reject) => {
      https.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
          'Accept': 'application/json',
          'Cookie': cookies,
          'Referer': 'https://www.nseindia.com/option-chain',
        }
      }, (res) => {
        let d = '';
        res.on('data', chunk => d += chunk);
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } });
      }).on('error', reject).setTimeout(8000);
    });

    if (!data.filtered) throw new Error('Invalid NSE data');
    const spot = data.records?.underlyingValue || 22350;
    const expiryDates = data.records?.expiryDates || [];
    const nearExpiry = expiryDates[0];
    const strikes = (data.filtered?.data || [])
      .filter(r => r.expiryDate === nearExpiry)
      .map(r => ({
        strike: r.strikePrice,
        callOI:   r.CE?.openInterest || 0,
        putOI:    r.PE?.openInterest || 0,
        callLTP:  r.CE?.lastPrice || 0,
        putLTP:   r.PE?.lastPrice || 0,
        callIV:   r.CE?.impliedVolatility || 0,
        putIV:    r.PE?.impliedVolatility || 0,
        callChange: r.CE?.change || 0,
        putChange:  r.PE?.change || 0,
      }));

    if (strikes.length === 0) throw new Error('No strikes found');

    const totalCallOI = strikes.reduce((s, r) => s + r.callOI, 0);
    const totalPutOI  = strikes.reduce((s, r) => s + r.putOI, 0);
    const pcr = parseFloat((totalPutOI / totalCallOI).toFixed(2));
    const atm = Math.round(spot / 50) * 50;

    // Max pain calculation
    let maxPain = atm;
    let minPain = Infinity;
    for (const row of strikes) {
      const pain = strikes.reduce((s, r) => {
        return s + r.callOI * Math.max(0, r.strike - row.strike) + r.putOI * Math.max(0, row.strike - r.strike);
      }, 0);
      if (pain < minPain) { minPain = pain; maxPain = row.strike; }
    }

    console.log(`  [dataFetcher] NSE live data: Spot=${spot}, PCR=${pcr}, MaxPain=${maxPain}`);
    return { spot, atm, pcr, maxPain, strikes, totalCallOI, totalPutOI, source: 'LIVE', expiry: nearExpiry };
  } catch (err) {
    console.warn('  [dataFetcher] NSE API error:', err.message, '— using mock');
    return { ...getMockNiftyOptions(), source: 'MOCK' };
  }
}

// ─── MAIN EXPORT ─────────────────────────────────────────────────────────────

async function fetchAllMarketData() {
  console.log('[dataFetcher] Fetching all market data...');

  const [metalData, newsData, nseData] = await Promise.all([
    fetchMetalPrices(),
    fetchNewsAPI(),
    fetchNSEOptionChain('NIFTY'),
  ]);

  const mock = getMockPrices();
  
  // Try to get real-time prices from marketDataService if available
  let rtPrices = {};
  try {
    const marketDataService = require('./marketDataService');
    rtPrices = marketDataService.getAllPrices();
  } catch (e) {
    // Service might not be initialized yet
  }

  // Merge hierarchy: Real-time (Finnhub/Twelve) > Metal API > Mock
  const prices = { ...mock };
  
  // Apply Metal API data
  if (metalData) {
    if (metalData.gold)     prices.gold     = { ...prices.gold,     ...metalData.gold };
    if (metalData.silver)   prices.silver   = { ...prices.silver,   ...metalData.silver };
    if (metalData.platinum) prices.platinum = { ...prices.platinum, ...metalData.platinum };
  }

  // Override with Live Real-time data if available
  if (rtPrices.gold)   prices.gold   = { ...prices.gold,   price: rtPrices.gold.price };
  if (rtPrices.silver) prices.silver = { ...prices.silver, price: rtPrices.silver.price };
  if (rtPrices.oil)    prices.oil    = { ...prices.oil,    price: rtPrices.oil.price };
  if (rtPrices.wti)    prices.oil    = { ...prices.oil,    price: rtPrices.wti.price };
  if (rtPrices.usdinr) prices.usdInr = { ...prices.usdInr, price: rtPrices.usdinr.price };

  // Derive change from prev
  for (const [key, val] of Object.entries(prices)) {
    if (val.prev) {
      val.change = parseFloat((val.price - val.prev).toFixed(3));
      val.pct    = parseFloat(((val.change / val.prev) * 100).toFixed(2));
    }
  }

  const news = newsData || getMockNews();

  console.log(`[dataFetcher] Prices OK | News: ${news.length} articles | NSE: ${nseData.source || 'MOCK'}`);
  return { prices, news, nse: nseData, timestamp: new Date().toISOString() };
}

module.exports = { fetchAllMarketData, fetchNSEOptionChain, getMockPrices, getMockNews, classifyNewsRisk };

/**
 * marketDataService.js
 * Real-time market data service using Finnhub WebSocket + TwelveData REST.
 * Streams live prices → in-memory cache → Socket.IO broadcast → React frontend.
 */

const WebSocket = require('ws');

// ─── SYMBOL MAPPING ────────────────────────────────────────────────────────────
// Finnhub uses specific symbols for forex/commodities
const FINNHUB_SYMBOLS = {
  'OANDA:XAU_USD':   { id: 'gold',       name: 'Gold',          unit: 'USD/oz',    icon: '🥇', category: 'commodity' },
  'OANDA:XAG_USD':   { id: 'silver',      name: 'Silver',        unit: 'USD/oz',    icon: '🥈', category: 'commodity' },
  'OANDA:BCO_USD':   { id: 'brent',       name: 'Brent Crude',   unit: 'USD/bbl',   icon: '🛢️', category: 'commodity' },
  'OANDA:WTICO_USD': { id: 'wti',         name: 'WTI Crude',     unit: 'USD/bbl',   icon: '🛢️', category: 'commodity' },
  'OANDA:NATGAS_USD':{ id: 'natgas',      name: 'Natural Gas',   unit: 'USD/MMBtu', icon: '🔥', category: 'commodity' },
  'OANDA:EUR_USD':   { id: 'eurusd',      name: 'EUR/USD',       unit: 'USD',       icon: '💱', category: 'forex' },
  'OANDA:USD_INR':   { id: 'usdinr',      name: 'USD/INR',       unit: 'INR',       icon: '🇮🇳', category: 'forex' },
  'OANDA:GBP_USD':   { id: 'gbpusd',      name: 'GBP/USD',       unit: 'USD',       icon: '💷', category: 'forex' },
  'OANDA:USD_JPY':   { id: 'usdjpy',      name: 'USD/JPY',       unit: 'JPY',       icon: '💴', category: 'forex' },
  'OANDA:XCU_USD':   { id: 'copper',      name: 'Copper',        unit: 'USD/lb',    icon: '🔶', category: 'commodity' },
  'OANDA:XPT_USD':   { id: 'platinum',    name: 'Platinum',      unit: 'USD/oz',    icon: '⬜', category: 'commodity' },
};

// TwelveData REST symbols for Indian markets (no WS needed, polled every 10s)
const TWELVEDATA_SYMBOLS = {
  'NIFTY 50':    { id: 'nifty50',     name: 'NIFTY 50',     unit: 'INR', icon: '📊', category: 'index' },
  'NIFTY BANK':  { id: 'banknifty',   name: 'BANK NIFTY',   unit: 'INR', icon: '🏦', category: 'index' },
  'BSE SENSEX':  { id: 'sensex',      name: 'SENSEX',        unit: 'INR', icon: '📈', category: 'index' },
};

// MCX symbols — polled via TwelveData
const MCX_SYMBOLS = {
  'MCX:GOLD':   { id: 'mcx_gold',    name: 'MCX Gold',      unit: 'INR/10g', icon: '🥇', category: 'mcx' },
  'MCX:CRUDEOIL':{ id: 'mcx_crude',  name: 'MCX Crude Oil', unit: 'INR/bbl', icon: '🛢️', category: 'mcx' },
};

// ─── IN-MEMORY PRICE CACHE ────────────────────────────────────────────────────
const priceCache = new Map();
const priceHistory = new Map();   // id → [{ price, time }] last 100 ticks
const HISTORY_LIMIT = 100;
const ALERT_THRESHOLD_PCT = 2;    // 2% move triggers alert

// Track connection state
let finnhubWs = null;
let isConnected = false;
let reconnectTimer = null;
let reconnectAttempts = 0;
let connectTime = null;           // Tracks when the connection was last established
const MAX_RECONNECT_ATTEMPTS = 5; // Stop after 5 failures and fall back to simulated
const BASE_RECONNECT_DELAY = 3000;

// Socket.IO server reference (set by init)
let ioServer = null;

// ─── TECHNICAL INDICATORS ──────────────────────────────────────────────────────

function calculateRSI(prices, period = 14) {
  if (prices.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = prices.length - period; i < prices.length; i++) {
    const diff = prices[i] - prices[i - 1];
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return parseFloat((100 - 100 / (1 + rs)).toFixed(1));
}

function calculateSMA(prices, period) {
  if (prices.length < period) return null;
  const slice = prices.slice(-period);
  return parseFloat((slice.reduce((a, b) => a + b, 0) / period).toFixed(4));
}

function calculateEMA(prices, period) {
  if (prices.length < period) return null;
  const k = 2 / (period + 1);
  let ema = prices.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < prices.length; i++) {
    ema = prices[i] * k + ema * (1 - k);
  }
  return parseFloat(ema.toFixed(4));
}

function getIndicators(id) {
  const history = priceHistory.get(id);
  if (!history || history.length < 2) return null;
  const prices = history.map(h => h.price);
  return {
    rsi14: calculateRSI(prices, 14),
    sma20: calculateSMA(prices, 20),
    sma50: calculateSMA(prices, 50),
    ema12: calculateEMA(prices, 12),
    ema26: calculateEMA(prices, 26),
  };
}

// ─── PRICE UPDATE & ALERT ENGINE ───────────────────────────────────────────────

// Absolute price change thresholds for email alerts
const PRICE_ALERT_THRESHOLDS = {
  gold:   100,   // $100 move triggers email
  silver: 5,     // $5 move triggers email
};

// Track the baseline price (price when we last sent an email alert, or first price)
const priceAlertBaselines = new Map();
// Rate limit: don't send more than 1 email alert per asset per 30 minutes
const lastEmailAlertTime = new Map();
const EMAIL_ALERT_COOLDOWN_MS = 30 * 60 * 1000;

function checkAbsolutePriceAlert(id, currentPrice) {
  const threshold = PRICE_ALERT_THRESHOLDS[id];
  if (!threshold) return null;

  // Set baseline on first price
  if (!priceAlertBaselines.has(id)) {
    priceAlertBaselines.set(id, currentPrice);
    return null;
  }

  const baseline = priceAlertBaselines.get(id);
  const absChange = Math.abs(currentPrice - baseline);

  if (absChange >= threshold) {
    // Check cooldown
    const lastSent = lastEmailAlertTime.get(id) || 0;
    if (Date.now() - lastSent < EMAIL_ALERT_COOLDOWN_MS) {
      return null; // Still in cooldown
    }

    const change = currentPrice - baseline;
    const direction = change > 0 ? 'SURGE' : 'DROP';

    // Reset baseline to current price after triggering
    priceAlertBaselines.set(id, currentPrice);
    lastEmailAlertTime.set(id, Date.now());

    return {
      asset: id === 'gold' ? 'Gold' : id === 'silver' ? 'Silver' : id,
      previousPrice: baseline,
      currentPrice,
      change,
      direction,
    };
  }

  return null;
}

function updatePrice(id, price, timestamp, meta) {
  const prev = priceCache.get(id);
  const now = timestamp || Date.now();

  const entry = {
    id,
    price: parseFloat(price),
    prevPrice: prev?.price || parseFloat(price),
    change: prev ? parseFloat((price - prev.price).toFixed(4)) : 0,
    pct: prev && prev.price ? parseFloat((((price - prev.price) / prev.price) * 100).toFixed(3)) : 0,
    high24h: prev ? Math.max(prev.high24h || price, price) : price,
    low24h: prev ? Math.min(prev.low24h || price, price) : price,
    openPrice: prev?.openPrice || parseFloat(price),
    volume: prev ? (prev.volume || 0) + 1 : 1,
    lastUpdate: now,
    ...meta,
  };

  // Calculate day change from open
  entry.dayChange = parseFloat((entry.price - entry.openPrice).toFixed(4));
  entry.dayPct = entry.openPrice ? parseFloat((((entry.price - entry.openPrice) / entry.openPrice) * 100).toFixed(3)) : 0;

  priceCache.set(id, entry);

  // Update price history
  if (!priceHistory.has(id)) priceHistory.set(id, []);
  const hist = priceHistory.get(id);
  hist.push({ price: parseFloat(price), time: now });
  if (hist.length > HISTORY_LIMIT) hist.shift();

  // Attach indicators
  entry.indicators = getIndicators(id);

  // Check percentage-based alert threshold (for Socket.IO broadcast)
  let alert = null;
  if (prev && prev.price && Math.abs(entry.pct) >= ALERT_THRESHOLD_PCT) {
    alert = {
      type: 'PRICE_ALERT',
      id,
      name: meta?.name || id,
      price: entry.price,
      change: entry.change,
      pct: entry.pct,
      direction: entry.pct > 0 ? 'SURGE' : 'DROP',
      severity: Math.abs(entry.pct) >= 5 ? 'CRITICAL' : Math.abs(entry.pct) >= 3 ? 'HIGH' : 'MODERATE',
      message: `${meta?.name || id} ${entry.pct > 0 ? '📈 surged' : '📉 dropped'} ${Math.abs(entry.pct).toFixed(2)}% to ${entry.price}`,
      timestamp: now,
    };
  }

  // Check absolute price change for email alert (gold $100, silver $5)
  const emailAlert = checkAbsolutePriceAlert(id, parseFloat(price));
  if (emailAlert) {
    // Fire-and-forget email — don't block the price update loop
    try {
      const { sendPriceAlertEmail } = require('./emailService');
      sendPriceAlertEmail(emailAlert).then(result => {
        console.log(`  [MarketData] 📧 Email alert sent for ${emailAlert.asset}: ${result.sent} emails`);
      }).catch(err => {
        console.error(`  [MarketData] Email alert failed for ${emailAlert.asset}:`, err.message);
      });
    } catch (err) {
      console.error(`  [MarketData] Could not load emailService for price alert:`, err.message);
    }
  }

  return { entry, alert };
}


// ─── FINNHUB WEBSOCKET ─────────────────────────────────────────────────────────

function connectFinnhub() {
  const apiKey = process.env.FINNHUB_API_KEY;
  if (!apiKey || apiKey.includes('your_')) {
    console.log('  [MarketData] ⚠️  FINNHUB_API_KEY not set — using simulated real-time data');
    startSimulatedFeed();
    return;
  }

  const url = `wss://ws.finnhub.io?token=${apiKey}`;
  console.log('  [MarketData] Connecting to Finnhub WebSocket...');

  finnhubWs = new WebSocket(url);

  finnhubWs.on('open', () => {
    isConnected = true;
    connectTime = Date.now();
    console.log('  [MarketData] ✅ Finnhub WebSocket connected');

    // Subscribe to symbols
    for (const symbol of Object.keys(FINNHUB_SYMBOLS)) {
      finnhubWs.send(JSON.stringify({ type: 'subscribe', symbol }));
    }
    console.log(`  [MarketData] Subscribed to ${Object.keys(FINNHUB_SYMBOLS).length} Finnhub symbols`);

    if (ioServer) {
      ioServer.emit('market:status', { connected: true, source: 'FINNHUB_LIVE', symbols: Object.keys(FINNHUB_SYMBOLS).length });
    }

    // Reset reconnect attempts only after the connection is stable for 15+ seconds.
    // Free Finnhub accounts often drop OANDA subscriptions immediately.
    setTimeout(() => {
      if (isConnected) {
        reconnectAttempts = 0;
        console.log('  [MarketData] ✅ Finnhub connection stable — reset reconnect counter');
      }
    }, 15000);
  });

  finnhubWs.on('message', (raw) => {
    try {
      const data = JSON.parse(raw);
      if (data.type === 'trade' && data.data) {
        for (const trade of data.data) {
          const meta = FINNHUB_SYMBOLS[trade.s];
          if (!meta) continue;
          const { entry, alert } = updatePrice(meta.id, trade.p, trade.t, meta);
          if (ioServer) {
            ioServer.emit('market:price', entry);
            if (alert) {
              ioServer.emit('market:alert', alert);
              console.log(`  [MarketData] 🚨 ALERT: ${alert.message}`);
            }
          }
        }
      }
    } catch (err) {
      // Ignore parse errors from ping/pong frames
    }
  });

  finnhubWs.on('close', (code, reason) => {
    isConnected = false;
    const uptime = connectTime ? Date.now() - connectTime : null;
    console.warn(`  [MarketData] ⚠️  Finnhub WS closed (code ${code}, uptime: ${uptime ? (uptime/1000).toFixed(1)+'s' : 'N/A'})`);

    // If the connection dropped within 5 seconds of opening, it's likely a
    // subscription rejection (free plan doesn't support OANDA symbols).
    // Fall back immediately instead of hammering the API.
    if (uptime !== null && uptime < 5000) {
      console.warn('  [MarketData] 🔴 Connection dropped too quickly — free plan may not support these symbols.');
      reconnectAttempts = MAX_RECONNECT_ATTEMPTS;
    }

    if (ioServer) {
      ioServer.emit('market:status', { connected: false, source: 'DISCONNECTED' });
    }
    scheduleReconnect();
  });

  finnhubWs.on('error', (err) => {
    console.error('  [MarketData] Finnhub WS error:', err.message);
    isConnected = false;
    // Rate limited, unauthorized, or forbidden — stop retrying and use simulated feed
    if (err.message && (err.message.includes('429') || err.message.includes('403') || err.message.includes('401'))) {
      console.error('  [MarketData] 🔴 Auth/rate-limit error — switching to simulated feed immediately');
      reconnectAttempts = MAX_RECONNECT_ATTEMPTS;
    }
  });
}

function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);

  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    console.warn('  [MarketData] ⚠️  Max reconnection attempts reached — falling back to simulated feed.');
    console.warn('  [MarketData] 💡 Note: Finnhub free plan does not support OANDA (forex/commodity) WebSocket symbols.');
    console.warn('  [MarketData] 💡 Simulated feed is active. App remains fully functional with realistic mock prices.');
    startSimulatedFeed();
    return;
  }

  // Exponential backoff: 3s, 6s, 12s, 24s, 48s
  const delay = Math.min(BASE_RECONNECT_DELAY * Math.pow(2, reconnectAttempts), 60000);
  reconnectAttempts++;
  console.log(`  [MarketData] Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`);

  reconnectTimer = setTimeout(() => {
    connectFinnhub();
  }, delay);
}

// ─── TWELVEDATA REST POLLING (Indian Markets) ──────────────────────────────────

let twelveDataTimer = null;

async function fetchTwelveData() {
  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey || apiKey.includes('your_')) return;

  try {
    // Fetch Indian indices
    const symbols = Object.keys(TWELVEDATA_SYMBOLS).join(',');
    const url = `https://api.twelvedata.com/price?symbol=${encodeURIComponent(symbols)}&apikey=${apiKey}`;
    const https = require('https');

    const data = await new Promise((resolve, reject) => {
      https.get(url, (res) => {
        let d = '';
        res.on('data', chunk => d += chunk);
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } });
      }).on('error', reject).setTimeout(8000);
    });

    // Process response (TwelveData returns { symbol: { price } } for multi-symbol)
    for (const [symbol, meta] of Object.entries(TWELVEDATA_SYMBOLS)) {
      const priceData = data[symbol] || data;
      if (priceData && priceData.price) {
        const { entry, alert } = updatePrice(meta.id, parseFloat(priceData.price), Date.now(), meta);
        if (ioServer) {
          ioServer.emit('market:price', entry);
          if (alert) ioServer.emit('market:alert', alert);
        }
      }
    }
  } catch (err) {
    console.warn('  [MarketData] TwelveData fetch error:', err.message);
  }
}

function startTwelveDataPolling() {
  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey || apiKey.includes('your_')) {
    console.log('  [MarketData] ⚠️  TWELVEDATA_API_KEY not set — Indian indices use simulated data');
    return;
  }

  // Free TwelveData plan allows 8 calls/min — poll every 60s to stay safe.
  console.log('  [MarketData] Starting TwelveData REST polling for Indian markets (every 60s)');
  fetchTwelveData();
  twelveDataTimer = setInterval(fetchTwelveData, 60000);
}

// ─── SIMULATED REAL-TIME FEED (Fallback) ───────────────────────────────────────

let simTimer = null;

const SIM_BASE_PRICES = {
  gold:      { price: 2645.40, name: 'Gold',          unit: 'USD/oz',    icon: '🥇', category: 'commodity', volatility: 0.0008, prevClose: 2632.10 },
  silver:    { price: 31.68,   name: 'Silver',        unit: 'USD/oz',    icon: '🥈', category: 'commodity', volatility: 0.0015, prevClose: 31.25 },
  brent:     { price: 72.50,   name: 'Brent Crude',   unit: 'USD/bbl',   icon: '🛢️', category: 'commodity', volatility: 0.0012, prevClose: 73.10 },
  wti:       { price: 71.24,   name: 'WTI Crude',     unit: 'USD/bbl',   icon: '🛢️', category: 'commodity', volatility: 0.0012, prevClose: 72.36 },
  natgas:    { price: 2.38,    name: 'Natural Gas',   unit: 'USD/MMBtu', icon: '🔥', category: 'commodity', volatility: 0.002,  prevClose: 2.32 },
  nifty50:   { price: 24250,   name: 'NIFTY 50',      unit: 'INR',       icon: '📊', category: 'index',     volatility: 0.0006, prevClose: 24150 },
  banknifty: { price: 52125,   name: 'BANK NIFTY',    unit: 'INR',       icon: '🏦', category: 'index',     volatility: 0.0008, prevClose: 51900 },
  sensex:    { price: 79650,   name: 'SENSEX',        unit: 'INR',       icon: '📈', category: 'index',     volatility: 0.0005, prevClose: 79400 },
  mcx_gold:  { price: 76200,   name: 'MCX Gold',      unit: 'INR/10g',   icon: '🥇', category: 'mcx',       volatility: 0.0007, prevClose: 75800 },
  mcx_crude: { price: 6050,    name: 'MCX Crude Oil', unit: 'INR/bbl',   icon: '🛢️', category: 'mcx',       volatility: 0.0010, prevClose: 6120 },
  copper:    { price: 4.12,    name: 'Copper',        unit: 'USD/lb',    icon: '🔶', category: 'commodity', volatility: 0.0012, prevClose: 4.06 },
  platinum:  { price: 945.20,  name: 'Platinum',      unit: 'USD/oz',    icon: '⬜', category: 'commodity', volatility: 0.0009, prevClose: 935.0 },
  eurusd:    { price: 1.0845,  name: 'EUR/USD',       unit: 'USD',       icon: '💱', category: 'forex',     volatility: 0.0004, prevClose: 1.0833 },
  usdinr:    { price: 84.42,   name: 'USD/INR',       unit: 'INR',       icon: '🇮🇳', category: 'forex',     volatility: 0.0003, prevClose: 84.34 },
  gbpusd:    { price: 1.2715,  name: 'GBP/USD',       unit: 'USD',       icon: '💷', category: 'forex',     volatility: 0.0005, prevClose: 1.2700 },
  usdjpy:    { price: 148.92,  name: 'USD/JPY',       unit: 'JPY',       icon: '💴', category: 'forex',     volatility: 0.0004, prevClose: 148.80 },
};

function startSimulatedFeed() {
  if (simTimer) return; // Already running

  console.log(`  [MarketData] 🔄 Starting simulated real-time feed (${Object.keys(SIM_BASE_PRICES).length} symbols, every 2s)`);

  // Initialize cache with base prices
  for (const [id, data] of Object.entries(SIM_BASE_PRICES)) {
    updatePrice(id, data.price, Date.now(), data);
  }

  // Broadcast initial snapshot
  if (ioServer) {
    ioServer.emit('market:snapshot', getAllPrices());
    ioServer.emit('market:status', { connected: true, source: 'SIMULATED', symbols: Object.keys(SIM_BASE_PRICES).length });
  }

  // Tick every 2 seconds with realistic random walk
  simTimer = setInterval(() => {
    const updates = [];

    for (const [id, base] of Object.entries(SIM_BASE_PRICES)) {
      const current = priceCache.get(id);
      const lastPrice = current?.price || base.price;

      // Geometric Brownian motion with mean reversion
      const drift = (base.price - lastPrice) * 0.001; // Mean reversion
      const noise = (Math.random() - 0.5) * 2 * base.volatility * lastPrice;
      const newPrice = parseFloat((lastPrice + drift + noise).toFixed(
        lastPrice > 1000 ? 2 : lastPrice > 100 ? 2 : lastPrice > 10 ? 3 : 4
      ));

      const { entry, alert } = updatePrice(id, newPrice, Date.now(), {
        name: base.name, unit: base.unit, icon: base.icon, category: base.category
      });

      updates.push(entry);

      if (alert && ioServer) {
        ioServer.emit('market:alert', alert);
        console.log(`  [MarketData] 🚨 ALERT: ${alert.message}`);
      }
    }

    // Batch broadcast
    if (ioServer && updates.length > 0) {
      ioServer.emit('market:batch', updates);
    }
  }, 2000);
}

// ─── PUBLIC API ────────────────────────────────────────────────────────────────

function getAllPrices() {
  const result = {};
  for (const [id, data] of priceCache.entries()) {
    result[id] = { ...data, indicators: getIndicators(id) };
  }
  return result;
}

function getPrice(id) {
  const data = priceCache.get(id);
  if (!data) return null;
  return { ...data, indicators: getIndicators(id) };
}

function getPriceHistory(id) {
  return priceHistory.get(id) || [];
}

function getConnectionStatus() {
  return {
    finnhub: isConnected,
    simulated: !!simTimer,
    symbolCount: priceCache.size,
    source: isConnected ? 'FINNHUB_LIVE' : simTimer ? 'SIMULATED' : 'DISCONNECTED',
  };
}

// ─── INIT ──────────────────────────────────────────────────────────────────────

function init(io) {
  ioServer = io;
  console.log('\n[MarketData] Initializing real-time market data service...');

  // Handle new Socket.IO client connections
  io.on('connection', (socket) => {
    console.log(`  [MarketData] Client connected: ${socket.id}`);

    // Send full snapshot on connect
    socket.emit('market:snapshot', getAllPrices());
    socket.emit('market:status', getConnectionStatus());

    // Allow clients to request specific symbol data
    socket.on('market:subscribe', (symbols) => {
      // (all clients get all data for simplicity; could filter per-room)
      console.log(`  [MarketData] Client ${socket.id} subscribed to:`, symbols);
    });

    socket.on('market:getHistory', (id, callback) => {
      if (typeof callback === 'function') {
        callback(getPriceHistory(id));
      }
    });

    socket.on('disconnect', () => {
      console.log(`  [MarketData] Client disconnected: ${socket.id}`);
    });
  });

  // Connect to Finnhub WS
  connectFinnhub();

  // Start TwelveData polling
  startTwelveDataPolling();
}

function shutdown() {
  console.log('[MarketData] Shutting down...');
  if (finnhubWs) {
    for (const symbol of Object.keys(FINNHUB_SYMBOLS)) {
      try { finnhubWs.send(JSON.stringify({ type: 'unsubscribe', symbol })); } catch (_) {}
    }
    finnhubWs.close();
  }
  if (simTimer) clearInterval(simTimer);
  if (twelveDataTimer) clearInterval(twelveDataTimer);
  if (reconnectTimer) clearTimeout(reconnectTimer);
}

module.exports = {
  init,
  shutdown,
  getAllPrices,
  getPrice,
  getPriceHistory,
  getConnectionStatus,
  ALERT_THRESHOLD_PCT,
};

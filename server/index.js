/**
 * MarketMind AI — Backend Server v4.0
 * Express API + Socket.IO real-time market data + AI analysis + email alerts.
 *
 * Start with: npm start
 * API Base:   http://localhost:5000/api
 * WebSocket:  http://localhost:5000 (Socket.IO)
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const express  = require('express');
const http     = require('http');
const cors     = require('cors');
const { Server: SocketIO } = require('socket.io');

const { fetchAllMarketData, getMockPrices, getMockNews } = require('./services/dataFetcher');
const { runFullAnalysis, analyzeCommodityWithAI } = require('./services/aiAnalyzer');
const { sendDailyReport, sendTestEmail, sendPriceAlertEmail } = require('./services/emailService');
const { setupScheduler, runDailyAnalysis, getLatestAnalysis } = require('./services/scheduler');
const marketData = require('./services/marketDataService');
const marketHours = require('./services/marketHoursService');
const newsAggregator = require('./services/newsAggregator');

const app    = express();
const server = http.createServer(app);
const PORT   = process.env.PORT || 5000;

// ─── DATABASE CONNECTION ───────────────────────────────────────────────────────
const mongoose = require('mongoose');
mongoose.connect(process.env.MONGODB_URI, { 
  serverSelectionTimeoutMS: 5000 
})
  .then(() => console.log('✅ MongoDB Connected'))
  .catch(err => {
    console.error('\n❌ MongoDB Connection Error:', err.message);
    console.error('⚠️  HINT: This usually means your current IP Address is NOT whitelisted in MongoDB Atlas Network Access.\n');
  });

// ─── ALLOWED ORIGINS ───────────────────────────────────────────────────────────
const ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:5173',
  process.env.FRONTEND_URL,
  'https://market-rose-seven.vercel.app'
].filter(Boolean);

// ─── SOCKET.IO ─────────────────────────────────────────────────────────────────
const io = new SocketIO(server, {
  cors: {
    origin: ALLOWED_ORIGINS,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['websocket', 'polling'],
  pingInterval: 10000,
  pingTimeout: 5000,
});

// ─── MIDDLEWARE ────────────────────────────────────────────────────────────────
app.use(cors({
  origin: ALLOWED_ORIGINS,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  credentials: true,
}));
app.use(express.json());

// Auth routes
app.use('/api/auth', require('./routes/auth'));

// Logger
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString().slice(11,19)}] ${req.method} ${req.path}`);
  next();
});

// ─── IN-MEMORY STORAGE ────────────────────────────────────────────────────────
const subscribers = new Map();
let analysisCache = null;
let cacheTime = null;
const CACHE_MINUTES = 15;

// Email activity log — tracks test emails and daily reports
const emailLogs = [];
const EMAIL_LOG_LIMIT = 200;

function addEmailLog(entry) {
  emailLogs.unshift({
    ...entry,
    timestamp: new Date().toISOString(),
  });
  if (emailLogs.length > EMAIL_LOG_LIMIT) emailLogs.pop();
}

function isCacheValid() {
  return analysisCache && cacheTime && (Date.now() - cacheTime) < CACHE_MINUTES * 60 * 1000;
}

async function getOrFetchAnalysis() {
  const schedulerData = getLatestAnalysis();
  if (schedulerData.data && schedulerData.lastRun) {
    const age = Date.now() - new Date(schedulerData.lastRun).getTime();
    if (age < CACHE_MINUTES * 60 * 1000) return schedulerData.data;
  }
  if (isCacheValid()) return analysisCache;
  try {
    const marketDataFetch = await fetchAllMarketData();
    analysisCache = await runFullAnalysis(marketDataFetch);
    cacheTime = Date.now();
    return analysisCache;
  } catch (err) {
    console.error('[getOrFetchAnalysis] Error:', err.message);
    // Return cached data even if stale, or use mock
    if (analysisCache) return analysisCache;
    throw err;
  }
}

// ─── ROUTES ────────────────────────────────────────────────────────────────────

// ── Health ──
app.get('/api/health', (req, res) => {
  const schedulerData = getLatestAnalysis();
  const wsStatus = marketData.getConnectionStatus();

  // Test email service availability
  let emailServiceStatus = 'UNCONFIGURED';
  if (process.env.EMAIL_USER && process.env.EMAIL_APP_PASSWORD &&
      !process.env.EMAIL_APP_PASSWORD.includes('your_')) {
    emailServiceStatus = 'CONFIGURED';
  }

  res.json({
    status: 'OK',
    version: '4.0.0',
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    subscribers: subscribers.size,
    lastAnalysis: schedulerData.lastRun,
    cacheAge: cacheTime ? `${Math.floor((Date.now() - cacheTime) / 60000)}m` : 'none',
    cacheValid: isCacheValid(),
    realtime: wsStatus,
    connectedClients: io.engine.clientsCount,
    emailService: emailServiceStatus,
    emailLogCount: emailLogs.length,
    env: {
      gemini:     !!(process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY.includes('your_')),
      email:      !!(process.env.EMAIL_APP_PASSWORD && !process.env.EMAIL_APP_PASSWORD.includes('your_')),
      newsApi:    !!(process.env.NEWS_API_KEY && !process.env.NEWS_API_KEY.includes('your_')),
      finnhub:    !!(process.env.FINNHUB_API_KEY && !process.env.FINNHUB_API_KEY.includes('your_')),
      twelveData: !!(process.env.TWELVEDATA_API_KEY && !process.env.TWELVEDATA_API_KEY.includes('your_')),
      metals:     !!(process.env.METAL_PRICE_API_KEY && !process.env.METAL_PRICE_API_KEY.includes('your_')),
    },
  });
});

// ── Real-Time Prices (REST fallback + snapshot) ──
app.get('/api/prices', (req, res) => {
  try {
    const rtPrices = marketData.getAllPrices();
    const hasRtData = Object.keys(rtPrices).length > 0;
    res.json({
      prices: hasRtData ? rtPrices : getMockPrices(),
      source: hasRtData ? marketData.getConnectionStatus().source : 'MOCK',
      symbolCount: Object.keys(hasRtData ? rtPrices : getMockPrices()).length,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('/api/prices error:', err.message);
    // Fallback to mock on any error
    res.json({
      prices: getMockPrices(),
      source: 'MOCK',
      symbolCount: Object.keys(getMockPrices()).length,
      timestamp: new Date().toISOString(),
      error: 'Using mock data due to service error',
    });
  }
});

// ── Price History ──
app.get('/api/prices/:symbol/history', (req, res) => {
  try {
    const { symbol } = req.params;
    const history = marketData.getPriceHistory(symbol);
    if (!history.length) {
      return res.status(404).json({ error: `No history for symbol: ${symbol}` });
    }
    res.json({ symbol, history, count: history.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── WebSocket Status ──
app.get('/api/realtime/status', (req, res) => {
  try {
    res.json({
      ...marketData.getConnectionStatus(),
      connectedClients: io.engine.clientsCount,
      alertThreshold: `${marketData.ALERT_THRESHOLD_PCT}%`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Full Analysis (cached) ──
app.get('/api/analysis', async (req, res) => {
  try {
    const force = req.query.force === 'true';
    if (force) { analysisCache = null; cacheTime = null; }
    const data = await getOrFetchAnalysis();
    res.json({
      ...data,
      fromCache: isCacheValid(),
      cacheAgeMinutes: cacheTime ? Math.floor((Date.now() - cacheTime) / 60000) : 0,
    });
  } catch (err) {
    console.error('/api/analysis error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Signals ──
app.get('/api/signals', async (req, res) => {
  try {
    const data = await getOrFetchAnalysis();
    res.json({ signals: data.signals, timestamp: data.timestamp });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/signals/:commodity', async (req, res) => {
  const { commodity } = req.params;
  if (!['gold', 'silver', 'oil'].includes(commodity)) {
    return res.status(404).json({ error: `Unknown commodity: ${commodity}` });
  }
  try {
    const md = await fetchAllMarketData();
    const signal = await analyzeCommodityWithAI(commodity, md.prices, md.news);
    res.json({ commodity, price: md.prices[commodity], signal });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Options Chain ──
app.get('/api/options-chain', async (req, res) => {
  try {
    const data = await getOrFetchAnalysis();
    res.json({ nifty: data.nifty, nse: data.nse, timestamp: data.timestamp });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Crash Monitor ──
app.get('/api/crash', async (req, res) => {
  try {
    const data = await getOrFetchAnalysis();
    res.json({ crash: data.crash, timestamp: data.timestamp });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── News Aggregator (RSS) ──
app.get('/api/news/commodities', async (req, res) => {
  try {
    const { asset, limit = 100 } = req.query;
    const news = await newsAggregator.getNewsByAsset(asset);
    res.json({
      total: news.length,
      asset: asset || 'all',
      news: news.slice(0, parseInt(limit)),
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── News (Legacy/AI Filtered) ──

// ── Email Subscribe ──
app.post('/api/subscribe', (req, res) => {
  try {
    const { email, name, time = '07:00' } = req.body;
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email is required' });
    }
    if (subscribers.has(email)) {
      return res.json({ success: true, message: 'Already subscribed!', alreadyExists: true, subscriberCount: subscribers.size });
    }
    subscribers.set(email, { name: name || 'Subscriber', time, subscribedAt: new Date().toISOString() });
    // Sync to SUBSCRIBER_EMAILS env var
    const current = process.env.SUBSCRIBER_EMAILS || '';
    const list = current.split(',').map(e => e.trim()).filter(Boolean);
    if (!list.includes(email)) {
      process.env.SUBSCRIBER_EMAILS = [...list, email].join(',');
    }
    console.log(`[subscribe] New subscriber: ${name || 'Unknown'} <${email}> — ${time} IST`);
    addEmailLog({ type: 'SUBSCRIBE', email, name: name || 'Unknown', time });
    res.json({ success: true, message: `Subscribed! Reports at ${time} IST daily.`, subscriberCount: subscribers.size });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/subscribe', (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email required' });
    const removed = subscribers.delete(email);
    if (removed) {
      const list = (process.env.SUBSCRIBER_EMAILS || '').split(',').filter(e => e.trim() !== email);
      process.env.SUBSCRIBER_EMAILS = list.join(',');
      addEmailLog({ type: 'UNSUBSCRIBE', email });
    }
    res.json({ success: removed, message: removed ? 'Unsubscribed.' : 'Email not found.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/subscribers', (req, res) => {
  try {
    const list = Array.from(subscribers.entries()).map(([email, data]) => ({
      email: email.replace(/(?<=.{3}).(?=.*@)/g, '*'),
      name: data.name,
      time: data.time,
      subscribedAt: data.subscribedAt,
    }));
    res.json({ count: list.length, subscribers: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Manual Analysis Trigger ──
app.post('/api/run-analysis', async (req, res) => {
  try {
    console.log('[API] Manual analysis triggered');
    const data = await runDailyAnalysis('MANUAL');
    if (!data) return res.status(500).json({ error: 'Analysis failed — check server logs' });
    analysisCache = data;
    cacheTime = Date.now();
    res.json({ success: true, message: 'Analysis complete', summary: {
      gold:   data.signals.gold.signal,
      silver: data.signals.silver.signal,
      oil:    data.signals.oil.signal,
      nifty:  data.nifty.trend,
      crash:  `${data.crash.crashRisk} (${data.crash.crashProbability}%)`,
    }, timestamp: data.timestamp });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Send Daily Report Now ──
app.post('/api/send-report', async (req, res) => {
  try {
    const data = await getOrFetchAnalysis();
    const result = await sendDailyReport(data);
    addEmailLog({ type: 'DAILY_REPORT', ...result });
    res.json({ success: result.sent > 0, ...result });
  } catch (err) {
    res.status(500).json({ error: 'Email sending failed: ' + err.message });
  }
});

// ── Test Email ──
app.post('/api/test-email', async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Email required' });
  try {
    const result = await sendTestEmail(email);
    addEmailLog({ type: 'TEST_EMAIL', to: email, success: result.success, messageId: result.messageId || null, error: result.error || null });
    res.json(result);
  } catch (err) {
    addEmailLog({ type: 'TEST_EMAIL', to: email, success: false, error: err.message });
    res.status(500).json({ error: 'Email sending failed: ' + err.message });
  }
});

// ── Email Logs ──
app.get('/api/email-logs', (req, res) => {
  const { type, limit = 50 } = req.query;
  let logs = emailLogs;
  if (type) logs = logs.filter(l => l.type === type.toUpperCase());
  res.json({ logs: logs.slice(0, parseInt(limit)), total: logs.length });
});

// ── Global Market Hours ──
app.get('/api/market-hours', (req, res) => {
  try {
    const markets = marketHours.getAllMarketHours();
    const summary = marketHours.getMarketSummary();
    res.json({
      timestamp: new Date().toISOString(),
      markets,
      summary,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 404 ──
app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint not found', availableRoutes: [
    'GET  /api/health',
    'GET  /api/prices',
    'GET  /api/prices/:symbol/history',
    'GET  /api/realtime/status',
    'GET  /api/analysis',
    'GET  /api/signals',
    'GET  /api/signals/:commodity',
    'GET  /api/options-chain',
    'GET  /api/crash',
    'GET  /api/news',
    'GET  /api/market-hours',
    'GET  /api/email-logs',
    'GET  /api/subscribers',
    'POST /api/subscribe',
    'DELETE /api/subscribe',
    'POST /api/run-analysis',
    'POST /api/send-report',
    'POST /api/test-email',
  ]});
});

// ─── GLOBAL ERROR HANDLER ─────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[UNHANDLED ERROR]', err.message);
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

// ─── START ────────────────────────────────────────────────────────────────────
server.listen(PORT, async () => {
  console.log(`
╔═══════════════════════════════════════════════════╗
║    MarketMind AI — Backend Server v4.0            ║
║    HTTP  → http://localhost:${PORT}                 ║
║    WS    → ws://localhost:${PORT} (Socket.IO)       ║
╠═══════════════════════════════════════════════════╣
║  AI Engine:   Google Gemini 1.5 Flash (Free)      ║
║  Real-Time:   Finnhub WS + TwelveData REST       ║
║  Email:       Gmail SMTP (Nodemailer)             ║
║  Scheduler:   5 cron jobs (Asia/Kolkata TZ)       ║
╚═══════════════════════════════════════════════════╝`);

  const env = {
    gemini:     !!(process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY.includes('your_')),
    email:      !!(process.env.EMAIL_APP_PASSWORD && !process.env.EMAIL_APP_PASSWORD.includes('your_')),
    newsApi:    !!(process.env.NEWS_API_KEY && !process.env.NEWS_API_KEY.includes('your_')),
    metals:     !!(process.env.METAL_PRICE_API_KEY && !process.env.METAL_PRICE_API_KEY.includes('your_')),
    finnhub:    !!(process.env.FINNHUB_API_KEY && !process.env.FINNHUB_API_KEY.includes('your_')),
    twelveData: !!(process.env.TWELVEDATA_API_KEY && !process.env.TWELVEDATA_API_KEY.includes('your_')),
  };
  console.log('\n📡 API Keys Status:');
  console.log(`  Gemini AI:    ${env.gemini     ? '✅ Configured' : '⚠️  Not set — using fallback signals'}`);
  console.log(`  Finnhub WS:   ${env.finnhub    ? '✅ Configured' : '⚠️  Not set — using simulated real-time'}`);
  console.log(`  TwelveData:   ${env.twelveData ? '✅ Configured' : '⚠️  Not set — Indian indices simulated'}`);
  console.log(`  Email:        ${env.email      ? '✅ Configured' : '⚠️  Not set — emails disabled'}`);
  console.log(`  NewsAPI:      ${env.newsApi    ? '✅ Configured' : '⚠️  Not set — using mock news'}`);
  console.log(`  Metal Price:  ${env.metals     ? '✅ Configured' : '⚠️  Not set — using simulated prices'}`);

  console.log('\n🌐 CORS Allowed Origins:');
  ALLOWED_ORIGINS.forEach(o => console.log(`  ${o}`));

  console.log('\n📋 Available Endpoints:');
  console.log('  GET  http://localhost:5000/api/health');
  console.log('  GET  http://localhost:5000/api/prices');
  console.log('  GET  http://localhost:5000/api/prices/:symbol/history');
  console.log('  GET  http://localhost:5000/api/realtime/status');
  console.log('  GET  http://localhost:5000/api/analysis');
  console.log('  GET  http://localhost:5000/api/signals');
  console.log('  GET  http://localhost:5000/api/signals/:commodity');
  console.log('  GET  http://localhost:5000/api/options-chain');
  console.log('  GET  http://localhost:5000/api/crash');
  console.log('  GET  http://localhost:5000/api/news');
  console.log('  GET  http://localhost:5000/api/market-hours');
  console.log('  GET  http://localhost:5000/api/email-logs');
  console.log('  GET  http://localhost:5000/api/subscribers');
  console.log('  POST http://localhost:5000/api/subscribe');
  console.log('  POST http://localhost:5000/api/run-analysis');
  console.log('  POST http://localhost:5000/api/send-report');
  console.log('  POST http://localhost:5000/api/test-email');

  console.log('\n🔌 Socket.IO Events:');
  console.log('  → market:snapshot  (full price dump on connect)');
  console.log('  → market:price     (individual price update)');
  console.log('  → market:batch     (batch price updates)');
  console.log('  → market:alert     (threshold breach alerts)');
  console.log('  → market:status    (connection status changes)');
  console.log('  → market:hours     (global exchange hours update)');

  // 1. Initialize real-time market data service
  marketData.init(io);

  // 2. Initialize global market hours broadcaster
  marketHours.init(io);

  // 3. Start scheduler
  setupScheduler();

  // 3. Run initial analysis on startup (non-blocking)
  console.log('\n🔄 Running initial analysis on startup...');
  setTimeout(async () => {
    try {
      const md = await fetchAllMarketData();
      analysisCache = await runFullAnalysis(md);
      cacheTime = Date.now();
      console.log('✅ Startup analysis ready!');
    } catch (err) {
      console.warn('⚠️ Startup analysis failed (non-fatal):', err.message);
    }
  }, 2000);

  // 4. Print diagnostics summary
  console.log('\n✅ Server fully initialized. All systems go.\n');
});

// Graceful shutdown
process.on('SIGTERM', () => { marketData.shutdown(); marketHours.shutdown(); server.close(); });
process.on('SIGINT', () => { marketData.shutdown(); marketHours.shutdown(); server.close(); process.exit(0); });

// Catch unhandled rejections so the server never crashes
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err.message);
  console.error(err.stack);
});

module.exports = { app, server, io };

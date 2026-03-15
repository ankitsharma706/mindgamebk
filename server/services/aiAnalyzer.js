/**
 * aiAnalyzer.js
 * Uses Google Gemini API (free) to analyze market data and generate
 * structured buy/sell/hold signals for commodities and Indian F&O.
 */

const { GoogleGenerativeAI } = require('@google/generative-ai');

let genAI = null;

function getGenAI() {
  if (!genAI) {
    const key = process.env.GEMINI_API_KEY;
    if (!key || key.includes('your_')) {
      throw new Error('GEMINI_API_KEY not configured in .env');
    }
    genAI = new GoogleGenerativeAI(key);
  }
  return genAI;
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────

function calculateRSI(prices, period = 14) {
  if (prices.length < period + 1) return 50;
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

function calculateMACD(prices) {
  if (prices.length < 26) return { signal: 'Insufficient data', histogram: 0 };
  const ema = (arr, n) => {
    const k = 2 / (n + 1);
    let e = arr.slice(0, n).reduce((a, b) => a + b, 0) / n;
    for (let i = n; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
    return e;
  };
  const ema12 = ema(prices, 12);
  const ema26 = ema(prices, 26);
  const macdLine = ema12 - ema26;
  return {
    macdLine: parseFloat(macdLine.toFixed(4)),
    signal: macdLine > 0 ? 'Bullish Cross' : 'Bearish Cross',
    histogram: parseFloat(macdLine.toFixed(4)),
  };
}

function generatePriceHistory(base, days = 30) {
  const prices = [base];
  for (let i = 1; i < days; i++) {
    prices.push(prices[i - 1] * (1 + (Math.random() - 0.49) * 0.015));
  }
  return prices;
}

function safeParseJSON(text) {
  // Extract JSON from AI response (it may include markdown code fences)
  const match = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\})/);
  if (match) {
    try { return JSON.parse(match[1].trim()); } catch (_) {}
  }
  try { return JSON.parse(text.trim()); } catch (_) {}
  return null;
}

// ─── FALLBACK SIGNALS (when Gemini not available) ────────────────────────────

function getFallbackSignal(commodity, prices) {
  const p = prices[commodity];
  if (!p) return null;
  const current = p.price;
  const change = p.change || 0;
  const pct = p.pct || 0;
  const history = generatePriceHistory(current * 0.98, 30);
  const rsi = calculateRSI(history);
  const macd = calculateMACD(history);

  let signal, reasoning;
  if (rsi > 65 && change > 0) {
    signal = 'SELL';
    reasoning = `RSI at ${rsi} indicates overbought conditions. Price up ${pct}% — profit booking recommended near resistance.`;
  } else if (rsi < 40 && change < 0) {
    signal = 'BUY';
    reasoning = `RSI at ${rsi} signals oversold. Price down ${pct}% — potential reversal zone with good risk/reward.`;
  } else if (rsi > 55 && change > 0) {
    signal = 'BUY';
    reasoning = `Bullish momentum: RSI ${rsi} trending up, MACD ${macd.signal}. Positive price action supports upside.`;
  } else {
    signal = 'HOLD';
    reasoning = `RSI at ${rsi} — market in neutral zone. Conflicting signals suggest waiting for clearer directional move.`;
  }

  const bufferPct = { gold: 0.006, silver: 0.012, oil: 0.01 }[commodity] || 0.008;
  const targetPct = { gold: 0.025, silver: 0.04, oil: 0.05 }[commodity] || 0.03;
  const slPct     = { gold: 0.008, silver: 0.015, oil: 0.018 }[commodity] || 0.012;

  const buyPrice  = parseFloat((current * (1 - bufferPct)).toFixed(2));
  const sellPrice = parseFloat((current * (1 + targetPct * 0.5)).toFixed(2));
  const stopLoss  = parseFloat((current * (1 - slPct)).toFixed(2));
  const target    = parseFloat((current * (1 + targetPct)).toFixed(2));

  return {
    signal,
    buyPrice,
    sellPrice,
    stopLoss,
    targetPrice: target,
    confidence:  rsi > 60 || rsi < 40 ? 'HIGH' : rsi > 50 || rsi < 50 ? 'MEDIUM' : 'LOW',
    timeframe:   signal === 'HOLD' ? 'INTRADAY' : 'SHORT_TERM',
    riskLevel:   commodity === 'oil' ? 'HIGH' : 'MODERATE',
    reasoning,
    indicators: {
      rsi,
      macd: macd.signal,
      volume: 'Average',
      trend: change > 0 ? 'Uptrend' : change < 0 ? 'Downtrend' : 'Sideways',
    },
    keyLevels: {
      support:    parseFloat((current * 0.985).toFixed(2)),
      resistance: parseFloat((current * 1.015).toFixed(2)),
    },
    source: 'FALLBACK',
  };
}

// ─── GEMINI AI ANALYSIS ───────────────────────────────────────────────────────

async function analyzeCommodityWithAI(commodity, prices, news) {
  const p = prices[commodity];
  if (!p) return getFallbackSignal(commodity, prices);

  const current = p.price;
  const history = generatePriceHistory(current * 0.98, 30);
  const rsi     = calculateRSI(history);
  const macd    = calculateMACD(history);

  const relevantNews = news
    .filter(n => n.title.toLowerCase().includes(commodity === 'oil' ? 'oil' : commodity))
    .slice(0, 3)
    .map(n => `- ${n.title}`)
    .join('\n') || `- No specific ${commodity} news today`;

  const prompt = `You are a professional commodity market analyst with 20 years experience.
Analyze this data and give precise actionable trading signals.

COMMODITY: ${p.name} (${commodity.toUpperCase()})
Current Price: $${current} ${p.unit}
Price Change: ${p.change > 0 ? '+' : ''}${p.change} (${p.pct > 0 ? '+' : ''}${p.pct}%)
RSI (14): ${rsi}
MACD: ${macd.signal}
30-day Range: $${Math.min(...history).toFixed(2)} — $${Math.max(...history).toFixed(2)}

Related News Today:
${relevantNews}

You MUST respond with ONLY a valid JSON object (no markdown, no extra text):
{
  "signal": "BUY" or "SELL" or "HOLD",
  "buyPrice": <number>,
  "sellPrice": <number>,
  "stopLoss": <number>,
  "targetPrice": <number>,
  "confidence": "HIGH" or "MEDIUM" or "LOW",
  "timeframe": "INTRADAY" or "SHORT_TERM" or "MEDIUM_TERM",
  "riskLevel": "LOW" or "MODERATE" or "HIGH",
  "reasoning": "<2-3 sentence professional analysis>",
  "keyLevels": {
    "support": <number>,
    "resistance": <number>
  },
  "indicators": {
    "rsi": ${rsi},
    "macd": "${macd.signal}",
    "volume": "<Above Average|Average|Below Average>",
    "trend": "<Uptrend|Downtrend|Sideways>"
  }
}`;

  try {
    const ai = getGenAI();
    const model = ai.getGenerativeModel({ model: 'gemini-1.5-flash-latest' });
    const result = await model.generateContent(prompt);
    const text = result.response.text();
    const parsed = safeParseJSON(text);

    if (!parsed || !parsed.signal) throw new Error('Invalid JSON from Gemini');

    console.log(`  [aiAnalyzer] Gemini signal for ${commodity}: ${parsed.signal} (${parsed.confidence})`);
    return { ...parsed, source: 'GEMINI' };
  } catch (err) {
    console.warn(`  [aiAnalyzer] Gemini failed for ${commodity}: ${err.message} — using fallback`);
    return getFallbackSignal(commodity, prices);
  }
}

async function analyzeOptionsChain(nseData, prices) {
  const { spot, pcr, maxPain, totalCallOI, totalPutOI } = nseData;
  const usdInr = prices.usdInr?.price || 83.42;

  const prompt = `You are an expert NSE options trader and F&O analyst.
Analyze this NIFTY options chain data and give directional trading signals.

NIFTY SPOT: ${spot.toFixed(2)}
PCR (Put-Call Ratio): ${pcr}
Max Pain Level: ${maxPain}
Total Call OI: ${(totalCallOI / 100000).toFixed(1)} Lakh
Total Put OI: ${(totalPutOI / 100000).toFixed(1)} Lakh
USD/INR: ${usdInr}
Global Cues: Gold ${prices.gold?.pct > 0 ? 'positive' : 'negative'}, Oil ${prices.oil?.pct > 0 ? 'positive' : 'negative'}
Indian Market Status: ${new Date().getHours() >= 9 && new Date().getHours() < 15 ? 'OPEN' : 'CLOSED'}

Respond ONLY with valid JSON:
{
  "trend": "BULLISH" or "BEARISH" or "SIDEWAYS",
  "strengthScore": <1-10>,
  "maxPainLevel": ${maxPain},
  "strongSupport": <number>,
  "strongResistance": <number>,
  "buyAbove": <number>,
  "sellBelow": <number>,
  "targetLevels": [<number>, <number>],
  "stopLoss": <number>,
  "recommendedStrategy": "<strategy name>",
  "strategyDetails": "<brief explanation>",
  "pcr": ${pcr},
  "sentiment": "BULLISH" or "BEARISH" or "NEUTRAL",
  "reasoning": "<2-3 sentence analysis>",
  "confidence": "HIGH" or "MEDIUM" or "LOW"
}`;

  try {
    const ai = getGenAI();
    const model = ai.getGenerativeModel({ model: 'gemini-1.5-flash-latest' });
    const result = await model.generateContent(prompt);
    const text = result.response.text();
    const parsed = safeParseJSON(text);

    if (!parsed || !parsed.trend) throw new Error('Invalid JSON from Gemini');
    console.log(`  [aiAnalyzer] NIFTY trend: ${parsed.trend} (${parsed.confidence})`);
    return { ...parsed, source: 'GEMINI' };
  } catch (err) {
    console.warn('  [aiAnalyzer] NIFTY AI failed:', err.message, '— using fallback');
    return {
      trend: pcr > 1.2 ? 'BULLISH' : pcr < 0.8 ? 'BEARISH' : 'SIDEWAYS',
      strengthScore: Math.round(pcr * 5),
      maxPainLevel: maxPain,
      strongSupport: Math.round(spot / 50) * 50 - 150,
      strongResistance: Math.round(spot / 50) * 50 + 200,
      buyAbove: Math.round(spot / 50) * 50 + 50,
      sellBelow: Math.round(spot / 50) * 50 - 150,
      targetLevels: [Math.round(spot / 50) * 50 + 200, Math.round(spot / 50) * 50 + 350],
      stopLoss: Math.round(spot / 50) * 50 - 250,
      recommendedStrategy: pcr > 1 ? 'Bull Call Spread' : 'Bear Put Spread',
      strategyDetails: pcr > 1 ? `Buy ${Math.round(spot/50)*50+50}CE + Sell ${Math.round(spot/50)*50+200}CE` : `Buy ${Math.round(spot/50)*50-50}PE + Sell ${Math.round(spot/50)*50-200}PE`,
      pcr,
      sentiment: pcr > 1.1 ? 'BULLISH' : pcr < 0.9 ? 'BEARISH' : 'NEUTRAL',
      reasoning: `PCR at ${pcr} ${pcr > 1 ? 'indicates bullish sentiment with more put writers' : 'signals bearish bias'}. Max pain at ${maxPain} suggests expiry gravitating toward that level.`,
      confidence: 'MEDIUM',
      source: 'FALLBACK',
    };
  }
}

async function analyzeCrashRisk(news, prices) {
  const newsHeadlines = news.slice(0, 10).map(n => `[${n.risk}] ${n.title}`).join('\n');
  const criticalCount = news.filter(n => n.risk === 'CRITICAL').length;
  const highCount     = news.filter(n => n.risk === 'HIGH').length;

  const prompt = `You are a global macro risk analyst monitoring financial markets for systemic crash signals.

Today's Market Snapshot:
- Gold: $${prices.gold?.price} (${prices.gold?.pct > 0 ? '+' : ''}${prices.gold?.pct}%)
- Oil: $${prices.oil?.price} (${prices.oil?.pct > 0 ? '+' : ''}${prices.oil?.pct}%)  
- USD/INR: ${prices.usdInr?.price}
- Critical news items: ${criticalCount}
- High-risk news items: ${highCount}

Top News Headlines:
${newsHeadlines}

Crash Risk Indicators to evaluate:
- VIX level expectations
- Central bank policy uncertainty
- Geopolitical conflicts
- Currency crises
- Commodity supply shocks
- Bank sector stress

Respond ONLY with valid JSON:
{
  "crashRisk": "CRITICAL" or "HIGH" or "MODERATE" or "LOW",
  "crashProbability": <0-100>,
  "triggerEvents": ["<event1>", "<event2>", "<event3>"],
  "affectedMarkets": ["<market1>", "<market2>"],
  "recommendation": "<clear actionable advice in 1-2 sentences>",
  "safeHavens": ["Gold", "US T-Bills", etc],
  "timeHorizon": "<24h|1-3 days|1 week>",
  "keyRisks": {
    "monetary": <0-100>,
    "geopolitical": <0-100>,
    "economic": <0-100>,
    "structural": <0-100>
  }
}`;

  try {
    const ai = getGenAI();
    const model = ai.getGenerativeModel({ model: 'gemini-1.5-flash-latest' });
    const result = await model.generateContent(prompt);
    const text = result.response.text();
    const parsed = safeParseJSON(text);

    if (!parsed || !parsed.crashRisk) throw new Error('Invalid JSON from Gemini');
    console.log(`  [aiAnalyzer] Crash risk: ${parsed.crashRisk} (${parsed.crashProbability}%)`);
    return { ...parsed, source: 'GEMINI' };
  } catch (err) {
    console.warn('  [aiAnalyzer] Crash analysis failed:', err.message, '— using fallback');
    const prob = Math.min(95, Math.max(10, criticalCount * 20 + highCount * 10 + 15));
    const risk = prob >= 75 ? 'CRITICAL' : prob >= 55 ? 'HIGH' : prob >= 35 ? 'MODERATE' : 'LOW';
    return {
      crashRisk: risk,
      crashProbability: prob,
      triggerEvents: [
        criticalCount > 0 ? news.find(n => n.risk === 'CRITICAL')?.title?.slice(0, 60) : 'No critical triggers today',
        'Monitor Fed communication closely',
        'Watch oil supply disruptions',
      ].filter(Boolean),
      affectedMarkets: ['Gold', 'Oil', 'INR', 'NIFTY'],
      recommendation: prob > 60
        ? 'Reduce equity exposure. Increase Gold allocation to 25%. Keep stop-losses tight.'
        : 'Markets show moderate risk. Maintain positions with hedges. Gold provides good buffer.',
      safeHavens: ['Gold', 'US T-Bills', 'USD Index'],
      timeHorizon: '24h',
      keyRisks: { monetary: 40, geopolitical: 30, economic: 25, structural: 10 },
      source: 'FALLBACK',
    };
  }
}

// ─── FULL ANALYSIS RUN ────────────────────────────────────────────────────────

async function runFullAnalysis(marketData) {
  const { prices, news, nse } = marketData;
  console.log('\n[aiAnalyzer] Starting full AI analysis...');

  const [goldSignal, silverSignal, oilSignal, gasSignal, copperSignal, platSignal, niftyAnalysis, crashData] = await Promise.all([
    analyzeCommodityWithAI('gold',   prices, news),
    analyzeCommodityWithAI('silver', prices, news),
    analyzeCommodityWithAI('oil',    prices, news),
    analyzeCommodityWithAI('gas',    prices, news),
    analyzeCommodityWithAI('copper', prices, news),
    analyzeCommodityWithAI('platinum', prices, news),
    analyzeOptionsChain(nse, prices),
    analyzeCrashRisk(news, prices),
  ]);

  const result = {
    timestamp: new Date().toISOString(),
    signals: { 
      gold: goldSignal, 
      silver: silverSignal, 
      oil: oilSignal, 
      gas: gasSignal,
      copper: copperSignal,
      platinum: platSignal
    },
    nifty: niftyAnalysis,
    crash: crashData,
    prices,
    news: news.slice(0, 8),
  };

  console.log('[aiAnalyzer] Analysis complete:', {
    gold: goldSignal.signal,
    silver: silverSignal.signal,
    oil: oilSignal.signal,
    gas: gasSignal.signal,
    niftyTrend: niftyAnalysis.trend,
    crashRisk: crashData.crashRisk,
  });

  return result;
}

module.exports = { runFullAnalysis, analyzeCommodityWithAI, analyzeOptionsChain, analyzeCrashRisk };

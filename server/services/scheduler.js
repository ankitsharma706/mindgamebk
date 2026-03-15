/**
 * scheduler.js
 * All cron jobs for automated daily market analysis and email reports.
 * All cron schedules use Asia/Kolkata timezone directly.
 */

const cron = require('node-cron');
const { fetchAllMarketData } = require('./dataFetcher');
const { runFullAnalysis }    = require('./aiAnalyzer');
const { sendDailyReport }    = require('./emailService');
const { fetchAllNews }      = require('./newsAggregator');

// In-memory cache for the latest analysis result
let latestAnalysis = null;
let lastRun = null;

async function runDailyAnalysis(label = 'SCHEDULED') {
  console.log(`\n${'='.repeat(55)}`);
  console.log(`[scheduler] 🚀 ${label} analysis started — ${new Date().toISOString()}`);
  console.log(`${'='.repeat(55)}`);

  try {
    // 1. Fetch all market data
    console.log('[scheduler] Step 1/3 — Fetching market data...');
    const marketData = await fetchAllMarketData();

    // 2. Run AI analysis
    console.log('[scheduler] Step 2/3 — Running AI analysis...');
    const analysis = await runFullAnalysis(marketData);

    // Cache result
    latestAnalysis = analysis;
    lastRun = new Date().toISOString();

    // 3. Send email report (only for SCHEDULED runs)
    if (label === 'SCHEDULED') {
      console.log('[scheduler] Step 3/3 — Sending email reports...');
      try {
        const emailResult = await sendDailyReport(analysis);
        console.log(`[scheduler] Email result: ${JSON.stringify(emailResult)}`);
      } catch (emailErr) {
        console.error('[scheduler] Email send failed (non-fatal):', emailErr.message);
      }
    } else {
      console.log(`[scheduler] Step 3/3 — Skipping email (${label} mode)`);
    }

    console.log(`[scheduler] ✅ Complete — Gold: ${analysis.signals.gold.signal} | NIFTY: ${analysis.nifty.trend} | Crash: ${analysis.crash.crashRisk}`);
    console.log(`${'='.repeat(55)}\n`);

    return analysis;
  } catch (err) {
    console.error('[scheduler] ❌ Analysis failed:', err.message);
    console.error(err.stack);
    return null;
  }
}

function getLatestAnalysis() {
  return { data: latestAnalysis, lastRun };
}

function setupScheduler() {
  // ══ 07:00 AM IST ══
  // Main daily morning report — all subscribers get email
  cron.schedule('0 7 * * *', () => {
    console.log('[scheduler] ☀️  07:00 AM IST — Daily Morning Report');
    runDailyAnalysis('SCHEDULED');
  }, { timezone: 'Asia/Kolkata' });

  // ══ 09:15 AM IST ══
  // NSE market open — F&O snapshot, no email
  cron.schedule('15 9 * * 1-5', async () => {
    console.log('[scheduler] 📊 09:15 AM IST — NSE Market Open F&O Snapshot');
    try {
      const marketData = await fetchAllMarketData();
      const analysis = await runFullAnalysis(marketData);
      latestAnalysis = analysis;
      lastRun = new Date().toISOString();
    } catch (err) {
      console.error('[scheduler] Market open snapshot failed:', err.message);
    }
  }, { timezone: 'Asia/Kolkata' });

  // ══ 12:00 PM IST ══
  // Midday crash risk check — send emergency email if crash probability ≥ 75%
  cron.schedule('0 12 * * *', async () => {
    console.log('[scheduler] 🚨 12:00 PM IST — Midday Crash Risk Check');
    try {
      const marketData = await fetchAllMarketData();
      const analysis = await runFullAnalysis(marketData);
      latestAnalysis = analysis;
      lastRun = new Date().toISOString();
      if (analysis.crash.crashProbability >= 75) {
        console.log(`[scheduler] 🔴 CRASH ALERT! Probability: ${analysis.crash.crashProbability}%`);
        try {
          await sendDailyReport(analysis);
        } catch (emailErr) {
          console.error('[scheduler] Emergency email failed:', emailErr.message);
        }
      }
    } catch (err) {
      console.error('[scheduler] Midday check failed:', err.message);
    }
  }, { timezone: 'Asia/Kolkata' });

  // ══ 03:30 PM IST ══
  // NSE market close — end of day signal update
  cron.schedule('30 15 * * 1-5', async () => {
    console.log('[scheduler] 🔔 03:30 PM IST — NSE Close EOD Analysis');
    try {
      const marketData = await fetchAllMarketData();
      const analysis = await runFullAnalysis(marketData);
      latestAnalysis = analysis;
      lastRun = new Date().toISOString();
    } catch (err) {
      console.error('[scheduler] EOD analysis failed:', err.message);
    }
  }, { timezone: 'Asia/Kolkata' });

  // ══ 09:00 PM IST ══
  // US market active — global evening analysis
  cron.schedule('0 21 * * 1-5', async () => {
    console.log('[scheduler] 🌙 09:00 PM IST — Evening Global Market Analysis');
    try {
      const marketData = await fetchAllMarketData();
      const analysis = await runFullAnalysis(marketData);
      latestAnalysis = analysis;
      lastRun = new Date().toISOString();
    } catch (err) {
      console.error('[scheduler] Evening analysis failed:', err.message);
    }
  }, { timezone: 'Asia/Kolkata' });

  // Job 5: News Aggregation (Every 15 minutes)
  cron.schedule('*/15 * * * *', async () => {
    console.log('[Scheduler] Running scheduled news refresh...');
    try {
      await fetchAllNews();
    } catch (err) {
      console.error('[Scheduler] News refresh failed:', err.message);
    }
  });

  console.log('[Scheduler] All cron jobs initialized.');
  console.log('  07:00 AM IST — Daily morning report + Email to all subscribers');
  console.log('  09:15 AM IST — NSE market open snapshot (Mon-Fri)');
  console.log('  12:00 PM IST — Midday crash risk check (emergency email if ≥75%)');
  console.log('  03:30 PM IST — NSE market close EOD analysis (Mon-Fri)');
  console.log('  09:00 PM IST — US market evening analysis (Mon-Fri)');
}

module.exports = { setupScheduler, runDailyAnalysis, getLatestAnalysis };

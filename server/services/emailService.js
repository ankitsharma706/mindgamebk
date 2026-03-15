/**
 * emailService.js
 * Sends beautiful HTML daily market analysis emails via Gmail SMTP.
 * Uses Nodemailer with Gmail App Password (no OAuth needed).
 */

const nodemailer = require('nodemailer');
const newsAggregator = require('./newsAggregator');

let transporter = null;

function getTransporter() {
  if (!transporter) {
    if (!process.env.EMAIL_USER || !process.env.EMAIL_APP_PASSWORD ||
        process.env.EMAIL_APP_PASSWORD.includes('your_')) {
      throw new Error('Email credentials not configured in .env');
    }
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_APP_PASSWORD,
      },
    });
  }
  return transporter;
}

// ─── HELPERS ───────────────────────────────────────────────────────────────────

function signalColor(signal) {
  return signal === 'BUY' ? '#00C853' : signal === 'SELL' ? '#FF1744' : '#FFD700';
}

function signalBg(signal) {
  return signal === 'BUY' ? '#003d1a' : signal === 'SELL' ? '#3d0007' : '#3d3000';
}

function riskColor(risk) {
  const c = { CRITICAL: '#FF1414', HIGH: '#FF4757', MODERATE: '#FFD700', LOW: '#00FF87' };
  return c[risk] || '#FFD700';
}

function formatDate() {
  return new Date().toLocaleDateString('en-IN', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

function formatPrice(val, symbol = '$') {
  if (typeof val !== 'number') return 'N/A';
  return `${symbol}${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

// ─── EMAIL TEMPLATE ────────────────────────────────────────────────────────────

function buildEmailHTML(analysis) {
  const { signals, nifty, crash, prices, news } = analysis;
  const date = formatDate();
  const istTime = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

  const commodityRow = (name, sig, price, icon) => `
    <div style="background:${signalBg(sig?.signal)};border:1px solid ${signalColor(sig?.signal)}40;
      border-radius:12px;padding:16px 20px;margin-bottom:14px;">
      <table width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td>
            <div style="font-size:20px;margin-bottom:6px;">${icon}</div>
            <div style="font-size:15px;font-weight:700;color:#fff;">${name}</div>
            <div style="font-size:22px;font-weight:800;color:#fff;font-family:monospace;margin:6px 0;">
              $${price?.price?.toLocaleString() || 'N/A'}
              <span style="font-size:13px;color:${price?.pct >= 0 ? '#00FF87' : '#FF4757'};">
                ${price?.pct >= 0 ? '+' : ''}${price?.pct || 0}%
              </span>
            </div>
          </td>
          <td style="text-align:right;vertical-align:top;">
            <div style="display:inline-block;background:${signalColor(sig?.signal)}25;
              border:2px solid ${signalColor(sig?.signal)};border-radius:8px;
              padding:8px 20px;font-size:18px;font-weight:900;color:${signalColor(sig?.signal)};
              font-family:monospace;letter-spacing:2px;">
              ${sig?.signal || 'N/A'}
            </div>
            <div style="font-size:11px;color:#aaa;margin-top:8px;">${sig?.confidence || ''} Confidence</div>
            <div style="font-size:11px;color:#aaa;">${sig?.timeframe?.replace('_', ' ') || ''}</div>
          </td>
        </tr>
      </table>
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;">
        <tr>
          <td width="33%" style="text-align:center;background:rgba(0,200,83,0.1);
            border:1px solid rgba(0,200,83,0.3);border-radius:8px;padding:10px;margin-right:4px;">
            <div style="font-size:10px;color:#888;letter-spacing:1px;text-transform:uppercase;margin-bottom:4px;">Buy At</div>
            <div style="font-size:15px;font-weight:700;color:#00C853;font-family:monospace;">
              $${sig?.buyPrice?.toLocaleString() || 'N/A'}
            </div>
          </td>
          <td width="4%"></td>
          <td width="33%" style="text-align:center;background:rgba(255,23,68,0.1);
            border:1px solid rgba(255,23,68,0.3);border-radius:8px;padding:10px;">
            <div style="font-size:10px;color:#888;letter-spacing:1px;text-transform:uppercase;margin-bottom:4px;">Sell / Target</div>
            <div style="font-size:15px;font-weight:700;color:#FF1744;font-family:monospace;">
              $${sig?.sellPrice?.toLocaleString() || 'N/A'}
            </div>
          </td>
          <td width="4%"></td>
          <td width="33%" style="text-align:center;background:rgba(255,215,0,0.1);
            border:1px solid rgba(255,215,0,0.3);border-radius:8px;padding:10px;">
            <div style="font-size:10px;color:#888;letter-spacing:1px;text-transform:uppercase;margin-bottom:4px;">Stop Loss</div>
            <div style="font-size:15px;font-weight:700;color:#FFD700;font-family:monospace;">
              $${sig?.stopLoss?.toLocaleString() || 'N/A'}
            </div>
          </td>
        </tr>
      </table>
      <div style="margin-top:12px;padding:10px 12px;background:rgba(255,255,255,0.04);
        border-radius:8px;font-size:12px;color:#bbb;line-height:1.6;">
        <span style="color:#FFD700;">🤖 AI:</span> ${sig?.reasoning || ''}
      </div>
    </div>`;

  const aggregatedNews = analysis.aggregatedNews || [];
  const newsItems = aggregatedNews.slice(0, 5).map(n => `
    <tr>
      <td style="padding:10px 14px;border-bottom:1px solid rgba(255,255,255,0.05);">
        <div style="display:flex;align-items:flex-start;gap:10px;">
          <div style="min-width:40px;color:#FFD700;font-size:12px;font-weight:700;">
            ${n.source === 'Reuters' ? '🚩' : n.source === 'Investing.com' ? '💼' : '📰'}
          </div>
          <div>
            <a href="${n.link}" target="_blank"
              style="color:#fff;font-size:13px;font-weight:600;text-decoration:none;line-height:1.5;">
              ${n.title}
            </a>
            <div style="font-size:11px;color:#666;margin-top:4px;">
              ${n.source} • ${new Date(n.publishedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
            </div>
          </div>
        </div>
      </td>
    </tr>`).join('');

  const crashColor = riskColor(crash?.crashRisk);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>MarketMind AI — Daily Report</title>
</head>
<body style="margin:0;padding:0;background:#0a0a18;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
  <div style="max-width:640px;margin:0 auto;padding:20px;">

    <!-- HEADER -->
    <div style="background:linear-gradient(135deg,#1a1a2e 0%,#16213e 50%,#0f3460 100%);
      border-radius:16px;padding:28px;margin-bottom:20px;
      border:1px solid rgba(255,215,0,0.2);">
      <table width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td>
            <div style="font-size:24px;font-weight:900;color:#FFD700;letter-spacing:-0.5px;">
              📈 MarketMind AI
            </div>
            <div style="font-size:12px;color:#888;margin-top:4px;letter-spacing:1px;text-transform:uppercase;">
              Daily Market Intelligence Report
            </div>
          </td>
          <td style="text-align:right;vertical-align:top;">
            <div style="background:rgba(0,255,135,0.15);border:1px solid rgba(0,255,135,0.3);
              border-radius:8px;padding:6px 14px;display:inline-block;">
              <span style="color:#00FF87;font-size:11px;font-weight:700;">● LIVE ANALYSIS</span>
            </div>
          </td>
        </tr>
      </table>
      <div style="font-size:13px;color:#aaa;margin-top:12px;">
        ${date} &nbsp;•&nbsp; ${istTime} IST &nbsp;•&nbsp; Powered by Google Gemini AI
      </div>
    </div>

    <!-- CRASH RADAR BANNER -->
    <div style="background:${crashColor}15;border:1px solid ${crashColor}40;border-radius:12px;
      padding:16px 20px;margin-bottom:20px;">
      <table width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td>
            <div style="font-size:12px;color:#888;letter-spacing:1px;text-transform:uppercase;margin-bottom:4px;">
              🚨 Crash Risk Score
            </div>
            <div style="font-size:28px;font-weight:900;color:${crashColor};font-family:monospace;">
              ${crash?.crashProbability || 0}%
              <span style="font-size:14px;font-weight:700;margin-left:8px;">${crash?.crashRisk || 'MODERATE'}</span>
            </div>
          </td>
          <td style="text-align:right;vertical-align:middle;">
            <div style="font-size:12px;color:#bbb;max-width:250px;line-height:1.6;">
              ${crash?.recommendation || 'Monitor market conditions closely.'}
            </div>
          </td>
        </tr>
      </table>
      ${crash?.triggerEvents?.length ? `
      <div style="margin-top:12px;font-size:11px;color:${crashColor};">
        <strong>Key Triggers:</strong> ${crash.triggerEvents.slice(0,2).join(' &nbsp;|&nbsp; ')}
      </div>` : ''}
    </div>

    <!-- COMMODITY SIGNALS -->
    <div style="font-size:16px;font-weight:700;color:#fff;margin-bottom:14px;letter-spacing:0.3px;">
      🥇 Commodity Signals
    </div>

    ${commodityRow('Gold (XAU/USD)', signals?.gold, prices?.gold, '🥇')}
    ${commodityRow('Silver (XAG/USD)', signals?.silver, prices?.silver, '🥈')}
    ${commodityRow('Crude Oil (WTI)', signals?.oil, prices?.oil, '🛢️')}

    <!-- NIFTY F&O -->
    <div style="background:#0d1117;border:1px solid rgba(78,205,196,0.25);border-radius:12px;
      padding:20px;margin-bottom:20px;">
      <div style="font-size:16px;font-weight:700;color:#fff;margin-bottom:16px;">
        🇮🇳 NIFTY Options Chain Analysis
      </div>
      <table width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td width="50%" style="padding-right:8px;">
            ${[
              ['Spot Price', `₹${nifty?.maxPainLevel ? (prices?.usdInr?.price ? '–' : '22,350') : '22,350'}`, '#fff'],
              ['AI Trend', nifty?.trend || 'SIDEWAYS', nifty?.trend === 'BULLISH' ? '#00FF87' : nifty?.trend === 'BEARISH' ? '#FF4757' : '#FFD700'],
              ['PCR Ratio', nifty?.pcr?.toString() || '1.0', nifty?.sentiment === 'BULLISH' ? '#00FF87' : '#FF4757'],
              ['Max Pain', `₹${nifty?.maxPainLevel?.toLocaleString() || 'N/A'}`, '#FFD700'],
            ].map(([label, val, color]) => `
              <div style="display:flex;justify-content:space-between;padding:8px 0;
                border-bottom:1px solid rgba(255,255,255,0.05);">
                <span style="font-size:12px;color:#888;">${label}</span>
                <span style="font-size:13px;font-weight:700;color:${color};font-family:monospace;">${val}</span>
              </div>`).join('')}
          </td>
          <td width="50%" style="padding-left:8px;">
            ${[
              ['Buy Above', `₹${nifty?.buyAbove?.toLocaleString() || 'N/A'}`, '#00FF87'],
              ['Sell Below', `₹${nifty?.sellBelow?.toLocaleString() || 'N/A'}`, '#FF4757'],
              ['Stop Loss', `₹${nifty?.stopLoss?.toLocaleString() || 'N/A'}`, '#FFD700'],
              ['Strategy', nifty?.recommendedStrategy || 'N/A', '#4ECDC4'],
            ].map(([label, val, color]) => `
              <div style="display:flex;justify-content:space-between;padding:8px 0;
                border-bottom:1px solid rgba(255,255,255,0.05);">
                <span style="font-size:12px;color:#888;">${label}</span>
                <span style="font-size:13px;font-weight:700;color:${color};font-family:monospace;">${val}</span>
              </div>`).join('')}
          </td>
        </tr>
      </table>
      <div style="margin-top:12px;padding:10px 12px;background:rgba(78,205,196,0.06);
        border-radius:8px;font-size:12px;color:#bbb;line-height:1.6;">
        <span style="color:#4ECDC4;">🤖 AI:</span> ${nifty?.reasoning || ''}
      </div>
    </div>

    <!-- TOP NEWS -->
    <div style="font-size:16px;font-weight:700;color:#fff;margin-bottom:14px;">
      📰 Market-Moving News Today
    </div>
    <div style="background:#0d1117;border:1px solid rgba(255,255,255,0.08);border-radius:12px;
      overflow:hidden;margin-bottom:20px;">
      <table width="100%" cellpadding="0" cellspacing="0">
        ${newsItems}
      </table>
    </div>

    <!-- GLOBAL MARKET LINKS -->
    <div style="font-size:16px;font-weight:700;color:#fff;margin-bottom:14px;">
      🔗 Live Market Links
    </div>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
      <tr>
        ${[
          { name: 'Gold & Silver Live', url: 'https://www.kitco.com', icon: '🥇' },
          { name: 'NSE Option Chain', url: 'https://www.nseindia.com/option-chain', icon: '🇮🇳' },
          { name: 'Crude Oil Chart', url: 'https://www.investing.com/commodities/crude-oil', icon: '🛢️' },
        ].map(link => `
          <td width="33%" style="padding:4px;">
            <a href="${link.url}" target="_blank" style="text-decoration:none;">
              <div style="background:#111827;border:1px solid rgba(255,215,0,0.15);border-radius:10px;
                padding:12px;text-align:center;">
                <div style="font-size:20px;margin-bottom:6px;">${link.icon}</div>
                <div style="font-size:11px;color:#FFD700;font-weight:600;">${link.name} ↗</div>
              </div>
            </a>
          </td>`).join('')}
      </tr>
      <tr>
        ${[
          { name: 'Yahoo Commodities', url: 'https://finance.yahoo.com/commodities', icon: '📊' },
          { name: 'Reuters Markets', url: 'https://www.reuters.com/markets/', icon: '🌐' },
          { name: 'TradingEconomics', url: 'https://www.tradingeconomics.com/commodity/gold', icon: '📈' },
        ].map(link => `
          <td width="33%" style="padding:4px;">
            <a href="${link.url}" target="_blank" style="text-decoration:none;">
              <div style="background:#111827;border:1px solid rgba(255,215,0,0.15);border-radius:10px;
                padding:12px;text-align:center;">
                <div style="font-size:20px;margin-bottom:6px;">${link.icon}</div>
                <div style="font-size:11px;color:#FFD700;font-weight:600;">${link.name} ↗</div>
              </div>
            </a>
          </td>`).join('')}
      </tr>
    </table>

    <!-- SAFE HAVENS -->
    ${crash?.safeHavens?.length ? `
    <div style="background:rgba(0,255,135,0.05);border:1px solid rgba(0,255,135,0.2);
      border-radius:12px;padding:16px 20px;margin-bottom:20px;">
      <div style="font-size:13px;font-weight:700;color:#00FF87;margin-bottom:8px;">
        🛡️ Safe Haven Assets (if crash risk rises):
      </div>
      <div style="font-size:13px;color:#bbb;">
        ${crash.safeHavens.join(' &nbsp;&nbsp;•&nbsp;&nbsp; ')}
      </div>
    </div>` : ''}

    <!-- FOOTER -->
    <div style="text-align:center;padding:20px;border-top:1px solid rgba(255,255,255,0.06);">
      <div style="font-size:12px;color:#555;margin-bottom:8px;">
        MarketMind AI &nbsp;•&nbsp; Powered by Google Gemini AI &nbsp;•&nbsp; Free Platform
      </div>
      <div style="font-size:11px;color:#444;line-height:1.6;">
        ⚠️ <strong>Disclaimer:</strong> This is AI-generated analysis for educational purposes only.
        Not financial advice. Always do your own research before trading.
      </div>
      <div style="font-size:11px;color:#444;margin-top:8px;">
        You're receiving this because you subscribed at MarketMind AI.
      </div>
    </div>

  </div>
</body>
</html>`;
}

// ─── SEND EMAIL ────────────────────────────────────────────────────────────────

async function sendDailyReport(analysis) {
  const subscribers = (process.env.SUBSCRIBER_EMAILS || '')
    .split(',')
    .map(e => e.trim())
    .filter(e => e && e.includes('@'));

  if (subscribers.length === 0) {
    console.warn('[emailService] No SUBSCRIBER_EMAILS set in .env — skipping email send');
    return { sent: 0, skipped: true };
  }

  const crashRisk = analysis?.crash?.crashRisk || 'MODERATE';
  const goldSignal = analysis?.signals?.gold?.signal || '';
  const niftyTrend = analysis?.nifty?.trend || '';

  // Fetch fresh aggregated news for the email
  const freshNews = await newsAggregator.fetchAllNews();
  analysis.aggregatedNews = freshNews;

  const subject = `📊 MarketMind AI — Gold ${goldSignal} | NIFTY ${niftyTrend} | Crash Risk ${analysis?.crash?.crashProbability || 0}%${crashRisk === 'CRITICAL' ? ' 🚨' : ''}`;
  const html = buildEmailHTML(analysis);

  try {
    const transport = getTransporter();

    // Test connection first
    await transport.verify();

    let sentCount = 0;
    const errors = [];

    for (const recipient of subscribers) {
      try {
        const info = await transport.sendMail({
          from: `"MarketMind AI 📈" <${process.env.EMAIL_USER}>`,
          to: recipient,
          subject,
          html,
          text: `MarketMind AI Daily Report\n\nGold: ${goldSignal} at $${analysis?.signals?.gold?.buyPrice}\nSilver: ${analysis?.signals?.silver?.signal}\nOil: ${analysis?.signals?.oil?.signal}\nNIFTY: ${niftyTrend}\nCrash Risk: ${crashRisk} (${analysis?.crash?.crashProbability}%)\n\nView full report at: http://localhost:3000`,
        });
        console.log(`[emailService] ✅ Sent to ${recipient} — MessageId: ${info.messageId}`);
        sentCount++;
      } catch (err) {
        console.error(`[emailService] ❌ Failed for ${recipient}:`, err.message);
        errors.push({ email: recipient, error: err.message });
      }
    }

    return { sent: sentCount, total: subscribers.length, errors, subject };
  } catch (err) {
    console.error('[emailService] Transport error:', err.message);
    return { sent: 0, error: err.message };
  }
}

async function sendTestEmail(toEmail) {
  try {
    const transport = getTransporter();
    await transport.verify();

    // Send a simple confirmation email as specified
    const info = await transport.sendMail({
      from: `"MarketMind AI 📈" <${process.env.EMAIL_USER}>`,
      to: toEmail,
      subject: 'MarketMind AI Test Email',
      text: 'Your email alert system is working correctly.',
      html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#0a0a18;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
  <div style="max-width:540px;margin:0 auto;padding:30px;">
    <div style="background:linear-gradient(135deg,#1a1a2e,#16213e);border-radius:16px;padding:32px;border:1px solid rgba(255,215,0,0.2);">
      <div style="text-align:center;">
        <div style="font-size:48px;margin-bottom:16px;">✅</div>
        <div style="font-size:22px;font-weight:800;color:#FFD700;margin-bottom:8px;">MarketMind AI</div>
        <div style="font-size:14px;color:#00FF87;font-weight:600;margin-bottom:20px;">Email Alert System Active</div>
        <div style="background:rgba(0,255,135,0.1);border:1px solid rgba(0,255,135,0.3);border-radius:12px;padding:16px;margin-bottom:20px;">
          <p style="font-size:15px;color:#fff;margin:0;">Your email alert system is working correctly.</p>
        </div>
        <p style="font-size:12px;color:#666;">You will receive daily market analysis at 07:00 AM IST.</p>
        <p style="font-size:11px;color:#444;margin-top:12px;">
          📊 Gold signals &nbsp;•&nbsp; 🥈 Silver signals &nbsp;•&nbsp; 🛢️ Oil signals<br>
          📈 NIFTY F&O analysis &nbsp;•&nbsp; 🚨 Crash risk alerts
        </p>
      </div>
    </div>
    <div style="text-align:center;padding:16px;font-size:11px;color:#444;">
      MarketMind AI &nbsp;•&nbsp; Powered by Google Gemini AI
    </div>
  </div>
</body>
</html>`,
    });
    console.log('[emailService] Test email sent:', info.messageId);
    return { success: true, messageId: info.messageId, message: 'Test email sent successfully' };
  } catch (err) {
    console.error('[emailService] Test email failed:', err.message);
    return { success: false, error: err.message };
  }
}

// ─── PRICE ALERT EMAIL ────────────────────────────────────────────────────────
// Sent when absolute price changes exceed thresholds:
//   Gold: $100 move → alert
//   Silver: $5 move → alert

async function sendPriceAlertEmail({ asset, previousPrice, currentPrice, change, direction }) {
  const subscribers = (process.env.SUBSCRIBER_EMAILS || '')
    .split(',')
    .map(e => e.trim())
    .filter(e => e && e.includes('@'));

  if (subscribers.length === 0) {
    console.warn('[emailService] No subscribers for price alert — skipping');
    return { sent: 0, skipped: true };
  }

  const isUp = change > 0;
  const changeStr = `${isUp ? '+' : ''}$${Math.abs(change).toFixed(2)}`;
  const arrow = isUp ? '📈' : '📉';

  const subject = `${asset} Price Alert`;
  const text = `${asset} price moved significantly.\n\nPrevious price: $${previousPrice.toFixed(2)}\nCurrent price: $${currentPrice.toFixed(2)}\nChange: ${changeStr}\n\nPossible high volatility in the market.`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#0a0a18;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
  <div style="max-width:540px;margin:0 auto;padding:30px;">
    <div style="background:linear-gradient(135deg,#1a1a2e,#16213e);border-radius:16px;padding:28px;border:1px solid ${isUp ? 'rgba(0,255,135,0.3)' : 'rgba(255,71,87,0.3)'};">
      <div style="font-size:22px;font-weight:800;color:#FFD700;margin-bottom:4px;">📈 MarketMind AI</div>
      <div style="font-size:11px;color:#888;letter-spacing:1.5px;text-transform:uppercase;margin-bottom:20px;">Price Alert</div>

      <div style="background:${isUp ? 'rgba(0,255,135,0.08)' : 'rgba(255,71,87,0.08)'};border:1px solid ${isUp ? 'rgba(0,255,135,0.25)' : 'rgba(255,71,87,0.25)'};border-radius:12px;padding:20px;margin-bottom:16px;">
        <div style="font-size:18px;font-weight:700;color:#fff;margin-bottom:12px;">${arrow} ${asset} price moved significantly.</div>
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.05);">
              <span style="font-size:13px;color:#888;">Previous price</span>
            </td>
            <td style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.05);text-align:right;">
              <span style="font-size:15px;font-weight:700;color:#fff;font-family:monospace;">$${previousPrice.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.05);">
              <span style="font-size:13px;color:#888;">Current price</span>
            </td>
            <td style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.05);text-align:right;">
              <span style="font-size:15px;font-weight:700;color:${isUp ? '#00FF87' : '#FF4757'};font-family:monospace;">$${currentPrice.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 0;">
              <span style="font-size:13px;color:#888;">Change</span>
            </td>
            <td style="padding:8px 0;text-align:right;">
              <span style="font-size:15px;font-weight:700;color:${isUp ? '#00FF87' : '#FF4757'};font-family:monospace;">${changeStr}</span>
            </td>
          </tr>
        </table>
      </div>

      <div style="background:rgba(255,215,0,0.06);border:1px solid rgba(255,215,0,0.2);border-radius:10px;padding:14px 16px;">
        <p style="font-size:13px;color:#FFD700;margin:0;font-weight:600;">⚠️ Possible high volatility in the market.</p>
        <p style="font-size:12px;color:#888;margin:8px 0 0;">Monitor positions and consider adjusting stop losses.</p>
      </div>
    </div>
    <div style="text-align:center;padding:16px;font-size:11px;color:#444;">
      MarketMind AI &nbsp;•&nbsp; ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
    </div>
  </div>
</body>
</html>`;

  try {
    const transport = getTransporter();
    await transport.verify();

    let sentCount = 0;
    const errors = [];

    for (const recipient of subscribers) {
      try {
        const info = await transport.sendMail({
          from: `"MarketMind AI 📈" <${process.env.EMAIL_USER}>`,
          to: recipient,
          subject,
          text,
          html,
        });
        console.log(`[emailService] ✅ Price alert sent to ${recipient} — ${asset} ${changeStr}`);
        sentCount++;
      } catch (err) {
        console.error(`[emailService] ❌ Price alert failed for ${recipient}:`, err.message);
        errors.push({ email: recipient, error: err.message });
      }
    }

    return { sent: sentCount, total: subscribers.length, errors, asset, change: changeStr };
  } catch (err) {
    console.error('[emailService] Price alert transport error:', err.message);
    return { sent: 0, error: err.message };
  }
}

async function sendWelcomeEmail(email, name) {
  try {
    const transport = getTransporter();
    await transport.verify();

    const info = await transport.sendMail({
      from: `"MarketMind AI 📈" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'Welcome to MarketMind AI!',
      text: `Hello ${name},\n\nWelcome to MarketMind AI! Your account has been successfully created.\n\nYou will now receive daily market intelligence reports and price alerts.\n\nHappy Trading!\nMarketMind AI Team`,
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; background: #0a0a18; color: #fff;">
          <h2 style="color: #FFD700;">Welcome to MarketMind AI, ${name}!</h2>
          <p>Your account has been successfully created.</p>
          <p>Stay tuned for real-time market intelligence, commodity signals, and AI-driven insights.</p>
          <br/>
          <p>Happy Trading!</p>
          <p><strong>- MarketMind AI Team</strong></p>
        </div>
      `
    });
    console.log(`[emailService] Welcome email sent to ${email} - ID: ${info.messageId}`);
    return { success: true, messageId: info.messageId };
  } catch (err) {
    console.error('[emailService] Welcome email failed:', err.message);
    return { success: false, error: err.message };
  }
}

module.exports = { sendDailyReport, sendTestEmail, sendPriceAlertEmail, buildEmailHTML, sendWelcomeEmail };


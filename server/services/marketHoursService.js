/**
 * marketHoursService.js
 * Tracks opening/closing times for 18 global stock exchanges.
 * Converts local exchange time → IST (Asia/Kolkata).
 * Computes real-time status: OPEN | CLOSED | PRE-MARKET | AFTER-HOURS | LUNCH-BREAK
 * Broadcasts status changes via Socket.IO every 60 seconds.
 */

const { DateTime } = require('luxon');
const path = require('path');
const exchanges = require(path.join(__dirname, '../../data/marketHours.json'));

const IST = 'Asia/Kolkata';

// ─── HELPERS ───────────────────────────────────────────────────────────────────

/**
 * Parse "HH:mm" into { hour, minute } in the exchange's local timezone.
 */
function parseTime(timeStr) {
  const [hour, minute] = timeStr.split(':').map(Number);
  return { hour, minute };
}

/**
 * Convert a local exchange time (e.g. "09:30" in "America/New_York") to IST string.
 * Returns "7:00 PM" format.
 */
function convertToIST(timeStr, exchangeTimezone) {
  const { hour, minute } = parseTime(timeStr);
  const now = DateTime.now().setZone(exchangeTimezone);
  const localDT = now.set({ hour, minute, second: 0, millisecond: 0 });
  const istDT = localDT.setZone(IST);
  return istDT.toFormat('h:mm a');
}

/**
 * Get today's local time in the exchange timezone as total minutes since midnight.
 */
function localMinutesNow(exchangeTimezone) {
  const now = DateTime.now().setZone(exchangeTimezone);
  return now.hour * 60 + now.minute;
}

function timeToMinutes(timeStr) {
  const { hour, minute } = parseTime(timeStr);
  return hour * 60 + minute;
}

/**
 * Determine whether today is a weekday in the exchange timezone.
 */
function isWeekday(exchangeTimezone) {
  const now = DateTime.now().setZone(exchangeTimezone);
  return now.weekday >= 1 && now.weekday <= 5; // 1=Mon, 7=Sun
}

// ─── STATUS ENGINE ─────────────────────────────────────────────────────────────

function getExchangeStatus(exchange) {
  const tz = exchange.timezone;

  // Weekend → always closed
  if (!isWeekday(tz)) {
    return 'CLOSED';
  }

  const nowMins = localMinutesNow(tz);
  const openMins = timeToMinutes(exchange.open);
  const closeMins = timeToMinutes(exchange.close);
  const preMarketMins = exchange.preMarket ? timeToMinutes(exchange.preMarket) : openMins - 60;
  const afterHoursMins = exchange.afterHours ? timeToMinutes(exchange.afterHours) : closeMins + 30;

  // Lunch break check
  if (exchange.lunchBreak) {
    const lunchStart = timeToMinutes(exchange.lunchBreak.start);
    const lunchEnd = timeToMinutes(exchange.lunchBreak.end);
    if (nowMins >= lunchStart && nowMins < lunchEnd) {
      return 'LUNCH-BREAK';
    }
  }

  // Main session
  if (nowMins >= openMins && nowMins < closeMins) {
    // Check if close is within 30 minutes
    if (closeMins - nowMins <= 30) return 'CLOSING-SOON';
    return 'OPEN';
  }

  // Pre-market
  if (nowMins >= preMarketMins && nowMins < openMins) {
    return 'PRE-MARKET';
  }

  // After-hours
  if (nowMins >= closeMins && nowMins < afterHoursMins) {
    return 'AFTER-HOURS';
  }

  return 'CLOSED';
}

/**
 * Get minutes until the exchange opens (negative if already open or passed today).
 */
function minutesUntilOpen(exchange) {
  const tz = exchange.timezone;
  const nowMins = localMinutesNow(tz);
  const openMins = timeToMinutes(exchange.open);
  const diff = openMins - nowMins;
  return diff > 0 ? diff : null;
}

/**
 * Get minutes until the exchange closes.
 */
function minutesUntilClose(exchange) {
  const tz = exchange.timezone;
  const nowMins = localMinutesNow(tz);
  const closeMins = timeToMinutes(exchange.close);
  const diff = closeMins - nowMins;
  return diff > 0 ? diff : null;
}

// ─── PUBLIC API ────────────────────────────────────────────────────────────────

/**
 * Get all exchange statuses with IST-converted times.
 */
function getAllMarketHours() {
  return exchanges.map(ex => {
    const status = getExchangeStatus(ex);
    const closing = minutesUntilClose(ex);
    const opening = minutesUntilOpen(ex);

    // Current local time in the exchange timezone
    const now = DateTime.now().setZone(ex.timezone);
    const localTime = now.toFormat('h:mm a');

    return {
      exchange: ex.name,
      shortName: ex.shortName,
      country: ex.country,
      flag: ex.flag,
      timezone: ex.timezone,
      openLocal: ex.open,
      closeLocal: ex.close,
      openIST: convertToIST(ex.open, ex.timezone),
      closeIST: convertToIST(ex.close, ex.timezone),
      localTime,
      status,
      closingInMinutes: status === 'OPEN' || status === 'CLOSING-SOON' ? closing : null,
      openingInMinutes: status === 'CLOSED' || status === 'PRE-MARKET' ? opening : null,
      lunchBreak: ex.lunchBreak ? {
        startIST: convertToIST(ex.lunchBreak.start, ex.timezone),
        endIST: convertToIST(ex.lunchBreak.end, ex.timezone),
      } : null,
      lat: ex.lat,
      lng: ex.lng,
      color: ex.color,
    };
  });
}

/**
 * Get summary stats: how many open, closed, etc.
 */
function getMarketSummary() {
  const all = getAllMarketHours();
  const open = all.filter(m => m.status === 'OPEN' || m.status === 'CLOSING-SOON');
  const closed = all.filter(m => m.status === 'CLOSED');
  const preMarket = all.filter(m => m.status === 'PRE-MARKET');
  const afterHours = all.filter(m => m.status === 'AFTER-HOURS');
  const lunchBreak = all.filter(m => m.status === 'LUNCH-BREAK');
  const closingSoon = all.filter(m => m.status === 'CLOSING-SOON');

  return {
    total: all.length,
    open: open.length,
    closed: closed.length,
    preMarket: preMarket.length,
    afterHours: afterHours.length,
    lunchBreak: lunchBreak.length,
    closingSoon: closingSoon.length,
    openExchanges: open.map(m => m.shortName),
    closingSoonExchanges: closingSoon.map(m => ({ name: m.shortName, minutesLeft: m.closingInMinutes })),
  };
}

/**
 * For email reports: get a text summary of currently open/closing markets.
 */
function getEmailSummary() {
  const all = getAllMarketHours();
  const open = all.filter(m => m.status === 'OPEN' || m.status === 'CLOSING-SOON');
  const closingSoon = all.filter(m => m.status === 'CLOSING-SOON');

  return {
    openMarkets: open.map(m => `${m.flag} ${m.shortName} (${m.country})`),
    closingSoonMarkets: closingSoon.map(m => `${m.flag} ${m.shortName} — closes in ${m.closingInMinutes}m`),
  };
}

// ─── SOCKET.IO BROADCASTER ────────────────────────────────────────────────────

let ioServer = null;
let broadcastTimer = null;
let previousStatuses = {};

function init(io) {
  ioServer = io;

  // Broadcast immediately on startup
  broadcastUpdate();

  // Broadcast every 60 seconds
  broadcastTimer = setInterval(broadcastUpdate, 60000);

  console.log(`[MarketHours] ✅ Tracking ${exchanges.length} global exchanges`);
}

function broadcastUpdate() {
  if (!ioServer) return;

  const markets = getAllMarketHours();
  const summary = getMarketSummary();

  // Check for status changes
  const changes = [];
  for (const market of markets) {
    const prevStatus = previousStatuses[market.shortName];
    if (prevStatus && prevStatus !== market.status) {
      changes.push({
        exchange: market.exchange,
        shortName: market.shortName,
        previousStatus: prevStatus,
        status: market.status,
        flag: market.flag,
      });
    }
    previousStatuses[market.shortName] = market.status;
  }

  // Broadcast full data
  ioServer.emit('market:hours', { markets, summary, timestamp: new Date().toISOString() });

  // Broadcast individual status changes
  for (const change of changes) {
    console.log(`  [MarketHours] ${change.flag} ${change.shortName}: ${change.previousStatus} → ${change.status}`);
    ioServer.emit('market:hours:change', change);
  }
}

function shutdown() {
  if (broadcastTimer) clearInterval(broadcastTimer);
}

module.exports = {
  getAllMarketHours,
  getMarketSummary,
  getEmailSummary,
  init,
  shutdown,
};

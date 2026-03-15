/**
 * newsAggregator.js
 * Aggregates commodity-related news from multiple RSS feeds.
 * Deduplicates, filters by keyword, and caches results.
 */

const Parser = require('rss-parser');
const parser = new Parser();

const FEEDS = [
  { name: 'Reuters', url: 'https://www.reuters.com/markets/commodities/rss' },
  { name: 'Investing.com', url: 'https://www.investing.com/rss/news_25.rss' },
  { name: 'TradingEconomics', url: 'https://tradingeconomics.com/rss/news.aspx' },
  { name: 'Yahoo Gold', url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=GC=F' },
  { name: 'Yahoo Silver', url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=SI=F' },
  { name: 'Moneycontrol', url: 'https://www.moneycontrol.com/rss/commodities.xml' },
  { name: 'MarketWatch', url: 'https://feeds.marketwatch.com/marketwatch/marketpulse/' }
];

const KEYWORDS = ['gold', 'silver', 'bullion', 'precious metals', 'oil', 'crude', 'energy', 'commodities', 'commodity', 'brent', 'wti', 'gas', 'copper', 'platinum'];

let newsCache = [];
let lastFetched = null;
const CACHE_DURATION = 10 * 60 * 1000; // 10 minutes

/**
 * Fetches all news articles from defined RSS feeds.
 */
async function fetchAllNews() {
  // Return cache if valid
  if (lastFetched && (Date.now() - lastFetched < CACHE_DURATION)) {
    return newsCache;
  }

  console.log('[NewsAggregator] Fetching fresh news from RSS feeds...');
  const allArticles = [];

  const requests = FEEDS.map(async (feed) => {
    try {
      const feedData = await parser.parseURL(feed.url);
      feedData.items.forEach(item => {
        allArticles.push({
          title: item.title,
          link: item.link || item.guid,
          source: feed.name,
          publishedAt: item.pubDate ? new Date(item.pubDate).toISOString() : new Date().toISOString(),
          category: 'commodities',
          summary: item.contentSnippet || item.content || ''
        });
      });
    } catch (err) {
      console.warn(`  [NewsAggregator] Failed to fetch feed ${feed.name}:`, err.message);
    }
  });

  await Promise.all(requests);

  // Filter, Deduplicate, Sort
  const filtered = filterRelevant(allArticles);
  const deduplicated = removeDuplicates(filtered);
  const sorted = deduplicated.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));

  newsCache = sorted.slice(0, 200); // Keep top 200
  lastFetched = Date.now();
  
  console.log(`[NewsAggregator] Aggregation complete. Found ${newsCache.length} relevant articles.`);
  return newsCache;
}

/**
 * Filters articles by relevant keywords in title or summary.
 */
function filterRelevant(articles) {
  return articles.filter(article => {
    const text = (article.title + ' ' + article.summary).toLowerCase();
    return KEYWORDS.some(kw => text.includes(kw));
  });
}

/**
 * Removes duplicates based on title (case-insensitive) or link.
 */
function removeDuplicates(articles) {
  const seenTitles = new Set();
  const seenLinks = new Set();
  return articles.filter(article => {
    const title = article.title.trim().toLowerCase();
    const link = article.link;
    if (seenTitles.has(title) || seenLinks.has(link)) return false;
    seenTitles.add(title);
    seenLinks.add(link);
    return true;
  });
}

/**
 * Get news filtered by asset.
 */
async function getNewsByAsset(asset) {
  const all = await fetchAllNews();
  if (!asset) return all;
  
  const kw = asset.toLowerCase();
  return all.filter(article => {
    const text = (article.title + ' ' + article.summary).toLowerCase();
    return text.includes(kw);
  });
}

module.exports = {
  fetchAllNews,
  getNewsByAsset
};

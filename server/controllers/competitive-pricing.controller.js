const axios = require('axios');
const pool = require('../db/db');
const logger = require('../utils/logger');

const PLATFORMS = ['Amazon', 'Flipkart', 'Blinkit', 'Zepto', 'Swiggy Instamart'];
const APIFY_PLATFORMS = ['Amazon', 'Flipkart', 'BlinkIt', 'Zepto', 'Swiggy'];
const APIFY_TIMEOUT = 120000;
const MAX_RESULTS_PER_PLATFORM = 4;
const STOP_WORDS = new Set([
  'the', 'and', 'with', 'for', 'from', 'pack', 'pcs', 'piece', 'pieces', 'new',
  'essential', 'classic', 'standard', 'regular'
]);

const parsePrice = (value) => {
  const parsed = Number(String(value ?? '').replace(/[^0-9.,-]/g, '').replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : null;
};

const getProduct = async (id) => {
  const result = await pool.query(
    `SELECT id, name, brand, sku, category, cost_price, selling_price
     FROM products WHERE id = $1 AND is_active = TRUE`,
    [Number(id)]
  );
  return result.rows[0] || null;
};

const productTokens = (value) => String(value || '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .split(/\s+/)
  .filter(token => token.length > 1 && !STOP_WORDS.has(token));

const isRelevantProduct = (product, item) => {
  const productNameTokens = productTokens(product.name);
  const brandTokens = productTokens(product.brand);
  const candidateText = [
    item.name, item.title, item.productName, item.productTitle, item.product_name,
    item.brand, item.manufacturer, item.description
  ].filter(Boolean).join(' ');
  const candidateTokens = new Set(productTokens(candidateText));
  const brandMatches = !brandTokens.length || brandTokens.some(token => candidateTokens.has(token));
  const nameMatches = productNameTokens.filter(token => candidateTokens.has(token));
  const meaningfulNameMatches = nameMatches.filter(token => token.length >= 3);
  const productMeaningfulTokens = productNameTokens.filter(token => token.length >= 3);
  const requiredNameMatches = Math.min(2, productMeaningfulTokens.length || 1);
  if (meaningfulNameMatches.length < requiredNameMatches) return null;
  return meaningfulNameMatches.length + nameMatches.length + (brandMatches && brandTokens.length ? 3 : 0);
};

const normalizeItem = (item, product) => {
  const rawPlatform = item.platform || item.source || item.retailer || item.marketplace || item.site || 'Unknown';
  const platform = {
    BlinkIt: 'Blinkit',
    Swiggy: 'Swiggy Instamart'
  }[rawPlatform] || rawPlatform;
  const price = parsePrice(item.price ?? item.currentPrice ?? item.salePrice ?? item.offerPrice);
  const productUrl = item.productUrl || item.url || item.link || item.product_url || item.productLink;
  if (!PLATFORMS.includes(platform) || price === null || !/^https?:\/\//i.test(String(productUrl || ''))) return null;
  const relevanceScore = isRelevantProduct(product, item);
  if (relevanceScore === null) return null;
  return {
    platform,
    productName: item.productName || item.productTitle || item.product_name || item.title || item.name || 'Unnamed product',
    relevanceScore,
    price,
    productUrl,
    availability: item.availability || item.inStock || item.stock || 'Unknown',
    fetchedAt: new Date().toISOString()
  };
};

const searchPrices = async (req, res) => {
  const product = await getProduct(req.params.productId);
  if (!product) return res.status(404).json({ success: false, message: 'Product not found' });
  if (!process.env.APIFY_API_TOKEN || !process.env.APIFY_ACTOR_ID) {
    return res.status(503).json({
      success: false,
      message: 'Apify is not configured. Set APIFY_API_TOKEN and APIFY_ACTOR_ID in server/.env.'
    });
  }

  // Categories such as "Grocery" or "Sports" are too broad for marketplace
  // search and tend to produce unrelated listings. Brand plus product name is
  // the most useful query; category remains available for future scoring.
  const query = [product.brand, product.name].filter(Boolean).join(' ');
  const hasPlatformFilter = typeof req.query.platforms === 'string';
  const requestedPlatforms = String(req.query.platforms || '')
    .split(',')
    .map(platform => platform.trim())
    .filter(platform => PLATFORMS.includes(platform));
  const selectedPlatforms = hasPlatformFilter ? [...new Set(requestedPlatforms)] : PLATFORMS;
  const selectedApifyPlatforms = APIFY_PLATFORMS.filter(platform => {
    const displayPlatform = platform === 'BlinkIt' ? 'Blinkit' : platform === 'Swiggy' ? 'Swiggy Instamart' : platform;
    return selectedPlatforms.includes(displayPlatform);
  });
  if (!selectedApifyPlatforms.length) {
    return res.status(400).json({ success: false, message: 'Select at least one competitor platform.' });
  }
  let actorInput = {};
  if (process.env.APIFY_ACTOR_INPUT) {
    try {
      actorInput = JSON.parse(process.env.APIFY_ACTOR_INPUT);
    } catch {
      return res.status(500).json({ success: false, message: 'APIFY_ACTOR_INPUT must be valid JSON.' });
    }
  }
  actorInput = {
    ...actorInput,
    searchTerms: [query],
    queries: [query],
    platforms: selectedApifyPlatforms,
    marketplaces: selectedApifyPlatforms
  };

  try {
    const response = await axios.post(
      `https://api.apify.com/v2/acts/${encodeURIComponent(process.env.APIFY_ACTOR_ID)}/run-sync-get-dataset-items`,
      actorInput,
      {
        params: { token: process.env.APIFY_API_TOKEN, clean: true, format: 'json' },
        timeout: APIFY_TIMEOUT,
        headers: { 'Content-Type': 'application/json' },
        maxContentLength: 10 * 1024 * 1024
      }
    );
    const normalizedResults = (Array.isArray(response.data) ? response.data : [])
      .map(item => normalizeItem(item, product))
      .filter(Boolean)
      .sort((a, b) => b.relevanceScore - a.relevanceScore || a.price - b.price || a.productName.localeCompare(b.productName));
    const results = [];
    const seenUrls = new Set();
    const platformCounts = new Map();
    for (const result of normalizedResults) {
      if (seenUrls.has(result.productUrl)) continue;
      const count = platformCounts.get(result.platform) || 0;
      if (count >= MAX_RESULTS_PER_PLATFORM) continue;
      seenUrls.add(result.productUrl);
      platformCounts.set(result.platform, count + 1);
      results.push(result);
    }
    res.json({
      success: true,
      product,
      query,
      platforms: selectedPlatforms,
      results,
      lowestPrice: results.length ? results[0].price : null,
      fetchedAt: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Apify competitive pricing search failed', {
      message: error.message,
      status: error.response?.status
    });
    res.status(502).json({ success: false, message: 'Apify price search failed. Check the actor, token, and source availability.' });
  }
};

const updatePrice = async (req, res) => {
  const price = parsePrice(req.body.sellingPrice);
  if (price === null) return res.status(400).json({ success: false, message: 'Enter a valid non-negative price.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT id, name, cost_price, selling_price FROM products
       WHERE id = $1 AND is_active = TRUE FOR UPDATE`,
      [Number(req.params.productId)]
    );
    if (!current.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    if (price < Number(current.rows[0].cost_price)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Selling price cannot be below purchase cost.' });
    }
    const updated = await client.query(
      `UPDATE products SET selling_price = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 RETURNING id, name, cost_price, selling_price`,
      [price, Number(req.params.productId)]
    );
    await client.query(
      `INSERT INTO product_price_history (product_id, previous_price, new_price, changed_by)
       VALUES ($1, $2, $3, $4)`,
      [Number(req.params.productId), current.rows[0].selling_price, price, req.user.id]
    );
    await client.query('COMMIT');
    res.json({ success: true, product: updated.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('Competitive price update failed', { message: error.message });
    res.status(500).json({ success: false, message: 'Failed to update product price.' });
  } finally {
    client.release();
  }
};

module.exports = { searchPrices, updatePrice };

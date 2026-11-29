const pool = require('../db/db');

const nameRules = [
  [/parle-g|happy happy|monaco|krackjack/i, 10, 15],
  [/bourbon|oreo|marie gold|good day|dairy milk|chocolate/i, 20, 40],
  [/sting|thums|sprite|maaza|coca|pepsi|bisleri|kinley/i, 20, 40],
  [/maggi/i, 12, 30],
  [/mung dal|dal|rice|atta|salt|oil/i, 50, 180],
  [/wafers|sev|murmura|alo[o] sev/i, 10, 30],
  [/bru|coffee/i, 120, 220],
  [/kissan|jam|sauce/i, 50, 120],
];

const categoryRanges = {
  Grocery: [25, 180],
  Beverages: [20, 100],
};

const hashNumber = (value) => {
  let hash = 0;
  for (const character of String(value)) {
    hash = ((hash << 5) - hash + character.charCodeAt(0)) | 0;
  }
  return Math.abs(hash);
};

async function fixZeroPrices() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(`
      SELECT id, name, sku, category
      FROM products
      WHERE cost_price = 0 OR selling_price = 0
      FOR UPDATE
    `);

    let updated = 0;
    for (const product of result.rows) {
      let range = nameRules.find(([pattern]) => pattern.test(product.name));
      if (!range) {
        range = [null, ...(categoryRanges[product.category] || [40, 250])];
      }

      const [, minPrice, maxPrice] = range;
      const hash = hashNumber(product.sku || product.id);
      const variation = ((hash % 41) - 20) / 100;
      const basePrice = minPrice + (hash % Math.max(1, maxPrice - minPrice + 1));
      const sellingPrice = Math.max(1, Math.round((basePrice * (1 + variation)) * 100) / 100);
      const costPrice = Math.round(sellingPrice * (0.65 + (hash % 11) / 100) * 100) / 100;
      const stockQuantity = 20 + (hash % 181);

      await client.query(`
        UPDATE products
        SET cost_price = $1,
            selling_price = $2,
            stock_quantity = CASE WHEN stock_quantity = 0 THEN $3 ELSE stock_quantity END,
            updated_at = NOW()
        WHERE id = $4
      `, [costPrice, sellingPrice, stockQuantity, product.id]);
      updated += 1;
    }

    await client.query('COMMIT');
    console.log(`Fixed ${updated} products with missing or zero prices.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

fixZeroPrices().catch((error) => {
  console.error('Failed to fix zero prices:', error);
  process.exit(1);
});

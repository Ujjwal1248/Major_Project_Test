const pool = require('../db/db');
const { getDemoProductPrice } = require('../utils/demo-product-pricing');

const demoSkuPattern = /^DEMO-[A-Z]{3}-000(?:0[1-9]|1[0-6]|1[89]|[2-5][0-9]|60)$/;
const isListedProduct = (product) =>
  (demoSkuPattern.test(product.sku) || product.sku === '111222')
  && getDemoProductPrice(product.name) !== null;
const applyChanges = process.argv.includes('--apply');

async function updateDemoProductPrices() {
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    const result = await client.query(
      `SELECT id, name, sku, selling_price, cost_price
       FROM products
       WHERE sku LIKE 'DEMO-%' OR sku = '111222'
       ORDER BY sku`
    );
    const updates = result.rows
      .filter(isListedProduct)
      .map((product) => {
        const sellingPrice = getDemoProductPrice(product.name);
        if (sellingPrice === null) return null;
        return {
          ...product,
          sellingPrice,
          costPrice: Number((sellingPrice * 0.65).toFixed(2))
        };
      })
      .filter(Boolean);

    console.table(updates.map(({ name, sku, selling_price, sellingPrice }) => ({
      sku,
      product: name,
      previousPrice: Number(selling_price),
      updatedPrice: sellingPrice
    })));

    if (!applyChanges) {
      console.log(`Dry run only: ${updates.length} demo product prices listed; no records changed. Re-run with --apply to update them.`);
      return;
    }

    await client.query('BEGIN');
    transactionStarted = true;
    for (const product of updates) {
      await client.query(
        `UPDATE products
         SET selling_price = $1, cost_price = $2, updated_at = NOW()
         WHERE id = $3 AND sku = $4`,
        [product.sellingPrice, product.costPrice, product.id, product.sku]
      );
    }
    await client.query('COMMIT');
    transactionStarted = false;
    console.log(`Updated prices for ${updates.length} matching demo products.`);
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

updateDemoProductPrices()
  .catch((error) => {
    console.error('Failed to update demo product prices:', error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

const fs = require('fs');
const path = require('path');
const csv = require('csv-parser');
const pool = require('../db/db');
const { createUciOnlineRetailAccumulator } = require('../utils/uci-online-retail');

const PREFIX = 'UCI-ONLINE-';
const INSERT_BATCH_SIZE = 3000;

const readDataset = async (filePath) => {
  const accumulator = createUciOnlineRetailAccumulator();
  const stream = fs.createReadStream(filePath).pipe(csv({
    mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '').trim()
  }));
  for await (const row of stream) accumulator.addRow(row);
  return accumulator.result();
};

const insertSales = async (client, sales, productIds) => {
  for (let offset = 0; offset < sales.length; offset += INSERT_BATCH_SIZE) {
    const chunk = sales.slice(offset, offset + INSERT_BATCH_SIZE);
    const values = [];
    const placeholders = chunk.map((sale, index) => {
      const base = index * 6;
      values.push(
        productIds.get(sale.stockCode),
        sale.quantity,
        0,
        null,
        sale.saleDate,
        `${PREFIX}${sale.invoiceNo}`
      );
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`;
    });
    await client.query(
      `INSERT INTO sales
       (product_id, quantity, total_amount, payment_method, sale_date, transaction_id)
       VALUES ${placeholders.join(', ')}`,
      values
    );
  }
};

const importDataset = async (dataset) => {
  if (!dataset.products.length || !dataset.sales.length) {
    throw new Error('The CSV did not contain valid positive sales rows from the UCI Online Retail dataset.');
  }
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('ALTER TABLE sales ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(80)');
    await client.query('DELETE FROM sales WHERE transaction_id LIKE $1', [`${PREFIX}%`]);
    await client.query('DELETE FROM products WHERE sku LIKE $1', [`${PREFIX}%`]);

    const productIds = new Map();
    for (const product of dataset.products) {
      const result = await client.query(
        `INSERT INTO products
         (name, sku, category, brand, description, cost_price, selling_price,
          stock_quantity, reorder_level, is_active)
         VALUES ($1, $2, NULL, NULL, $3, 0, 0, 0, 0, TRUE)
         RETURNING id`,
        [
          product.name,
          `${PREFIX}${product.stockCode}`,
          'Public historical sales feed; inventory and INR price are not provided by the source.'
        ]
      );
      productIds.set(product.stockCode, result.rows[0].id);
    }

    await insertSales(client, dataset.sales, productIds);
    await client.query('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const main = async () => {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The public retail feed importer is restricted to non-production environments.');
  }
  const suppliedPath = process.argv[2];
  if (!suppliedPath) {
    throw new Error('Usage: npm run seed:uci-retail -- /path/to/OnlineRetail.csv');
  }
  const filePath = path.resolve(suppliedPath);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`Retail CSV file not found: ${filePath}`);
  }

  const dataset = await readDataset(filePath);
  await importDataset(dataset);
  console.log(
    `Imported ${dataset.products.length} products and ${dataset.sales.length} historical sales rows. `
    + `Ignored ${dataset.ignoredRows} cancelled/non-positive rows and ${dataset.invalidRows} invalid rows. `
    + 'Customer identifiers and source-currency amounts were not imported.'
  );
};

main()
  .catch((error) => {
    console.error('UCI Online Retail import failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

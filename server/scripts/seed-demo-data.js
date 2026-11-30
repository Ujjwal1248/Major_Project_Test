const bcrypt = require('bcryptjs');
const pool = require('../db/db');
const { createBatch } = require('../utils/inventory-batches');
const { getDemoProductPrice } = require('../utils/demo-product-pricing');

const mode = process.argv.includes('--mode')
  ? process.argv[process.argv.indexOf('--mode') + 1]
  : (process.env.SEED_MODE || 'demo');
const isLiveTest = mode === 'live-test';
if (mode !== 'demo' && !isLiveTest) {
  throw new Error(`Unsupported seed mode "${mode}". Use "demo" or "live-test".`);
}

const setting = (name, fallbackName, defaultValue) => Number(
  process.env[name] || process.env[fallbackName] || defaultValue
);
const PRODUCT_COUNT = setting(isLiveTest ? 'LIVE_TEST_PRODUCTS' : 'SEED_PRODUCTS', 'SEED_PRODUCTS', isLiveTest ? 1000 : 300);
const CUSTOMER_COUNT = setting(isLiveTest ? 'LIVE_TEST_CUSTOMERS' : 'SEED_CUSTOMERS', 'SEED_CUSTOMERS', isLiveTest ? 1000 : 250);
const SALES_COUNT = setting(isLiveTest ? 'LIVE_TEST_SALES' : 'SEED_SALES', 'SEED_SALES', isLiveTest ? 20000 : 5000);
const INVOICE_COUNT = setting(isLiveTest ? 'LIVE_TEST_INVOICES' : 'SEED_INVOICES', 'SEED_INVOICES', isLiveTest ? 2000 : 500);
const DATE_RANGE_DAYS = isLiveTest
  ? Number(process.env.LIVE_TEST_DAYS || process.env.SEED_DAYS || 90)
  : Number(process.env.SEED_DAYS || 730);
const APPEND = process.env.SEED_APPEND === 'true';
const PREFIX = isLiveTest ? 'LIVE-TEST-' : 'DEMO-';
const LABEL = isLiveTest ? 'LIVE-TEST' : 'DEMO';

const categories = [
  ['Electronics', ['Samsung', 'boAt', 'Logitech', 'HP'], 799, 84999],
  ['Grocery', ['Amul', 'Tata', 'Aashirvaad', 'Britannia'], 35, 2499],
  ['Home & Kitchen', ['Prestige', 'Milton', 'Borosil', 'IKEA'], 149, 12999],
  ['Personal Care', ['Dove', 'Nivea', 'Himalaya', 'Mamaearth'], 49, 2499],
  ['Office Supplies', ['Classmate', 'Faber-Castell', 'Pilot', 'Kangaro'], 25, 1499],
  ['Sports', ['Nike', 'Adidas', 'Yonex', 'Decathlon'], 199, 14999],
  ['Fashion', ['Levis', 'Allen Solly', 'Van Heusen', 'Puma'], 299, 9999],
];
const paymentMethods = ['cash', 'card', 'upi', 'wallet'];
const firstNames = ['Aarav', 'Aditi', 'Ananya', 'Arjun', 'Diya', 'Ishaan', 'Kavya', 'Meera', 'Neel', 'Riya', 'Vivaan', 'Zoya'];
const lastNames = ['Sharma', 'Patel', 'Reddy', 'Nair', 'Singh', 'Khan', 'Mehta', 'Joshi', 'Iyer', 'Das', 'Kapoor', 'Chauhan'];
const cities = [
  ['Bengaluru', 'Karnataka', '560001'],
  ['Mumbai', 'Maharashtra', '400001'],
  ['Pune', 'Maharashtra', '411001'],
  ['Hyderabad', 'Telangana', '500001'],
  ['Chennai', 'Tamil Nadu', '600001'],
  ['Delhi', 'Delhi', '110001'],
  ['Kolkata', 'West Bengal', '700001'],
  ['Ahmedabad', 'Gujarat', '380001']
];
const productTemplates = {
  Electronics: ['Wireless Earbuds', 'USB-C Fast Charger', 'Bluetooth Speaker', 'Smart LED TV', 'Laptop Backpack', 'Mechanical Keyboard', 'Wireless Mouse', 'Power Bank'],
  Grocery: ['Basmati Rice', 'Toor Dal', 'Cold Pressed Oil', 'Masala Tea', 'Premium Atta', 'Mixed Dry Fruits', 'Dark Chocolate', 'Organic Honey'],
  'Home & Kitchen': ['Non-Stick Fry Pan', 'Stainless Steel Bottle', 'Food Storage Set', 'Mixer Grinder', 'Cotton Bedsheet', 'Electric Kettle', 'Dinner Set', 'Induction Cooktop'],
  'Personal Care': ['Moisturizing Body Lotion', 'Herbal Shampoo', 'Face Wash', 'Sunscreen SPF 50', 'Ayurvedic Soap', 'Perfume', 'Hair Serum', 'Hand Wash'],
  'Office Supplies': ['A4 Copy Paper', 'Ball Point Pen Pack', 'Hardbound Notebook', 'Desk Organizer', 'Highlighter Set', 'Whiteboard Marker', 'Stapler Kit', 'School Backpack'],
  Sports: ['Running Shoes', 'Yoga Mat', 'Cricket Bat', 'Football', 'Resistance Bands', 'Badminton Racket', 'Gym Gloves', 'Insulated Sports Bottle'],
  Fashion: ['Slim Fit Jeans', 'Cotton Polo Shirt', 'Formal Shirt', 'Casual Sneakers', 'Women Kurta', 'Leather Wallet', 'Sunglasses', 'Travel Duffle Bag']
};
const seasonalOccasions = [
  { month: 10, day: 7, categories: ['Electronics', 'Grocery', 'Personal Care'] },
  { month: 11, day: 25, categories: ['Grocery', 'Personal Care', 'Sports'] },
  { month: 0, day: 1, categories: ['Grocery', 'Sports'] },
  { month: 2, day: 22, categories: ['Grocery', 'Personal Care'] },
  { month: 2, day: 9, categories: ['Grocery', 'Personal Care'] },
  { month: 4, day: 16, categories: ['Grocery'] }
];

const integer = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const money = (value) => Number(value.toFixed(2));
const dateInPast = (days = DATE_RANGE_DAYS) => {
  const date = new Date();
  date.setDate(date.getDate() - integer(0, days));
  date.setHours(integer(8, 20), integer(0, 59), integer(0, 59), 0);
  return date;
};
const randomName = () => `${firstNames[integer(0, firstNames.length - 1)]} ${lastNames[integer(0, lastNames.length - 1)]}`;
const randomItem = (items) => items[integer(0, items.length - 1)];
const productName = (category, index) => {
  const templates = productTemplates[category] || ['Everyday Essentials'];
  return `${templates[index % templates.length]} ${['Classic', 'Premium', 'Essential', 'Plus'][Math.floor(index / templates.length) % 4]}`;
};
const seasonalDate = () => {
  const date = dateInPast();
  if (Math.random() > 0.3) return date;
  const year = new Date().getFullYear() - integer(0, Math.max(0, Math.floor(DATE_RANGE_DAYS / 365) - 1));
  const occasion = randomItem(seasonalOccasions);
  const seasonal = new Date(year, occasion.month, occasion.day);
  seasonal.setDate(seasonal.getDate() + integer(-4, 4));
  seasonal.setHours(integer(9, 21), integer(0, 59), integer(0, 59), 0);
  const earliest = new Date();
  earliest.setDate(earliest.getDate() - DATE_RANGE_DAYS);
  return seasonal >= earliest && seasonal <= new Date() ? seasonal : date;
};

async function ensureFeatureTables(client) {
  await client.query(`
    ALTER TABLE sales ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(80);
    CREATE TABLE IF NOT EXISTS customers (
      id SERIAL PRIMARY KEY, name VARCHAR(255) NOT NULL, mobile_number VARCHAR(20) NOT NULL UNIQUE,
      email VARCHAR(255), address VARCHAR(500), city VARCHAR(100), state VARCHAR(100), postal_code VARCHAR(20),
      total_purchases INT DEFAULT 0, total_amount_spent DECIMAL(12, 2) DEFAULT 0,
      loyalty_points INT DEFAULT 0, is_frequent_customer BOOLEAN DEFAULT FALSE,
      first_purchase_date TIMESTAMP, last_purchase_date TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS customer_interactions (
      id SERIAL PRIMARY KEY, customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      interaction_type VARCHAR(50) NOT NULL, details TEXT, amount DECIMAL(12, 2), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS invoices (
      id SERIAL PRIMARY KEY, invoice_number VARCHAR(50) NOT NULL UNIQUE, customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
      subtotal DECIMAL(12, 2) NOT NULL, tax DECIMAL(12, 2) NOT NULL, discount DECIMAL(12, 2) DEFAULT 0,
      discount_percentage DECIMAL(5, 2) DEFAULT 0, total DECIMAL(12, 2) NOT NULL,
      payment_method VARCHAR(50) DEFAULT 'cash', notes TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS invoice_items (
      id SERIAL PRIMARY KEY, invoice_id INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      product_id INT NOT NULL REFERENCES products(id) ON DELETE RESTRICT, quantity INT NOT NULL,
      rate DECIMAL(12, 2) NOT NULL, gst_percentage DECIMAL(5, 2) DEFAULT 18,
      gst_amount DECIMAL(12, 2), total DECIMAL(12, 2) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS low_stock_alerts (
      id SERIAL PRIMARY KEY, product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      alert_status VARCHAR(20) DEFAULT 'pending', current_stock INT, reorder_level INT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, acknowledged_at TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY, message TEXT NOT NULL, role VARCHAR(50) NOT NULL,
      is_read BOOLEAN DEFAULT FALSE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

async function clearSeedData(client) {
  await client.query(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE invoice_number LIKE $1)`, [`${PREFIX}%`]);
  await client.query(`DELETE FROM invoices WHERE invoice_number LIKE $1`, [`${PREFIX}%`]);
  await client.query(`DELETE FROM customer_interactions WHERE details LIKE $1`, [`${PREFIX}%`]);
  await client.query(`DELETE FROM low_stock_alerts WHERE product_id IN (SELECT id FROM products WHERE sku LIKE $1)`, [`${PREFIX}%`]);
  await client.query(`DELETE FROM sales WHERE transaction_id LIKE $1`, [`${PREFIX}%`]);
  await client.query(`DELETE FROM notifications WHERE message LIKE $1`, [`${PREFIX}%`]);
  await client.query(`DELETE FROM products WHERE sku LIKE $1`, [`${PREFIX}%`]);
  await client.query(`DELETE FROM customers WHERE mobile_number LIKE $1`, [`${PREFIX}%`]);
}

async function getSeedOffsets(client) {
  const result = await client.query(
    `SELECT
       COALESCE((SELECT MAX((regexp_match(sku, '([0-9]+)$'))[1]::bigint)
                 FROM products WHERE sku LIKE $1), 0) AS product_offset,
       COALESCE((SELECT MAX((regexp_match(mobile_number, '([0-9]+)$'))[1]::bigint)
                 FROM customers WHERE mobile_number LIKE $1), 0) AS customer_offset,
       COALESCE((SELECT MAX((regexp_match(transaction_id, '([0-9]+)$'))[1]::bigint)
                 FROM sales WHERE transaction_id LIKE $1), 0) AS sale_offset,
       COALESCE((SELECT MAX((regexp_match(invoice_number, '([0-9]+)$'))[1]::bigint)
                 FROM invoices WHERE invoice_number LIKE $1), 0) AS invoice_offset`,
    [`${PREFIX}%`]
  );
  return Object.fromEntries(
    Object.entries(result.rows[0]).map(([key, value]) => [key, Number(value)])
  );
}

async function seed() {
  const client = await pool.connect();
  try {
    await ensureFeatureTables(client);
    await pool.ensureCustomerPurchaseTables();
    await pool.ensureSupplierPurchaseTables();
    await pool.ensureInventoryIntelligenceTables();
    await client.query('BEGIN');
    if (!APPEND) await clearSeedData(client);
    const offsets = APPEND
      ? await getSeedOffsets(client)
      : { product_offset: 0, customer_offset: 0, sale_offset: 0, invoice_offset: 0 };

    await client.query(
      `INSERT INTO shop_details
       (name, address, city, state, postal_code, contact_number, email, gst_number, pan_number, business_type, website)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (gst_number) DO UPDATE SET updated_at = CURRENT_TIMESTAMP`,
      [`${LABEL} IntelliStock Store`, '100 Test Market Road', 'Bengaluru', 'Karnataka', '560001',
       '+91-9000000000', `${LABEL.toLowerCase()}@intellistock.local`, `${PREFIX}GST001`, `${PREFIX}PAN001`, 'Retail', 'https://example.com']
    );

    const products = [];
    for (let i = 1; i <= PRODUCT_COUNT; i += 1) {
      const index = offsets.product_offset + i;
      const [category, brands, minPrice, maxPrice] = randomItem(categories);
      const name = productName(category, index - 1);
      const sellingPrice = getDemoProductPrice(name)
        ?? Math.round(integer(minPrice, maxPrice) / 10) * 10;
      const costPrice = money(sellingPrice * (integer(55, 70) / 100));
      const lowStock = index % 17 === 0;
      products.push([
        name, `${PREFIX}${category.slice(0, 3).toUpperCase()}-${String(index).padStart(5, '0')}`,
        category, randomItem(brands), costPrice, sellingPrice, index % 9 === 0 ? integer(5, 20) : 0,
        lowStock ? integer(0, 6) : integer(20, 250), lowStock ? integer(10, 25) : integer(8, 35),
        index % 29 === 0 ? new Date(Date.now() - 86400000 * integer(1, 90)) : null, true
      ]);
    }
    const productIds = [];
    for (const product of products) {
      const result = await client.query(
        `INSERT INTO products
         (name, sku, category, brand, cost_price, selling_price, discount_percentage, stock_quantity, reorder_level, expiry_date, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        product
      );
      productIds.push(result.rows[0].id);
      if (Number(product[7]) > 0) {
        await createBatch(client, {
          productId: result.rows[0].id,
          quantity: Number(product[7]),
          unitCost: Number(product[4]),
          expiryDate: product[9] ? product[9].toISOString().slice(0, 10) : null,
          source: 'opening_balance',
          referenceType: 'product',
          referenceId: result.rows[0].id,
          movementType: 'opening_balance'
        });
      }
    }

    const customerIds = [];
    for (let i = 1; i <= CUSTOMER_COUNT; i += 1) {
      const index = offsets.customer_offset + i;
      const name = randomName();
      const result = await client.query(
        `INSERT INTO customers
         (name, mobile_number, email, address, city, state, postal_code, total_purchases, total_amount_spent, loyalty_points, is_frequent_customer)
         VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,$8) RETURNING id`,
        [`${name} ${index}`, `${PREFIX}${String(index).padStart(10, '0')}`,
          `${LABEL.toLowerCase()}.customer.${index}@intellistock.local`, `${integer(1, 999)} ${LABEL} Street`,
          ...randomItem(cities), index % 7 === 0]
      );
      customerIds.push(result.rows[0].id);
    }

    for (let i = 1; i <= SALES_COUNT; i += 1) {
      const index = offsets.sale_offset + i;
      const productId = randomItem(productIds);
      const product = await client.query('SELECT selling_price, category FROM products WHERE id = $1', [productId]);
      const isSeasonalCategory = seasonalOccasions.some(occasion => occasion.categories.includes(product.rows[0].category));
      const quantity = integer(1, isSeasonalCategory && index % 5 === 0 ? 12 : 5);
      await client.query(
        `INSERT INTO sales (product_id, quantity, total_amount, payment_method, sale_date, transaction_id)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [productId, quantity, money(Number(product.rows[0].selling_price) * quantity), randomItem(paymentMethods),
          seasonalDate(), `${PREFIX}SALE${String(index).padStart(6, '0')}`]
      );
    }

    for (let i = 1; i <= INVOICE_COUNT; i += 1) {
      const index = offsets.invoice_offset + i;
      const productId = randomItem(productIds);
      const customerId = randomItem(customerIds);
      const quantity = integer(1, 4);
      const product = await client.query('SELECT selling_price FROM products WHERE id = $1', [productId]);
      const rate = Number(product.rows[0].selling_price);
      const subtotal = money(rate * quantity);
      const tax = money(subtotal * 0.18);
      const discount = i % 10 === 0 ? money(subtotal * 0.05) : 0;
      const total = money(subtotal + tax - discount);
      const invoice = await client.query(
        `INSERT INTO invoices
         (invoice_number, customer_id, subtotal, tax, discount, discount_percentage, total, payment_method, notes, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [`${PREFIX}INV${String(index).padStart(6, '0')}`, customerId, subtotal, tax, discount, discount ? 5 : 0,
          total, randomItem(paymentMethods), `${PREFIX} generated synthetic test invoice`, dateInPast()]
      );
      await client.query(
        `INSERT INTO invoice_items (invoice_id, product_id, quantity, rate, gst_percentage, gst_amount, total)
         VALUES ($1,$2,$3,$4,18,$5,$6)`,
        [invoice.rows[0].id, productId, quantity, rate, tax, money(subtotal + tax)]
      );
      await client.query(
        `UPDATE customers
         SET total_purchases = total_purchases + 1, total_amount_spent = total_amount_spent + $1,
             loyalty_points = loyalty_points + $2, first_purchase_date = COALESCE(first_purchase_date, $3),
             last_purchase_date = $3, is_frequent_customer = total_purchases >= 5
         WHERE id = $4`,
        [total, Math.floor(total), dateInPast(), customerId]
      );
      await client.query(
        `INSERT INTO customer_interactions (customer_id, interaction_type, details, amount, created_at)
         VALUES ($1,'purchase',$2,$3,$4)`,
        [customerId, `${PREFIX} invoice purchase`, total, dateInPast()]
      );
    }

    await client.query(`
      INSERT INTO low_stock_alerts (product_id, alert_status, current_stock, reorder_level)
      SELECT id, CASE WHEN id % 3 = 0 THEN 'acknowledged' ELSE 'pending' END, stock_quantity, reorder_level
      FROM products WHERE id = ANY($1::int[]) AND stock_quantity <= reorder_level
    `, [productIds]);
    for (const role of ['admin', 'staff', 'customer']) {
      await client.query(
        `INSERT INTO notifications (message, role, is_read)
         SELECT $1,$2,$3
         WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE message = $1 AND role = $2)`,
        [`${PREFIX} Test notification for ${role}`, role, role === 'customer']
      );
    }

    await client.query('COMMIT');
    console.log(`${APPEND ? 'Appended' : 'Seeded'} ${LABEL} data: ${PRODUCT_COUNT} products, ${CUSTOMER_COUNT} customers, ${SALES_COUNT} sales, and ${INVOICE_COUNT} invoices.`);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Demo data seeding failed:', error.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

seed();

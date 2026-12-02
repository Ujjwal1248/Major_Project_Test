const { Pool } = require("pg");
const path = require("path");
const fs = require("fs");

require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

const logger = require("../utils/logger");
const dbPort = process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 5432;
const pool = new Pool({
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  host: process.env.DB_HOST,
  port: Number.isNaN(dbPort) ? 5432 : dbPort,
  database: process.env.DB_NAME,
});

const ensureShopDetailsTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shop_details (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      address VARCHAR(500) NOT NULL,
      city VARCHAR(100) NOT NULL,
      state VARCHAR(100) NOT NULL,
      postal_code VARCHAR(20),
      contact_number VARCHAR(20) NOT NULL,
      email VARCHAR(255),
      gst_number VARCHAR(50) NOT NULL UNIQUE,
      pan_number VARCHAR(50),
      business_type VARCHAR(100),
      logo_url VARCHAR(500),
      website VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
};

const ensureSalesTransactionColumn = async () => {
  await pool.query(`
    ALTER TABLE sales
    ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(80)
  `);
};

const ensureInvoiceSalesSync = async () => {
  await pool.query(`
    INSERT INTO sales (product_id, quantity, total_amount, payment_method, sale_date, transaction_id)
    SELECT
      ii.product_id,
      SUM(ii.quantity)::INT,
      SUM(ii.total),
      i.payment_method,
      i.created_at,
      i.invoice_number
    FROM invoice_items ii
    JOIN invoices i ON i.id = ii.invoice_id
    WHERE NOT EXISTS (
      SELECT 1
      FROM sales s
      WHERE s.transaction_id = i.invoice_number
        AND s.product_id = ii.product_id
    )
    GROUP BY ii.product_id, i.payment_method, i.created_at, i.invoice_number
  `);
};

const ensureOccasionTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS occasions (
      id SERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      occasion_date DATE NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    ALTER TABLE occasions ADD COLUMN IF NOT EXISTS region VARCHAR(120);
    ALTER TABLE occasions ADD COLUMN IF NOT EXISTS pre_event_days INTEGER NOT NULL DEFAULT 7;
    ALTER TABLE occasions ADD COLUMN IF NOT EXISTS post_event_days INTEGER NOT NULL DEFAULT 7;
    ALTER TABLE occasions ADD COLUMN IF NOT EXISTS occasion_type VARCHAR(30) NOT NULL DEFAULT 'festival';
    ALTER TABLE occasions DROP CONSTRAINT IF EXISTS occasions_impact_days_check;
    ALTER TABLE occasions ADD CONSTRAINT occasions_impact_days_check
      CHECK (pre_event_days BETWEEN 0 AND 90 AND post_event_days BETWEEN 0 AND 90);
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS occasion_category_mappings (
      id SERIAL PRIMARY KEY,
      occasion_id INTEGER NOT NULL REFERENCES occasions(id) ON DELETE CASCADE,
      category VARCHAR(100) NOT NULL,
      UNIQUE (occasion_id, category)
    )
  `);
  await pool.query(`
    INSERT INTO occasions (name, occasion_date)
    SELECT name, occasion_date::date FROM (VALUES
      ('Diwali', '2026-11-08'),
      ('Christmas', '2026-12-25'),
      ('New Year', '2027-01-01'),
      ('Holi', '2027-03-22'),
      ('Eid al-Fitr', '2027-03-09'),
      ('Eid al-Adha', '2027-05-16')
    ) AS defaults(name, occasion_date)
    WHERE NOT EXISTS (
      SELECT 1 FROM occasions existing
      WHERE existing.name = defaults.name AND existing.occasion_date = defaults.occasion_date::date
    )
  `);
  await pool.query(`
    INSERT INTO occasion_category_mappings (occasion_id, category)
    SELECT o.id, mapping.category
    FROM occasions o
    JOIN (VALUES
      ('Diwali', 'Grocery'), ('Diwali', 'Electronics'), ('Diwali', 'Personal Care'),
      ('Christmas', 'Grocery'), ('Christmas', 'Toys'), ('Christmas', 'Personal Care'),
      ('New Year', 'Grocery'), ('New Year', 'Sports'),
      ('Holi', 'Grocery'), ('Holi', 'Personal Care'),
      ('Eid al-Fitr', 'Grocery'), ('Eid al-Fitr', 'Personal Care'),
      ('Eid al-Adha', 'Grocery')
    ) AS mapping(name, category) ON mapping.name = o.name
    ON CONFLICT (occasion_id, category) DO NOTHING
  `);
};

const ensureForecastTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS forecast_model_state (
      product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
      model_version INTEGER NOT NULL DEFAULT 1,
      dataset_signature VARCHAR(64) NOT NULL,
      trained_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      trained_date DATE NOT NULL,
      history_start DATE,
      history_end DATE,
      history_days INTEGER NOT NULL DEFAULT 0,
      active_days INTEGER NOT NULL DEFAULT 0,
      slope DOUBLE PRECISION NOT NULL,
      intercept DOUBLE PRECISION NOT NULL,
      validation_mae DOUBLE PRECISION,
      method VARCHAR(100) NOT NULL,
      metrics JSONB NOT NULL DEFAULT '{}'::jsonb
    );

    CREATE TABLE IF NOT EXISTS forecast_jobs (
      id BIGSERIAL PRIMARY KEY,
      request_hash VARCHAR(64) NOT NULL,
      dataset_signature VARCHAR(64) NOT NULL,
      horizon_days INTEGER NOT NULL CHECK (horizon_days IN (7, 15, 30, 90)),
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      full_retrain BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(20) NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
      progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
      status_message TEXT,
      reason TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      result_metadata JSONB,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS forecast_jobs_active_request_uq
      ON forecast_jobs (request_hash)
      WHERE status IN ('queued', 'running');
    CREATE INDEX IF NOT EXISTS forecast_jobs_created_idx
      ON forecast_jobs (created_at DESC);

    CREATE TABLE IF NOT EXISTS forecast_results (
      job_id BIGINT NOT NULL REFERENCES forecast_jobs(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      product_name VARCHAR(255) NOT NULL,
      category VARCHAR(100),
      horizon_days INTEGER NOT NULL,
      forecast_total NUMERIC(14, 2) NOT NULL,
      base_forecast_total NUMERIC(14, 2) NOT NULL,
      stock_quantity INTEGER NOT NULL,
      reorder_level INTEGER NOT NULL,
      recommended_reorder_quantity INTEGER NOT NULL,
      stockout_in_days INTEGER,
      method VARCHAR(100) NOT NULL,
      model_version INTEGER NOT NULL,
      model_reused BOOLEAN NOT NULL DEFAULT FALSE,
      history_days INTEGER NOT NULL,
      active_days INTEGER NOT NULL,
      validation_mae NUMERIC(14, 4),
      uncertainty JSONB,
      daily_values JSONB NOT NULL,
      event_factors_applied JSONB NOT NULL DEFAULT '[]'::jsonb,
      recommendation_reason TEXT,
      generated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (job_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS forecast_results_product_idx
      ON forecast_results (product_id, job_id DESC);
  `);
};

const ensurePriceHistoryTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS product_price_history (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      previous_price NUMERIC(12,2),
      new_price NUMERIC(12,2) NOT NULL,
      changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS product_price_history_product_idx
    ON product_price_history (product_id, changed_at DESC)
  `);
};

const ensureCustomerPurchaseTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS customer_purchase_requests (
      id BIGSERIAL PRIMARY KEY,
      customer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      customer_name VARCHAR(255) NOT NULL,
      customer_email VARCHAR(255),
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'paid', 'expired', 'cancelled')),
      payment_status VARCHAR(20) NOT NULL DEFAULT 'unpaid'
        CHECK (payment_status IN ('unpaid', 'pending', 'failed', 'paid', 'expired')),
      subtotal NUMERIC(12, 2) NOT NULL,
      tax NUMERIC(12, 2) NOT NULL,
      total NUMERIC(12, 2) NOT NULL,
      razorpay_order_id VARCHAR(80) UNIQUE,
      razorpay_payment_id VARCHAR(80) UNIQUE,
      approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      approved_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS customer_purchase_request_items (
      id BIGSERIAL PRIMARY KEY,
      request_id BIGINT NOT NULL REFERENCES customer_purchase_requests(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name VARCHAR(255) NOT NULL,
      sku VARCHAR(100),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price > 0),
      gst_percentage NUMERIC(5, 2) NOT NULL DEFAULT 18,
      gst_amount NUMERIC(12, 2) NOT NULL,
      line_total NUMERIC(12, 2) NOT NULL
    );

    CREATE INDEX IF NOT EXISTS customer_purchase_requests_user_idx
      ON customer_purchase_requests (customer_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS customer_purchase_requests_status_idx
      ON customer_purchase_requests (status, created_at DESC);
    CREATE INDEX IF NOT EXISTS customer_purchase_items_request_idx
      ON customer_purchase_request_items (request_id);
  `);
};

const ensureSupplierPurchaseTables = async () => {
  const migration = fs.readFileSync(
    path.join(__dirname, "migrations", "003_supplier_purchase_orders.sql"),
    "utf8"
  );
  await pool.query(migration);
};

const ensureProductDescriptionColumn = async () => {
  const migration = fs.readFileSync(
    path.join(__dirname, "migrations", "004_product_description.sql"),
    "utf8"
  );
  await pool.query(migration);
};

const ensureInventoryIntelligenceTables = async () => {
  const migration = fs.readFileSync(
    path.join(__dirname, "migrations", "005_inventory_intelligence.sql"),
    "utf8"
  );
  await pool.query(migration);
};

const ensureInventorySimulatorTables = async () => {
  const migration = fs.readFileSync(
    path.join(__dirname, "migrations", "010_inventory_simulator_scenarios.sql"),
    "utf8"
  );
  await pool.query(migration);
};

const ensureNotificationSystemTables = async () => {
  const migration = fs.readFileSync(
    path.join(__dirname, "migrations", "006_notification_system.sql"),
    "utf8"
  );
  await pool.query(migration);
  const telegramMigration = fs.readFileSync(
    path.join(__dirname, "migrations", "007_telegram_notifications.sql"),
    "utf8"
  );
  await pool.query(telegramMigration);
  const telegramOnlyMigration = fs.readFileSync(
    path.join(__dirname, "migrations", "009_telegram_only_notifications.sql"),
    "utf8"
  );
  await pool.query(telegramOnlyMigration);
};

pool.ensureProductDescriptionColumn = ensureProductDescriptionColumn;
pool.ensureShopDetailsTable = ensureShopDetailsTable;
pool.ensureSalesTransactionColumn = ensureSalesTransactionColumn;
pool.ensureInvoiceSalesSync = ensureInvoiceSalesSync;
pool.ensureOccasionTables = ensureOccasionTables;
pool.ensureForecastTables = ensureForecastTables;
pool.ensurePriceHistoryTable = ensurePriceHistoryTable;
pool.ensureCustomerPurchaseTables = ensureCustomerPurchaseTables;
pool.ensureSupplierPurchaseTables = ensureSupplierPurchaseTables;
pool.ensureInventoryIntelligenceTables = ensureInventoryIntelligenceTables;
pool.ensureInventorySimulatorTables = ensureInventorySimulatorTables;
pool.ensureNotificationSystemTables = ensureNotificationSystemTables;

pool.query("SELECT 1")
  .then(() => logger.info("PostgreSQL connection verified"))
  .catch((error) => logger.error("PostgreSQL connection check failed", { message: error.message }));

module.exports = pool;
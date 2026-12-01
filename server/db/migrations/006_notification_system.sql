CREATE TABLE IF NOT EXISTS notification_preferences (
  shop_id INTEGER PRIMARY KEY REFERENCES shop_details(id) ON DELETE CASCADE,
  email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  whatsapp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  daily_report_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  daily_report_time TIME NOT NULL DEFAULT '08:00',
  timezone VARCHAR(80) NOT NULL DEFAULT 'Asia/Kolkata',
  send_when_healthy BOOLEAN NOT NULL DEFAULT FALSE,
  report_sections JSONB NOT NULL DEFAULT '{"stock":true,"expiry":true,"deliveries":true,"purchase_orders":true,"stock_value":true}'::jsonb,
  alert_categories JSONB NOT NULL DEFAULT '{"critical_stock":true,"low_stock":true,"expiry":true,"overstock":true,"overdue_delivery":true,"purchase_order":true,"reorder":true,"demand_spike":false}'::jsonb,
  delivery_modes JSONB NOT NULL DEFAULT '{"critical_stock":"instant","low_stock":"daily","expiry":"instant","overstock":"daily","overdue_delivery":"instant","purchase_order":"instant","reorder":"daily","demand_spike":"instant"}'::jsonb,
  category_thresholds JSONB NOT NULL DEFAULT '{"critical_stock":{"stock_at_or_below":0},"expiry":{"days":30},"overstock":{"min_excess_units":1},"overdue_delivery":{"grace_days":0},"purchase_order":{"notify_status_changes":true},"demand_spike":{"multiplier":2}}'::jsonb,
  quiet_hours_start TIME,
  quiet_hours_end TIME,
  reminder_interval_hours INTEGER NOT NULL DEFAULT 24 CHECK (reminder_interval_hours BETWEEN 1 AND 720),
  max_notifications_per_day INTEGER NOT NULL DEFAULT 10 CHECK (max_notifications_per_day BETWEEN 1 AND 500),
  whatsapp_number VARCHAR(30),
  whatsapp_opt_in_at TIMESTAMPTZ,
  whatsapp_verified_at TIMESTAMPTZ,
  demo_mode BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS delivery_modes JSONB NOT NULL
    DEFAULT '{"critical_stock":"instant","low_stock":"daily","expiry":"instant","overstock":"daily","overdue_delivery":"instant","purchase_order":"instant","reorder":"daily","demand_spike":"instant"}'::jsonb;
ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS category_thresholds JSONB NOT NULL
    DEFAULT '{"critical_stock":{"stock_at_or_below":0},"expiry":{"days":30},"overstock":{"min_excess_units":1},"overdue_delivery":{"grace_days":0},"purchase_order":{"notify_status_changes":true},"demand_spike":{"multiplier":2}}'::jsonb;

CREATE TABLE IF NOT EXISTS notification_recipients (
  id BIGSERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shop_details(id) ON DELETE CASCADE,
  email VARCHAR(254) NOT NULL,
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  verification_token_hash VARCHAR(64),
  verification_expires_at TIMESTAMPTZ,
  verification_attempts INTEGER NOT NULL DEFAULT 0,
  verified_at TIMESTAMPTZ,
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (shop_id, email)
);

ALTER TABLE notification_recipients
  ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS notification_events (
  id BIGSERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shop_details(id) ON DELETE CASCADE,
  deduplication_key VARCHAR(240) NOT NULL,
  category VARCHAR(40) NOT NULL,
  priority VARCHAR(12) NOT NULL CHECK (priority IN ('critical', 'warning', 'info')),
  title VARCHAR(240) NOT NULL,
  message TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'restock_ordered', 'resolved')),
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  batch_id BIGINT REFERENCES inventory_batches(id) ON DELETE SET NULL,
  purchase_order_id BIGINT REFERENCES purchase_orders(id) ON DELETE SET NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at TIMESTAMPTZ,
  snoozed_until TIMESTAMPTZ,
  last_notified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS notification_events_active_dedupe_uq
  ON notification_events (shop_id, deduplication_key)
  WHERE status IN ('active', 'restock_ordered');
CREATE INDEX IF NOT EXISTS notification_events_history_idx
  ON notification_events (shop_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS notification_events_status_idx
  ON notification_events (shop_id, status, priority, is_read);
CREATE INDEX IF NOT EXISTS notification_events_product_idx
  ON notification_events (shop_id, product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
  id BIGSERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shop_details(id) ON DELETE CASCADE,
  event_id BIGINT REFERENCES notification_events(id) ON DELETE SET NULL,
  recipient_id BIGINT REFERENCES notification_recipients(id) ON DELETE SET NULL,
  channel VARCHAR(20) NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  provider VARCHAR(30) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'retrying', 'simulated', 'cancelled')),
  recipient_address VARCHAR(254) NOT NULL,
  subject VARCHAR(240),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  provider_message_id VARCHAR(240),
  safe_error TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE notification_delivery_attempts
  DROP CONSTRAINT IF EXISTS notification_delivery_attempts_status_check;
ALTER TABLE notification_delivery_attempts
  ADD CONSTRAINT notification_delivery_attempts_status_check
  CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'retrying', 'simulated', 'cancelled'));
CREATE INDEX IF NOT EXISTS notification_delivery_queue_idx
  ON notification_delivery_attempts (next_attempt_at, created_at)
  WHERE status IN ('queued', 'retrying');
CREATE INDEX IF NOT EXISTS notification_delivery_event_idx
  ON notification_delivery_attempts (event_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_digest_runs (
  id BIGSERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shop_details(id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'sent', 'skipped', 'failed')),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  safe_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (shop_id, local_date)
);

CREATE TABLE IF NOT EXISTS notification_worker_heartbeat (
  worker_name VARCHAR(80) PRIMARY KEY,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

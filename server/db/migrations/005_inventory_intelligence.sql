ALTER TABLE purchase_order_receipt_items
  ADD COLUMN IF NOT EXISTS expiry_date DATE;

ALTER TABLE customer_purchase_request_items
  ADD COLUMN IF NOT EXISTS invoice_item_id INTEGER REFERENCES invoice_items(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS customer_purchase_items_invoice_item_idx
  ON customer_purchase_request_items (invoice_item_id);

CREATE TABLE IF NOT EXISTS inventory_batches (
  id BIGSERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  purchase_order_receipt_item_id BIGINT UNIQUE
    REFERENCES purchase_order_receipt_items(id) ON DELETE SET NULL,
  source VARCHAR(32) NOT NULL
    CHECK (source IN ('opening_balance', 'supplier_receipt', 'manual_adjustment', 'customer_return')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expiry_date DATE,
  quantity_received INTEGER NOT NULL CHECK (quantity_received > 0),
  quantity_remaining INTEGER NOT NULL CHECK (
    quantity_remaining >= 0 AND quantity_remaining <= quantity_received
  ),
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_batches_opening_product_uq
  ON inventory_batches (product_id)
  WHERE source = 'opening_balance';
CREATE INDEX IF NOT EXISTS inventory_batches_fefo_idx
  ON inventory_batches (product_id, expiry_date, received_at, id)
  WHERE quantity_remaining > 0;
CREATE INDEX IF NOT EXISTS inventory_batches_supplier_idx
  ON inventory_batches (supplier_id, received_at DESC);

CREATE TABLE IF NOT EXISTS inventory_batch_movements (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL REFERENCES inventory_batches(id) ON DELETE CASCADE,
  movement_type VARCHAR(32) NOT NULL CHECK (
    movement_type IN (
      'opening_balance', 'receipt', 'sale', 'customer_reservation',
      'reservation_release', 'stock_adjustment_in', 'stock_adjustment_out',
      'customer_return', 'wastage', 'invoice_edit_restore'
    )
  ),
  quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
  reference_type VARCHAR(40) NOT NULL,
  reference_id BIGINT,
  reverses_movement_id BIGINT UNIQUE
    REFERENCES inventory_batch_movements(id) ON DELETE RESTRICT,
  reason TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS inventory_batch_movements_batch_idx
  ON inventory_batch_movements (batch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inventory_batch_movements_reference_idx
  ON inventory_batch_movements (reference_type, reference_id, movement_type);
CREATE INDEX IF NOT EXISTS inventory_batch_movements_wastage_idx
  ON inventory_batch_movements (created_at DESC)
  WHERE movement_type = 'wastage';

CREATE TABLE IF NOT EXISTS inventory_returns (
  id BIGSERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  processed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory_return_items (
  id BIGSERIAL PRIMARY KEY,
  return_id BIGINT NOT NULL REFERENCES inventory_returns(id) ON DELETE CASCADE,
  invoice_item_id INTEGER NOT NULL REFERENCES invoice_items(id) ON DELETE RESTRICT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  source_batch_id BIGINT REFERENCES inventory_batches(id) ON DELETE SET NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  sellable BOOLEAN NOT NULL,
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS inventory_return_items_invoice_item_idx
  ON inventory_return_items (invoice_item_id);

INSERT INTO inventory_batches (
  product_id, source, received_at, expiry_date, quantity_received,
  quantity_remaining, unit_cost
)
SELECT p.id, 'opening_balance', COALESCE(p.created_at, CURRENT_TIMESTAMP),
       p.expiry_date, p.stock_quantity, p.stock_quantity, p.cost_price
FROM products p
WHERE p.stock_quantity > 0
  AND NOT EXISTS (
    SELECT 1 FROM inventory_batches b
    WHERE b.product_id = p.id AND b.source = 'opening_balance'
  )
ON CONFLICT DO NOTHING;

INSERT INTO inventory_batch_movements (
  batch_id, movement_type, quantity_delta, reference_type, reference_id
)
SELECT b.id, 'opening_balance', b.quantity_remaining,
       'product', b.product_id
FROM inventory_batches b
WHERE b.source = 'opening_balance'
  AND b.quantity_remaining > 0
  AND NOT EXISTS (
    SELECT 1 FROM inventory_batch_movements m
    WHERE m.batch_id = b.id AND m.movement_type = 'opening_balance'
  );

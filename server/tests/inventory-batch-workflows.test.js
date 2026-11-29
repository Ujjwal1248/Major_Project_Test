const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../db/db');
const { createSale } = require('../controllers/sales.controller');
const { receivePurchaseOrder } = require('../controllers/purchasing.controller');

const response = () => ({
  statusCode: 200,
  payload: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.payload = payload;
    return this;
  }
});

const installClient = (t, query) => {
  const originalConnect = pool.connect;
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      return query(sql, values);
    },
    release() {}
  };
  pool.connect = async () => client;
  t.after(() => { pool.connect = originalConnect; });
  return calls;
};

test('POS sales consume the earliest unexpired batches and commit inventory movements', async (t) => {
  const stockBatches = [
    { id: 11, expiry_date: '2026-12-01', received_at: '2026-11-01', quantity_remaining: 1 },
    { id: 12, expiry_date: '2026-12-10', received_at: '2026-11-02', quantity_remaining: 2 }
  ];
  let stock = 3;
  const calls = installClient(t, async (sql, values) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('SELECT stock_quantity, expiry_date FROM products')) {
      return { rows: [{ stock_quantity: stock, expiry_date: null }] };
    }
    if (sql.includes('SELECT * FROM products')) {
      return { rows: [{ id: 7, stock_quantity: stock, selling_price: 5, reorder_level: 0 }] };
    }
    if (sql.includes('INSERT INTO sales')) return { rows: [{ id: 90, product_id: 7, quantity: 2 }] };
    if (sql.includes('FROM inventory_batches')) return { rows: stockBatches };
    if (sql.includes('UPDATE inventory_batches')) {
      const batch = stockBatches.find(({ id }) => id === values[1]);
      batch.quantity_remaining -= values[0];
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO inventory_batch_movements')) return { rows: [{ id: calls.length }] };
    if (sql.includes('UPDATE products SET stock_quantity = stock_quantity -')) {
      stock -= values[0];
      return { rows: [] };
    }
    if (sql.includes('SELECT stock_quantity, reorder_level, name')) {
      return { rows: [{ stock_quantity: stock, reorder_level: 0, name: 'Milk' }] };
    }
    if (sql.includes('SELECT AVG(quantity)')) return { rows: [{ avg_quantity: '2' }] };
    assert.fail(`Unexpected SQL in POS test: ${sql}`);
  });

  const res = response();
  await createSale({
    body: { product_id: 7, quantity: 2, payment_method: 'cash' },
    user: { id: 4 }
  }, res);

  assert.equal(res.statusCode, 201);
  assert.deepEqual(
    calls.filter(({ sql }) => sql.includes('INSERT INTO inventory_batch_movements'))
      .map(({ values }) => [values[0], values[2]]),
    [[11, -1], [12, -1]]
  );
  assert.equal(stockBatches[0].quantity_remaining, 0);
  assert.equal(stockBatches[1].quantity_remaining, 1);
  assert.equal(stock, 1);
  assert.ok(calls.some(({ sql }) => sql === 'COMMIT'));
  assert.ok(!calls.some(({ sql }) => sql === 'ROLLBACK'));
});

test('POS sales use existing untracked product stock without creating batch records', async (t) => {
  let stock = 3;
  const calls = installClient(t, async (sql, values) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('SELECT * FROM products')) {
      return { rows: [{ id: 7, stock_quantity: stock, selling_price: 5, reorder_level: 0 }] };
    }
    if (sql.includes('INSERT INTO sales')) return { rows: [{ id: 91, product_id: 7, quantity: 1 }] };
    if (sql.includes('SELECT stock_quantity, expiry_date FROM products')) {
      return { rows: [{ stock_quantity: stock, expiry_date: null }] };
    }
    if (sql.includes('FROM inventory_batches')) return { rows: [] };
    if (sql.includes('UPDATE products SET stock_quantity = stock_quantity -')) {
      stock -= values[0];
      return { rows: [] };
    }
    if (sql.includes('SELECT stock_quantity, reorder_level, name')) {
      return { rows: [{ stock_quantity: stock, reorder_level: 0, name: 'Milk' }] };
    }
    if (sql.includes('SELECT AVG(quantity)')) return { rows: [{ avg_quantity: '1' }] };
    assert.fail(`Unexpected SQL in untracked POS test: ${sql}`);
  });

  const res = response();
  await createSale({ body: { product_id: 7, quantity: 1 }, user: { id: 4 } }, res);

  assert.equal(res.statusCode, 201);
  assert.equal(stock, 2);
  assert.ok(calls.some(({ sql }) => sql === 'COMMIT'));
  assert.ok(!calls.some(({ sql }) => sql.includes('INSERT INTO inventory_batches')));
  assert.ok(!calls.some(({ sql }) => sql.includes('UPDATE inventory_batches')));
  assert.ok(!calls.some(({ sql }) => sql.includes('INSERT INTO inventory_batch_movements')));
});

test('POS rolls back a sale when unexpired batch stock cannot fulfill it', async (t) => {
  let stock = 2;
  const calls = installClient(t, async (sql, values) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('SELECT stock_quantity, expiry_date FROM products')) {
      return { rows: [{ stock_quantity: stock, expiry_date: null }] };
    }
    if (sql.includes('SELECT * FROM products')) {
      return { rows: [{ id: 7, stock_quantity: stock, selling_price: 5, reorder_level: 0 }] };
    }
    if (sql.includes('INSERT INTO sales')) return { rows: [{ id: 90, product_id: 7, quantity: 2 }] };
    if (sql.includes('FROM inventory_batches')) {
      return { rows: [{ id: 11, expiry_date: '2020-01-01', received_at: '2019-01-01', quantity_remaining: 2 }] };
    }
    assert.fail(`Unexpected SQL in POS rollback test: ${sql}`);
  });

  const res = response();
  await createSale({ body: { product_id: 7, quantity: 2 }, user: { id: 4 } }, res);

  assert.equal(res.statusCode, 409);
  assert.match(res.payload.message, /unexpired batch stock/i);
  assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
  assert.ok(!calls.some(({ sql }) => sql.includes('UPDATE products SET stock_quantity = stock_quantity -')));
});

test('purchase receipts persist expiry and create a supplier batch in the same transaction', async (t) => {
  const calls = installClient(t, async (sql) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('SELECT status, supplier_id FROM purchase_orders')) {
      return { rows: [{ status: 'approved', supplier_id: 8 }] };
    }
    if (sql.includes('SELECT id FROM purchase_order_receipts')) return { rows: [] };
    if (sql.includes('INSERT INTO purchase_order_receipts')) return { rows: [{ id: 100 }] };
    if (sql.includes('SELECT poi.id, poi.product_id')) {
      return { rows: [{ id: 22, product_id: 7, quantity: 5, received_quantity: 0, unit_cost: '4.25' }] };
    }
    if (sql.includes('UPDATE products SET stock_quantity = stock_quantity +')) return { rows: [{ id: 7 }] };
    if (sql.includes('UPDATE purchase_order_items SET received_quantity')) return { rows: [] };
    if (sql.includes('INSERT INTO purchase_order_receipt_items')) return { rows: [{ id: 101 }] };
    if (sql.includes('INSERT INTO inventory_batches')) return { rows: [{ id: 33 }] };
    if (sql.includes('INSERT INTO inventory_batch_movements')) return { rows: [{ id: 55 }] };
    if (sql.includes('SELECT quantity, received_quantity')) {
      return { rows: [{ quantity: 5, received_quantity: 2 }] };
    }
    if (sql.includes('UPDATE purchase_orders SET status')) return { rows: [] };
    if (sql.includes('FROM purchase_orders po')) return { rows: [{ id: 5, status: 'partially_received' }] };
    if (sql.includes('FROM purchase_order_items poi')) return { rows: [{ id: 22, received_quantity: 2 }] };
    if (sql.includes('FROM purchase_order_receipts r')) return { rows: [] };
    assert.fail(`Unexpected SQL in receipt test: ${sql}`);
  });
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('FROM purchase_orders po')) return { rows: [{ id: 5, total: '21.25', item_count: 1 }] };
    if (sql.includes('FROM purchase_order_items poi')) return { rows: [{ id: 22, received_quantity: 2 }] };
    if (sql.includes('FROM purchase_order_receipts r')) return { rows: [] };
    assert.fail(`Unexpected pool SQL in receipt test: ${sql}`);
  };
  t.after(() => { pool.query = originalQuery; });

  const res = response();
  await receivePurchaseOrder({
    params: { id: '5' },
    body: { idempotency_key: 'receipt-test-1', items: [{ item_id: 22, quantity: 2, expiry_date: '2026-12-15' }] },
    user: { id: 4 },
    get: () => undefined
  }, res);

  assert.equal(res.statusCode, 201);
  const receiptItem = calls.find(({ sql }) => sql.includes('INSERT INTO purchase_order_receipt_items'));
  assert.equal(receiptItem.values[5], '2026-12-15');
  const batchInsert = calls.find(({ sql }) => sql.includes('INSERT INTO inventory_batches'));
  assert.deepEqual(batchInsert.values.slice(0, 8), [7, 8, 101, 'supplier_receipt', '2026-12-15', 2, 2, 4.25]);
  assert.ok(calls.some(({ sql }) => sql === 'COMMIT'));
});

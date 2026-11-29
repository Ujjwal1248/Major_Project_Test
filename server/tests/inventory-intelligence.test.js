const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildInventoryIntelligence,
  getAgingBucket,
  getInventoryAgeDays,
  validateBucketEnds
} = require('../utils/inventory-intelligence');
const {
  BatchStockError,
  allocateFefo,
  selectFefoBatches
} = require('../utils/inventory-batches');

const today = new Date('2026-03-01T12:00:00.000Z');

test('calculates inventory age and non-overlapping configurable aging bands', () => {
  assert.equal(getInventoryAgeDays('2026-01-30T12:00:00.000Z', today), 30);
  assert.equal(getAgingBucket(30), '0-30');
  assert.equal(getAgingBucket(31), '31-60');
  assert.equal(getAgingBucket(90), '61-90');
  assert.equal(getAgingBucket(91), '91+');
  assert.deepEqual(validateBucketEnds({ first: 20, second: 45, third: 100 }), {
    first: 20,
    second: 45,
    third: 100
  });
  assert.equal(validateBucketEnds({ first: 60, second: 30, third: 90 }), null);
});

test('selects FEFO batches, skips expired stock, and rejects over-allocation', () => {
  const batches = [
    { id: 1, expiry_date: '2026-02-28', received_at: '2026-01-01', quantity_remaining: 20 },
    { id: 2, expiry_date: '2026-03-05', received_at: '2026-02-01', quantity_remaining: 3 },
    { id: 3, expiry_date: null, received_at: '2026-01-01', quantity_remaining: 8 },
    { id: 4, expiry_date: '2026-03-03', received_at: '2026-02-02', quantity_remaining: 5 }
  ];
  assert.deepEqual(selectFefoBatches(batches, 6, today).map(({ id, quantity }) => ({ id, quantity })), [
    { id: 4, quantity: 5 },
    { id: 2, quantity: 1 }
  ]);
  assert.throws(() => selectFefoBatches(batches, 17, today), BatchStockError);
});

test('allocates only unexpired batches and writes the batch movement in the caller transaction', async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes('SELECT stock_quantity, expiry_date FROM products')) {
        return { rows: [{ stock_quantity: 6, expiry_date: null }] };
      }
      if (sql.includes('FROM inventory_batches') && sql.includes('FOR UPDATE')) {
        return {
          rows: [
            { id: 7, expiry_date: '2099-03-02', received_at: today, quantity_remaining: 2, quantity_received: 2, unit_cost: 5 },
            { id: 8, expiry_date: null, received_at: today, quantity_remaining: 4, quantity_received: 4, unit_cost: 6 }
          ]
        };
      }
      return { rows: [{ id: 1 }] };
    }
  };
  const allocations = await allocateFefo(client, 12, 3, {
    referenceType: 'invoice_item',
    referenceId: 55,
    createdBy: 9
  });
  assert.deepEqual(allocations.map(({ id, quantity }) => ({ id, quantity })), [
    { id: 7, quantity: 2 },
    { id: 8, quantity: 1 }
  ]);
  assert.equal(calls.filter(({ sql }) => sql.includes('UPDATE inventory_batches')).length, 2);
  assert.equal(calls.filter(({ sql }) => sql.includes('INSERT INTO inventory_batch_movements')).length, 2);
});

test('allows existing untracked product stock without writing batch records', async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes('SELECT stock_quantity, expiry_date FROM products')) {
        return { rows: [{ stock_quantity: 5, expiry_date: null }] };
      }
      if (sql.includes('FROM inventory_batches')) return { rows: [] };
      assert.fail(`Unexpected SQL in untracked stock test: ${sql}`);
    }
  };

  const allocations = await allocateFefo(client, 12, 2, {
    referenceType: 'sale_record',
    referenceId: 55
  });

  assert.deepEqual(allocations, []);
  assert.ok(!calls.some(({ sql }) => sql.includes('INSERT INTO inventory_batches')));
  assert.ok(!calls.some(({ sql }) => sql.includes('UPDATE inventory_batches')));
  assert.ok(!calls.some(({ sql }) => sql.includes('INSERT INTO inventory_batch_movements')));
});

test('does not treat expired untracked product stock as sellable', async () => {
  const client = {
    async query(sql) {
      if (sql.includes('SELECT stock_quantity, expiry_date FROM products')) {
        return { rows: [{ stock_quantity: 5, expiry_date: '2020-01-01' }] };
      }
      if (sql.includes('FROM inventory_batches')) return { rows: [] };
      assert.fail(`Unexpected SQL in expired untracked stock test: ${sql}`);
    }
  };

  await assert.rejects(
    allocateFefo(client, 12, 1, { referenceType: 'sale_record', referenceId: 55 }),
    /Insufficient unexpired batch stock/
  );
});

test('computes forecast remaining stock, actual and predicted wastage using batch purchase cost', () => {
  const report = buildInventoryIntelligence({
    now: today,
    alertDays: 15,
    products: [{
      id: 3,
      name: 'Milk',
      sku: 'MILK',
      category: 'Dairy',
      stock_quantity: 12,
      reorder_level: 2,
      cost_price: 8,
      recent_daily: 0.1,
      previous_daily: 0.1,
      sold_last_30_days: 3,
      forecast_daily_values: Array.from({ length: 30 }, () => ({ predicted: 0.2 }))
    }],
    batches: [
      {
        id: 1, product_id: 3, received_at: '2026-01-01T00:00:00.000Z',
        expiry_date: '2026-03-05', quantity_remaining: 5, unit_cost: 4
      },
      {
        id: 2, product_id: 3, received_at: '2026-02-01T00:00:00.000Z',
        expiry_date: '2026-03-20', quantity_remaining: 7, unit_cost: 6
      }
    ],
    incomingOrders: [{ product_id: 3, quantity_remaining: 10, days_until_delivery: 10, status: 'approved' }],
    actualWastage: [{ month: '2026-02', quantity: 2, unit_cost: 3 }]
  });
  assert.equal(report.products[0].expected_remaining_stock[7], 10.6);
  assert.equal(report.products[0].expected_remaining_stock[15], 19);
  assert.equal(report.products[0].potential_wastage_quantity, 8);
  assert.equal(report.products[0].potential_wastage_value, 40);
  assert.equal(report.products[0].overstock_quantity, 8);
  assert.equal(report.products[0].overstock_value, 64);
  assert.equal(report.products[0].risk_level, 'high');
  assert.equal(report.summary.actual_wastage_value, 6);
  assert.equal(report.summary.total_inventory_value, 62);
  assert.equal(report.summary.aging_inventory_value, 20);
  assert.equal(report.summary.predicted_wastage_value, 40);
  assert.equal(report.expiry_batches[0].status, 'near_expiry');
});

const assert = require('node:assert/strict');
const test = require('node:test');
const { createReplenishmentRecommendation } = require('../utils/replenishment');

const baseInput = {
  product: {
    id: 1,
    stock_quantity: 8,
    reorder_level: 10,
    lead_time_days: 5,
    incoming_quantity: 0
  },
  sales: { recent_daily: 2, previous_daily: 1 },
  suppliers: []
};

test('calculates demand-based reorder quantity and stockout estimate', () => {
  const result = createReplenishmentRecommendation(baseInput);

  assert.equal(result.daily_demand, 1.7);
  assert.equal(result.stockout_in_days, 5);
  assert.equal(result.low_stock, true);
  assert.equal(result.reorder_quantity, result.target_stock - 8);
});

test('forecast demand takes precedence and open purchase quantities reduce the order', () => {
  const result = createReplenishmentRecommendation({
    ...baseInput,
    product: { ...baseInput.product, incoming_quantity: 4 },
    forecastDemand: [3, 3, 2]
  });

  assert.equal(result.daily_demand, 2.67);
  assert.equal(result.stockout_in_days, 3);
  assert.equal(result.reorder_quantity, Math.max(0, result.target_stock - 12));
});

test('identifies slow-moving excess without recommending an order', () => {
  const result = createReplenishmentRecommendation({
    product: { ...baseInput.product, stock_quantity: 100, reorder_level: 5 },
    sales: { recent_daily: 0, previous_daily: 0 },
    suppliers: []
  });

  assert.equal(result.low_stock, false);
  assert.equal(result.slow_moving, true);
  assert.equal(result.reorder_quantity, 0);
  assert.equal(result.excess_quantity, 95);
});

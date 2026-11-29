const assert = require('node:assert/strict');
const test = require('node:test');
const { calculateInvoiceTotals } = require('../utils/invoice-totals');

test('applies discounts before tax and keeps the invoice total aligned with line totals', () => {
  const totals = calculateInvoiceTotals(
    [{ productId: 1, quantity: 1, rate: 100 }],
    18,
    10,
    0
  );

  assert.equal(totals.subtotal, 100);
  assert.equal(totals.discount, 10);
  assert.equal(totals.tax, 16.2);
  assert.equal(totals.total, 106.2);
  assert.equal(totals.items[0].lineTotal, totals.total);
});

test('allocates a percentage discount across lines without losing cents', () => {
  const totals = calculateInvoiceTotals([
    { productId: 1, quantity: 1, rate: 10 },
    { productId: 2, quantity: 1, rate: 20 }
  ], 18, 0, 10);

  assert.equal(totals.subtotal, 30);
  assert.equal(totals.discount, 3);
  assert.equal(totals.tax, 4.86);
  assert.equal(totals.total, 31.86);
  assert.equal(totals.items.reduce((sum, item) => sum + item.lineTotal, 0), totals.total);
});

test('rejects invalid quantities and discounts greater than the subtotal', () => {
  assert.throws(
    () => calculateInvoiceTotals([{ productId: 1, quantity: 0, rate: 10 }]),
    error => error.statusCode === 400
  );
  assert.throws(
    () => calculateInvoiceTotals([{ productId: 1, quantity: 1, rate: 10 }], 18, 10.01),
    error => error.statusCode === 400
  );
});

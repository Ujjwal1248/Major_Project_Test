const assert = require('node:assert/strict');
const test = require('node:test');
const router = require('../routes/inventory-intelligence.routes');
const controller = require('../controllers/inventory-intelligence.controller');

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

test('protects inventory intelligence routes to authenticated admin and staff users', () => {
  const [authenticate, authorize] = router.stack.slice(0, 2).map((layer) => layer.handle);
  const denied = response();
  authenticate({ headers: {} }, denied, () => assert.fail('Missing token must not pass'));
  assert.equal(denied.statusCode, 401);

  const customerDenied = response();
  authorize({ user: { role: 'customer' } }, customerDenied, () => assert.fail('Customer must not pass'));
  assert.equal(customerDenied.statusCode, 403);

  for (const role of ['admin', 'staff']) {
    let passed = false;
    authorize({ user: { role } }, response(), () => { passed = true; });
    assert.equal(passed, true);
  }
});

test('rejects invalid aging, alert, and date-range filters before querying inventory', async () => {
  const res = response();
  await controller.getInventoryIntelligence({
    query: { bucket_first: '60', bucket_second: '30', bucket_third: '90' }
  }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.payload.message, /filters/);

  const invalidDate = response();
  await controller.getInventoryIntelligence({ query: { from: '2026-02-30' } }, invalidDate);
  assert.equal(invalidDate.statusCode, 400);
});

test('requires a valid reason and positive integer quantity for actual wastage', async () => {
  const res = response();
  await controller.recordBatchWastage({
    params: { batchId: '4' },
    body: { quantity: 0, reason: 'Expired' }
  }, res);
  assert.equal(res.statusCode, 400);
});

test('validates return lines before opening a database transaction', async () => {
  const res = response();
  await controller.createInvoiceReturn({
    params: { invoiceId: '5' },
    body: { items: [{ invoice_item_id: 8, quantity: 1 }] }
  }, res);
  assert.equal(res.statusCode, 400);
});

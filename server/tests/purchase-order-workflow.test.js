const assert = require('node:assert/strict');
const test = require('node:test');
const {
  getPurchaseOrderTransition,
  isValidReceiptQuantity,
  getReceivedOrderStatus
} = require('../utils/purchase-order-workflow');

test('enforces draft, pending, approved, and cancellation transitions', () => {
  assert.equal(getPurchaseOrderTransition('draft', 'submit'), 'pending');
  assert.equal(getPurchaseOrderTransition('pending', 'approve'), 'approved');
  assert.equal(getPurchaseOrderTransition('approved', 'cancel'), 'cancelled');
  assert.equal(getPurchaseOrderTransition('partially_received', 'cancel'), null);
  assert.equal(getPurchaseOrderTransition('draft', 'approve'), null);
});

test('validates partial receipt quantities against the remaining line amount', () => {
  assert.equal(isValidReceiptQuantity(10, 4, 6), true);
  assert.equal(isValidReceiptQuantity(10, 4, 7), false);
  assert.equal(isValidReceiptQuantity(10, 4, 0), false);
  assert.equal(isValidReceiptQuantity(10, 4, 1.5), false);
});

test('marks an order received only after every line has arrived', () => {
  assert.equal(getReceivedOrderStatus([
    { quantity: 5, received_quantity: 5 },
    { quantity: 3, received_quantity: 2 }
  ]), 'partially_received');
  assert.equal(getReceivedOrderStatus([
    { quantity: 5, received_quantity: 5 },
    { quantity: 3, received_quantity: 3 }
  ]), 'received');
});

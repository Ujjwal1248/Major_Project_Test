const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const {
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature
} = require('../utils/razorpay-signature');

test('accepts a valid Razorpay checkout signature', () => {
  const orderId = 'order_test_123';
  const paymentId = 'pay_test_456';
  const secret = 'test-secret';
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  assert.equal(verifyRazorpaySignature({ orderId, paymentId, signature, secret }), true);
});

test('validates webhook signatures against the exact raw request body', () => {
  const body = Buffer.from('{"event":"payment.captured"}');
  const secret = 'webhook-secret';
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  assert.equal(verifyRazorpayWebhookSignature({ body, signature, secret }), true);
  assert.equal(verifyRazorpayWebhookSignature({
    body: Buffer.from('{"event":"payment.failed"}'),
    signature,
    secret
  }), false);
});

test('rejects altered, malformed, or incomplete Razorpay signatures', () => {
  assert.equal(verifyRazorpaySignature({
    orderId: 'order_test_123',
    paymentId: 'pay_test_456',
    signature: '0'.repeat(64),
    secret: 'test-secret'
  }), false);
  assert.equal(verifyRazorpaySignature({
    orderId: 'order_test_123',
    paymentId: 'pay_test_456',
    signature: 'not-a-signature',
    secret: 'test-secret'
  }), false);
  assert.equal(verifyRazorpaySignature({
    orderId: 'order_test_123',
    paymentId: 'pay_test_456',
    signature: '',
    secret: 'test-secret'
  }), false);
});

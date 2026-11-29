const assert = require('node:assert/strict');
const test = require('node:test');
const { updateProductStock } = require('../controllers/product.controller');

const invoke = async (id, body) => {
  const response = {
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
  };
  await updateProductStock({ params: { id }, body }, response);
  return response;
};

test('requires a non-negative integer stock quantity', async () => {
  const response = await invoke('12', { stock_quantity: 2.5, expected_stock: 3 });

  assert.equal(response.statusCode, 400);
  assert.match(response.payload.message, /non-negative integer/);
});

test('requires the expected current quantity for stale-write protection', async () => {
  const response = await invoke('12', { stock_quantity: 8 });

  assert.equal(response.statusCode, 400);
  assert.match(response.payload.message, /expected_stock/);
});

test('rejects stock quantities outside the PostgreSQL integer range', async () => {
  const response = await invoke('12', {
    stock_quantity: 2147483648,
    expected_stock: 3
  });

  assert.equal(response.statusCode, 400);
});

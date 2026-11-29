const assert = require('node:assert/strict');
const test = require('node:test');
const bcrypt = require('bcrypt');
const pool = require('../db/db');
const { changePassword } = require('../controllers/auth.controller');

const invoke = async (currentPassword, newPassword) => {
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
  await changePassword(
    { user: { id: 7 }, body: { currentPassword, newPassword } },
    response
  );
  return response;
};

test('changes password only after verifying the current password', async () => {
  const originalQuery = pool.query;
  const originalCompare = bcrypt.compare;
  const originalHash = bcrypt.hash;
  const queries = [];

  pool.query = async (query, params) => {
    queries.push({ query, params });
    if (query.startsWith('SELECT')) return { rows: [{ password_hash: 'old-hash' }] };
    return { rows: [], rowCount: 1 };
  };
  bcrypt.compare = async password => password === 'Current123';
  bcrypt.hash = async password => `hashed:${password}`;

  try {
    const success = await invoke('Current123', 'NewPassword123');
    assert.equal(success.statusCode, 200);
    assert.equal(success.payload.success, true);
    assert.equal(queries[1].params[0], 'hashed:NewPassword123');

    queries.length = 0;
    const rejected = await invoke('WrongPassword123', 'NewPassword123');
    assert.equal(rejected.statusCode, 400);
    assert.match(rejected.payload.message, /Current password is incorrect/);
    assert.equal(queries.some(({ query }) => query.startsWith('UPDATE')), false);

    queries.length = 0;
    const unchanged = await invoke('Current123', 'Current123');
    assert.equal(unchanged.statusCode, 400);
    assert.match(unchanged.payload.message, /different from your current password/);
    assert.equal(queries.some(({ query }) => query.startsWith('UPDATE')), false);
  } finally {
    pool.query = originalQuery;
    bcrypt.compare = originalCompare;
    bcrypt.hash = originalHash;
  }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const healthRoutes = require('../routes/health.routes');

test('GET /health returns a lightweight server status without database access', async (t) => {
  const app = express();
  app.use('/health', healthRoutes);
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/health`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', service: 'orvix-server' });

  const headResponse = await fetch(`http://127.0.0.1:${port}/health`, { method: 'HEAD' });
  assert.equal(headResponse.status, 200);
});

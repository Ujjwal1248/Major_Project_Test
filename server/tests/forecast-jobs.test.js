const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../db/db');
const {
  createForecastJob,
  getForecastJob
} = require('../controllers/forecast-jobs.controller');

const invoke = async (body) => {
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
  await createForecastJob({ body, user: { id: 1 } }, response);
  return response;
};

test('rejects unsupported forecast periods before queueing', async () => {
  const response = await invoke({ horizon_days: 10 });

  assert.equal(response.statusCode, 400);
  assert.match(response.payload.message, /7, 15, 30, or 90/);
});

test('rejects invalid product identifiers before queueing', async () => {
  const response = await invoke({ horizon_days: 30, product_id: 'not-an-id' });

  assert.equal(response.statusCode, 400);
  assert.match(response.payload.message, /positive integer/);
});

test('requires explicit confirmation before full retraining', async () => {
  const response = await invoke({ horizon_days: 30, full_retrain: true });

  assert.equal(response.statusCode, 400);
  assert.match(response.payload.message, /explicit confirmation/);
});

test('job polling avoids loading completed forecast series unless requested', async () => {
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (query) => {
    statements.push(query);
    if (query.includes('FROM forecast_jobs')) {
      return {
        rows: [{
          id: 8,
          status: 'completed',
          progress: 100,
          horizon_days: 30,
          started_at: null
        }]
      };
    }
    throw new Error('Forecast results should not be loaded during status polling');
  };
  const response = {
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

  try {
    await getForecastJob({ params: { jobId: '8' }, query: {} }, response);
    assert.equal(response.statusCode, undefined);
    assert.equal(response.payload.job.id, 8);
    assert.deepEqual(response.payload.forecasts, []);
    assert.equal(statements.length, 1);
  } finally {
    pool.query = originalQuery;
  }
});

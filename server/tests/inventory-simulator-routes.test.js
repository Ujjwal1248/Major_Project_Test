const assert = require('node:assert/strict');
const test = require('node:test');
const router = require('../routes/inventory-simulator.routes');
const controller = require('../controllers/inventory-simulator.controller');
const { explainInventoryScenario } = require('../services/business-assistant.service');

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

test('protects simulator routes to authenticated admin users', () => {
  const [authenticate, authorize] = router.stack.slice(0, 2).map((layer) => layer.handle);
  const denied = response();
  authenticate({ headers: {} }, denied, () => assert.fail('Missing token must not pass'));
  assert.equal(denied.statusCode, 401);

  for (const role of ['staff', 'customer']) {
    let passed = false;
    authorize({ user: { role } }, response(), () => { passed = true; });
    assert.equal(passed, false);
  }
  let adminPassed = false;
  authorize({ user: { role: 'admin' } }, response(), () => { adminPassed = true; });
  assert.equal(adminPassed, true);
});

test('accepts only bounded simulator controls and unique product identifiers', () => {
  assert.deepEqual(
    controller.parseConfiguration({
      product_ids: [3, '4'],
      horizon_days: '14',
      demand_change_percent: -20,
      delivery_delay_days: 5,
      additional_order_quantity: 12
    }),
    {
      product_ids: [3, 4],
      horizon_days: 14,
      demand_change_percent: -20,
      delivery_delay_days: 5,
      additional_order_quantity: 12
    }
  );
  assert.equal(controller.parseConfiguration({
    product_ids: [3, 3],
    horizon_days: 7
  }), null);
  assert.equal(controller.parseConfiguration({
    product_ids: [3],
    horizon_days: 10
  }), null);
  assert.equal(controller.parseConfiguration({
    product_ids: [3],
    horizon_days: 7,
    demand_change_percent: -101
  }), null);
});

test('rejects invalid simulation inputs before contacting the ML service', async () => {
  const res = response();
  await controller.simulate({
    body: { product_ids: [], horizon_days: 30 }
  }, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.payload.message, /valid products/);
});

test('AI explanation sends only calculated summaries to the configured Groq provider', async () => {
  const previous = {
    provider: process.env.AI_PROVIDER,
    apiKey: process.env.AI_API_KEY,
    model: process.env.AI_MODEL
  };
  const originalFetch = global.fetch;
  let prompt = '';
  process.env.AI_PROVIDER = 'groq';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_MODEL = 'test-model';
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
    const request = JSON.parse(options.body);
    prompt = request.messages.map((message) => message.content).join('\n');
    return {
      ok: true,
      async json() {
        return { choices: [{ message: { content: 'Demand pressure increases stockout risk.' } }] };
      }
    };
  };

  try {
    const response = await explainInventoryScenario({
      horizon_days: 7,
      assumptions: { demand_change_percent: 20 },
      summary: { baseline: { revenue: 10 }, scenario: { revenue: 12 } },
      products: [{
        product_name: 'Tea',
        category: 'Grocery',
        baseline: { stockout_days: 0, timeline: [{ date: 'omitted' }] },
        scenario: { stockout_days: 1, timeline: [{ date: 'omitted' }] },
        difference: { stockout_days: 1 }
      }]
    });

    assert.equal(response.provider, 'groq');
    assert.equal(response.explanation, 'Demand pressure increases stockout risk.');
    assert.match(prompt, /"revenue":12/);
    assert.doesNotMatch(prompt, /omitted/);
  } finally {
    global.fetch = originalFetch;
    if (previous.provider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = previous.provider;
    if (previous.apiKey === undefined) delete process.env.AI_API_KEY;
    else process.env.AI_API_KEY = previous.apiKey;
    if (previous.model === undefined) delete process.env.AI_MODEL;
    else process.env.AI_MODEL = previous.model;
  }
});

const assert = require('node:assert/strict');
const test = require('node:test');
const { saveOccasion } = require('../controllers/occasion.controller');

const invoke = async body => {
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
  await saveOccasion({ body }, response);
  return response;
};

test('rejects invalid event impact windows', async () => {
  const response = await invoke({
    name: 'Local sale',
    occasionDate: '2026-11-20',
    categories: ['Grocery'],
    preEventDays: 91,
    postEventDays: 7
  });

  assert.equal(response.statusCode, 400);
});

test('rejects impossible event dates', async () => {
  const response = await invoke({
    name: 'Local sale',
    occasionDate: '2026-02-31',
    categories: [],
    preEventDays: 7,
    postEventDays: 7
  });

  assert.equal(response.statusCode, 400);
});

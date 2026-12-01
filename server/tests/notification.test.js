const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const test = require('node:test');
const pool = require('../db/db');
const notificationRoutes = require('../routes/notification.routes');
const { createNotification } = require('../utils/notification.helper');
const {
  acknowledge,
  addRecipient,
  discoverTelegramChats,
  retryDelivery,
  sendTestEmail,
  snooze,
  updateSettings
} = require('../controllers/notification.controller');
const {
  formatLocalDateTime,
  inQuietHours,
  recordEvent,
  processDeliveryQueue
} = require('../services/notification-worker');
const {
  getProviderStatus,
  buildDailyDigest,
  listTelegramChats,
  renderDigestEmail,
  renderDigestText,
  renderDigestTelegram,
  renderNotificationEmail,
  sendEmail,
  sendTelegramMessage
} = require('../services/notification.service');

const invoke = async (handler, req) => {
  let statusCode = 200;
  let responseBody;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    }
  };
  await handler(req, res);
  return { statusCode, body: responseBody };
};

const saveEnvironment = (names) => Object.fromEntries(
  names.map((name) => [name, process.env[name]])
);

const restoreEnvironment = (values) => {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};

test('formats scheduled dates in the configured timezone', () => {
  assert.deepEqual(
    formatLocalDateTime(new Date('2026-01-01T04:30:00.000Z'), 'America/Los_Angeles'),
    { date: '2025-12-31', time: '20:30' }
  );
  assert.deepEqual(
    formatLocalDateTime(new Date('2026-01-01T20:30:00.000Z'), 'Asia/Kolkata'),
    { date: '2026-01-02', time: '02:00' }
  );
});

test('Telegram event alerts queue only for an explicitly opted-in chat', async () => {
  const originalQuery = pool.query;
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  let preferences = {
    email_enabled: false,
    telegram_enabled: true,
    telegram_chat_id: '123456789',
    telegram_opt_in_at: null,
    alert_categories: { critical_stock: true },
    delivery_modes: { critical_stock: 'instant' },
    timezone: 'UTC',
    quiet_hours_start: null,
    quiet_hours_end: null,
    max_notifications_per_day: 10,
    reminder_interval_hours: 24
  };
  const insertedAttempts = [];
  pool.query = async (sql, values = []) => {
    if (sql.includes('INSERT INTO notification_events')) {
      return { rows: [{ id: 51, category: 'critical_stock', snoozed_until: null }] };
    }
    if (sql.includes('SELECT * FROM notification_preferences')) return { rows: [preferences] };
    if (sql.includes('SET last_notified_at')) return { rows: [{ id: 51 }] };
    if (sql.includes('COUNT(DISTINCT event_id)')) return { rows: [{ total: 0 }] };
    if (sql.includes('INSERT INTO notification_delivery_attempts')) {
      insertedAttempts.push({ sql, values });
      return { rows: [] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  try {
    const alert = {
      shopId: 7,
      category: 'critical_stock',
      priority: 'critical',
      title: 'Stockout',
      message: 'Restock now.',
      deduplicationKey: 'critical_stock:product:8',
      productId: 8
    };
    await recordEvent(alert);
    assert.equal(insertedAttempts.length, 0);

    preferences = { ...preferences, telegram_opt_in_at: new Date().toISOString() };
    await recordEvent({ ...alert, deduplicationKey: 'critical_stock:product:9' });
    assert.equal(insertedAttempts.length, 1);
    assert.match(insertedAttempts[0].sql, /'telegram', 'telegram_bot'/);
    assert.equal(insertedAttempts[0].values[3], '123456789');
  } finally {
    pool.query = originalQuery;
    restoreEnvironment(oldEnvironment);
  }
});

test('Telegram chat discovery returns deduplicated chat metadata without message content', async () => {
  const originalFetch = global.fetch;
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  global.fetch = async (url) => {
    assert.match(url, /\/getUpdates$/);
    return {
      ok: true,
      json: async () => ({
        ok: true,
        result: [
          { message: { text: 'private message', chat: { id: 123, first_name: 'Shop Owner', type: 'private' } } },
          { message: { text: 'another secret', chat: { id: 123, first_name: 'Shop Owner', type: 'private' } } },
          { message: { text: 'group content', chat: { id: -45, title: 'Inventory Team', type: 'group' } } }
        ]
      })
    };
  };
  try {
    const chats = await listTelegramChats();
    assert.deepEqual(chats, [
      { chatId: '123', label: 'Shop Owner' },
      { chatId: '-45', label: 'Inventory Team' }
    ]);

    const response = await invoke(discoverTelegramChats, {});
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.chats, chats);
    assert.doesNotMatch(JSON.stringify(response.body), /private message|another secret|group content|test-token/);
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(oldEnvironment);
  }
});

test('Telegram chat discovery reports missing configuration and provider errors safely', async () => {
  const originalFetch = global.fetch;
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  delete process.env.TELEGRAM_ENABLED;
  delete process.env.TELEGRAM_BOT_TOKEN;
  try {
    await assert.rejects(listTelegramChats, { code: 'TELEGRAM_PROVIDER_NOT_CONFIGURED' });

    process.env.TELEGRAM_ENABLED = 'true';
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    global.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({ ok: false, error_code: 409, description: 'private provider detail' })
    });
    await assert.rejects(listTelegramChats, (error) => {
      assert.equal(error.statusCode, 502);
      assert.equal(error.code, 'TELEGRAM_HTTP_409');
      assert.doesNotMatch(error.message, /private provider detail|test-token/);
      return true;
    });

    global.fetch = async () => { throw new Error('request failed for bot token test-token'); };
    await assert.rejects(listTelegramChats, (error) => {
      assert.equal(error.statusCode, 502);
      assert.equal(error.code, 'TELEGRAM_NETWORK_ERROR');
      assert.doesNotMatch(error.message, /test-token/);
      return true;
    });
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(oldEnvironment);
  }
});

test('quiet hours use the configured local time and disabled settings stay inactive', () => {
  const minuteOfDay = (time) => {
    const [hour, minute] = time.split(':').map(Number);
    return hour * 60 + minute;
  };
  const timeAt = (minutes) => {
    const wrapped = (minutes + 1440) % 1440;
    return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
  };
  const current = minuteOfDay(formatLocalDateTime(new Date(), 'UTC').time);
  assert.equal(inQuietHours({
    quiet_hours_start: timeAt(current - 1),
    quiet_hours_end: timeAt(current + 1)
  }, 'UTC'), true);
  assert.equal(inQuietHours({
    quiet_hours_start: null,
    quiet_hours_end: null
  }, 'UTC'), false);
});

test('daily digest reuses stock recommendations and includes expiry and purchasing sections', async () => {
  const statements = [];
  const client = {
    query: async (sql) => {
      statements.push(sql);
      if (sql.includes('FROM products p')) {
        return {
          rows: [{
            id: 8,
            name: 'Widget',
            sku: 'W-8',
            stock_quantity: '1',
            reorder_level: '2',
            cost_price: '10.00',
            recent_daily: '0',
            previous_daily: '0',
            incoming_quantity: '0',
            lead_time_days: 7,
            forecast_daily_values: []
          }]
        };
      }
      if (sql.includes('FROM inventory_batches')) {
        return {
          rows: [{
            batch_id: 17,
            product_id: 8,
            product_name: 'Widget',
            expiry_date: '2026-03-15',
            quantity_remaining: 3,
            unit_cost: 10
          }]
        };
      }
      if (sql.includes('FROM purchase_orders')) {
        return {
          rows: [
            { id: 4, supplier_name: 'Supplier A', status: 'approved', expected_delivery_date: '2026-03-09' },
            { id: 5, supplier_name: 'Supplier B', status: 'pending', expected_delivery_date: '2026-03-12' }
          ]
        };
      }
      throw new Error(`Unexpected digest query: ${sql}`);
    }
  };
  const digest = await buildDailyDigest(
    client,
    7,
    { stock: true, expiry: true, deliveries: true, purchase_orders: true, stock_value: true },
    '2026-03-10'
  );
  assert.equal(digest.localDate, '2026-03-10');
  assert.equal(digest.stockProducts[0].reorder_quantity, 1);
  assert.equal(digest.stockValue, '10.00');
  assert.equal(digest.expiryBatches.length, 1);
  assert.equal(digest.overdueOrders.length, 1);
  assert.equal(digest.pendingOrders.length, 2);
  assert.equal(statements.length, 3);
});

test('daily report template lists pending purchase orders', () => {
  const email = renderDigestEmail({
    shopName: 'Test Shop',
    digest: {
      localDate: '2026-03-10',
      sections: {
        stock: false,
        expiry: false,
        deliveries: false,
        purchase_orders: true
      },
      stockProducts: [],
      stockValue: 'Not included',
      expiryBatches: [],
      overdueOrders: [],
      pendingOrders: [{
        id: 5,
        supplier_name: 'Supplier B',
        status: 'pending',
        expected_delivery_date: '2026-03-12'
      }]
    }
  });
  assert.match(email.html, /PO #5 from Supplier B — pending, expected 2026-03-12/);
});

test('Telegram daily digest text includes enabled stock, expiry, and purchasing sections', () => {
  const text = renderDigestText({
    shopName: 'Test Shop',
    digest: {
      localDate: '2026-03-10',
      sections: {
        stock: true,
        stock_value: true,
        expiry: true,
        deliveries: true,
        purchase_orders: true
      },
      stockProducts: [{
        name: 'Widget',
        sku: 'W-8',
        stock_quantity: 1,
        reorder_level: 2,
        reorder_quantity: 5
      }],
      stockValue: '10.00',
      expiryBatches: [{
        product_name: 'Widget',
        quantity_remaining: 3,
        expiry_date: '2026-03-15'
      }],
      overdueOrders: [{
        id: 4,
        supplier_name: 'Supplier A',
        expected_delivery_date: '2026-03-09'
      }],
      pendingOrders: [{
        id: 5,
        supplier_name: 'Supplier B',
        status: 'pending',
        expected_delivery_date: '2026-03-12'
      }]
    }
  });
  assert.match(text, /suggested reorder 5/);
  assert.match(text, /Expiry risks \(1 batches\)/);
  assert.match(text, /PO #4 from Supplier A/);
  assert.match(text, /PO #5 from Supplier B/);
  assert.match(text, /Estimated stock value: 10\.00/);
});

test('Telegram daily digest uses a compact aligned summary instead of 60-row spam', () => {
  const oldFrontendUrl = process.env.FRONTEND_URL;
  process.env.FRONTEND_URL = 'https://orvix.example.com';
  const rendered = renderDigestTelegram({
    shopName: 'Test Shop',
    digest: {
      localDate: '2026-03-10',
      sections: {
        stock: true,
        stock_value: true,
        expiry: true,
        deliveries: true,
        purchase_orders: true
      },
      stockProducts: [
        { name: 'Out of Stock', sku: 'OS-1', stock_quantity: 0, reorder_level: 10, reorder_quantity: 15 },
        { name: 'Low Stock', sku: 'LS-1', stock_quantity: 3, reorder_level: 10, reorder_quantity: 8 },
        ...Array.from({ length: 58 }, (_, index) => ({
          name: `Product ${index}`,
          stock_quantity: 0,
          reorder_level: 10,
          reorder_quantity: 0
        }))
      ],
      stockValue: '125.50',
      expiryBatches: [{ product_name: 'Medicine', quantity_remaining: 2, expiry_date: '2026-03-15' }],
      overdueOrders: [{ id: 4, supplier_name: 'Supplier A', expected_delivery_date: '2026-03-09' }],
      pendingOrders: [{ id: 5, supplier_name: 'Supplier B', status: 'pending' }]
    }
  });
  assert.match(rendered.text, /STOCKOUT \(1\)/);
  assert.match(rendered.text, /LOW STOCK \(1\)/);
  assert.match(rendered.text, /Out of Stock/);
  assert.match(rendered.text, /Low Stock/);
  assert.doesNotMatch(rendered.text, /Product 57/);
  assert.match(rendered.text, /Attention needed: 2 products/);
  assert.equal(rendered.replyMarkup, null);
  if (oldFrontendUrl === undefined) delete process.env.FRONTEND_URL;
  else process.env.FRONTEND_URL = oldFrontendUrl;
});

test('adding an email recipient activates it immediately without provider credentials', async () => {
  const originalQuery = pool.query;
  const oldEnvironment = saveEnvironment(['EMAIL_PROVIDER', 'SMTP_USER', 'SMTP_PASS']);
  process.env.EMAIL_PROVIDER = 'gmail';
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;

  let inserted;
  let duplicateActive = false;
  pool.query = async (sql, values = []) => {
    if (sql.includes('SELECT id, name FROM shop_details')) {
      return { rows: [{ id: 7, name: 'Test Shop' }] };
    }
    if (sql.includes('INSERT INTO notification_recipients')) {
      assert.match(sql, /VALUES \(\$1, \$2, TRUE, CURRENT_TIMESTAMP, \$3\)/);
      if (duplicateActive) return { rows: [] };
      inserted = {
        id: 19,
        shop_id: values[0],
        email: values[1],
        added_by: values[2],
        is_verified: true
      };
      return { rows: [inserted] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    const response = await invoke(addRecipient, {
      body: { email: ' Owner@Example.com ' },
      user: { id: 3 }
    });
    assert.equal(response.statusCode, 201);
    assert.equal(inserted.email, 'owner@example.com');
    assert.equal(inserted.is_verified, true);
    assert.equal(inserted.added_by, 3);
    assert.equal(response.body.is_verified, true);
    assert.equal('verification_code' in response.body, false);

    duplicateActive = true;
    const duplicate = await invoke(addRecipient, {
      body: { email: 'owner@example.com' },
      user: { id: 3 }
    });
    assert.equal(duplicate.statusCode, 409);
    assert.match(duplicate.body.message, /already active/i);
  } finally {
    pool.query = originalQuery;
    restoreEnvironment(oldEnvironment);
  }
});

test('instant event delivery queues only active recipients', async () => {
  const originalQuery = pool.query;
  const insertedAttempts = [];
  const event = {
    id: 41,
    category: 'critical_stock',
    deduplication_key: 'critical_stock:product:8',
    snoozed_until: null
  };
  const preferences = {
    email_enabled: true,
    telegram_enabled: false,
    alert_categories: { critical_stock: true },
    delivery_modes: { critical_stock: 'instant' },
    timezone: 'UTC',
    quiet_hours_start: null,
    quiet_hours_end: null,
    max_notifications_per_day: 10,
    reminder_interval_hours: 24
  };
  pool.query = async (sql, values = []) => {
    if (sql.includes('INSERT INTO notification_events')) return { rows: [event] };
    if (sql.includes('SELECT * FROM notification_preferences')) return { rows: [preferences] };
    if (sql.includes('SET last_notified_at')) return { rows: [{ id: event.id }] };
    if (sql.includes('COUNT(DISTINCT event_id)')) return { rows: [{ total: 0 }] };
    if (sql.includes('FROM notification_recipients')) {
      assert.match(sql, /is_verified = TRUE/);
      return {
        rows: [
          { id: 2, email: 'verified@example.com' },
          { id: 3, email: 'also-verified@example.com' }
        ]
      };
    }
    if (sql.includes('INSERT INTO notification_delivery_attempts')) {
      insertedAttempts.push(values);
      return { rows: [] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    await recordEvent({
      shopId: 7,
      category: 'critical_stock',
      priority: 'critical',
      title: 'Stockout',
      message: 'Restock now.',
      deduplicationKey: event.deduplication_key,
      productId: 8
    });
    assert.equal(insertedAttempts.length, 2);
    assert.deepEqual(insertedAttempts.map((attempt) => attempt[5]), [
      'verified@example.com',
      'also-verified@example.com'
    ]);
  } finally {
    pool.query = originalQuery;
  }
});

test('legacy sales notifications also create deduplicated Notification Center events', async () => {
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (sql, values = []) => {
    statements.push({ sql, values });
    if (sql.includes('INSERT INTO notifications')) return { rows: [] };
    if (sql.includes('SELECT id FROM shop_details')) return { rows: [{ id: 7 }] };
    if (sql.includes('INSERT INTO notification_events')) {
      return { rows: [{ id: 43, category: 'low_stock', deduplication_key: values[1] }] };
    }
    if (sql.includes('SELECT * FROM notification_preferences')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };
  try {
    await createNotification('Low stock', 'staff', {
      category: 'low_stock',
      priority: 'warning',
      title: 'Low stock: Widget',
      deduplicationKey: 'low_stock:product:8',
      productId: 8,
      metadata: { stock_quantity: 2 }
    });
    assert.equal(statements.some(({ sql }) => sql.includes('INSERT INTO notifications')), true);
    const eventInsert = statements.find(({ sql }) => sql.includes('INSERT INTO notification_events'));
    assert.equal(eventInsert.values[0], 7);
    assert.equal(eventInsert.values[1], 'low_stock:product:8');
    assert.equal(eventInsert.values[6], 8);
  } finally {
    pool.query = originalQuery;
  }
});

test('active event deduplication avoids another dispatch before the reminder interval', async () => {
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (sql) => {
    statements.push(sql);
    if (sql.includes('INSERT INTO notification_events')) {
      return {
        rows: [{
          id: 42,
          category: 'critical_stock',
          deduplication_key: 'critical_stock:product:8',
          snoozed_until: null
        }]
      };
    }
    if (sql.includes('SELECT * FROM notification_preferences')) {
      return {
        rows: [{
          email_enabled: true,
          telegram_enabled: false,
          alert_categories: { critical_stock: true },
          delivery_modes: { critical_stock: 'instant' },
          timezone: 'UTC',
          quiet_hours_start: null,
          quiet_hours_end: null,
          reminder_interval_hours: 24
        }]
      };
    }
    if (sql.includes('SET last_notified_at')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };
  try {
    await recordEvent({
      shopId: 7,
      category: 'critical_stock',
      priority: 'critical',
      title: 'Stockout',
      message: 'Restock now.',
      deduplicationKey: 'critical_stock:product:8',
      productId: 8
    });
    assert.match(statements[0], /ON CONFLICT \(shop_id, deduplication_key\)/);
    assert.equal(statements.some((sql) => sql.includes('INSERT INTO notification_delivery_attempts')), false);
  } finally {
    pool.query = originalQuery;
  }
});

test('delivery failures use bounded retries and demo mode never calls a provider', async () => {
  const originalQuery = pool.query;
  const oldEnvironment = saveEnvironment([
    'NOTIFICATIONS_DEMO_MODE',
    'EMAIL_PROVIDER',
    'SMTP_USER',
    'SMTP_PASS'
  ]);
  process.env.EMAIL_PROVIDER = 'gmail';
  delete process.env.NOTIFICATIONS_DEMO_MODE;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;

  const updates = [];
  let claimCount = 0;
  pool.query = async (sql, values = []) => {
    if (sql.includes('WITH due AS')) {
      claimCount += 1;
      return claimCount === 1
        ? {
            rows: [{
              id: 91,
              shop_id: 7,
              channel: 'email',
              attempt_count: 2,
              max_attempts: 5,
              payload: { kind: 'test_email' },
              recipient_address: 'verified@example.com'
            }]
          }
        : { rows: [] };
    }
    if (sql.includes('SELECT * FROM notification_preferences')) {
      return { rows: [{ demo_mode: false }] };
    }
    if (sql.includes('SET status = $2')) {
      updates.push(values);
      return { rows: [] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    await processDeliveryQueue();
    assert.equal(updates[0][1], 'retrying');
    assert.equal(updates[0][2], 2);
    assert.match(updates[0][3], /^EMAIL_PROVIDER_NOT_CONFIGURED:/);

    const demoUpdates = [];
    claimCount = 0;
    pool.query = async (sql, values = []) => {
      if (sql.includes('WITH due AS')) {
        claimCount += 1;
        return claimCount === 1
          ? {
              rows: [{
                id: 92,
                shop_id: 7,
                channel: 'email',
                attempt_count: 2,
                max_attempts: 5,
                payload: { kind: 'test_email' },
                recipient_address: 'verified@example.com'
              }]
            }
          : { rows: [] };
      }
      if (sql.includes('SELECT * FROM notification_preferences')) {
        return { rows: [{ demo_mode: true }] };
      }
      if (sql.includes("SET status = 'simulated'")) {
        demoUpdates.push(values);
        return { rows: [] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    };
    await processDeliveryQueue();
    assert.equal(demoUpdates.length, 1);
  } finally {
    pool.query = originalQuery;
    restoreEnvironment(oldEnvironment);
  }
});

test('staff cannot change recipient settings and event actions include shop scope', async (context) => {
  const originalQuery = pool.query;
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'notification-test-secret';
  let observedUpdate;
  pool.query = async (sql, values = []) => {
    if (sql.includes('SELECT id, name FROM shop_details')) {
      return { rows: [{ id: 7, name: 'Test Shop' }] };
    }
    if (sql.includes('UPDATE notification_events')) {
      observedUpdate = { sql, values };
      return { rows: [] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  const app = express();
  app.use(express.json());
  app.use('/api/notifications', notificationRoutes);
  const server = app.listen(0);
  context.after(() => new Promise((resolve, reject) => {
    server.closeAllConnections?.();
    server.close((error) => error ? reject(error) : resolve());
  }));
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const staffToken = jwt.sign({ id: 5, role: 'staff' }, process.env.JWT_SECRET);
    const denied = await fetch(`http://127.0.0.1:${server.address().port}/api/notifications/settings`, {
      headers: { Authorization: `Bearer ${staffToken}` }
    });
    assert.equal(denied.status, 403);

    const adminToken = jwt.sign({ id: 3, role: 'admin' }, process.env.JWT_SECRET);
    const action = await fetch(`http://127.0.0.1:${server.address().port}/api/notifications/30/read`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(action.status, 404);
    assert.match(observedUpdate.sql, /WHERE id = \$1 AND shop_id = \$2/);
    assert.deepEqual(observedUpdate.values, [30, 7]);
  } finally {
    pool.query = originalQuery;
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  }
});

test('acknowledgement and snooze updates persist the actor and selected duration', async () => {
  const originalQuery = pool.query;
  const updates = [];
  pool.query = async (sql, values = []) => {
    if (sql.includes('SELECT id, name FROM shop_details')) {
      return { rows: [{ id: 7, name: 'Test Shop' }] };
    }
    if (sql.includes('UPDATE notification_events')) {
      updates.push({ sql, values });
      return { rows: [{ id: Number(values[0]), status: 'active' }] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  try {
    const acknowledged = await invoke(acknowledge, {
      params: { id: '31' },
      user: { id: 9 }
    });
    assert.equal(acknowledged.statusCode, 200);
    assert.match(updates[0].sql, /acknowledged_by = \$3/);
    assert.deepEqual(updates[0].values, [31, 7, 9]);

    const snoozed = await invoke(snooze, {
      params: { id: '31' },
      body: { minutes: 240 }
    });
    assert.equal(snoozed.statusCode, 200);
    assert.match(updates[1].sql, /snoozed_until = CURRENT_TIMESTAMP/);
    assert.deepEqual(updates[1].values, [31, 7, 240]);
  } finally {
    pool.query = originalQuery;
  }
});

test('Telegram opt-out clears consent and disables automated sending', async () => {
  const originalQuery = pool.query;
  const existing = {
    telegram_enabled: true,
    telegram_chat_id: '123456789',
    telegram_opt_in_at: new Date().toISOString(),
    report_sections: {},
    alert_categories: {},
    delivery_modes: {},
    category_thresholds: {}
  };
  let updateValues;
  pool.query = async (sql, values = []) => {
    if (sql.includes('SELECT id, name FROM shop_details')) {
      return { rows: [{ id: 7, name: 'Test Shop' }] };
    }
    if (sql.includes('INSERT INTO notification_preferences')) return { rows: [] };
    if (sql.includes('SELECT * FROM notification_preferences')) return { rows: [existing] };
    if (sql.includes('UPDATE notification_preferences SET')) {
      updateValues = values;
      return { rows: [{ telegram_enabled: values[1] }] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  try {
    const response = await invoke(updateSettings, {
      body: { telegram_opt_in: false },
      user: { id: 3 }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(updateValues[1], false);
    assert.equal(updateValues[15], null);
  } finally {
    pool.query = originalQuery;
  }
});

test('retired WhatsApp delivery attempts cannot be retried as another channel', async () => {
  const originalQuery = pool.query;
  let observedQuery;
  pool.query = async (sql) => {
    if (sql.includes('SELECT id, name FROM shop_details')) {
      return { rows: [{ id: 7, name: 'Test Shop' }] };
    }
    observedQuery = sql;
    return { rows: [] };
  };
  try {
    const response = await invoke(retryDelivery, { params: { id: '52' } });
    assert.equal(response.statusCode, 404);
    assert.match(observedQuery, /d\.channel IN \('email', 'telegram'\)/);
  } finally {
    pool.query = originalQuery;
  }
});

test('provider status is free-first and email templates escape user data and use the configured origin', () => {
  const oldEnvironment = saveEnvironment([
    'EMAIL_PROVIDER',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_FROM',
    'RESEND_API_KEY',
    'RESEND_FROM_EMAIL',
    'FRONTEND_URL',
    'TELEGRAM_ENABLED',
    'TELEGRAM_BOT_TOKEN'
  ]);
  delete process.env.EMAIL_PROVIDER;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  process.env.RESEND_API_KEY = 'optional-resend-key';
  process.env.RESEND_FROM_EMAIL = 'notifications@example.com';
  process.env.FRONTEND_URL = 'https://shop.example/path/ignored';
  try {
    assert.equal(getProviderStatus().provider, 'gmail');
    assert.equal(getProviderStatus().configured, false);
    assert.equal(getProviderStatus().telegramConfigured, false);
    process.env.TELEGRAM_ENABLED = 'true';
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    assert.equal(getProviderStatus().telegramConfigured, true);
    process.env.EMAIL_PROVIDER = 'resend';
    assert.equal(getProviderStatus().configured, true);
    const email = renderNotificationEmail({
      shopName: '<Shop>',
      event: {
        title: '<script>alert(1)</script>',
        message: 'Low stock',
        priority: 'warning',
        product_id: 8,
        product_name: '<Widget>',
        sku: 'A&B'
      }
    });

    assert.match(email.html, /https:\/\/shop\.example\/products\?search=/);
    assert.doesNotMatch(email.html, /<script>/);
    assert.match(email.html, /&lt;Widget&gt;/);
  } finally {
    restoreEnvironment(oldEnvironment);
  }
});

test('Gmail SMTP retries the alternate port and returns a safe timeout code', async () => {
  const originalCreateTransport = nodemailer.createTransport;
  const oldEnvironment = saveEnvironment([
    'EMAIL_PROVIDER',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_FROM'
  ]);
  process.env.EMAIL_PROVIDER = 'gmail';
  process.env.SMTP_HOST = 'smtp.gmail.com';
  process.env.SMTP_PORT = '465';
  process.env.SMTP_SECURE = 'true';
  process.env.SMTP_USER = 'sender@example.com';
  process.env.SMTP_PASS = 'test-app-password';
  process.env.SMTP_FROM = 'sender@example.com';

  const ports = [];
  nodemailer.createTransport = (options) => {
    ports.push(options.port);
    return {
      sendMail: async () => {
        if (options.port === 465) {
          throw Object.assign(new Error('network timeout'), { code: 'ETIMEDOUT' });
        }
        return { messageId: 'gmail-test-message' };
      }
    };
  };
  try {
    const success = await sendEmail({
      to: 'recipient@example.com',
      subject: 'Test',
      text: 'Test',
      html: '<p>Test</p>'
    });
    assert.equal(success.provider, 'gmail');
    assert.equal(success.messageId, 'gmail-test-message');
    assert.deepEqual(ports, [465, 587]);
  } finally {
    nodemailer.createTransport = originalCreateTransport;
    restoreEnvironment(oldEnvironment);
  }
});

test('Gmail SMTP uses Resend fallback only when explicitly configured', async () => {
  const originalCreateTransport = nodemailer.createTransport;
  const originalFetch = global.fetch;
  const oldEnvironment = saveEnvironment([
    'EMAIL_PROVIDER',
    'EMAIL_FALLBACK_PROVIDER',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_FROM',
    'RESEND_API_KEY',
    'RESEND_FROM_EMAIL'
  ]);
  process.env.EMAIL_PROVIDER = 'gmail';
  delete process.env.EMAIL_FALLBACK_PROVIDER;
  process.env.SMTP_HOST = 'smtp.gmail.com';
  process.env.SMTP_PORT = '465';
  process.env.SMTP_SECURE = 'true';
  process.env.SMTP_USER = 'sender@example.com';
  process.env.SMTP_PASS = 'test-app-password';
  process.env.SMTP_FROM = 'sender@example.com';

  nodemailer.createTransport = () => ({
    sendMail: async () => {
      throw Object.assign(new Error('network timeout'), { code: 'ETIMEDOUT' });
    }
  });
  let resendRequests = 0;
  global.fetch = async () => {
    resendRequests += 1;
    return {
      ok: true,
      json: async () => ({ id: 'resend-fallback-test' })
    };
  };

  try {
    await assert.rejects(
      sendEmail({
        to: 'recipient@example.com',
        subject: 'Test',
        text: 'Test',
        html: '<p>Test</p>'
      }),
      (error) => error.code === 'ETIMEDOUT'
    );
    assert.equal(resendRequests, 0);

    process.env.EMAIL_FALLBACK_PROVIDER = 'resend';
    process.env.RESEND_API_KEY = 'resend-test-key';
    process.env.RESEND_FROM_EMAIL = 'notifications@example.com';
    const fallback = await sendEmail({
      to: 'recipient@example.com',
      subject: 'Test',
      text: 'Test',
      html: '<p>Test</p>'
    });
    assert.equal(fallback.provider, 'resend_fallback');
    assert.equal(fallback.messageId, 'resend-fallback-test');
    assert.equal(resendRequests, 1);
  } finally {
    nodemailer.createTransport = originalCreateTransport;
    global.fetch = originalFetch;
    restoreEnvironment(oldEnvironment);
  }
});

test('Telegram delivery calls the Bot API only when explicitly enabled', async () => {
  const originalFetch = global.fetch;
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  const requests = [];
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 43 } })
    };
  };
  try {
    const result = await sendTelegramMessage({ chatId: '123456789', text: 'Test alert' });
    assert.equal(result.provider, 'telegram_bot');
    assert.equal(result.messageId, '43');
    assert.match(requests[0].url, /\/sendMessage$/);
    assert.deepEqual(JSON.parse(requests[0].options.body), {
      chat_id: '123456789',
      text: 'Test alert',
      disable_web_page_preview: true
    });

    process.env.TELEGRAM_ENABLED = 'false';
    await assert.rejects(
      sendTelegramMessage({ chatId: '123456789', text: 'Test alert' }),
      { code: 'TELEGRAM_PROVIDER_NOT_CONFIGURED' }
    );
    assert.equal(requests.length, 1);

    process.env.TELEGRAM_ENABLED = 'true';
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: false, error_code: 400, description: 'private provider detail' })
    });
    await assert.rejects(
      sendTelegramMessage({ chatId: '123456789', text: 'Test alert' }),
      { code: 'TELEGRAM_HTTP_400', message: 'Telegram Bot API rejected the message request.' }
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(oldEnvironment);
  }
});

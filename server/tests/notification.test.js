const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const test = require('node:test');
const pool = require('../db/db');
const notificationRoutes = require('../routes/notification.routes');
const { createNotification } = require('../utils/notification.helper');
const {
  acknowledge,
  addRecipient,
  snooze,
  updateSettings,
  verifyRecipient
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
  renderDigestEmail,
  renderNotificationEmail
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

test('demo recipient verification is simulated and still requires the emailed code', async () => {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const oldEnvironment = saveEnvironment([
    'NOTIFICATIONS_DEMO_MODE',
    'EMAIL_PROVIDER',
    'SMTP_USER',
    'SMTP_PASS'
  ]);
  process.env.NOTIFICATIONS_DEMO_MODE = 'false';
  process.env.EMAIL_PROVIDER = 'gmail';
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;

  let recipient;
  let sendAttempts = 0;
  pool.query = async (sql, values = []) => {
    if (sql.includes('SELECT id, name FROM shop_details')) {
      return { rows: [{ id: 7, name: 'Test Shop' }] };
    }
    if (sql.includes('INSERT INTO notification_preferences')) return { rows: [] };
    if (sql.includes('SELECT * FROM notification_preferences')) {
      return { rows: [{ demo_mode: true }] };
    }
    if (sql.includes('INSERT INTO notification_recipients')) {
      recipient = {
        id: 19,
        shop_id: values[0],
        email: values[1],
        verification_token_hash: values[2],
        verification_attempts: 0,
        verification_expires_at: new Date(Date.now() + 60_000),
        is_verified: false
      };
      return { rows: [{ id: recipient.id, email: recipient.email }] };
    }
    sendAttempts += 1;
    throw new Error(`Unexpected database query: ${sql}`);
  };
  pool.connect = async () => ({
    query: async (sql, values = []) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('SELECT * FROM notification_recipients')) {
        assert.deepEqual(values, [recipient.id, 7]);
        return { rows: [recipient] };
      }
      if (sql.includes('SET is_verified = TRUE')) {
        recipient.is_verified = true;
        return { rows: [] };
      }
      throw new Error(`Unexpected client query: ${sql}`);
    },
    release() {}
  });

  try {
    const added = await invoke(addRecipient, {
      body: { email: ' Owner@Example.com ' },
      user: { id: 3 }
    });
    assert.equal(added.statusCode, 201);
    assert.equal(added.body.simulated, true);
    assert.equal(added.body.verification_code.length, 8);
    assert.equal(recipient.email, 'owner@example.com');
    assert.equal(recipient.is_verified, false);

    const verified = await invoke(verifyRecipient, {
      params: { id: String(recipient.id) },
      body: { code: added.body.verification_code }
    });
    assert.equal(verified.statusCode, 200);
    assert.equal(recipient.is_verified, true);
    assert.equal(sendAttempts, 0);
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
    restoreEnvironment(oldEnvironment);
  }
});

test('instant event delivery queues only verified recipients', async () => {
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
    whatsapp_enabled: false,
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
          whatsapp_enabled: false,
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

test('explicit WhatsApp opt-out clears consent and disables automated sending', async () => {
  const originalQuery = pool.query;
  const existing = {
    whatsapp_enabled: true,
    whatsapp_number: '+15551234567',
    whatsapp_opt_in_at: new Date().toISOString(),
    whatsapp_verified_at: new Date().toISOString(),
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
      return { rows: [{ whatsapp_enabled: values[1] }] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  try {
    const response = await invoke(updateSettings, {
      body: { whatsapp_opt_in: false },
      user: { id: 3 }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(updateValues[1], false);
    assert.equal(updateValues[15], null);
    assert.equal(updateValues[16], null);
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
    'FRONTEND_URL'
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

const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const test = require('node:test');
const pool = require('../db/db');
const notificationRoutes = require('../routes/notification.routes');
const { createNotification } = require('../utils/notification.helper');
const {
  acknowledge,
  discoverTelegramChats,
  retryDelivery,
  sendDailyReportNow,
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
  renderDigestTelegram,
  renderTelegramAlert,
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

test('startup applies only the current Telegram notification migrations', async () => {
  const originalQuery = pool.query;
  const migrations = [];
  pool.query = async (sql) => {
    migrations.push(sql);
    return { rows: [] };
  };
  try {
    await pool.ensureNotificationSystemTables();
    assert.equal(migrations.length, 3);
    assert.doesNotMatch(migrations[0], /email_enabled|notification_recipients/);
    assert.match(migrations[2], /DROP COLUMN IF EXISTS email_enabled/);
    assert.match(migrations[2], /recipient_address = 'removed'/);
  } finally {
    pool.query = originalQuery;
  }
});

test('Telegram event alerts queue only for an explicitly opted-in chat', async () => {
  const originalQuery = pool.query;
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  let preferences = {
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

test('Telegram daily digest includes details for enabled stock, expiry, and purchasing sections', () => {
  const { text } = renderDigestTelegram({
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
        batch_id: 17,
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
  assert.match(text, /STOCK\/MIN REORDER/);
  assert.match(text, /Widget {15}W-8 {14}1\/ {4}2 {7}5/);
  assert.match(text, /EXPIRY RISKS \(1\)/);
  assert.match(text, /batch 17 · 3 units · 2026-03-15/);
  assert.match(text, /PO #4 · Supplier A · due 2026-03-09/);
  assert.match(text, /PO #5 · Supplier B · pending · due 2026-03-12/);
  assert.match(text, /Stock value: 10\.00/);
  assert.doesNotMatch(text, /reply_markup/);
});

test('Telegram daily digest uses a compact aligned summary instead of 60-row spam', () => {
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
        { name: 'Overstocked', sku: 'OS-2', stock_quantity: 80, reorder_level: 10, reorder_quantity: 0, excess_quantity: 45 },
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
  assert.match(rendered.text, /Products needing action: 3/);
  assert.match(rendered.text, /POTENTIAL OVERSTOCK \(1\)/);
  assert.match(rendered.text, /45 excess units/);
  assert.match(rendered.text, /EXPIRY RISKS \(1\)/);
  assert.match(rendered.text, /OVERDUE DELIVERIES \(1\)/);
  assert.match(rendered.text, /PENDING PURCHASE ORDERS \(1\)/);
  assert.doesNotMatch(rendered.text, /reply_markup/);
});

test('instant event delivery queues only to the opted-in Telegram chat', async () => {
  const originalQuery = pool.query;
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'telegram-test-token';
  const insertedAttempts = [];
  const event = {
    id: 41,
    category: 'critical_stock',
    deduplication_key: 'critical_stock:product:8',
    snoozed_until: null
  };
  const preferences = {
    telegram_enabled: true,
    telegram_chat_id: '123456789',
    telegram_opt_in_at: new Date().toISOString(),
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
    assert.equal(insertedAttempts.length, 1);
    assert.equal(insertedAttempts[0][3], '123456789');
  } finally {
    pool.query = originalQuery;
    restoreEnvironment(oldEnvironment);
  }
});

test('manual daily reports queue only for the opted-in Telegram chat', async () => {
  const originalQuery = pool.query;
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'telegram-test-token';
  const preferences = {
    telegram_enabled: true,
    telegram_chat_id: '123456789',
    telegram_opt_in_at: new Date().toISOString(),
    demo_mode: false,
    timezone: 'Asia/Kolkata'
  };
  let inserted;
  pool.query = async (sql, values = []) => {
    if (sql.includes('SELECT id, name FROM shop_details')) {
      return { rows: [{ id: 7, name: 'Test Shop' }] };
    }
    if (sql.includes('INSERT INTO notification_preferences')) return { rows: [] };
    if (sql.includes('SELECT * FROM notification_preferences')) return { rows: [preferences] };
    if (sql.includes('INSERT INTO notification_delivery_attempts')) {
      inserted = { sql, values };
      return { rows: [] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  try {
    const response = await invoke(sendDailyReportNow, {});
    assert.equal(response.statusCode, 202);
    assert.equal(response.body.queued, 1);
    assert.match(inserted.sql, /'telegram', 'telegram_bot'/);
    assert.equal(inserted.values[2], '123456789');
    assert.equal(JSON.parse(inserted.values[4]).kind, 'manual_digest');
  } finally {
    pool.query = originalQuery;
    restoreEnvironment(oldEnvironment);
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
  const oldEnvironment = saveEnvironment(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN']);
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'telegram-test-token';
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
          telegram_enabled: true,
          telegram_chat_id: '123456789',
          telegram_opt_in_at: new Date().toISOString(),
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
    restoreEnvironment(oldEnvironment);
  }
});

test('notification queue prevents overlapping processors and quickly recovers stale claims', async () => {
  const originalQuery = pool.query;
  let releaseClaim;
  let claimCount = 0;
  const pendingClaim = new Promise((resolve) => {
    releaseClaim = resolve;
  });
  pool.query = async (sql) => {
    if (!sql.includes('WITH due AS')) throw new Error(`Unexpected query: ${sql}`);
    claimCount += 1;
    assert.match(sql, /INTERVAL '1 minute'/);
    await pendingClaim;
    return { rows: [] };
  };

  try {
    const activeProcessor = processDeliveryQueue();
    await processDeliveryQueue();
    assert.equal(claimCount, 1);
    releaseClaim();
    await activeProcessor;
  } finally {
    releaseClaim();
    pool.query = originalQuery;
  }
});

test('durable Telegram queue sends claimed messages and records provider acceptance', async () => {
  const originalQuery = pool.query;
  const originalFetch = global.fetch;
  const oldEnvironment = saveEnvironment([
    'NOTIFICATIONS_DEMO_MODE',
    'TELEGRAM_ENABLED',
    'TELEGRAM_BOT_TOKEN'
  ]);
  delete process.env.NOTIFICATIONS_DEMO_MODE;
  process.env.TELEGRAM_ENABLED = 'true';
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  let claimCount = 0;
  let sentValues;
  const requests = [];
  pool.query = async (sql, values = []) => {
    if (sql.includes('WITH due AS')) {
      claimCount += 1;
      return claimCount === 1
        ? {
            rows: [{
              id: 101,
              shop_id: 7,
              channel: 'telegram',
              status: 'retrying',
              attempt_count: 1,
              max_attempts: 5,
              payload: { kind: 'test_telegram' },
              recipient_address: '123456789'
            }]
          }
        : { rows: [] };
    }
    if (sql.includes('SELECT * FROM notification_preferences')) {
      return {
        rows: [{
          telegram_enabled: true,
          telegram_chat_id: '123456789',
          telegram_opt_in_at: '2026-03-10T00:00:00.000Z',
          demo_mode: false
        }]
      };
    }
    if (sql.includes("SET status = 'sent'")) {
      sentValues = values;
      return { rows: [] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 51 } })
    };
  };

  try {
    await processDeliveryQueue();
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/sendMessage$/);
    assert.deepEqual(sentValues, [101, 'telegram_bot', '51']);
    assert.equal(claimCount, 2);
  } finally {
    pool.query = originalQuery;
    global.fetch = originalFetch;
    restoreEnvironment(oldEnvironment);
  }
});

test('legacy email attempts are retired and demo mode never calls Telegram', async () => {
  const originalQuery = pool.query;
  const oldEnvironment = saveEnvironment(['NOTIFICATIONS_DEMO_MODE']);
  delete process.env.NOTIFICATIONS_DEMO_MODE;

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
              payload: { kind: 'event' },
              recipient_address: 'removed'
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
    assert.equal(updates[0][1], 'failed');
    assert.match(updates[0][3], /^RETIRED_DELIVERY_CHANNEL:/);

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
                channel: 'telegram',
                attempt_count: 2,
                max_attempts: 5,
                payload: { kind: 'test_telegram' },
                recipient_address: '123456789'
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

test('settings remain admin-only, retired email routes are absent, and event actions include shop scope', async (context) => {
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
    const retiredEmail = await fetch(`http://127.0.0.1:${server.address().port}/api/notifications/test-email`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(retiredEmail.status, 404);
    const retiredRecipients = await fetch(`http://127.0.0.1:${server.address().port}/api/notifications/recipients`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email: 'owner@example.com' })
    });
    assert.equal(retiredRecipients.status, 404);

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
    assert.match(updates[0].sql, /acknowledged_by = COALESCE\(acknowledged_by, \$3\)/);
    assert.match(updates[0].sql, /acknowledged_at = COALESCE\(acknowledged_at, CURRENT_TIMESTAMP\)/);
    assert.match(updates[0].sql, /is_read = TRUE/);
    assert.match(updates[0].sql, /status <> 'resolved'/);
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
    assert.equal(updateValues[0], false);
    assert.equal(updateValues[14], null);
  } finally {
    pool.query = originalQuery;
  }
});

test('email settings cannot be re-enabled through the legacy API payload', async () => {
  const response = await invoke(updateSettings, {
    body: { email_enabled: true },
    user: { id: 3 }
  });
  assert.equal(response.statusCode, 400);
  assert.match(response.body.message, /Email notifications are no longer supported/);
});

test('only Telegram delivery attempts can be retried', async () => {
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
    assert.match(observedQuery, /d\.channel = 'telegram'/);
  } finally {
    pool.query = originalQuery;
  }
});

test('Telegram provider status and alert formatting are safe', () => {
  const oldEnvironment = saveEnvironment([
    'TELEGRAM_ENABLED',
    'TELEGRAM_BOT_TOKEN'
  ]);
  delete process.env.TELEGRAM_ENABLED;
  delete process.env.TELEGRAM_BOT_TOKEN;
  try {
    assert.equal(getProviderStatus().telegramConfigured, false);
    process.env.TELEGRAM_ENABLED = 'true';
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    assert.equal(getProviderStatus().telegramConfigured, true);
    const alert = renderTelegramAlert({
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
    assert.doesNotMatch(alert.text, /<script>/);
    assert.match(alert.text, /&lt;Widget&gt;/);
    assert.match(alert.text, /&lt;Shop&gt;/);
  } finally {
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

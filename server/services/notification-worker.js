const pool = require('../db/db');
const logger = require('../utils/logger');
const {
  buildDailyDigest,
  getProviderStatus,
  renderDigestEmail,
  renderDigestText,
  renderDigestTelegram,
  renderNotificationEmail,
  renderTelegramAlert,
  sendEmail,
  sendTelegramMessage
} = require('./notification.service');

const WORKER_NAME = 'orvix-notifications';
const MAX_RETRY_DELAY_MINUTES = 360;
const DEFAULT_CATEGORIES = {
  critical_stock: true,
  low_stock: true,
  expiry: true,
  overstock: true,
  overdue_delivery: true,
  purchase_order: true,
  reorder: true,
  demand_spike: false
};
const DEFAULT_DELIVERY_MODES = {
  critical_stock: 'instant',
  low_stock: 'daily',
  expiry: 'instant',
  overstock: 'daily',
  overdue_delivery: 'instant',
  purchase_order: 'instant',
  reorder: 'daily',
  demand_spike: 'instant'
};

const formatLocalDateTime = (date, timezone) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`
  };
};

const inQuietHours = (preferences, timezone) => {
  if (!preferences.quiet_hours_start || !preferences.quiet_hours_end) return false;
  const currentTime = formatLocalDateTime(new Date(), timezone).time;
  const start = String(preferences.quiet_hours_start).slice(0, 5);
  const end = String(preferences.quiet_hours_end).slice(0, 5);
  return start <= end
    ? currentTime >= start && currentTime < end
    : currentTime >= start || currentTime < end;
};

const getSingleShop = async () => {
  const result = await pool.query('SELECT id, name FROM shop_details ORDER BY id LIMIT 1');
  return result.rows[0] || null;
};

const getPreferences = async (shopId) => {
  const result = await pool.query(
    'SELECT * FROM notification_preferences WHERE shop_id = $1',
    [shopId]
  );
  return result.rows[0] || null;
};

const getEventForDelivery = async (eventId) => {
  const result = await pool.query(
    `SELECT e.*, p.name AS product_name, p.sku,
            p.stock_quantity, p.reorder_level,
            b.expiry_date, b.id AS current_batch_id,
            po.supplier_name, po.expected_delivery_date, po.status AS purchase_order_status
     FROM notification_events e
     LEFT JOIN products p ON p.id = e.product_id
     LEFT JOIN inventory_batches b ON b.id = e.batch_id
     LEFT JOIN purchase_orders po ON po.id = e.purchase_order_id
     WHERE e.id = $1`,
    [eventId]
  );
  return result.rows[0] || null;
};

const queueForEvent = async (event, preferences, shopId) => {
  const categorySettings = { ...DEFAULT_CATEGORIES, ...(preferences.alert_categories || {}) };
  const deliveryModes = { ...DEFAULT_DELIVERY_MODES, ...(preferences.delivery_modes || {}) };
  if (
    !categorySettings[event.category]
    || deliveryModes[event.category] !== 'instant'
    || inQuietHours(preferences, preferences.timezone)
    || (event.snoozed_until && new Date(event.snoozed_until) > new Date())
  ) return;
  const isDemo = preferences.demo_mode || process.env.NOTIFICATIONS_DEMO_MODE === 'true';
  const maxPerDay = Number(preferences.max_notifications_per_day || 10);
  const count = await pool.query(
    `SELECT COUNT(DISTINCT event_id)::integer AS total
     FROM notification_delivery_attempts
     WHERE shop_id = $1 AND event_id IS NOT NULL AND created_at >= CURRENT_DATE
       AND status IN ('queued', 'retrying', 'sent', 'delivered', 'simulated')`,
    [shopId]
  );
  if (Number(count.rows[0].total) >= maxPerDay) return;

  if (preferences.email_enabled) {
    const recipients = await pool.query(
      'SELECT id, email FROM notification_recipients WHERE shop_id = $1 AND is_verified = TRUE ORDER BY id',
      [shopId]
    );
    for (const recipient of recipients.rows) {
      await pool.query(
        `INSERT INTO notification_delivery_attempts
         (shop_id, event_id, recipient_id, channel, provider, status, recipient_address, payload)
         VALUES ($1, $2, $3, 'email', $4, $5, $6, $7::jsonb)`,
        [
          shopId,
          event.id,
          recipient.id,
          getProviderStatus().provider,
          isDemo ? 'simulated' : 'queued',
          recipient.email,
          JSON.stringify({ kind: 'event' })
        ]
      );
    }
  }

  if (
    preferences.telegram_enabled
    && preferences.telegram_chat_id
    && preferences.telegram_opt_in_at
    && (getProviderStatus().telegramConfigured || isDemo)
  ) {
    await pool.query(
      `INSERT INTO notification_delivery_attempts
       (shop_id, event_id, channel, provider, status, recipient_address, payload)
       VALUES ($1, $2, 'telegram', 'telegram_bot', $3, $4, $5::jsonb)`,
      [
        shopId,
        event.id,
        isDemo ? 'simulated' : 'queued',
        preferences.telegram_chat_id,
        JSON.stringify({ kind: 'event' })
      ]
    );
  }
};

const recordEvent = async ({
  shopId,
  category,
  priority,
  title,
  message,
  deduplicationKey,
  productId = null,
  batchId = null,
  purchaseOrderId = null,
  metadata = {}
}) => {
  const inserted = await pool.query(
    `INSERT INTO notification_events
       (shop_id, deduplication_key, category, priority, title, message,
        product_id, batch_id, purchase_order_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     ON CONFLICT (shop_id, deduplication_key)
       WHERE status IN ('active', 'restock_ordered')
     DO UPDATE SET
       category = EXCLUDED.category,
       priority = EXCLUDED.priority,
       title = EXCLUDED.title,
       message = EXCLUDED.message,
       product_id = EXCLUDED.product_id,
       batch_id = EXCLUDED.batch_id,
       purchase_order_id = EXCLUDED.purchase_order_id,
       metadata = EXCLUDED.metadata,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *, (xmax = 0) AS was_created`,
    [
      shopId,
      deduplicationKey,
      category,
      priority,
      title,
      message,
      productId,
      batchId,
      purchaseOrderId,
      JSON.stringify(metadata)
    ]
  );
  const event = inserted.rows[0];
  const preferences = await getPreferences(shopId);
  if (!preferences) return event;

  const reminderHours = Number(preferences.reminder_interval_hours || 24);
  const deliveryModes = { ...DEFAULT_DELIVERY_MODES, ...(preferences.delivery_modes || {}) };
  const isDemo = preferences.demo_mode || process.env.NOTIFICATIONS_DEMO_MODE === 'true';
  const telegramReady = preferences.telegram_enabled
    && preferences.telegram_chat_id
    && preferences.telegram_opt_in_at
    && (getProviderStatus().telegramConfigured || isDemo);
  const dispatchable = (preferences.email_enabled || telegramReady)
    && !inQuietHours(preferences, preferences.timezone)
    && !(event.snoozed_until && new Date(event.snoozed_until) > new Date())
    && deliveryModes[category] === 'instant'
    && ({ ...DEFAULT_CATEGORIES, ...(preferences.alert_categories || {}) })[category];
  if (!dispatchable) return event;
  const reminder = await pool.query(
    `UPDATE notification_events
     SET last_notified_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND (last_notified_at IS NULL
         OR last_notified_at <= CURRENT_TIMESTAMP - ($2::text || ' hours')::interval)
     RETURNING id`,
    [event.id, reminderHours]
  );
  if (reminder.rows.length) await queueForEvent(event, preferences, shopId);
  return event;
};

const resolveMissingEvents = async (shopId, category, activeKeys) => {
  await pool.query(
    `UPDATE notification_events
     SET status = 'resolved', updated_at = CURRENT_TIMESTAMP
     WHERE shop_id = $1 AND category = ANY($2::text[])
       AND status IN ('active', 'restock_ordered')
       AND NOT (deduplication_key = ANY($3::text[]))`,
    [shopId, category, activeKeys]
  );
};

const scanInventoryAlerts = async () => {
  const shop = await getSingleShop();
  if (!shop) return;
  const preferences = await getPreferences(shop.id);
  if (!preferences) return;
  const sections = {
    stock: true,
    expiry: true,
    deliveries: true,
    purchase_orders: true,
    stock_value: true
  };
  const digest = await buildDailyDigest(
    pool,
    shop.id,
    sections,
    formatLocalDateTime(new Date(), preferences.timezone).date,
    preferences.category_thresholds || {}
  );
  const stockKeys = [];
  const thresholds = preferences.category_thresholds || {};
  const criticalStockAtOrBelow = Number(thresholds.critical_stock?.stock_at_or_below ?? 0);
  const minExcessUnits = Number(thresholds.overstock?.min_excess_units ?? 1);
  for (const product of digest.allStockProducts) {
    const productId = Number(product.id);
    if (Number(product.reorder_quantity) > 0) {
      stockKeys.push(`reorder:product:${productId}`);
    }
    if (Number(product.stock_quantity) <= criticalStockAtOrBelow) {
      const key = `critical_stock:product:${productId}`;
      stockKeys.push(key);
      await recordEvent({
        shopId: shop.id,
        category: 'critical_stock',
        priority: 'critical',
        title: `Stockout risk: ${product.name}`,
        message: `${product.name} is out of stock. Restock as soon as possible.`,
        deduplicationKey: key,
        productId,
        metadata: {
          stock_quantity: Number(product.stock_quantity),
          reorder_level: Number(product.reorder_level),
          reorder_quantity: Number(product.reorder_quantity)
        }
      });
    } else if (product.low_stock) {
      const key = `low_stock:product:${productId}`;
      stockKeys.push(key);
      await recordEvent({
        shopId: shop.id,
        category: 'low_stock',
        priority: 'warning',
        title: `Low stock: ${product.name}`,
        message: `${product.name} is at or near its reorder level.`,
        deduplicationKey: key,
        productId,
        metadata: {
          stock_quantity: Number(product.stock_quantity),
          reorder_level: Number(product.reorder_level),
          reorder_quantity: Number(product.reorder_quantity)
        }
      });
    } else if (Number(product.excess_quantity) >= minExcessUnits) {
      const key = `overstock:product:${productId}`;
      stockKeys.push(key);
      await recordEvent({
        shopId: shop.id,
        category: 'overstock',
        priority: 'info',
        title: `Potential overstock: ${product.name}`,
        message: `${product.excess_quantity} units may be excess based on the existing replenishment recommendation.`,
        deduplicationKey: key,
        productId,
        metadata: {
          stock_quantity: Number(product.stock_quantity),
          reorder_level: Number(product.reorder_level),
          excess_quantity: Number(product.excess_quantity)
        }
      });
    }
  }
  const demandMultiplier = Number(thresholds.demand_spike?.multiplier ?? 2);
  const demandSpikes = await pool.query(
    `SELECT p.id, p.name, p.sku, recent.recent_daily, recent.previous_daily
     FROM products p
     JOIN LATERAL (
       SELECT
         COALESCE(SUM(s.quantity) FILTER (WHERE s.sale_date >= CURRENT_TIMESTAMP - INTERVAL '30 days'), 0) / 30.0 AS recent_daily,
         COALESCE(SUM(s.quantity) FILTER (
           WHERE s.sale_date >= CURRENT_TIMESTAMP - INTERVAL '90 days'
             AND s.sale_date < CURRENT_TIMESTAMP - INTERVAL '30 days'
         ), 0) / 60.0 AS previous_daily
       FROM sales s WHERE s.product_id = p.id
     ) recent ON TRUE
     WHERE p.is_active = TRUE AND recent.previous_daily > 0
       AND recent.recent_daily >= recent.previous_daily * $1`,
    [demandMultiplier]
  );
  for (const product of demandSpikes.rows) {
    const productId = Number(product.id);
    if (preferences.alert_categories?.demand_spike === false) continue;
    const key = `demand_spike:product:${productId}`;
    stockKeys.push(key);
    await recordEvent({
      shopId: shop.id,
      category: 'demand_spike',
      priority: 'warning',
      title: `Demand increase: ${product.name}`,
      message: `Recent daily sales are at least ${demandMultiplier} times the previous period's rate.`,
      deduplicationKey: key,
      productId,
      metadata: {
        recent_daily: Number(product.recent_daily),
        previous_daily: Number(product.previous_daily),
        multiplier: demandMultiplier
      }
    });
  }
  await resolveMissingEvents(
    shop.id,
    ['critical_stock', 'low_stock', 'overstock', 'demand_spike', 'reorder'],
    stockKeys
  );

  const expiry = await pool.query(
    `SELECT b.id, b.product_id, b.expiry_date, b.quantity_remaining, p.name
     FROM inventory_batches b JOIN products p ON p.id = b.product_id
     WHERE b.quantity_remaining > 0
       AND b.expiry_date <= CURRENT_DATE + ($1::text || ' days')::interval
     ORDER BY b.expiry_date, b.id`,
    [Number(thresholds.expiry?.days ?? 30)]
  );
  const expiryKeys = [];
  for (const batch of expiry.rows) {
    const expired = String(batch.expiry_date).slice(0, 10) < new Date().toISOString().slice(0, 10);
    const key = `expiry:batch:${batch.id}`;
    expiryKeys.push(key);
    await recordEvent({
      shopId: shop.id,
      category: 'expiry',
      priority: expired ? 'critical' : 'warning',
      title: `${expired ? 'Expired batch' : 'Near-expiry batch'}: ${batch.name}`,
      message: `${batch.quantity_remaining} units in batch ${batch.id} expire on ${String(batch.expiry_date).slice(0, 10)}.`,
      deduplicationKey: key,
      productId: Number(batch.product_id),
      batchId: Number(batch.id),
      metadata: {
        expiry_date: String(batch.expiry_date).slice(0, 10),
        quantity_remaining: Number(batch.quantity_remaining)
      }
    });
  }
  await resolveMissingEvents(shop.id, ['expiry'], expiryKeys);

  const orders = await pool.query(
    `SELECT id, supplier_name, expected_delivery_date
     FROM purchase_orders
     WHERE status IN ('pending', 'approved', 'partially_received')
       AND expected_delivery_date < CURRENT_DATE - ($1::text || ' days')::interval`,
    [Number(thresholds.overdue_delivery?.grace_days ?? 0)]
  );
  const overdueKeys = [];
  for (const order of orders.rows) {
    const key = `overdue_delivery:purchase_order:${order.id}`;
    overdueKeys.push(key);
    await recordEvent({
      shopId: shop.id,
      category: 'overdue_delivery',
      priority: 'warning',
      title: `Overdue delivery: PO #${order.id}`,
      message: `Delivery from ${order.supplier_name} was expected on ${String(order.expected_delivery_date).slice(0, 10)}.`,
      deduplicationKey: key,
      purchaseOrderId: Number(order.id),
      metadata: {
        supplier_name: order.supplier_name,
        expected_delivery_date: String(order.expected_delivery_date).slice(0, 10)
      }
    });
  }
  await resolveMissingEvents(shop.id, ['overdue_delivery'], overdueKeys);
};

const queueDailyDigest = async (shop, preferences, localDate, kind = 'daily_digest') => {
  const isDemo = preferences.demo_mode || process.env.NOTIFICATIONS_DEMO_MODE === 'true';
  const recipients = preferences.email_enabled
    ? await pool.query(
      `SELECT id, email FROM notification_recipients
       WHERE shop_id = $1 AND is_verified = TRUE ORDER BY id`,
      [shop.id]
    )
    : { rows: [] };
  const telegramReady = preferences.telegram_enabled
    && preferences.telegram_chat_id
    && preferences.telegram_opt_in_at
    && (getProviderStatus().telegramConfigured || isDemo);
  const total = recipients.rows.length + (telegramReady ? 1 : 0);
  if (!total) {
    return { queued: 0, skipped: 'No active email or opted-in Telegram recipients are configured.' };
  }
  if (isDemo) {
    for (const recipient of recipients.rows) {
      await pool.query(
        `INSERT INTO notification_delivery_attempts
         (shop_id, recipient_id, channel, provider, status, recipient_address, subject, payload)
         VALUES ($1, $2, 'email', $3, 'simulated', $4, $5, $6::jsonb)`,
        [
          shop.id,
          recipient.id,
          getProviderStatus().provider,
          recipient.email,
          `${shop.name} — Daily stock digest`,
          JSON.stringify({ kind, local_date: localDate })
        ]
      );
    }
    if (telegramReady) {
      await pool.query(
        `INSERT INTO notification_delivery_attempts
         (shop_id, channel, provider, status, recipient_address, subject, payload)
         VALUES ($1, 'telegram', 'telegram_bot', 'simulated', $2, $3, $4::jsonb)`,
        [
          shop.id,
          preferences.telegram_chat_id,
          `${shop.name} — Daily stock digest`,
          JSON.stringify({ kind, local_date: localDate })
        ]
      );
    }
    return { queued: total, simulated: true };
  }
  for (const recipient of recipients.rows) {
    await pool.query(
      `INSERT INTO notification_delivery_attempts
       (shop_id, recipient_id, channel, provider, recipient_address, subject, payload)
       VALUES ($1, $2, 'email', $3, $4, $5, $6::jsonb)`,
      [
        shop.id,
        recipient.id,
        getProviderStatus().provider,
        recipient.email,
        `${shop.name} — Daily stock digest`,
        JSON.stringify({ kind, local_date: localDate })
      ]
    );
  }
  if (telegramReady) {
    await pool.query(
      `INSERT INTO notification_delivery_attempts
       (shop_id, channel, provider, recipient_address, subject, payload)
       VALUES ($1, 'telegram', 'telegram_bot', $2, $3, $4::jsonb)`,
      [
        shop.id,
        preferences.telegram_chat_id,
        `${shop.name} — Daily stock digest`,
        JSON.stringify({ kind, local_date: localDate })
      ]
    );
  }
  return { queued: total };
};

const scheduleDailyDigests = async () => {
  const result = await pool.query(
    `SELECT p.*, s.name AS shop_name
     FROM notification_preferences p
     JOIN shop_details s ON s.id = p.shop_id
     WHERE p.daily_report_enabled = TRUE
       AND (p.email_enabled = TRUE OR p.telegram_enabled = TRUE)`
  );
  for (const preferences of result.rows) {
    const local = formatLocalDateTime(new Date(), preferences.timezone);
    if (
      local.time < String(preferences.daily_report_time).slice(0, 5)
      || inQuietHours(preferences, preferences.timezone)
    ) continue;
    const run = await pool.query(
      `INSERT INTO notification_digest_runs (shop_id, local_date, status)
       VALUES ($1, $2, 'running')
       ON CONFLICT (shop_id, local_date) DO NOTHING
       RETURNING id`,
      [preferences.shop_id, local.date]
    );
    if (!run.rows.length) continue;

    try {
      const digest = await buildDailyDigest(
        pool,
        preferences.shop_id,
        preferences.report_sections || {},
        local.date,
        preferences.category_thresholds || {}
      );
      const sections = preferences.report_sections || {};
      const hasActions = (sections.stock && digest.stockProducts.length)
        || (sections.expiry && digest.expiryBatches.length)
        || (sections.deliveries && digest.overdueOrders.length)
        || (sections.purchase_orders && digest.pendingOrders.length);
      if (!preferences.send_when_healthy && !hasActions) {
        await pool.query(
          `UPDATE notification_digest_runs
           SET status = 'skipped', completed_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [run.rows[0].id]
        );
        continue;
      }
      const queued = await queueDailyDigest(
        { id: preferences.shop_id, name: preferences.shop_name },
        preferences,
        local.date
      );
      await pool.query(
        `UPDATE notification_digest_runs
         SET status = $2, completed_at = CURRENT_TIMESTAMP, safe_error = $3
         WHERE id = $1`,
        [
          run.rows[0].id,
          queued.queued ? 'queued' : 'skipped',
          queued.skipped || null
        ]
      );
    } catch (error) {
      logger.error('Notification digest scheduling failed', {
        shopId: preferences.shop_id,
        errorCode: error.code || 'DIGEST_SCHEDULE_ERROR'
      });
      await pool.query(
        `UPDATE notification_digest_runs
         SET status = 'failed', completed_at = CURRENT_TIMESTAMP,
             safe_error = 'Digest scheduling failed'
         WHERE id = $1`,
        [run.rows[0].id]
      );
    }
  }
};

const claimDelivery = async () => {
  const result = await pool.query(
    `WITH due AS (
       SELECT id FROM notification_delivery_attempts
       WHERE status IN ('queued', 'retrying')
         AND next_attempt_at <= CURRENT_TIMESTAMP
       ORDER BY next_attempt_at, created_at
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE notification_delivery_attempts d
     SET status = 'retrying',
         attempt_count = attempt_count + 1,
         next_attempt_at = CURRENT_TIMESTAMP + INTERVAL '10 minutes',
         updated_at = CURRENT_TIMESTAMP
     FROM due
     WHERE d.id = due.id
     RETURNING d.*`
  );
  return result.rows[0] || null;
};

const processDelivery = async (attempt) => {
  if (attempt.status === 'simulated') return;
  if (!['email', 'telegram'].includes(attempt.channel)) {
    const error = new Error('This notification channel is no longer supported.');
    error.code = 'RETIRED_DELIVERY_CHANNEL';
    throw error;
  }
  const preference = await getPreferences(attempt.shop_id);
  if (attempt.channel === 'telegram') {
    const isTest = attempt.payload?.kind === 'test_telegram';
    if (
      !preference?.telegram_opt_in_at
      || preference.telegram_chat_id !== attempt.recipient_address
      || (!isTest && !preference.telegram_enabled)
    ) {
      const error = new Error('Telegram recipient consent is no longer active.');
      error.code = 'TELEGRAM_OPT_IN_REVOKED';
      throw error;
    }
  }
  if (attempt.recipient_id) {
    const recipient = await pool.query(
      'SELECT is_verified FROM notification_recipients WHERE id = $1 AND shop_id = $2',
      [attempt.recipient_id, attempt.shop_id]
    );
    if (!recipient.rows[0]?.is_verified) {
      const error = new Error('Recipient is no longer active.');
      error.code = 'RECIPIENT_NOT_VERIFIED';
      throw error;
    }
  }

  let sendResult;
  if (attempt.payload?.kind === 'test_telegram') {
    sendResult = await sendTelegramMessage({
      chatId: attempt.recipient_address,
      text: 'This is a test notification from your Orvix notification settings.'
    });
  } else if (attempt.payload?.kind === 'test_email') {
    sendResult = await sendEmail({
      to: attempt.recipient_address,
      subject: 'Orvix notification test',
      text: 'This is a test email from your Orvix notification settings.',
      html: '<p>This is a test email from your Orvix notification settings.</p>'
    });
  } else if (attempt.payload?.kind === 'daily_digest' || attempt.payload?.kind === 'manual_digest') {
    const shopResult = await pool.query('SELECT name FROM shop_details WHERE id = $1', [attempt.shop_id]);
    const localDate = attempt.payload.local_date || formatLocalDateTime(new Date(), preference.timezone).date;
    const digest = await buildDailyDigest(
      pool,
      attempt.shop_id,
      preference.report_sections || {},
      localDate,
      preference.category_thresholds || {}
    );
    const shopName = shopResult.rows[0]?.name || 'Orvix';
    sendResult = attempt.channel === 'telegram'
      ? await (async () => {
        const rendered = renderDigestTelegram({ shopName, digest });
        return sendTelegramMessage({
          chatId: attempt.recipient_address,
          text: rendered.text,
          parseMode: 'HTML',
          replyMarkup: rendered.replyMarkup
        });
      })()
      : await sendEmail({
        to: attempt.recipient_address,
        ...renderDigestEmail({ shopName, digest })
      });
  } else if (attempt.payload?.kind === 'event') {
    const event = await getEventForDelivery(attempt.event_id);
    if (!event) {
      const error = new Error('Notification event no longer exists.');
      error.code = 'EVENT_NOT_FOUND';
      throw error;
    }
    const shopResult = await pool.query('SELECT name FROM shop_details WHERE id = $1', [attempt.shop_id]);
    const message = renderNotificationEmail({
      shopName: shopResult.rows[0]?.name || 'Orvix',
      event: { ...event, ...(event.metadata || {}) }
    });
    sendResult = attempt.channel === 'telegram'
      ? await (async () => {
        const rendered = renderTelegramAlert({
          shopName: shopResult.rows[0]?.name || 'Orvix',
          event: { ...event, ...(event.metadata || {}) }
        });
        return sendTelegramMessage({
          chatId: attempt.recipient_address,
          text: rendered.text,
          parseMode: 'HTML',
          replyMarkup: rendered.replyMarkup
        });
      })()
      : await sendEmail({ to: attempt.recipient_address, ...message });
  } else {
    const error = new Error('Unknown notification job type.');
    error.code = 'UNKNOWN_DELIVERY_TYPE';
    throw error;
  }

  await pool.query(
    `UPDATE notification_delivery_attempts
     SET status = 'sent', provider = $2, provider_message_id = $3,
         sent_at = CURRENT_TIMESTAMP, safe_error = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1`,
    [attempt.id, sendResult.provider, sendResult.messageId]
  );
};

const processDeliveryQueue = async (maximum = 25) => {
  for (let index = 0; index < maximum; index += 1) {
    const attempt = await claimDelivery();
    if (!attempt) break;
    const preference = await getPreferences(attempt.shop_id);
    if (preference?.demo_mode || process.env.NOTIFICATIONS_DEMO_MODE === 'true') {
      await pool.query(
        `UPDATE notification_delivery_attempts
         SET status = 'simulated', safe_error = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [attempt.id]
      );
      continue;
    }
    try {
      await processDelivery(attempt);
    } catch (error) {
      const code = String(error.code || 'PROVIDER_ERROR').replace(/[^A-Z0-9_-]/gi, '').slice(0, 80);
      const permanent = [
        'RECIPIENT_NOT_VERIFIED',
        'TELEGRAM_OPT_IN_REVOKED',
        'RETIRED_DELIVERY_CHANNEL',
        'EVENT_NOT_FOUND',
        'UNKNOWN_DELIVERY_TYPE'
      ].includes(code);
      const final = permanent || Number(attempt.attempt_count) >= Number(attempt.max_attempts);
      const delayMinutes = Math.min(
        MAX_RETRY_DELAY_MINUTES,
        2 ** Math.max(0, Number(attempt.attempt_count) - 1)
      );
      await pool.query(
        `UPDATE notification_delivery_attempts
         SET status = $2,
             next_attempt_at = CURRENT_TIMESTAMP + ($3::text || ' minutes')::interval,
             safe_error = $4, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          attempt.id,
          final ? 'failed' : 'retrying',
          delayMinutes,
          `${code}: Delivery failed. Check provider setup and server logs.`
        ]
      );
      logger.warn('Notification delivery attempt failed', {
        attemptId: attempt.id,
        channel: attempt.channel,
        provider: attempt.provider,
        errorCode: code,
        providerErrorCode: code,
        final
      });
    }
  }
};

const runNotificationWorker = async () => {
  await pool.query(
    `INSERT INTO notification_worker_heartbeat (worker_name, last_seen_at)
     VALUES ($1, CURRENT_TIMESTAMP)
     ON CONFLICT (worker_name)
     DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at`,
    [WORKER_NAME]
  );
  await scanInventoryAlerts();
  await scheduleDailyDigests();
  await processDeliveryQueue();
};

module.exports = {
  DEFAULT_CATEGORIES,
  formatLocalDateTime,
  inQuietHours,
  recordEvent,
  runNotificationWorker,
  scanInventoryAlerts,
  scheduleDailyDigests,
  processDeliveryQueue
};

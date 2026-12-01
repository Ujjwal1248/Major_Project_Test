const crypto = require('node:crypto');
const pool = require('../db/db');
const logger = require('../utils/logger');
const { getProviderStatus, sendEmail } = require('../services/notification.service');
const { DEFAULT_CATEGORIES, recordEvent } = require('../services/notification-worker');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CATEGORY_KEYS = Object.keys(DEFAULT_CATEGORIES);
const REPORT_SECTION_KEYS = ['stock', 'expiry', 'deliveries', 'purchase_orders', 'stock_value'];
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const isDateOnly = (value) => DATE_PATTERN.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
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
const DEFAULT_THRESHOLDS = {
  critical_stock: { stock_at_or_below: 0 },
  expiry: { days: 30 },
  overstock: { min_excess_units: 1 },
  overdue_delivery: { grace_days: 0 },
  purchase_order: { notify_status_changes: true },
  demand_spike: { multiplier: 2 }
};

const errorResponse = (res, error, message = 'Notification request failed') => {
  logger.error('Notification request failed', {
    errorCode: error.code || 'NOTIFICATION_REQUEST_ERROR',
    message: error.message
  });
  return res.status(error.statusCode || 500).json({
    success: false,
    message: error.statusCode ? error.message : message,
    errorCode: error.code || 'NOTIFICATION_REQUEST_ERROR'
  });
};

const getShop = async () => {
  const result = await pool.query('SELECT id, name FROM shop_details ORDER BY id LIMIT 1');
  if (!result.rows[0]) {
    const error = new Error('Configure the shop profile before setting up notifications.');
    error.statusCode = 409;
    error.code = 'SHOP_PROFILE_REQUIRED';
    throw error;
  }
  return result.rows[0];
};

const getOrCreatePreferences = async (shopId) => {
  await pool.query(
    `INSERT INTO notification_preferences (shop_id) VALUES ($1)
     ON CONFLICT (shop_id) DO NOTHING`,
    [shopId]
  );
  const result = await pool.query(
    'SELECT * FROM notification_preferences WHERE shop_id = $1',
    [shopId]
  );
  return result.rows[0];
};

const validateTimezone = (timezone) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
};

const getSettings = async (req, res) => {
  try {
    const shop = await getShop();
    const [preferences, recipients] = await Promise.all([
      getOrCreatePreferences(shop.id),
      pool.query(
        `SELECT id, email, is_verified, verified_at, created_at
         FROM notification_recipients WHERE shop_id = $1 ORDER BY created_at`,
        [shop.id]
      )
    ]);
    const provider = getProviderStatus();
    return res.json({
      success: true,
      shop: { id: shop.id, name: shop.name },
      settings: preferences,
      recipients: recipients.rows,
      providers: {
        email: {
          provider: provider.provider,
          configured: provider.configured,
          from: provider.from,
          limits: 'Provider quotas and rate limits apply; check your provider account before enabling notifications.'
        },
        telegram: {
          configured: provider.telegramConfigured,
          automatedSendingEnabled: provider.telegramConfigured
            && preferences.telegram_enabled
            && Boolean(preferences.telegram_chat_id)
            && Boolean(preferences.telegram_opt_in_at),
          limits: 'Telegram Bot API is optional and has no per-message fee for standard bot messaging. Telegram rate limits apply.'
        },
        frontendUrlConfigured: provider.frontendUrlConfigured
      },
      demoModeForced: process.env.NOTIFICATIONS_DEMO_MODE === 'true'
    });
  } catch (error) {
    return errorResponse(res, error, 'Could not load notification settings');
  }
};

const updateSettings = async (req, res) => {
  const body = req.body || {};
  const booleanFields = [
    'email_enabled', 'telegram_enabled', 'daily_report_enabled',
    'send_when_healthy', 'demo_mode', 'telegram_opt_in'
  ];
  for (const field of booleanFields) {
    if (Object.hasOwn(body, field) && typeof body[field] !== 'boolean') {
      return res.status(400).json({ success: false, message: `${field} must be a boolean.` });
    }
  }
  if (Object.hasOwn(body, 'daily_report_time') && !TIME_PATTERN.test(body.daily_report_time)) {
    return res.status(400).json({ success: false, message: 'Daily report time must use HH:MM.' });
  }
  if (Object.hasOwn(body, 'timezone')
      && (typeof body.timezone !== 'string' || body.timezone.length > 80 || !validateTimezone(body.timezone))) {
    return res.status(400).json({ success: false, message: 'Choose a valid IANA timezone.' });
  }
  if (Object.hasOwn(body, 'reminder_interval_hours')
      && (!Number.isInteger(body.reminder_interval_hours) || body.reminder_interval_hours < 1 || body.reminder_interval_hours > 720)) {
    return res.status(400).json({ success: false, message: 'Reminder interval must be between 1 and 720 hours.' });
  }
  if (Object.hasOwn(body, 'max_notifications_per_day')
      && (!Number.isInteger(body.max_notifications_per_day) || body.max_notifications_per_day < 1 || body.max_notifications_per_day > 500)) {
    return res.status(400).json({ success: false, message: 'Daily notification limit must be between 1 and 500.' });
  }
  for (const [field, validKeys] of [
    ['report_sections', REPORT_SECTION_KEYS],
    ['alert_categories', CATEGORY_KEYS]
  ]) {
    if (Object.hasOwn(body, field)
        && (!body[field] || typeof body[field] !== 'object' || Array.isArray(body[field])
          || Object.keys(body[field]).some((key) => !validKeys.includes(key))
          || Object.values(body[field]).some((value) => typeof value !== 'boolean'))) {
      return res.status(400).json({ success: false, message: `${field} contains unsupported values.` });
    }
  }
  if (Object.hasOwn(body, 'delivery_modes')
      && (!body.delivery_modes || typeof body.delivery_modes !== 'object'
        || Array.isArray(body.delivery_modes)
        || Object.keys(body.delivery_modes).some((key) => !CATEGORY_KEYS.includes(key))
        || Object.values(body.delivery_modes).some((value) => !['instant', 'daily'].includes(value)))) {
    return res.status(400).json({ success: false, message: 'Delivery modes must be instant or daily for each supported category.' });
  }
  if (Object.hasOwn(body, 'category_thresholds')) {
    const thresholds = body.category_thresholds;
    const ranges = {
      critical_stock: { stock_at_or_below: [0, 1000000] },
      expiry: { days: [1, 365] },
      overstock: { min_excess_units: [1, 1000000] },
      overdue_delivery: { grace_days: [0, 365] },
      demand_spike: { multiplier: [1.1, 100] }
    };
    if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds)
        || Object.keys(thresholds).some((key) => !CATEGORY_KEYS.includes(key))) {
      return res.status(400).json({ success: false, message: 'Category thresholds contain unsupported values.' });
    }
    for (const [category, values] of Object.entries(thresholds)) {
      if (!values || typeof values !== 'object' || Array.isArray(values)) {
        return res.status(400).json({ success: false, message: `Invalid threshold for ${category}.` });
      }
      if (category === 'purchase_order') {
        if (Object.keys(values).some((key) => key !== 'notify_status_changes')
            || typeof values.notify_status_changes !== 'boolean') {
          return res.status(400).json({ success: false, message: 'Purchase-order status threshold must be a boolean.' });
        }
        continue;
      }
      const allowed = ranges[category];
      if (!allowed || Object.keys(values).some((key) => !Object.hasOwn(allowed, key))) {
        return res.status(400).json({ success: false, message: `Invalid threshold for ${category}.` });
      }
      for (const [key, value] of Object.entries(values)) {
        const [minimum, maximum] = allowed[key];
        if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
          return res.status(400).json({ success: false, message: `${category}.${key} must be between ${minimum} and ${maximum}.` });
        }
      }
    }
  }
  for (const field of ['quiet_hours_start', 'quiet_hours_end']) {
    if (Object.hasOwn(body, field)
        && body[field] !== null
        && (typeof body[field] !== 'string' || !TIME_PATTERN.test(body[field]))) {
      return res.status(400).json({ success: false, message: 'Quiet hours must use HH:MM or be empty.' });
    }
  }
  if (Object.hasOwn(body, 'telegram_chat_id')
      && body.telegram_chat_id !== null
      && (typeof body.telegram_chat_id !== 'string' || !/^-?\d{1,20}$/.test(body.telegram_chat_id))) {
    return res.status(400).json({ success: false, message: 'Telegram chat ID must be a numeric chat ID.' });
  }
  const telegramOptIn = body.telegram_opt_in;
  if (body.telegram_enabled === true && telegramOptIn !== true) {
    return res.status(400).json({ success: false, message: 'Confirm control of the Telegram chat and opt in before enabling bot messages.' });
  }
  try {
    const shop = await getShop();
    const existing = await getOrCreatePreferences(shop.id);
    const value = (field, fallback) => Object.hasOwn(body, field) ? body[field] : fallback;
    if (telegramOptIn === true && !value('telegram_chat_id', existing.telegram_chat_id)) {
      return res.status(400).json({ success: false, message: 'Add a Telegram chat ID before confirming opt-in.' });
    }
    const quietStart = value('quiet_hours_start', existing.quiet_hours_start);
    const quietEnd = value('quiet_hours_end', existing.quiet_hours_end);
    if (Boolean(quietStart) !== Boolean(quietEnd)) {
      return res.status(400).json({ success: false, message: 'Set both quiet-hours times or clear both.' });
    }
    const alertCategories = {
      ...DEFAULT_CATEGORIES,
      ...(existing.alert_categories || {}),
      ...(body.alert_categories || {})
    };
    const deliveryModes = {
      ...DEFAULT_DELIVERY_MODES,
      ...(existing.delivery_modes || {}),
      ...(body.delivery_modes || {})
    };
    const categoryThresholds = {
      ...DEFAULT_THRESHOLDS,
      ...(existing.category_thresholds || {}),
      ...(body.category_thresholds || {})
    };
    for (const key of CATEGORY_KEYS) {
      categoryThresholds[key] = {
        ...DEFAULT_THRESHOLDS[key],
        ...(existing.category_thresholds?.[key] || {}),
        ...(body.category_thresholds?.[key] || {})
      };
    }
    const reportSections = {
      stock: true,
      expiry: true,
      deliveries: true,
      purchase_orders: true,
      stock_value: true,
      ...(existing.report_sections || {}),
      ...(body.report_sections || {})
    };
    const chatChanged = Object.hasOwn(body, 'telegram_chat_id')
      && body.telegram_chat_id !== existing.telegram_chat_id;
    const revokeTelegramConsent = telegramOptIn === false || (chatChanged && telegramOptIn !== true);
    const optedInAt = telegramOptIn === true
      ? new Date().toISOString()
      : revokeTelegramConsent ? null : existing.telegram_opt_in_at;
    const updated = await pool.query(
      `UPDATE notification_preferences SET
         email_enabled = $1, telegram_enabled = $2, daily_report_enabled = $3,
         daily_report_time = $4, timezone = $5, send_when_healthy = $6,
         report_sections = $7::jsonb, alert_categories = $8::jsonb,
         delivery_modes = $9::jsonb, category_thresholds = $10::jsonb,
         quiet_hours_start = $11, quiet_hours_end = $12,
         reminder_interval_hours = $13, max_notifications_per_day = $14,
         telegram_chat_id = $15, telegram_opt_in_at = $16,
         demo_mode = $17, updated_at = CURRENT_TIMESTAMP
       WHERE shop_id = $18 RETURNING *`,
      [
        value('email_enabled', existing.email_enabled),
        revokeTelegramConsent ? false : value('telegram_enabled', existing.telegram_enabled),
        value('daily_report_enabled', existing.daily_report_enabled),
        value('daily_report_time', existing.daily_report_time),
        value('timezone', existing.timezone),
        value('send_when_healthy', existing.send_when_healthy),
        JSON.stringify(reportSections),
        JSON.stringify(alertCategories),
        JSON.stringify(deliveryModes),
        JSON.stringify(categoryThresholds),
        value('quiet_hours_start', existing.quiet_hours_start),
        value('quiet_hours_end', existing.quiet_hours_end),
        value('reminder_interval_hours', existing.reminder_interval_hours),
        value('max_notifications_per_day', existing.max_notifications_per_day),
        value('telegram_chat_id', existing.telegram_chat_id),
        optedInAt,
        process.env.NOTIFICATIONS_DEMO_MODE === 'true' ? true : value('demo_mode', existing.demo_mode),
        shop.id
      ]
    );
    return res.json({ success: true, settings: updated.rows[0] });
  } catch (error) {
    return errorResponse(res, error, 'Could not save notification settings');
  }
};

const addRecipient = async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    return res.status(400).json({ success: false, message: 'Enter a valid recipient email address.' });
  }
  try {
    const shop = await getShop();
    const preferences = await getOrCreatePreferences(shop.id);
    const provider = getProviderStatus();
    const demo = process.env.NOTIFICATIONS_DEMO_MODE === 'true' || preferences.demo_mode;
    if (!provider.configured && !demo) {
      return res.status(503).json({
        success: false,
        message: 'Email is not configured on the server. Configure Gmail SMTP or Resend before verifying recipients.',
        errorCode: 'EMAIL_PROVIDER_NOT_CONFIGURED'
      });
    }
    const code = String(crypto.randomInt(10000000, 100000000));
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const inserted = await pool.query(
      `INSERT INTO notification_recipients
       (shop_id, email, verification_token_hash, verification_expires_at, verification_attempts, added_by)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '15 minutes', 0, $4)
       ON CONFLICT (shop_id, email) DO UPDATE SET
         is_verified = FALSE, verified_at = NULL,
         verification_token_hash = EXCLUDED.verification_token_hash,
         verification_expires_at = EXCLUDED.verification_expires_at,
         verification_attempts = 0, added_by = EXCLUDED.added_by
       WHERE notification_recipients.is_verified = FALSE
       RETURNING id, email`,
      [shop.id, email, codeHash, req.user.id]
    );
    if (!inserted.rows[0]) {
      return res.status(409).json({ success: false, message: 'That address is already verified. Remove it first if you need to replace it.' });
    }
    if (!demo) {
      try {
        await sendEmail({
          to: email,
          subject: 'Verify your Orvix notification email',
          text: `Your Orvix email verification code is ${code}. It expires in 15 minutes.`,
          html: `<p>Your Orvix email verification code is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p><p>It expires in 15 minutes. If you did not request this, ignore this email.</p>`
        });
      } catch (error) {
        const errorCode = String(error.code || 'EMAIL_PROVIDER_ERROR')
          .replace(/[^A-Z0-9_-]/gi, '')
          .slice(0, 80);
        logger.warn('Notification recipient verification email could not be sent', {
          provider: provider.provider,
          errorCode
        });
        return res.status(502).json({
          success: false,
          message: `Recipient was saved, but the verification email could not be sent (error code: ${errorCode}). Check the email provider configuration and server logs, then retry.`,
          errorCode
        });
      }
    }
    return res.status(201).json({
      success: true,
      message: process.env.NOTIFICATIONS_DEMO_MODE === 'true'
        ? 'Demo mode is active; email verification was simulated and no recipient was verified.'
        : 'Verification code sent. Enter the code in notification settings.',
      recipientId: inserted.rows[0].id,
      simulated: demo,
      ...(demo ? { verification_code: code } : {})
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ success: false, message: 'That email address is already registered.' });
    }
    return errorResponse(res, error, 'Could not add recipient');
  }
};

const verifyRecipient = async (req, res) => {
  const recipientId = Number(req.params.id);
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!Number.isSafeInteger(recipientId) || recipientId <= 0 || !/^\d{8}$/.test(code)) {
    return res.status(400).json({ success: false, message: 'A valid recipient and 8-digit verification code are required.' });
  }
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    const shop = await getShop();
    await client.query('BEGIN');
    transactionStarted = true;
    const result = await client.query(
      `SELECT * FROM notification_recipients
       WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
      [recipientId, shop.id]
    );
    const recipient = result.rows[0];
    if (!recipient) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(404).json({ success: false, message: 'Recipient not found.' });
    }
    if (recipient.is_verified) {
      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({ success: true, message: 'Recipient is already verified.' });
    }
    if (Number(recipient.verification_attempts) >= 5) {
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(429).json({ success: false, message: 'Verification attempt limit reached. Remove and add this address again.' });
    }
    if (!recipient.verification_expires_at || new Date(recipient.verification_expires_at) < new Date()) {
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(400).json({ success: false, message: 'Verification code expired. Request a new code.' });
    }
    const supplied = Buffer.from(crypto.createHash('sha256').update(code).digest('hex'));
    const expected = Buffer.from(recipient.verification_token_hash || '');
    const matches = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
    if (!matches) {
      await client.query(
        'UPDATE notification_recipients SET verification_attempts = verification_attempts + 1 WHERE id = $1 AND shop_id = $2',
        [recipientId, shop.id]
      );
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(400).json({ success: false, message: 'Verification code is incorrect.' });
    }
    await client.query(
      `UPDATE notification_recipients
       SET is_verified = TRUE, verified_at = CURRENT_TIMESTAMP,
           verification_token_hash = NULL, verification_expires_at = NULL
       WHERE id = $1 AND shop_id = $2`,
      [recipientId, shop.id]
    );
    await client.query('COMMIT');
    transactionStarted = false;
    return res.json({ success: true, message: 'Recipient email verified.' });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    return errorResponse(res, error, 'Could not verify recipient');
  } finally {
    client.release();
  }
};

const removeRecipient = async (req, res) => {
  const recipientId = Number(req.params.id);
  if (!Number.isSafeInteger(recipientId) || recipientId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid recipient ID.' });
  }
  try {
    const shop = await getShop();
    await pool.query(
      `UPDATE notification_delivery_attempts
       SET status = 'cancelled', safe_error = 'Recipient removed by owner',
           updated_at = CURRENT_TIMESTAMP
       WHERE recipient_id = $1 AND shop_id = $2
         AND status IN ('queued', 'retrying')`,
      [recipientId, shop.id]
    );
    const result = await pool.query(
      'DELETE FROM notification_recipients WHERE id = $1 AND shop_id = $2 RETURNING id',
      [recipientId, shop.id]
    );
    return result.rows.length
      ? res.json({ success: true })
      : res.status(404).json({ success: false, message: 'Recipient not found.' });
  } catch (error) {
    return errorResponse(res, error, 'Could not remove recipient');
  }
};

const sendTestEmail = async (req, res) => {
  try {
    const shop = await getShop();
    const settings = await getOrCreatePreferences(shop.id);
    const recipients = await pool.query(
      'SELECT id, email FROM notification_recipients WHERE shop_id = $1 AND is_verified = TRUE',
      [shop.id]
    );
    if (!recipients.rows.length) {
      return res.status(409).json({ success: false, message: 'Add and verify at least one recipient first.' });
    }
    const provider = getProviderStatus();
    const demo = settings.demo_mode || process.env.NOTIFICATIONS_DEMO_MODE === 'true';
    if (!provider.configured && !demo) {
      return res.status(503).json({ success: false, message: 'Email provider is not configured.', errorCode: 'EMAIL_PROVIDER_NOT_CONFIGURED' });
    }
    for (const recipient of recipients.rows) {
      await pool.query(
        `INSERT INTO notification_delivery_attempts
         (shop_id, recipient_id, channel, provider, status, recipient_address, subject, payload)
         VALUES ($1, $2, 'email', $3, $4, $5, 'Orvix notification test', $6::jsonb)`,
        [
          shop.id,
          recipient.id,
          provider.provider,
          demo ? 'simulated' : 'queued',
          recipient.email,
          JSON.stringify({ kind: 'test_email' })
        ]
      );
    }
    return res.status(202).json({
      success: true,
      queued: recipients.rows.length,
      simulated: demo,
      message: demo ? 'Test email simulated; no email was sent.' : 'Test email queued for verified recipients.'
    });
  } catch (error) {
    return errorResponse(res, error, 'Could not queue test email');
  }
};

const sendTestTelegram = async (req, res) => {
  try {
    const shop = await getShop();
    const settings = await getOrCreatePreferences(shop.id);
    if (!settings.telegram_chat_id || !settings.telegram_opt_in_at) {
      return res.status(409).json({
        success: false,
        message: 'Add a Telegram chat ID and confirm opt-in before sending a test notification.'
      });
    }
    const provider = getProviderStatus();
    const demo = settings.demo_mode || process.env.NOTIFICATIONS_DEMO_MODE === 'true';
    if (!provider.telegramConfigured && !demo) {
      return res.status(503).json({
        success: false,
        message: 'Telegram bot is not configured on the server.',
        errorCode: 'TELEGRAM_PROVIDER_NOT_CONFIGURED'
      });
    }
    await pool.query(
      `INSERT INTO notification_delivery_attempts
       (shop_id, channel, provider, status, recipient_address, subject, payload)
       VALUES ($1, 'telegram', 'telegram_bot', $2, $3, 'Orvix notification test', $4::jsonb)`,
      [
        shop.id,
        demo ? 'simulated' : 'queued',
        settings.telegram_chat_id,
        JSON.stringify({ kind: 'test_telegram' })
      ]
    );
    return res.status(202).json({
      success: true,
      queued: 1,
      simulated: demo,
      message: demo ? 'Telegram test simulated; no message was sent.' : 'Telegram test notification queued.'
    });
  } catch (error) {
    return errorResponse(res, error, 'Could not queue Telegram test');
  }
};

const sendDailyReportNow = async (req, res) => {
  try {
    const shop = await getShop();
    const settings = await getOrCreatePreferences(shop.id);
    const emailRecipients = settings.email_enabled
      ? await pool.query(
        'SELECT id, email FROM notification_recipients WHERE shop_id = $1 AND is_verified = TRUE',
        [shop.id]
      )
      : { rows: [] };
    const telegramReady = settings.telegram_enabled
      && settings.telegram_chat_id
      && settings.telegram_opt_in_at;
    if (!emailRecipients.rows.length && !telegramReady) {
      return res.status(409).json({
        success: false,
        message: 'Enable a channel and configure its verified/opted-in recipient first.'
      });
    }
    const provider = getProviderStatus();
    const demo = settings.demo_mode || process.env.NOTIFICATIONS_DEMO_MODE === 'true';
    if (emailRecipients.rows.length && !provider.configured && !demo) {
      return res.status(503).json({
        success: false,
        message: 'Email provider is not configured.',
        errorCode: 'EMAIL_PROVIDER_NOT_CONFIGURED'
      });
    }
    if (telegramReady && !provider.telegramConfigured && !demo) {
      return res.status(503).json({
        success: false,
        message: 'Telegram bot is not configured on the server.',
        errorCode: 'TELEGRAM_PROVIDER_NOT_CONFIGURED'
      });
    }
    const localDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: settings.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
    for (const recipient of emailRecipients.rows) {
      await pool.query(
        `INSERT INTO notification_delivery_attempts
         (shop_id, recipient_id, channel, provider, status, recipient_address, subject, payload)
         VALUES ($1, $2, 'email', $3, $4, $5, $6, $7::jsonb)`,
        [
          shop.id,
          recipient.id,
          provider.provider,
          demo ? 'simulated' : 'queued',
          recipient.email,
          `${shop.name} — Daily stock digest`,
          JSON.stringify({ kind: 'manual_digest', local_date: localDate })
        ]
      );
    }
    if (telegramReady) {
      await pool.query(
        `INSERT INTO notification_delivery_attempts
         (shop_id, channel, provider, status, recipient_address, subject, payload)
         VALUES ($1, 'telegram', 'telegram_bot', $2, $3, $4, $5::jsonb)`,
        [
          shop.id,
          demo ? 'simulated' : 'queued',
          settings.telegram_chat_id,
          `${shop.name} — Daily stock digest`,
          JSON.stringify({ kind: 'manual_digest', local_date: localDate })
        ]
      );
    }
    const queued = emailRecipients.rows.length + (telegramReady ? 1 : 0);
    return res.status(202).json({
      success: true,
      queued,
      simulated: demo,
      message: demo ? 'Daily report simulated; no message was sent.' : 'Daily report queued for configured recipients.'
    });
  } catch (error) {
    return errorResponse(res, error, 'Could not queue daily report');
  }
};

const listNotifications = async (req, res) => {
  const filter = typeof req.query.filter === 'string' ? req.query.filter : 'all';
  const category = typeof req.query.category === 'string' ? req.query.category : '';
  const priority = typeof req.query.priority === 'string' ? req.query.priority : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  const from = typeof req.query.from === 'string' ? req.query.from : '';
  const to = typeof req.query.to === 'string' ? req.query.to : '';
  const productId = req.query.product_id ? Number(req.query.product_id) : null;
  const allowedFilters = new Set(['all', 'unread', 'critical', 'resolved']);
  if (!allowedFilters.has(filter)
      || (category && !CATEGORY_KEYS.includes(category))
      || (priority && !['critical', 'warning', 'info'].includes(priority))
      || (from && !isDateOnly(from))
      || (to && !isDateOnly(to))
      || (from && to && from > to)
      || (productId !== null && (!Number.isSafeInteger(productId) || productId <= 0))) {
    return res.status(400).json({ success: false, message: 'Invalid notification filter.' });
  }
  try {
    const shop = await getShop();
    const clauses = ['e.shop_id = $1'];
    const values = [shop.id];
    if (filter === 'unread') clauses.push('e.is_read = FALSE');
    if (filter === 'critical') clauses.push("e.priority = 'critical' AND e.status <> 'resolved'");
    if (filter === 'resolved') clauses.push("e.status = 'resolved'");
    if (category) {
      values.push(category);
      clauses.push(`e.category = $${values.length}`);
    }
    if (priority) {
      values.push(priority);
      clauses.push(`e.priority = $${values.length}`);
    }
    if (from) {
      values.push(from);
      clauses.push(`e.created_at >= $${values.length}::date`);
    }
    if (to) {
      values.push(to);
      clauses.push(`e.created_at < ($${values.length}::date + INTERVAL '1 day')`);
    }
    if (productId !== null) {
      values.push(productId);
      clauses.push(`e.product_id = $${values.length}`);
    }
    if (search) {
      values.push(`%${search}%`);
      clauses.push(`(e.title ILIKE $${values.length} OR e.message ILIKE $${values.length}
        OR COALESCE(p.name, '') ILIKE $${values.length}
        OR COALESCE(p.sku, '') ILIKE $${values.length})`);
    }
    const result = await pool.query(
      `SELECT e.*, p.name AS product_name, p.sku,
              p.stock_quantity, p.reorder_level,
              b.expiry_date, po.supplier_name, po.expected_delivery_date,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', d.id, 'channel', d.channel, 'provider', d.provider,
                  'status', d.status, 'safe_error', d.safe_error,
                  'created_at', d.created_at, 'sent_at', d.sent_at
                ) ORDER BY d.created_at DESC)
                FROM notification_delivery_attempts d WHERE d.event_id = e.id
              ), '[]'::json) AS deliveries
       FROM notification_events e
       LEFT JOIN products p ON p.id = e.product_id
       LEFT JOIN inventory_batches b ON b.id = e.batch_id
       LEFT JOIN purchase_orders po ON po.id = e.purchase_order_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY CASE e.priority WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                e.created_at DESC, e.id DESC
       LIMIT 500`,
      values
    );
    const [unread, analytics] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::integer AS count FROM notification_events
         WHERE shop_id = $1 AND is_read = FALSE AND status <> 'resolved'`,
        [shop.id]
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status <> 'resolved')::integer AS active,
           COUNT(*) FILTER (WHERE status = 'resolved')::integer AS resolved,
           COUNT(*) FILTER (WHERE acknowledged_at IS NOT NULL)::integer AS acknowledged
         FROM notification_events WHERE shop_id = $1`,
        [shop.id]
      )
    ]);
    return res.json({
      success: true,
      notifications: result.rows,
      unread_count: unread.rows[0].count,
      analytics: analytics.rows[0]
    });
  } catch (error) {
    return errorResponse(res, error, 'Could not load notifications');
  }
};

const markRead = async (req, res) => updateEvent(req, res, 'read');
const acknowledge = async (req, res) => updateEvent(req, res, 'acknowledge');
const resolveEvent = async (req, res) => updateEvent(req, res, 'resolved');
const markRestockOrdered = async (req, res) => updateEvent(req, res, 'restock_ordered');

const updateEvent = async (req, res, action) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid notification ID.' });
  try {
    const shop = await getShop();
    let result;
    if (action === 'read') {
      result = await pool.query(
        `UPDATE notification_events SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND shop_id = $2 RETURNING *`,
        [id, shop.id]
      );
    } else if (action === 'acknowledge') {
      result = await pool.query(
        `UPDATE notification_events SET acknowledged_by = $3,
         acknowledged_at = CURRENT_TIMESTAMP, is_read = TRUE, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND shop_id = $2 RETURNING *`,
        [id, shop.id, req.user.id]
      );
    } else {
      if (action === 'restock_ordered') {
        result = await pool.query(
          `UPDATE notification_events SET status = 'restock_ordered',
           acknowledged_by = $3, acknowledged_at = COALESCE(acknowledged_at, CURRENT_TIMESTAMP),
           is_read = TRUE, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND shop_id = $2 AND status <> 'resolved' RETURNING *`,
          [id, shop.id, req.user.id]
        );
      } else {
        result = await pool.query(
          `UPDATE notification_events SET status = 'resolved', is_read = TRUE,
           acknowledged_by = COALESCE(acknowledged_by, $3),
           acknowledged_at = COALESCE(acknowledged_at, CURRENT_TIMESTAMP),
           snoozed_until = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND shop_id = $2 RETURNING *`,
          [id, shop.id, req.user.id]
        );
      }
    }
    return result.rows[0]
      ? res.json({ success: true, notification: result.rows[0] })
      : res.status(404).json({ success: false, message: 'Notification not found or already resolved.' });
  } catch (error) {
    return errorResponse(res, error, 'Could not update notification');
  }
};

const snooze = async (req, res) => {
  const id = Number(req.params.id);
  const minutes = Number(req.body?.minutes);
  if (!Number.isSafeInteger(id) || id <= 0
      || ![15, 30, 60, 240, 720, 1440].includes(minutes)) {
    return res.status(400).json({ success: false, message: 'Choose a valid snooze duration.' });
  }
  try {
    const shop = await getShop();
    const result = await pool.query(
      `UPDATE notification_events SET snoozed_until = CURRENT_TIMESTAMP + ($3::text || ' minutes')::interval,
       is_read = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND shop_id = $2 AND status <> 'resolved' RETURNING *`,
      [id, shop.id, minutes]
    );
    return result.rows[0]
      ? res.json({ success: true, notification: result.rows[0] })
      : res.status(404).json({ success: false, message: 'Active notification not found.' });
  } catch (error) {
    return errorResponse(res, error, 'Could not snooze notification');
  }
};

const markAllRead = async (req, res) => {
  try {
    const shop = await getShop();
    await pool.query(
      `UPDATE notification_events SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE shop_id = $1 AND is_read = FALSE`,
      [shop.id]
    );
    return res.json({ success: true });
  } catch (error) {
    return errorResponse(res, error, 'Could not mark notifications as read');
  }
};

const retryDelivery = async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid delivery ID.' });
  try {
    const shop = await getShop();
    const result = await pool.query(
      `UPDATE notification_delivery_attempts d
       SET status = 'queued', attempt_count = 0, next_attempt_at = CURRENT_TIMESTAMP,
           safe_error = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE d.id = $1 AND d.shop_id = $2 AND d.status = 'failed'
         AND d.channel IN ('email', 'telegram')
         AND (d.recipient_id IS NULL OR EXISTS (
           SELECT 1 FROM notification_recipients r
           WHERE r.id = d.recipient_id AND r.shop_id = d.shop_id AND r.is_verified = TRUE
         ))
       RETURNING d.id`,
      [id, shop.id]
    );
    return result.rows[0]
      ? res.status(202).json({ success: true, message: 'Failed notification queued for retry.' })
      : res.status(404).json({ success: false, message: 'Failed delivery not found or recipient is no longer verified.' });
  } catch (error) {
    return errorResponse(res, error, 'Could not retry delivery');
  }
};

const getDeliveryHistory = async (req, res) => {
  const eventId = Number(req.params.id);
  if (!Number.isSafeInteger(eventId) || eventId <= 0) return res.status(400).json({ success: false, message: 'Invalid notification ID.' });
  try {
    const shop = await getShop();
    const result = await pool.query(
      `SELECT id, channel, provider, status, safe_error, attempt_count,
              created_at, sent_at
       FROM notification_delivery_attempts
       WHERE event_id = $1 AND shop_id = $2 ORDER BY created_at DESC`,
      [eventId, shop.id]
    );
    const event = await pool.query(
      'SELECT id FROM notification_events WHERE id = $1 AND shop_id = $2',
      [eventId, shop.id]
    );
    if (!event.rows[0]) return res.status(404).json({ success: false, message: 'Notification not found.' });
    return res.json({ success: true, deliveries: result.rows });
  } catch (error) {
    return errorResponse(res, error, 'Could not load delivery history');
  }
};

const exportCsv = async (req, res) => {
  try {
    const shop = await getShop();
    const result = await pool.query(
      `SELECT e.id, e.created_at, e.category, e.priority, e.title, e.message,
              e.status, e.is_read, e.acknowledged_at, e.snoozed_until,
              p.name AS product_name, p.sku,
              COUNT(d.id) FILTER (WHERE d.status = 'sent')::integer AS sent_count,
              COUNT(d.id) FILTER (WHERE d.status = 'failed')::integer AS failed_count
       FROM notification_events e
       LEFT JOIN products p ON p.id = e.product_id
       LEFT JOIN notification_delivery_attempts d ON d.event_id = e.id
       WHERE e.shop_id = $1
       GROUP BY e.id, p.name, p.sku
       ORDER BY e.created_at DESC LIMIT 5000`,
      [shop.id]
    );
    const csvCell = (value) => {
      let text = String(value ?? '');
      if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    const columns = [
      'id', 'created_at', 'category', 'priority', 'title', 'message',
      'status', 'is_read', 'acknowledged_at', 'snoozed_until',
      'product_name', 'sku', 'sent_count', 'failed_count'
    ];
    const csv = [
      columns.join(','),
      ...result.rows.map((row) => columns.map((column) => csvCell(row[column])).join(','))
    ].join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="orvix-notification-history.csv"');
    return res.send(csv);
  } catch (error) {
    return errorResponse(res, error, 'Could not export notification history');
  }
};

const purchaseOrderStatusChanged = async ({ orderId, oldStatus, newStatus, userId }) => {
  if (oldStatus === newStatus) return;
  const shop = await getShop();
  const preferences = await pool.query(
    'SELECT category_thresholds FROM notification_preferences WHERE shop_id = $1',
    [shop.id]
  );
  if (preferences.rows[0]?.category_thresholds?.purchase_order?.notify_status_changes === false) return;
  const result = await pool.query(
    `SELECT id, supplier_name, status FROM purchase_orders WHERE id = $1`,
    [orderId]
  );
  if (!result.rows[0]) return;
  await recordEvent({
    shopId: shop.id,
    category: 'purchase_order',
    priority: 'info',
    title: `Purchase order ${newStatus}: #${orderId}`,
    message: `Purchase order #${orderId} for ${result.rows[0].supplier_name} changed from ${oldStatus} to ${newStatus}.`,
    deduplicationKey: `purchase_order:${orderId}:status:${newStatus}`,
    purchaseOrderId: Number(orderId),
    metadata: { old_status: oldStatus, new_status: newStatus, changed_by: userId }
  });
};

module.exports = {
  acknowledge,
  addRecipient,
  exportCsv,
  getDeliveryHistory,
  getSettings,
  listNotifications,
  markAllRead,
  markRead,
  markRestockOrdered,
  purchaseOrderStatusChanged,
  removeRecipient,
  resolveEvent,
  retryDelivery,
  sendDailyReportNow,
  sendTestEmail,
  sendTestTelegram,
  snooze,
  updateSettings,
  verifyRecipient
};

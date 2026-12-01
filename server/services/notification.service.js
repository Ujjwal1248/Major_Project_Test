const nodemailer = require('nodemailer');
const { createReplenishmentRecommendation } = require('../utils/replenishment');
const logger = require('../utils/logger');

const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const getFrontendUrl = () => {
  const configured = process.env.FRONTEND_URL;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
};

const getProviderStatus = () => {
  const requestedProvider = String(process.env.EMAIL_PROVIDER || '').toLowerCase();
  const provider = requestedProvider || 'gmail';
  const smtpConfigured = Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
  const resendConfigured = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL);
  const fallbackProvider = String(process.env.EMAIL_FALLBACK_PROVIDER || '').toLowerCase() === 'resend'
    ? 'resend'
    : null;
  const configured = provider === 'resend' ? resendConfigured
    : provider === 'gmail' ? smtpConfigured
      : false;
  return {
    provider,
    configured,
    fallbackProvider,
    fallbackConfigured: fallbackProvider === 'resend' ? resendConfigured : false,
    from: provider === 'resend'
      ? process.env.RESEND_FROM_EMAIL || null
      : process.env.SMTP_FROM || process.env.SMTP_USER || null,
    telegramConfigured: Boolean(
      process.env.TELEGRAM_ENABLED === 'true'
      && process.env.TELEGRAM_BOT_TOKEN
    ),
    frontendUrlConfigured: Boolean(getFrontendUrl())
  };
};

const sendEmail = async ({ to, subject, html, text }) => {
  const config = getProviderStatus();
  if (!config.configured) {
    const error = new Error('Email provider is not configured on the server.');
    error.code = 'EMAIL_PROVIDER_NOT_CONFIGURED';
    throw error;
  }

  if (config.provider === 'resend') {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ from: config.from, to: [to], subject, html, text }),
        signal: AbortSignal.timeout(15000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        logger.warn('Resend email delivery rejected', {
          provider: 'resend',
          statusCode: response.status,
          errorCode: `RESEND_HTTP_${response.status}`
        });
        const error = new Error('Resend rejected the email request.');
        error.code = `RESEND_HTTP_${response.status}`;
        throw error;
      }
      return { provider: 'resend', messageId: data.id || null };
    } catch (error) {
      if (error.name === 'TimeoutError' || error.code === 'AbortError') {
        logger.warn('Resend email request timed out', {
          provider: 'resend',
          errorCode: 'RESEND_TIMEOUT'
        });
        error.code = 'RESEND_TIMEOUT';
      }
      throw error;
    }
  }

  if (config.provider !== 'gmail') {
    const error = new Error('Unsupported email provider.');
    error.code = 'EMAIL_PROVIDER_UNSUPPORTED';
    throw error;
  }

  const sendResendFallback = async () => {
    if (!config.fallbackConfigured) return null;
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: process.env.RESEND_FROM_EMAIL,
          to: [to],
          subject,
          html,
          text
        }),
        signal: AbortSignal.timeout(15000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        logger.warn('Explicit Resend fallback rejected email delivery', {
          provider: 'resend',
          statusCode: response.status,
          errorCode: `RESEND_HTTP_${response.status}`
        });
        const error = new Error('Resend fallback rejected the email request.');
        error.code = `RESEND_HTTP_${response.status}`;
        throw error;
      }
      logger.warn('Gmail SMTP failed; explicit Resend fallback delivered the email request', {
        provider: 'resend',
        fallback: true
      });
      return { provider: 'resend_fallback', messageId: data.id || null };
    } catch (error) {
      if (error.name === 'TimeoutError' || error.code === 'AbortError') {
        logger.warn('Explicit Resend fallback timed out', {
          provider: 'resend',
          errorCode: 'RESEND_TIMEOUT'
        });
        error.code = 'RESEND_TIMEOUT';
      }
      throw error;
    }
  };

  const port = Number(process.env.SMTP_PORT || 465);
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const secureConfigured = process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === 'true'
    : port === 465;
  const attempts = [{ port, secure: secureConfigured }];
  const alternate = port === 465
    ? { port: 587, secure: false }
    : port === 587
      ? { port: 465, secure: true }
      : null;
  if (alternate) attempts.push(alternate);

  let lastError = null;
  let smtpErrorCodes = [];
  for (const attempt of attempts) {
    const transport = nodemailer.createTransport({
      host,
      port: attempt.port,
      secure: attempt.secure,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
    try {
      const result = await transport.sendMail({
        from: config.from,
        to,
        subject,
        html,
        text
      });
      if (attempt.port !== port) {
        logger.info('Gmail SMTP delivery succeeded using alternate port', {
          host,
          port: attempt.port,
          secure: attempt.secure,
          provider: 'gmail'
        });
      }
      return { provider: 'gmail', messageId: result.messageId || null };
    } catch (error) {
      lastError = error;
      const errorCode = String(error.code || 'SMTP_ERROR')
        .replace(/[^A-Z0-9_-]/gi, '')
        .slice(0, 80);
      smtpErrorCodes.push(errorCode);
      logger.warn('Gmail SMTP send attempt failed', {
        provider: 'gmail',
        host,
        port: attempt.port,
        secure: attempt.secure,
        errorCode,
        responseCode: Number.isInteger(error.responseCode) ? error.responseCode : null
      });
    }
  }

  const errorCode = String(lastError?.code || 'SMTP_ERROR')
    .replace(/[^A-Z0-9_-]/gi, '')
    .slice(0, 80);
  if (smtpErrorCodes.includes('ETIMEDOUT') && config.fallbackConfigured) {
    logger.warn('Gmail SMTP timed out on every attempted port; trying explicit Resend fallback', {
      provider: 'gmail',
      fallbackProvider: 'resend',
      ports: attempts.map((attempt) => attempt.port),
      errorCodes: smtpErrorCodes
    });
    try {
      return await sendResendFallback();
    } catch (fallbackError) {
      const fallbackCode = String(fallbackError.code || 'RESEND_ERROR')
        .replace(/[^A-Z0-9_-]/gi, '')
        .slice(0, 80);
      const error = new Error(`Gmail SMTP timed out and the Resend fallback failed (${fallbackCode}).`);
      error.code = 'SMTP_AND_FALLBACK_FAILED';
      error.smtpErrorCode = errorCode;
      error.fallbackErrorCode = fallbackCode;
      throw error;
    }
  }
  const error = new Error('Gmail SMTP could not deliver the email.');
  error.code = errorCode;
  error.smtpHost = host;
  error.smtpPort = port;
  throw error;
};

const sendTelegramMessage = async ({ chatId, text, parseMode = null, replyMarkup = null }) => {
  const config = getProviderStatus();
  if (!config.telegramConfigured) {
    const error = new Error('Telegram Bot API is not enabled and configured.');
    error.code = 'TELEGRAM_PROVIDER_NOT_CONFIGURED';
    throw error;
  }
  const body = {
    chat_id: chatId,
    text: String(text || '').slice(0, 4096),
    disable_web_page_preview: true
  };
  if (parseMode) body.parse_mode = parseMode;
  if (replyMarkup) body.reply_markup = replyMarkup;
  const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    const error = new Error('Telegram Bot API rejected the message request.');
    const statusCode = Number.isSafeInteger(data.error_code) ? data.error_code : response.status;
    error.code = `TELEGRAM_HTTP_${statusCode}`;
    throw error;
  }
  return {
    provider: 'telegram_bot',
    messageId: data.result?.message_id ? String(data.result.message_id) : null
  };
};

const listTelegramChats = async () => {
  const config = getProviderStatus();
  if (!config.telegramConfigured) {
    const error = new Error('Telegram Bot API is not enabled and configured.');
    error.statusCode = 503;
    error.code = 'TELEGRAM_PROVIDER_NOT_CONFIGURED';
    throw error;
  }

  let response;
  try {
    response = await fetch(
      `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getUpdates`,
      { signal: AbortSignal.timeout(15000) }
    );
  } catch {
    const error = new Error('Telegram Bot API could not be reached.');
    error.statusCode = 502;
    error.code = 'TELEGRAM_NETWORK_ERROR';
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    const statusCode = Number.isSafeInteger(data.error_code) ? data.error_code : response.status;
    const error = new Error('Telegram Bot API could not retrieve recent chats.');
    error.statusCode = 502;
    error.code = `TELEGRAM_HTTP_${statusCode}`;
    throw error;
  }

  const chats = new Map();
  for (const update of (Array.isArray(data.result) ? data.result : [])) {
    if (!update || typeof update !== 'object') continue;
    const chat = update.message?.chat
      || update.edited_message?.chat
      || update.channel_post?.chat
      || update.callback_query?.message?.chat;
    if (!chat || !Number.isSafeInteger(chat.id)) continue;

    const label = String(
      chat.title
      || [chat.first_name, chat.last_name].filter(Boolean).join(' ')
      || (chat.username ? `@${chat.username}` : `Telegram ${chat.type || 'chat'}`)
    )
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 100) || 'Telegram chat';
    chats.set(String(chat.id), { chatId: String(chat.id), label });
  }
  return [...chats.values()];
};

const notificationUrl = (event) => {
  const origin = getFrontendUrl();
  if (!origin) return null;
  if (event.purchase_order_id) return `${origin}/purchasing?order=${encodeURIComponent(event.purchase_order_id)}`;
  if (event.product_id) {
    const query = new URLSearchParams({ search: event.product_name || event.sku || '' });
    return `${origin}/products?${query.toString()}`;
  }
  return `${origin}/notifications`;
};

const renderTelegramAlert = ({ shopName, event }) => {
  const priority = String(event.priority || 'info').toLowerCase();
  const lines = [
    `${shopName} — ${priority.toUpperCase()} ALERT`,
    '',
    `<b>${escapeHtml(event.title || 'Orvix notification')}</b>`
  ];
  if (event.message) lines.push(escapeHtml(event.message));
  if (event.product_name) {
    lines.push('', `<pre>${escapeHtml(event.product_name)}${event.sku ? ` | SKU ${escapeHtml(event.sku)}` : ''}</pre>`);
  }
  if (event.stock_quantity != null) {
    lines.push(`Current stock: <b>${escapeHtml(event.stock_quantity)}</b> · Minimum: <b>${escapeHtml(event.reorder_level ?? '—')}</b>`);
  }
  if (event.reorder_quantity != null) {
    lines.push(`Suggested reorder: <b>${escapeHtml(event.reorder_quantity)}</b>`);
  }
  if (event.expiry_date) {
    lines.push(`Expiry: <b>${escapeHtml(event.expiry_date)}</b>${event.batch_id ? ` · Batch ${escapeHtml(event.batch_id)}` : ''}`);
  }
  return {
    text: lines.join('\n').slice(0, 4096),
    replyMarkup: null
  };
};

const renderNotificationEmail = ({ shopName, event }) => {
  const priority = String(event.priority || 'info').toUpperCase();
  const product = event.product_name
    ? `<p><strong>Product:</strong> ${escapeHtml(event.product_name)}${event.sku ? ` (${escapeHtml(event.sku)})` : ''}</p>`
    : '';
  const stock = event.stock_quantity != null
    ? `<p><strong>Current stock:</strong> ${escapeHtml(event.stock_quantity)} &nbsp; <strong>Minimum:</strong> ${escapeHtml(event.reorder_level ?? '—')}</p>`
    : '';
  const reorder = event.reorder_quantity != null
    ? `<p><strong>Suggested reorder:</strong> ${escapeHtml(event.reorder_quantity)}</p>`
    : '';
  const expiry = event.expiry_date
    ? `<p><strong>Batch expiry:</strong> ${escapeHtml(event.expiry_date)}${event.batch_id ? ` &nbsp; <strong>Batch:</strong> ${escapeHtml(event.batch_id)}` : ''}</p>`
    : '';
  const actionUrl = notificationUrl(event);
  const action = actionUrl
    ? `<p><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:10px 16px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px">Open in Orvix</a></p>`
    : '<p>Sign in to Orvix and open the relevant inventory or purchasing page.</p>';
  const text = [
    shopName,
    `${priority}: ${event.title}`,
    event.message,
    event.product_name ? `Product: ${event.product_name}${event.sku ? ` (${event.sku})` : ''}` : '',
    event.stock_quantity != null ? `Current stock: ${event.stock_quantity}; minimum: ${event.reorder_level ?? '—'}` : '',
    event.reorder_quantity != null ? `Suggested reorder: ${event.reorder_quantity}` : '',
    event.expiry_date ? `Batch expiry: ${event.expiry_date}` : '',
    actionUrl || 'Sign in to Orvix to take action.'
  ].filter(Boolean).join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#0f172a"><div style="max-width:620px;margin:24px auto;background:#fff;border-radius:14px;overflow:hidden"><div style="padding:24px;background:#0f172a;color:#fff"><div style="font-size:13px;opacity:.8">${escapeHtml(shopName)}</div><h1 style="font-size:21px;margin:8px 0 0">${escapeHtml(event.title)}</h1></div><div style="padding:24px"><p style="font-size:12px;font-weight:bold;color:#b45309">${escapeHtml(priority)} PRIORITY</p><p>${escapeHtml(event.message)}</p>${product}${stock}${reorder}${expiry}${action}<p style="font-size:12px;color:#64748b">This email was requested by your Orvix notification settings.</p></div></div></body></html>`;
  return { html, text, subject: `[Orvix ${priority}] ${event.title}` };
};

const renderDigestEmail = ({ shopName, digest }) => {
  const sections = [];
  if (digest.sections.stock) {
    const productRows = digest.stockProducts.map((item) =>
      `<tr><td style="padding:8px;border-bottom:1px solid #e2e8f0">${escapeHtml(item.name)}${item.sku ? ` <span style="color:#64748b">(${escapeHtml(item.sku)})</span>` : ''}</td><td style="padding:8px;border-bottom:1px solid #e2e8f0">${escapeHtml(item.stock_quantity)}</td><td style="padding:8px;border-bottom:1px solid #e2e8f0">${escapeHtml(item.reorder_level)}</td><td style="padding:8px;border-bottom:1px solid #e2e8f0">${escapeHtml(item.reorder_quantity)}</td></tr>`
    ).join('');
    sections.push(`<h2>Stock and reorder</h2><p>${digest.stockProducts.length} products need attention.</p><table style="width:100%;border-collapse:collapse"><thead><tr><th align="left">Product</th><th align="left">Stock</th><th align="left">Minimum</th><th align="left">Suggested reorder</th></tr></thead><tbody>${productRows || '<tr><td colspan="4">No stock actions today.</td></tr>'}</tbody></table><p>Estimated stock value: ${escapeHtml(digest.stockValue)}</p>`);
  }
  if (digest.sections.expiry) {
    sections.push(`<h2>Expiry risks</h2>${digest.expiryBatches.length ? `<ul>${digest.expiryBatches.map((batch) => `<li>${escapeHtml(batch.product_name)} — ${escapeHtml(batch.quantity_remaining)} units, expires ${escapeHtml(batch.expiry_date)}</li>`).join('')}</ul>` : '<p>No near-expiry batches found.</p>'}`);
  }
  if (digest.sections.deliveries || digest.sections.purchase_orders) {
    const overdueRows = digest.overdueOrders.map((order) =>
      `<li>PO #${escapeHtml(order.id)} from ${escapeHtml(order.supplier_name)} — expected ${escapeHtml(order.expected_delivery_date)}</li>`
    ).join('');
    const pendingRows = digest.pendingOrders.map((order) =>
      `<li>PO #${escapeHtml(order.id)} from ${escapeHtml(order.supplier_name)} — ${escapeHtml(order.status)}${order.expected_delivery_date ? `, expected ${escapeHtml(order.expected_delivery_date)}` : ''}</li>`
    ).join('');
    sections.push(
      `<h2>Purchasing</h2><p>Overdue deliveries: ${digest.overdueOrders.length} · Pending purchase orders: ${digest.pendingOrders.length}</p>`
      + (overdueRows ? `<h3>Overdue deliveries</h3><ul>${overdueRows}</ul>` : '')
      + (pendingRows ? `<h3>Pending purchase orders</h3><ul>${pendingRows}</ul>` : '')
    );
  }
  const actionUrl = getFrontendUrl();
  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#0f172a"><div style="max-width:720px;margin:24px auto;background:#fff;border-radius:14px;overflow:hidden"><div style="padding:24px;background:#0f172a;color:#fff"><div style="font-size:13px;opacity:.8">${escapeHtml(shopName)}</div><h1 style="font-size:22px;margin:8px 0 0">Daily stock digest</h1><p style="margin-bottom:0">${escapeHtml(digest.localDate)}</p></div><div style="padding:24px">${sections.join('')}${actionUrl ? `<p><a href="${escapeHtml(actionUrl)}/inventory" style="display:inline-block;padding:10px 16px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px">Review Orvix inventory</a></p>` : ''}</div></div></body></html>`;
  return {
    html,
    text: `${shopName} — Daily stock digest for ${digest.localDate}. Stock actions: ${digest.stockProducts.length}; expiry risks: ${digest.expiryBatches.length}; overdue deliveries: ${digest.overdueOrders.length}; pending orders: ${digest.pendingOrders.length}.`,
    subject: `${shopName} — Daily stock digest`
  };
};

const renderDigestText = ({ shopName, digest }) => {
  const lines = [
    `<b>${escapeHtml(shopName)} — Daily stock digest</b>`,
    `Report date: ${digest.localDate}`
  ];
  if (digest.sections.stock) {
    lines.push('', `Stock and reorder (${digest.stockProducts.length} products)`);
    lines.push(...(digest.stockProducts.length
      ? digest.stockProducts.map((item) =>
        `- ${item.name}${item.sku ? ` (${item.sku})` : ''}: stock ${item.stock_quantity}, minimum ${item.reorder_level}, suggested reorder ${item.reorder_quantity}`
      )
      : ['No stock actions today.']));
    if (digest.sections.stock_value) lines.push(`Estimated stock value: ${digest.stockValue}`);
  }
  if (digest.sections.expiry) {
    lines.push('', `Expiry risks (${digest.expiryBatches.length} batches)`);
    lines.push(...(digest.expiryBatches.length
      ? digest.expiryBatches.map((batch) =>
        `- ${batch.product_name}: ${batch.quantity_remaining} units, expires ${batch.expiry_date}`
      )
      : ['No near-expiry batches found.']));
  }
  if (digest.sections.deliveries) {
    lines.push('', `Overdue deliveries (${digest.overdueOrders.length})`);
    lines.push(...(digest.overdueOrders.length
      ? digest.overdueOrders.map((order) =>
        `- PO #${order.id} from ${order.supplier_name}, expected ${order.expected_delivery_date}`
      )
      : ['No overdue deliveries.']));
  }
  if (digest.sections.purchase_orders) {
    lines.push('', `Pending purchase orders (${digest.pendingOrders.length})`);
    lines.push(...(digest.pendingOrders.length
      ? digest.pendingOrders.map((order) =>
        `- PO #${order.id} from ${order.supplier_name}: ${order.status}${order.expected_delivery_date ? `, expected ${order.expected_delivery_date}` : ''}`
      )
      : ['No pending purchase orders.']));
  }
  const frontendUrl = getFrontendUrl();
  if (frontendUrl) lines.push('', `Review in Orvix: ${frontendUrl}/inventory`);
  return lines.join('\n').slice(0, 4000);
};

const renderDigestTelegram = ({ shopName, digest }) => {
  const stockItems = digest.sections.stock ? (digest.stockProducts || []) : [];
  const reorderItems = stockItems.filter((item) =>
    Number(item.reorder_quantity || 0) > 0
  );
  const zeroStockItems = reorderItems.filter((item) => Number(item.stock_quantity) <= 0);
  const lowStockItems = reorderItems.filter((item) => Number(item.stock_quantity) > 0);
  const truncate = (value, maximum) => {
    const text = String(value ?? '');
    return text.length <= maximum ? text : `${text.slice(0, Math.max(1, maximum - 1))}…`;
  };
  const stockRows = (items) => items.slice(0, 12).map((item) => {
    const name = truncate(item.name, 20).padEnd(20, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const sku = truncate(item.sku || '-', 12).padEnd(12, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const stock = String(item.stock_quantity).padStart(5, ' ');
    const minimum = String(item.reorder_level).padStart(5, ' ');
    const reorder = String(item.reorder_quantity).padStart(7, ' ');
    return `${name} ${sku} ${stock}/${minimum} ${reorder}`;
  });
  const lines = [
    `${shopName} — Daily stock digest`,
    `Report date: ${digest.localDate}`,
    '',
    `Attention needed: ${reorderItems.length} products`
  ];

  if (reorderItems.length) {
    lines.push('');
    lines.push('<pre>');
    lines.push('PRODUCT              SKU          STOCK/MIN REORDER');
    lines.push('-------------------- ------------ --------- -------');
    if (zeroStockItems.length) {
      lines.push(`STOCKOUT (${zeroStockItems.length})`);
      lines.push(...stockRows(zeroStockItems));
      if (zeroStockItems.length > 12) lines.push(`+${zeroStockItems.length - 12} more stockouts`);
    }
    if (lowStockItems.length) {
      if (zeroStockItems.length) lines.push('');
      lines.push(`LOW STOCK (${lowStockItems.length})`);
      lines.push(...stockRows(lowStockItems));
      if (lowStockItems.length > 12) lines.push(`+${lowStockItems.length - 12} more low-stock products`);
    }
    lines.push('</pre>');
  } else {
    lines.push('');
    lines.push('No stock actions needed.');
  }

  if (digest.sections.stock_value) {
    lines.push('', `Stock value: ${digest.stockValue}`);
  }
  if (digest.sections.expiry) {
    const expiryCount = (digest.expiryBatches || []).length;
    lines.push(`Expiry risks: ${expiryCount} batch${expiryCount === 1 ? '' : 'es'}`);
  }
  if (digest.sections.deliveries) {
    const overdueCount = (digest.overdueOrders || []).length;
    lines.push(`Overdue deliveries: ${overdueCount}`);
  }
  if (digest.sections.purchase_orders) {
    const pendingCount = (digest.pendingOrders || []).length;
    lines.push(`Pending purchase orders: ${pendingCount}`);
  }
  return {
    text: lines.join('\n').slice(0, 4096),
    replyMarkup: null
  };
};

const buildDailyDigest = async (client, shopId, sections, localDate, thresholds = {}) => {
  const productsResult = await client.query(
    `SELECT p.id, p.name, p.sku, p.stock_quantity, p.reorder_level,
            p.cost_price, COALESCE(sales.recent_daily, 0) AS recent_daily,
            COALESCE(sales.previous_daily, 0) AS previous_daily,
            COALESCE(incoming.quantity, 0) AS incoming_quantity,
            COALESCE(s.lead_time_days, 7) AS lead_time_days,
            COALESCE(forecast.daily_values, '[]'::jsonb) AS forecast_daily_values
     FROM products p
     LEFT JOIN LATERAL (
       SELECT
         SUM(s.quantity) FILTER (WHERE s.sale_date >= CURRENT_DATE - INTERVAL '30 days') / 30.0 AS recent_daily,
         SUM(s.quantity) FILTER (
           WHERE s.sale_date >= CURRENT_DATE - INTERVAL '90 days'
             AND s.sale_date < CURRENT_DATE - INTERVAL '30 days'
         ) / 60.0 AS previous_daily
       FROM sales s WHERE s.product_id = p.id
     ) sales ON TRUE
     LEFT JOIN LATERAL (
       SELECT SUM(poi.quantity - poi.received_quantity) AS quantity
       FROM purchase_order_items poi
       JOIN purchase_orders po ON po.id = poi.purchase_order_id
       WHERE poi.product_id = p.id AND po.status IN ('approved', 'partially_received')
     ) incoming ON TRUE
     LEFT JOIN LATERAL (
       SELECT COALESCE(sp.lead_time_days, su.lead_time_days, 7) AS lead_time_days
       FROM supplier_products sp
       JOIN suppliers su ON su.id = sp.supplier_id
       WHERE sp.product_id = p.id AND sp.available = TRUE
       ORDER BY sp.unit_cost ASC LIMIT 1
     ) s ON TRUE
     LEFT JOIN LATERAL (
       SELECT r.daily_values
       FROM forecast_results r
       JOIN forecast_jobs j ON j.id = r.job_id AND j.status = 'completed'
       WHERE r.product_id = p.id
       ORDER BY r.generated_at DESC, r.job_id DESC
       LIMIT 1
     ) forecast ON TRUE
     WHERE p.is_active = TRUE
     ORDER BY p.name`,
    []
  );
  const allStockProducts = productsResult.rows.map((product) => {
    const forecastDemand = Array.isArray(product.forecast_daily_values)
      ? product.forecast_daily_values.map((day) => Number(day.event_adjusted ?? day.predicted ?? 0))
      : [];
    return createReplenishmentRecommendation({
      product,
      sales: {
        recent_daily: Number(product.recent_daily),
        previous_daily: Number(product.previous_daily)
      },
      forecastDemand: forecastDemand.length ? forecastDemand : undefined,
      suppliers: []
    });
  });
  const stockProducts = allStockProducts.filter((product) => product.low_stock || product.excess_quantity > 0);

  const expiryResult = sections.expiry
    ? await client.query(
      `SELECT b.id AS batch_id, b.product_id, p.name AS product_name,
              b.expiry_date, b.quantity_remaining, b.unit_cost
       FROM inventory_batches b
       JOIN products p ON p.id = b.product_id
       WHERE b.quantity_remaining > 0
         AND b.expiry_date <= CURRENT_DATE + ($1::text || ' days')::interval
       ORDER BY b.expiry_date, p.name`,
      [Number(thresholds.expiry?.days ?? 30)]
    )
    : { rows: [] };
  const ordersResult = sections.deliveries || sections.purchase_orders
    ? await client.query(
      `SELECT id, supplier_name, status, expected_delivery_date
       FROM purchase_orders
       WHERE status IN ('pending', 'approved', 'partially_received')
       ORDER BY expected_delivery_date NULLS LAST, created_at`
    )
    : { rows: [] };
  const overdueOrders = ordersResult.rows.filter((order) =>
    order.expected_delivery_date
    && new Date(`${String(order.expected_delivery_date).slice(0, 10)}T00:00:00Z`) < new Date(`${localDate}T00:00:00Z`)
  );
  const pendingOrders = ordersResult.rows.filter((order) =>
    order.status === 'pending' || order.status === 'approved' || order.status === 'partially_received'
  );
  const stockValue = sections.stock_value
    ? productsResult.rows.reduce(
      (total, product) => total + Number(product.cost_price || 0) * Number(product.stock_quantity || 0),
      0
    ).toFixed(2)
    : 'Not included';

  return {
    sections,
    localDate,
    allStockProducts,
    stockProducts,
    expiryBatches: expiryResult.rows,
    overdueOrders: sections.deliveries ? overdueOrders : [],
    pendingOrders: sections.purchase_orders ? pendingOrders : [],
    stockValue
  };
};

module.exports = {
  buildDailyDigest,
  escapeHtml,
  getFrontendUrl,
  getProviderStatus,
  listTelegramChats,
  renderDigestEmail,
  renderDigestText,
  renderDigestTelegram,
  renderNotificationEmail,
  renderTelegramAlert,
  sendEmail,
  sendTelegramMessage
};

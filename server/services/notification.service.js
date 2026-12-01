const { createReplenishmentRecommendation } = require('../utils/replenishment');

const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const getProviderStatus = () => {
  return {
    telegramConfigured: Boolean(process.env.TELEGRAM_ENABLED === 'true' && process.env.TELEGRAM_BOT_TOKEN)
  };
};

const sendTelegramMessage = async ({ chatId, text, parseMode = null }) => {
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

const renderTelegramAlert = ({ shopName, event }) => {
  const priority = String(event.priority || 'info').toLowerCase();
  const lines = [
    `<b>${escapeHtml(shopName)} · ${escapeHtml(priority.toUpperCase())} ALERT</b>`,
    '━━━━━━━━━━━━━━━━━━━━',
    `<b>${escapeHtml(event.title || 'Orvix notification')}</b>`
  ];
  if (event.message) lines.push('', escapeHtml(event.message));
  if (event.product_name) {
    lines.push('', `<b>Product</b> ${escapeHtml(event.product_name)}${event.sku ? ` · SKU ${escapeHtml(event.sku)}` : ''}`);
  }
  if (event.stock_quantity != null) {
    lines.push(
      '',
      '<pre>',
      `Current stock  ${escapeHtml(event.stock_quantity)}`,
      `Minimum stock  ${escapeHtml(event.reorder_level ?? '—')}`,
      ...(event.reorder_quantity != null ? [`Suggested order ${escapeHtml(event.reorder_quantity)}`] : []),
      '</pre>'
    );
  } else if (event.reorder_quantity != null) {
    lines.push('', `<b>Suggested reorder</b> ${escapeHtml(event.reorder_quantity)}`);
  }
  if (event.expiry_date) {
    lines.push(`<b>Expiry</b> ${escapeHtml(event.expiry_date)}${event.batch_id ? ` · Batch ${escapeHtml(event.batch_id)}` : ''}`);
  }
  return {
    text: lines.join('\n').slice(0, 4096)
  };
};

const renderDigestTelegram = ({ shopName, digest }) => {
  const stockItems = digest.sections.stock ? (digest.stockProducts || []) : [];
  const reorderItems = stockItems.filter((item) =>
    Number(item.reorder_quantity || 0) > 0
  );
  const zeroStockItems = reorderItems.filter((item) => Number(item.stock_quantity) <= 0);
  const lowStockItems = reorderItems.filter((item) => Number(item.stock_quantity) > 0);
  const overstockItems = stockItems.filter((item) =>
    Number(item.excess_quantity || 0) > 0 && Number(item.reorder_quantity || 0) <= 0
  );
  const truncate = (value, maximum) => {
    const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    const characters = Array.from(text);
    return characters.length <= maximum ? text : `${characters.slice(0, Math.max(1, maximum - 1)).join('')}…`;
  };
  const padCell = (value, width) => {
    const text = truncate(value, width);
    return text.padEnd(width, ' ');
  };
  const stockRows = (items) => items.slice(0, 12).map((item) => {
    const name = escapeHtml(padCell(item.name, 20));
    const sku = escapeHtml(padCell(item.sku || '-', 12));
    const stock = escapeHtml(String(item.stock_quantity).padStart(5, ' '));
    const minimum = escapeHtml(String(item.reorder_level).padStart(5, ' '));
    const reorder = escapeHtml(String(item.reorder_quantity).padStart(7, ' '));
    return `${name} ${sku} ${stock}/${minimum} ${reorder}`;
  });
  const lines = [
    `<b>${escapeHtml(shopName)} — Daily stock digest</b>`,
    `Report date: ${escapeHtml(digest.localDate)}`,
    '',
    `Products needing action: ${reorderItems.length + overstockItems.length}`
  ];

  if (reorderItems.length) {
    if (zeroStockItems.length) {
      lines.push('');
      lines.push(`<b>STOCKOUT (${zeroStockItems.length})</b>`);
      lines.push('<pre>');
      lines.push('PRODUCT              SKU          STOCK/MIN REORDER');
      lines.push('-------------------- ------------ --------- -------');
      lines.push(...stockRows(zeroStockItems));
      lines.push('</pre>');
      if (zeroStockItems.length > 12) lines.push(`+${zeroStockItems.length - 12} more stockouts`);
    }
    if (lowStockItems.length) {
      lines.push('');
      lines.push(`<b>LOW STOCK (${lowStockItems.length})</b>`);
      lines.push('<pre>');
      lines.push('PRODUCT              SKU          STOCK/MIN REORDER');
      lines.push('-------------------- ------------ --------- -------');
      lines.push(...stockRows(lowStockItems));
      lines.push('</pre>');
      if (lowStockItems.length > 12) lines.push(`+${lowStockItems.length - 12} more low-stock products`);
    }
  } else if (!overstockItems.length) {
    lines.push('');
    lines.push('No stock actions needed.');
  }

  if (overstockItems.length) {
    lines.push('', `<b>POTENTIAL OVERSTOCK (${overstockItems.length})</b>`);
    lines.push(...overstockItems.slice(0, 5).map((item) =>
      `- ${escapeHtml(truncate(item.name, 32))}${item.sku ? ` · ${escapeHtml(truncate(item.sku, 14))}` : ''} · ${escapeHtml(item.excess_quantity)} excess units`
    ));
    if (overstockItems.length > 5) lines.push(`+${overstockItems.length - 5} more overstock products`);
  }

  if (digest.sections.stock_value) {
    lines.push('', `Stock value: ${escapeHtml(digest.stockValue)}`);
  }
  if (digest.sections.expiry) {
    const batches = digest.expiryBatches || [];
    lines.push('', `<b>EXPIRY RISKS (${batches.length})</b>`);
    lines.push(...(batches.length
      ? batches.slice(0, 5).map((batch) =>
        `- ${escapeHtml(truncate(batch.product_name, 32))} · batch ${escapeHtml(batch.batch_id ?? '—')} · ${escapeHtml(batch.quantity_remaining)} units · ${escapeHtml(String(batch.expiry_date).slice(0, 10))}`
      )
      : ['None']));
    if (batches.length > 5) lines.push(`+${batches.length - 5} more batches`);
  }
  if (digest.sections.deliveries) {
    const orders = digest.overdueOrders || [];
    lines.push('', `<b>OVERDUE DELIVERIES (${orders.length})</b>`);
    lines.push(...(orders.length
      ? orders.slice(0, 5).map((order) =>
        `- PO #${escapeHtml(order.id)} · ${escapeHtml(truncate(order.supplier_name, 28))} · due ${escapeHtml(String(order.expected_delivery_date).slice(0, 10))}`
      )
      : ['None']));
    if (orders.length > 5) lines.push(`+${orders.length - 5} more overdue orders`);
  }
  if (digest.sections.purchase_orders) {
    const orders = digest.pendingOrders || [];
    lines.push('', `<b>PENDING PURCHASE ORDERS (${orders.length})</b>`);
    lines.push(...(orders.length
      ? orders.slice(0, 5).map((order) =>
        `- PO #${escapeHtml(order.id)} · ${escapeHtml(truncate(order.supplier_name, 28))} · ${escapeHtml(order.status)}${order.expected_delivery_date ? ` · due ${escapeHtml(String(order.expected_delivery_date).slice(0, 10))}` : ''}`
      )
      : ['None']));
    if (orders.length > 5) lines.push(`+${orders.length - 5} more purchase orders`);
  }
  return {
    text: lines.join('\n').slice(0, 4096),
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
  getProviderStatus,
  listTelegramChats,
  renderDigestTelegram,
  renderTelegramAlert,
  sendTelegramMessage
};

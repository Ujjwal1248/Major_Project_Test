const Razorpay = require('razorpay');
const logger = require('../utils/logger');
const pool = require('../db/db');
const { calculateInvoiceTotals } = require('../utils/invoice-totals');
const {
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature
} = require('../utils/razorpay-signature');
const {
  allocateFefo,
  createBatch,
  restoreAllocations
} = require('../utils/inventory-batches');

const isValidId = value => /^\d+$/.test(String(value || ''));

const getRazorpayClient = () => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    const error = new Error('Online payments are not configured. Contact the store.');
    error.statusCode = 503;
    throw error;
  }
  return { client: new Razorpay({ key_id: keyId, key_secret: keySecret }), keyId, keySecret };
};

const listRequests = async ({ userId = null, status = null } = {}) => {
  const result = await pool.query(
    `SELECT r.*,
            u.email AS account_email,
            COALESCE((
              SELECT json_agg(json_build_object(
                'id', i.id,
                'productId', i.product_id,
                'name', i.product_name,
                'sku', i.sku,
                'quantity', i.quantity,
                'unitPrice', i.unit_price,
                'gstAmount', i.gst_amount,
                'lineTotal', i.line_total
              ) ORDER BY i.id)
              FROM customer_purchase_request_items i
              WHERE i.request_id = r.id
            ), '[]'::json) AS items
     FROM customer_purchase_requests r
     JOIN users u ON u.id = r.customer_user_id
     WHERE ($1::integer IS NULL OR r.customer_user_id = $1)
       AND ($2::text IS NULL OR r.status = $2)
     ORDER BY r.created_at DESC
     LIMIT 200`,
    [userId, status]
  );
  return result.rows;
};

const finalizeCapturedPurchase = async (client, request, payment) => {
  const expectedAmount = Math.round(Number(request.total) * 100);
  const itemsResult = await client.query(
    `SELECT id, product_id, quantity, unit_price
     FROM customer_purchase_request_items
     WHERE request_id = $1
     ORDER BY id`,
    [request.id]
  );
  if (!itemsResult.rows.length || itemsResult.rows.some(item => !item.product_id)) {
    const error = new Error('The approved purchase no longer has valid product records.');
    error.statusCode = 409;
    throw error;
  }
  const totals = calculateInvoiceTotals(
    itemsResult.rows.map(item => ({
      productId: Number(item.product_id),
      quantity: Number(item.quantity),
      rate: Number(item.unit_price)
    })),
    18
  );
  if (Math.round(totals.total * 100) !== expectedAmount) {
    const error = new Error('The approved purchase total no longer matches its saved items.');
    error.statusCode = 409;
    throw error;
  }

  const invoiceNumber = `INV-${Date.now()}-PR${request.id}`;
  const paymentMethod = payment.method === 'card'
    ? 'card'
    : payment.method === 'wallet'
      ? 'wallet'
      : 'upi';
  const invoiceResult = await client.query(
    `INSERT INTO invoices
       (invoice_number, subtotal, tax, discount, discount_percentage, total, payment_method, notes)
     VALUES ($1, $2, $3, 0, 0, $4, $5, $6)
     RETURNING *`,
    [
      invoiceNumber,
      totals.subtotal,
      totals.tax,
      totals.total,
      paymentMethod,
      `Customer order #${request.id} - ${request.customer_name}`
    ]
  );
  const invoice = invoiceResult.rows[0];
  const requestItemByProduct = new Map(
    itemsResult.rows.map((item) => [Number(item.product_id), Number(item.id)])
  );
  for (const item of totals.items) {
    const invoiceItemResult = await client.query(
      `INSERT INTO invoice_items (invoice_id, product_id, quantity, rate, gst_percentage, gst_amount, total)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [invoice.id, item.productId, item.quantity, item.rate, item.gstPercentage, item.gstAmount, item.lineTotal]
    );
    await client.query(
      'UPDATE customer_purchase_request_items SET invoice_item_id = $1 WHERE id = $2',
      [invoiceItemResult.rows[0].id, requestItemByProduct.get(item.productId)]
    );
    await client.query(
      `INSERT INTO sales (product_id, quantity, total_amount, payment_method, sale_date, transaction_id)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, $5)`,
      [item.productId, item.quantity, item.lineTotal, paymentMethod, invoiceNumber]
    );
  }
  await client.query(
    `UPDATE customer_purchase_requests
     SET status = 'paid', payment_status = 'paid',
         razorpay_payment_id = $2, invoice_id = $3,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1`,
    [request.id, payment.id, invoice.id]
  );
  return { invoiceId: invoice.id, invoiceNumber };
};

const createPurchaseRequest = async (req, res) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    const submittedItems = req.body.items;
    if (!Array.isArray(submittedItems) || submittedItems.length === 0 || submittedItems.length > 100) {
      return res.status(400).json({ success: false, message: 'Choose between 1 and 100 products.' });
    }

    const quantities = new Map();
    for (const item of submittedItems) {
      const productId = Number(item.productId);
      const quantity = Number(item.quantity);
      if (!Number.isInteger(productId) || productId <= 0 ||
        !Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({ success: false, message: 'The cart contains an invalid product or quantity.' });
      }
      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
    }

    await client.query('BEGIN');
    transactionStarted = true;
    const userResult = await client.query(
      'SELECT id, name, email FROM users WHERE id = $1 AND role = $2',
      [req.user.id, 'customer']
    );
    if (!userResult.rows.length) {
      const error = new Error('Customer account not found');
      error.statusCode = 404;
      throw error;
    }

    const productIds = [...quantities.keys()].sort((a, b) => a - b);
    const productsResult = await client.query(
      `SELECT id, name, sku, selling_price, stock_quantity
       FROM products
       WHERE is_active = TRUE AND id = ANY($1::int[])
       ORDER BY id
       FOR UPDATE`,
      [productIds]
    );
    const products = new Map(productsResult.rows.map(product => [Number(product.id), product]));
    if (products.size !== productIds.length) {
      const error = new Error('One or more selected products are no longer available.');
      error.statusCode = 400;
      throw error;
    }

    const items = [];
    for (const productId of productIds) {
      const product = products.get(productId);
      const quantity = quantities.get(productId);
      const price = Number(product.selling_price);
      if (!Number.isFinite(price) || price <= 0) {
        const error = new Error(`${product.name} does not have a verified selling price.`);
        error.statusCode = 400;
        throw error;
      }
      if (Number(product.stock_quantity) < quantity) {
        const error = new Error(`Not enough stock for ${product.name}.`);
        error.statusCode = 409;
        throw error;
      }
      items.push({ productId, quantity, rate: price, product });
    }

    const totals = calculateInvoiceTotals(
      items.map(({ productId, quantity, rate }) => ({ productId, quantity, rate })),
      18
    );
    const requestResult = await client.query(
      `INSERT INTO customer_purchase_requests
         (customer_user_id, customer_name, customer_email, subtotal, tax, total)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        req.user.id,
        userResult.rows[0].name,
        userResult.rows[0].email,
        totals.subtotal,
        totals.tax,
        totals.total
      ]
    );
    const request = requestResult.rows[0];

    for (let index = 0; index < totals.items.length; index += 1) {
      const item = totals.items[index];
      const product = products.get(item.productId);
      await client.query(
        `INSERT INTO customer_purchase_request_items
           (request_id, product_id, product_name, sku, quantity, unit_price, gst_percentage, gst_amount, line_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          request.id,
          item.productId,
          product.name,
          product.sku,
          item.quantity,
          item.rate,
          item.gstPercentage,
          item.gstAmount,
          item.lineTotal
        ]
      );
    }

    await client.query('COMMIT');
    transactionStarted = false;
    res.status(201).json({
      success: true,
      message: 'Purchase request sent for staff approval.',
      request: {
        ...request,
        items: totals.items.map((item, index) => ({
          ...item,
          name: items[index].product.name,
          sku: items[index].product.sku
        }))
      }
    });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    logger.error('createPurchaseRequest error', { message: error.message, stack: error.stack });
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Failed to submit purchase request.'
    });
  } finally {
    client.release();
  }
};

const getMyPurchaseRequests = async (req, res) => {
  try {
    const requests = await listRequests({ userId: req.user.id });
    res.json({ success: true, requests });
  } catch (error) {
    logger.error('getMyPurchaseRequests error', { message: error.message, stack: error.stack });
    res.status(500).json({ success: false, message: 'Failed to load your purchase requests.' });
  }
};

const getPurchaseRequests = async (req, res) => {
  try {
    const status = req.query.status || null;
    const validStatuses = ['pending', 'approved', 'rejected', 'paid', 'cancelled'];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid purchase request status.' });
    }
    const requests = await listRequests({ status });
    res.json({ success: true, requests });
  } catch (error) {
    logger.error('getPurchaseRequests error', { message: error.message, stack: error.stack });
    res.status(500).json({ success: false, message: 'Failed to load purchase requests.' });
  }
};

const approvePurchaseRequest = async (req, res) => {
  if (!isValidId(req.params.requestId)) {
    return res.status(400).json({ success: false, message: 'Invalid purchase request.' });
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const requestResult = await client.query(
      'SELECT id, status FROM customer_purchase_requests WHERE id = $1 FOR UPDATE',
      [req.params.requestId]
    );
    if (!requestResult.rows.length) {
      const error = new Error('Purchase request not found.');
      error.statusCode = 404;
      throw error;
    }
    if (requestResult.rows[0].status !== 'pending') {
      const error = new Error('Only pending requests can be approved.');
      error.statusCode = 409;
      throw error;
    }

    const itemsResult = await client.query(
      `SELECT id, product_id, quantity
       FROM customer_purchase_request_items
       WHERE request_id = $1
       ORDER BY product_id, id`,
      [req.params.requestId]
    );
    const productIds = [...new Set(itemsResult.rows.map(item => Number(item.product_id)))].sort((a, b) => a - b);
    const productsResult = await client.query(
      `SELECT id, name, stock_quantity
       FROM products
       WHERE id = ANY($1::int[])
       ORDER BY id
       FOR UPDATE`,
      [productIds]
    );
    const products = new Map(productsResult.rows.map(product => [Number(product.id), product]));
    const requestedByProduct = new Map();
    for (const item of itemsResult.rows) {
      const productId = Number(item.product_id);
      requestedByProduct.set(productId, (requestedByProduct.get(productId) || 0) + Number(item.quantity));
    }
    for (const [productId, quantity] of requestedByProduct) {
      const product = products.get(productId);
      if (!product || Number(product.stock_quantity) < quantity) {
        const error = new Error(`Not enough stock to approve ${product?.name || `product ${productId}`}.`);
        error.statusCode = 409;
        throw error;
      }
    }
    for (const item of itemsResult.rows) {
      await allocateFefo(client, Number(item.product_id), Number(item.quantity), {
        movementType: 'customer_reservation',
        referenceType: 'customer_request_item',
        referenceId: item.id,
        createdBy: req.user?.id
      });
    }
    for (const [productId, quantity] of requestedByProduct) {
      await client.query(
        'UPDATE products SET stock_quantity = stock_quantity - $1 WHERE id = $2',
        [quantity, productId]
      );
    }
    const updated = await client.query(
      `UPDATE customer_purchase_requests
       SET status = 'approved', approved_by = $2, approved_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING id, status, payment_status, expires_at`,
      [req.params.requestId, req.user.id]
    );
    await client.query('COMMIT');
    transactionStarted = false;
    res.json({ success: true, request: updated.rows[0] });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    logger.error('approvePurchaseRequest error', { message: error.message, stack: error.stack });
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Failed to approve purchase request.'
    });
  } finally {
    client.release();
  }
};

const rejectPurchaseRequest = async (req, res) => {
  if (!isValidId(req.params.requestId)) {
    return res.status(400).json({ success: false, message: 'Invalid purchase request.' });
  }
  try {
    const result = await pool.query(
      `UPDATE customer_purchase_requests
       SET status = 'rejected', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending'
       RETURNING id, status`,
      [req.params.requestId]
    );
    if (!result.rows.length) {
      return res.status(409).json({ success: false, message: 'Only pending requests can be rejected.' });
    }
    res.json({ success: true, request: result.rows[0] });
  } catch (error) {
    logger.error('rejectPurchaseRequest error', { message: error.message, stack: error.stack });
    res.status(500).json({ success: false, message: 'Failed to reject purchase request.' });
  }
};

const cancelApprovedPurchaseRequest = async (req, res) => {
  if (!isValidId(req.params.requestId)) {
    return res.status(400).json({ success: false, message: 'Invalid purchase request.' });
  }
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const requestResult = await client.query(
      `SELECT id, status, payment_status, razorpay_order_id
       FROM customer_purchase_requests WHERE id = $1 FOR UPDATE`,
      [req.params.requestId]
    );
    const request = requestResult.rows[0];
    if (!request) {
      const error = new Error('Purchase request not found.');
      error.statusCode = 404;
      throw error;
    }
    if (request.status !== 'approved' || request.payment_status === 'paid' || request.razorpay_order_id) {
      const error = new Error('This approved request cannot be cancelled after payment has started.');
      error.statusCode = 409;
      throw error;
    }
    const items = await client.query(
      `SELECT id, product_id, quantity
       FROM customer_purchase_request_items
       WHERE request_id = $1
       ORDER BY product_id, id`,
      [req.params.requestId]
    );
    const productIds = [...new Set(items.rows.map((item) => Number(item.product_id)))].sort((a, b) => a - b);
    const productRows = await client.query(
      'SELECT id, stock_quantity, cost_price, expiry_date FROM products WHERE id = ANY($1::integer[]) ORDER BY id FOR UPDATE',
      [productIds]
    );
    const products = new Map(productRows.rows.map((product) => [Number(product.id), product]));
    const releasedByProduct = new Map();
    for (const item of items.rows) {
      const released = await restoreAllocations(client, {
        referenceType: 'customer_request_item',
        referenceId: item.id,
        movementTypes: ['customer_reservation'],
        restoreMovementType: 'reservation_release',
        createdBy: req.user?.id
      });
      if (released < Number(item.quantity)) {
        const remaining = Number(item.quantity) - released;
        const product = products.get(Number(item.product_id));
        await createBatch(client, {
          productId: Number(item.product_id),
          quantity: remaining,
          unitCost: Number(product.cost_price),
          expiryDate: product.expiry_date ? String(product.expiry_date).slice(0, 10) : null,
          source: 'manual_adjustment',
          createdBy: req.user?.id,
          referenceType: 'legacy_customer_request_release',
          referenceId: item.id,
          movementType: 'reservation_release',
          reason: 'Released stock for a customer request reserved before batch tracking'
        });
      }
      const productId = Number(item.product_id);
      releasedByProduct.set(productId, (releasedByProduct.get(productId) || 0) + Number(item.quantity));
    }
    for (const [productId, quantity] of releasedByProduct) {
      await client.query(
        'UPDATE products SET stock_quantity = stock_quantity + $1 WHERE id = $2',
        [quantity, productId]
      );
    }
    await client.query(
      `UPDATE customer_purchase_requests
       SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [req.params.requestId]
    );
    await client.query('COMMIT');
    transactionStarted = false;
    res.json({ success: true, message: 'Approved request cancelled and stock released.' });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    logger.error('cancelApprovedPurchaseRequest error', { message: error.message, stack: error.stack });
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Failed to cancel approved request.'
    });
  } finally {
    client.release();
  }
};

const createPurchasePaymentOrder = async (req, res) => {
  if (!isValidId(req.params.requestId)) {
    return res.status(400).json({ success: false, message: 'Invalid purchase request.' });
  }
  let gateway;
  try {
    gateway = getRazorpayClient();
  } catch (error) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const result = await client.query(
      `SELECT id, customer_user_id, customer_name, customer_email, status, payment_status, total, razorpay_order_id
       FROM customer_purchase_requests
       WHERE id = $1
       FOR UPDATE`,
      [req.params.requestId]
    );
    const request = result.rows[0];
    if (!request || Number(request.customer_user_id) !== Number(req.user.id)) {
      const error = new Error('Purchase request not found.');
      error.statusCode = 404;
      throw error;
    }
    if (request.status !== 'approved' || request.payment_status === 'paid') {
      const error = new Error('Only approved, unpaid requests can be paid.');
      error.statusCode = 409;
      throw error;
    }

    const amount = Math.round(Number(request.total) * 100);
    let order;
    if (request.razorpay_order_id) {
      order = { id: request.razorpay_order_id, amount, currency: 'INR' };
      await client.query(
        `UPDATE customer_purchase_requests
         SET payment_status = 'pending', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [request.id]
      );
    } else {
      order = await gateway.client.orders.create({
        amount,
        currency: 'INR',
        receipt: `PR-${request.id}-${Date.now()}`,
        notes: { purchase_request_id: String(request.id) }
      });
      await client.query(
        `UPDATE customer_purchase_requests
         SET razorpay_order_id = $2, payment_status = 'pending', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [request.id, order.id]
      );
    }

    await client.query('COMMIT');
    transactionStarted = false;
    res.status(201).json({
      success: true,
      keyId: gateway.keyId,
      order: { id: order.id, amount: order.amount, currency: order.currency },
      customerName: {
        customer_name: request.customer_name,
        customer_email: request.customer_email
      }
    });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    const message = error.message || error.error?.description || 'Razorpay order creation failed';
    logger.error('createPurchasePaymentOrder error', { message, stack: error.stack });
    res.status(error.statusCode || 502).json({
      success: false,
      message: error.statusCode ? message : 'Could not start online payment. Try again.'
    });
  } finally {
    client.release();
  }
};

const verifyPurchasePayment = async (req, res) => {
  if (!isValidId(req.params.requestId)) {
    return res.status(400).json({ success: false, message: 'Invalid purchase request.' });
  }
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!verifyRazorpaySignature({ orderId, paymentId, signature, secret: keySecret })) {
    return res.status(400).json({ success: false, message: 'Payment signature verification failed.' });
  }

  let gateway;
  try {
    gateway = getRazorpayClient();
  } catch (error) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const result = await client.query(
      `SELECT * FROM customer_purchase_requests WHERE id = $1 FOR UPDATE`,
      [req.params.requestId]
    );
    const request = result.rows[0];
    if (!request || Number(request.customer_user_id) !== Number(req.user.id)) {
      const error = new Error('Purchase request not found.');
      error.statusCode = 404;
      throw error;
    }
    if (request.razorpay_order_id !== orderId) {
      const error = new Error('Payment does not match this purchase request.');
      error.statusCode = 400;
      throw error;
    }
    if (request.status === 'paid' && request.razorpay_payment_id === paymentId) {
      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({
        success: true,
        message: 'Payment already verified.',
        invoiceId: request.invoice_id
      });
    }
    if (request.status !== 'approved' || !['pending', 'failed'].includes(request.payment_status)) {
      const error = new Error('This purchase request is not awaiting payment.');
      error.statusCode = 409;
      throw error;
    }

    const expectedAmount = Math.round(Number(request.total) * 100);
    let payment = await gateway.client.payments.fetch(paymentId);
    if (payment.order_id !== orderId || Number(payment.amount) !== expectedAmount || payment.currency !== 'INR') {
      const error = new Error('Payment details do not match the approved purchase.');
      error.statusCode = 400;
      throw error;
    }
    if (payment.status === 'authorized') {
      payment = await gateway.client.payments.capture(paymentId, expectedAmount, 'INR');
    }
    if (payment.status !== 'captured') {
      const error = new Error('Payment has not been captured. No sale was recorded.');
      error.statusCode = 409;
      throw error;
    }

    const completed = await finalizeCapturedPurchase(client, request, payment);

    await client.query('COMMIT');
    transactionStarted = false;
    res.json({
      success: true,
      message: 'Payment verified and purchase completed.',
      invoiceId: completed.invoiceId,
      invoiceNumber: completed.invoiceNumber
    });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    const message = error.message || error.error?.description || 'Payment could not be verified with Razorpay';
    logger.error('verifyPurchasePayment error', { message, stack: error.stack });
    res.status(error.statusCode || 502).json({
      success: false,
      message: error.statusCode ? message : 'Payment verification failed. Contact the store before retrying.'
    });
  } finally {
    client.release();
  }
};

const handleRazorpayWebhook = async (req, res) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const signature = req.headers['x-razorpay-signature'];
  if (!webhookSecret) {
    return res.status(503).json({ success: false, message: 'Razorpay webhooks are not configured.' });
  }
  if (!verifyRazorpayWebhookSignature({ body: req.rawBody, signature, secret: webhookSecret })) {
    return res.status(400).json({ success: false, message: 'Webhook signature verification failed.' });
  }

  const event = req.body?.event;
  const payment = req.body?.payload?.payment?.entity;
  if (!['payment.captured', 'payment.failed'].includes(event) || !payment?.order_id) {
    return res.status(200).json({ success: true, received: true });
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const result = await client.query(
      'SELECT * FROM customer_purchase_requests WHERE razorpay_order_id = $1 FOR UPDATE',
      [payment.order_id]
    );
    const request = result.rows[0];
    if (!request) {
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(200).json({ success: true, received: true });
    }
    if (request.status === 'paid') {
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(200).json({ success: true, received: true });
    }
    if (request.status !== 'approved' || request.payment_status === 'paid') {
      const error = new Error('Payment event does not match an approved purchase.');
      error.statusCode = 409;
      throw error;
    }

    if (event === 'payment.failed') {
      await client.query(
        `UPDATE customer_purchase_requests
         SET payment_status = 'failed', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [request.id]
      );
    } else {
      const expectedAmount = Math.round(Number(request.total) * 100);
      if (!payment.id || payment.status !== 'captured' ||
        Number(payment.amount) !== expectedAmount || payment.currency !== 'INR') {
        const error = new Error('Captured payment does not match the approved purchase.');
        error.statusCode = 400;
        throw error;
      }
      await finalizeCapturedPurchase(client, request, payment);
    }

    await client.query('COMMIT');
    transactionStarted = false;
    res.status(200).json({ success: true, received: true });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    logger.error('handleRazorpayWebhook error', { message: error.message, stack: error.stack });
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Webhook processing failed.'
    });
  } finally {
    client.release();
  }
};

module.exports = {
  createPurchaseRequest,
  getMyPurchaseRequests,
  getPurchaseRequests,
  approvePurchaseRequest,
  rejectPurchaseRequest,
  cancelApprovedPurchaseRequest,
  createPurchasePaymentOrder,
  verifyPurchasePayment,
  handleRazorpayWebhook
};

const pool = require('../db/db');
const logger = require('../utils/logger');
const { delPattern } = require('../utils/cache');
const { createReplenishmentRecommendation } = require('../utils/replenishment');
const {
  getPurchaseOrderTransition,
  isValidReceiptQuantity,
  getReceivedOrderStatus
} = require('../utils/purchase-order-workflow');
const { getDatasetSignature } = require('./forecast-jobs.controller');
const { createBatch } = require('../utils/inventory-batches');
const { purchaseOrderStatusChanged } = require('./notification.controller');

const VALID_STATUSES = new Set([
  'draft', 'pending', 'approved', 'partially_received', 'received', 'cancelled'
]);
const MAX_INTEGER = 2147483647;
const MAX_ORDER_TOTAL = 999999999999.99;
const integer = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const validDate = (value) => value == null || (
  typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
);
const parseItems = (items) => {
  if (!Array.isArray(items) || items.length === 0) return null;
  const parsed = items.map((item) => ({
    product_id: Number(item?.product_id),
    quantity: Number(item?.quantity),
    unit_cost: item?.unit_cost === '' || item?.unit_cost == null
      ? Number.NaN
      : Number(item.unit_cost)
  }));
  if (parsed.some((item) =>
    !integer(item.product_id)
    || !integer(item.quantity)
    || item.quantity > MAX_INTEGER
    || !Number.isFinite(item.unit_cost)
    || item.unit_cost < 0
    || item.unit_cost > 99999999.99
    || item.quantity * item.unit_cost > MAX_ORDER_TOTAL
  ) || new Set(parsed.map((item) => item.product_id)).size !== parsed.length) {
    return null;
  }
  if (parsed.reduce((total, item) => total + item.quantity * item.unit_cost, 0) > MAX_ORDER_TOTAL) {
    return null;
  }
  return parsed;
};

const serializeOrder = (row) => ({
  ...row,
  id: Number(row.id),
  total: Number(row.total || 0),
  item_count: Number(row.item_count || 0)
});

const getOrderDetails = async (client, orderId) => {
  const orderResult = await client.query(
    `SELECT po.*, s.name AS current_supplier_name,
            COALESCE(SUM(poi.quantity * poi.unit_cost), 0)::numeric(14,2) AS total,
            COUNT(poi.id)::integer AS item_count
     FROM purchase_orders po
     LEFT JOIN suppliers s ON s.id = po.supplier_id
     LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
     WHERE po.id = $1
     GROUP BY po.id, s.name`,
    [orderId]
  );
  if (!orderResult.rows[0]) return null;
  const items = await client.query(
    `SELECT poi.*, p.stock_quantity
     FROM purchase_order_items poi
     LEFT JOIN products p ON p.id = poi.product_id
     WHERE poi.purchase_order_id = $1
     ORDER BY poi.id`,
    [orderId]
  );
  const receipts = await client.query(
    `SELECT r.id, r.idempotency_key, r.notes, r.received_at,
            u.name AS received_by_name,
            COALESCE(json_agg(json_build_object(
              'product_id', ri.product_id,
              'product_name', poi.product_name,
              'quantity', ri.quantity,
              'unit_cost', ri.unit_cost,
              'expiry_date', ri.expiry_date
            )) FILTER (WHERE ri.id IS NOT NULL), '[]'::json) AS items
     FROM purchase_order_receipts r
     LEFT JOIN users u ON u.id = r.received_by
     LEFT JOIN purchase_order_receipt_items ri ON ri.receipt_id = r.id
     LEFT JOIN purchase_order_items poi ON poi.id = ri.purchase_order_item_id
     WHERE r.purchase_order_id = $1
     GROUP BY r.id, u.name
     ORDER BY r.received_at DESC`,
    [orderId]
  );
  return {
    ...serializeOrder(orderResult.rows[0]),
    supplier_name: orderResult.rows[0].current_supplier_name || orderResult.rows[0].supplier_name,
    items: items.rows,
    receipts: receipts.rows
  };
};

const saveOrderItems = async (client, supplierId, items) => {
  const supplier = await client.query('SELECT id, name FROM suppliers WHERE id = $1 FOR SHARE', [supplierId]);
  if (!supplier.rows[0]) return { error: 'Supplier not found' };
  const products = await client.query(
    `SELECT p.id, p.name, p.sku, sp.unit_cost
     FROM products p
     JOIN supplier_products sp ON sp.product_id = p.id AND sp.supplier_id = $1
     WHERE p.id = ANY($2::integer[]) AND p.is_active = TRUE AND sp.available = TRUE
     FOR SHARE OF p, sp`,
    [supplierId, items.map((item) => item.product_id)]
  );
  if (products.rows.length !== items.length) {
    return { error: 'Each order product must be active and available from the selected supplier' };
  }
  const productById = new Map(products.rows.map((row) => [Number(row.id), row]));
  for (const item of items) {
    const product = productById.get(item.product_id);
    if (!product) return { error: 'Invalid supplier product' };
    if (!Number.isFinite(item.unit_cost)) item.unit_cost = Number(product.unit_cost);
  }
  return { supplier: supplier.rows[0], products: productById };
};

const replaceOrderItems = async (client, orderId, items, productById) => {
  await client.query('DELETE FROM purchase_order_items WHERE purchase_order_id = $1', [orderId]);
  for (const item of items) {
    const product = productById.get(item.product_id);
    await client.query(
      `INSERT INTO purchase_order_items
       (purchase_order_id, product_id, product_name, sku, quantity, unit_cost)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orderId, item.product_id, product.name, product.sku, item.quantity, item.unit_cost]
    );
  }
};

const getSuppliers = async (req, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const result = await pool.query(
      `SELECT s.*,
              COUNT(DISTINCT sp.product_id)::integer AS product_count,
              COUNT(DISTINCT po.id)::integer AS purchase_order_count
       FROM suppliers s
       LEFT JOIN supplier_products sp ON sp.supplier_id = s.id
       LEFT JOIN purchase_orders po ON po.supplier_id = s.id
       WHERE $1 = '' OR s.name ILIKE '%' || $1 || '%'
          OR COALESCE(s.contact_name, '') ILIKE '%' || $1 || '%'
          OR COALESCE(s.email, '') ILIKE '%' || $1 || '%'
          OR COALESCE(s.phone, '') ILIKE '%' || $1 || '%'
       GROUP BY s.id
       ORDER BY s.name`,
      [search]
    );
    return res.json({ success: true, suppliers: result.rows });
  } catch (error) {
    logger.error('getSuppliers failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load suppliers' });
  }
};

const getSupplier = async (req, res) => {
  if (!integer(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid supplier ID' });
  try {
    const supplierResult = await pool.query('SELECT * FROM suppliers WHERE id = $1', [req.params.id]);
    if (!supplierResult.rows[0]) return res.status(404).json({ success: false, message: 'Supplier not found' });
    const [products, history] = await Promise.all([
      pool.query(
        `SELECT p.id AS product_id, p.name, p.sku, sp.unit_cost, sp.lead_time_days,
                sp.available, p.stock_quantity
         FROM supplier_products sp JOIN products p ON p.id = sp.product_id
         WHERE sp.supplier_id = $1 ORDER BY p.name`,
        [req.params.id]
      ),
      pool.query(
        `SELECT po.id, po.status, po.created_at,
                COALESCE(SUM(poi.quantity * poi.unit_cost), 0)::numeric(14,2) AS total
         FROM purchase_orders po
         LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
         WHERE po.supplier_id = $1
         GROUP BY po.id ORDER BY po.created_at DESC LIMIT 50`,
        [req.params.id]
      )
    ]);
    return res.json({ success: true, supplier: { ...supplierResult.rows[0], products: products.rows, purchase_history: history.rows } });
  } catch (error) {
    logger.error('getSupplier failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load supplier details' });
  }
};

const saveSupplier = async (req, res) => {
  const supplierId = req.params.id === undefined ? null : Number(req.params.id);
  if (supplierId !== null && !integer(supplierId)) return res.status(400).json({ success: false, message: 'Invalid supplier ID' });
  const { name, contact_name, email, phone, address, lead_time_days, products } = req.body || {};
  const leadTime = Number(lead_time_days ?? 7);
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 255
      || !Number.isInteger(leadTime) || leadTime < 0 || leadTime > 3650
      || (contact_name != null && (typeof contact_name !== 'string' || contact_name.length > 255))
      || (email != null && (typeof email !== 'string' || email.length > 320
        || (email !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))))
      || (phone != null && (typeof phone !== 'string' || phone.length > 50))
      || (address != null && (typeof address !== 'string' || address.length > 2000))
      || (products !== undefined && (!Array.isArray(products) || products.some((product) => !product || typeof product !== 'object')))) {
    return res.status(400).json({ success: false, message: 'Provide a supplier name, valid lead time, and product list' });
  }
  const mappedProducts = products === undefined
    ? undefined
    : products.length === 0
      ? []
      : parseItems(products.map((product) => ({
      product_id: product.product_id,
      quantity: 1,
      unit_cost: product.unit_cost
    })));
  if (products !== undefined && (!mappedProducts || products.some((product) =>
    product.lead_time_days != null && product.lead_time_days !== '' && (
      !Number.isInteger(Number(product.lead_time_days))
      || Number(product.lead_time_days) < 0
      || Number(product.lead_time_days) > 3650
    ) || (product.available != null && typeof product.available !== 'boolean')
  ))) {
    return res.status(400).json({ success: false, message: 'Supplier products need unique product IDs and non-negative costs/lead times' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let supplier;
    if (supplierId === null) {
      const inserted = await client.query(
        `INSERT INTO suppliers (name, contact_name, email, phone, address, lead_time_days)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [name.trim(), contact_name || null, email || null, phone || null, address || null, leadTime]
      );
      supplier = inserted.rows[0];
    } else {
      const updated = await client.query(
        `UPDATE suppliers SET name = $1, contact_name = $2, email = $3, phone = $4,
         address = $5, lead_time_days = $6, updated_at = CURRENT_TIMESTAMP
         WHERE id = $7 RETURNING *`,
        [name.trim(), contact_name || null, email || null, phone || null, address || null, leadTime, supplierId]
      );
      if (!updated.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Supplier not found' });
      }
      supplier = updated.rows[0];
    }

    if (mappedProducts !== undefined) {
      const productRows = await client.query(
        'SELECT id FROM products WHERE id = ANY($1::integer[]) AND is_active = TRUE',
        [mappedProducts.map((item) => item.product_id)]
      );
      if (productRows.rows.length !== mappedProducts.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'All supplied products must be active products' });
      }
      await client.query('DELETE FROM supplier_products WHERE supplier_id = $1', [supplier.id]);
      for (const [index, item] of mappedProducts.entries()) {
        await client.query(
          `INSERT INTO supplier_products (supplier_id, product_id, unit_cost, lead_time_days, available)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            supplier.id,
            item.product_id,
            item.unit_cost,
            products[index].lead_time_days === '' ? null : products[index].lead_time_days ?? null,
            products[index].available ?? true
          ]
        );
      }
    }
    await client.query('COMMIT');
    return res.status(supplierId === null ? 201 : 200).json({ success: true, supplier });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('saveSupplier failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not save supplier' });
  } finally {
    client.release();
  }
};

const deleteSupplier = async (req, res) => {
  if (!integer(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid supplier ID' });
  try {
    const result = await pool.query(
      `DELETE FROM suppliers s WHERE s.id = $1
       AND NOT EXISTS (SELECT 1 FROM purchase_orders po WHERE po.supplier_id = s.id)
       RETURNING s.id`,
      [req.params.id]
    );
    if (!result.rows[0]) {
      const exists = await pool.query('SELECT 1 FROM suppliers WHERE id = $1', [req.params.id]);
      return res.status(exists.rows.length ? 409 : 404).json({
        success: false,
        message: exists.rows.length ? 'Supplier has purchase history and cannot be deleted' : 'Supplier not found'
      });
    }
    return res.json({ success: true });
  } catch (error) {
    logger.error('deleteSupplier failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not delete supplier' });
  }
};

const getPurchaseOrders = async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  if (status && !VALID_STATUSES.has(status)) return res.status(400).json({ success: false, message: 'Invalid purchase order status' });
  try {
    const result = await pool.query(
      `SELECT po.*, COALESCE(s.name, po.supplier_name) AS current_supplier_name,
              COALESCE(SUM(poi.quantity * poi.unit_cost), 0)::numeric(14,2) AS total,
              COUNT(poi.id)::integer AS item_count
       FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id
       LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
       WHERE $1 = '' OR po.status = $1
       GROUP BY po.id, s.name ORDER BY po.created_at DESC LIMIT 200`,
      [status]
    );
    return res.json({ success: true, purchase_orders: result.rows.map((row) => ({
      ...serializeOrder(row),
      supplier_name: row.current_supplier_name
    })) });
  } catch (error) {
    logger.error('getPurchaseOrders failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load purchase orders' });
  }
};

const getPurchaseOrder = async (req, res) => {
  if (!integer(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid purchase order ID' });
  try {
    const order = await getOrderDetails(pool, req.params.id);
    return order
      ? res.json({ success: true, purchase_order: order })
      : res.status(404).json({ success: false, message: 'Purchase order not found' });
  } catch (error) {
    logger.error('getPurchaseOrder failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load purchase order' });
  }
};

const createPurchaseOrder = async (req, res) => {
  const supplierId = Number(req.body?.supplier_id);
  const items = parseItems(req.body?.items);
  if (!integer(supplierId) || !items || !validDate(req.body?.expected_delivery_date)
      || (req.body?.notes != null && (typeof req.body.notes !== 'string' || req.body.notes.length > 5000))) {
    return res.status(400).json({ success: false, message: 'A supplier, valid product lines, delivery date, and notes are required' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const validated = await saveOrderItems(client, supplierId, items);
    if (validated.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: validated.error });
    }
    const inserted = await client.query(
      `INSERT INTO purchase_orders
       (supplier_id, supplier_name, status, notes, created_by, expected_delivery_date)
       VALUES ($1, $2, 'draft', $3, $4, $5) RETURNING id`,
      [supplierId, validated.supplier.name, req.body.notes || null, req.user.id, req.body.expected_delivery_date || null]
    );
    await replaceOrderItems(client, inserted.rows[0].id, items, validated.products);
    await client.query('COMMIT');
    const order = await getOrderDetails(pool, inserted.rows[0].id);
    return res.status(201).json({ success: true, purchase_order: order });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('createPurchaseOrder failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not create purchase order' });
  } finally {
    client.release();
  }
};

const updatePurchaseOrder = async (req, res) => {
  const orderId = Number(req.params.id);
  const supplierId = Number(req.body?.supplier_id);
  const items = parseItems(req.body?.items);
  if (!integer(orderId) || !integer(supplierId) || !items || !validDate(req.body?.expected_delivery_date)
      || (req.body?.notes != null && (typeof req.body.notes !== 'string' || req.body.notes.length > 5000))) {
    return res.status(400).json({ success: false, message: 'A valid supplier and unique product lines are required' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT status FROM purchase_orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!existing.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Purchase order not found' });
    }
    if (existing.rows[0].status !== 'draft') {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'Only draft purchase orders can be edited' });
    }
    const validated = await saveOrderItems(client, supplierId, items);
    if (validated.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: validated.error });
    }
    await client.query(
      `UPDATE purchase_orders SET supplier_id = $1, supplier_name = $2, notes = $3,
       expected_delivery_date = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $5`,
      [supplierId, validated.supplier.name, req.body.notes || null, req.body.expected_delivery_date || null, orderId]
    );
    await replaceOrderItems(client, orderId, items, validated.products);
    await client.query('COMMIT');
    try {
      await purchaseOrderStatusChanged({
        orderId,
        oldStatus: order.rows[0].status,
        newStatus: nextStatus,
        userId: req.user.id
      });
    } catch (notificationError) {
      logger.warn('Purchase order status notification could not be recorded', {
        orderId,
        errorCode: notificationError.code || 'NOTIFICATION_EVENT_ERROR'
      });
    }
    return res.json({ success: true, purchase_order: await getOrderDetails(pool, orderId) });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('updatePurchaseOrder failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not update purchase order' });
  } finally {
    client.release();
  }
};

const transitionPurchaseOrder = async (req, res) => {
  const orderId = Number(req.params.id);
  const action = req.params.action;
  if (!integer(orderId) || !['submit', 'approve', 'cancel'].includes(action)) {
    return res.status(400).json({ success: false, message: 'Invalid purchase order action' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await client.query('SELECT status FROM purchase_orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!order.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Purchase order not found' });
    }
    let hasReceivedGoods = false;
    if (action === 'cancel') {
      const received = await client.query(
        'SELECT 1 FROM purchase_order_items WHERE purchase_order_id = $1 AND received_quantity > 0 LIMIT 1',
        [orderId]
      );
      hasReceivedGoods = received.rows.length > 0;
    }
    const nextStatus = getPurchaseOrderTransition(order.rows[0].status, action, hasReceivedGoods);
    if (!nextStatus) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: hasReceivedGoods
          ? 'A purchase order with received goods cannot be cancelled'
          : `Cannot ${action} a ${order.rows[0].status} purchase order`
      });
    }
    await client.query(
      `UPDATE purchase_orders SET status = $1, updated_at = CURRENT_TIMESTAMP,
       approved_by = CASE WHEN $1 = 'approved' THEN $2 ELSE approved_by END,
       approved_at = CASE WHEN $1 = 'approved' THEN CURRENT_TIMESTAMP ELSE approved_at END
       WHERE id = $3`,
      [nextStatus, req.user.id, orderId]
    );
    await client.query('COMMIT');
    return res.json({ success: true, purchase_order: await getOrderDetails(pool, orderId) });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('transitionPurchaseOrder failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not update purchase order status' });
  } finally {
    client.release();
  }
};

const receivePurchaseOrder = async (req, res) => {
  const orderId = Number(req.params.id);
  const key = req.get('Idempotency-Key') || req.body?.idempotency_key;
  const lines = req.body?.items;
  if (!integer(orderId) || typeof key !== 'string' || !key.trim() || key.length > 120
      || !Array.isArray(lines) || !lines.length || lines.some((line) => !line || typeof line !== 'object')) {
    return res.status(400).json({ success: false, message: 'A valid idempotency key and receipt lines are required' });
  }
  const items = lines.map((line) => ({
    item_id: Number(line.item_id),
    quantity: Number(line.quantity),
    expiry_date: line.expiry_date || null
  }));
  if (items.some((item) => !integer(item.item_id) || !integer(item.quantity) || item.quantity > MAX_INTEGER)
      || items.some((item) => !validDate(item.expiry_date))
      || new Set(items.map((item) => item.item_id)).size !== items.length) {
    return res.status(400).json({ success: false, message: 'Receipt lines require unique order item IDs, positive integer quantities, and valid expiry dates' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderResult = await client.query(
      'SELECT status, supplier_id FROM purchase_orders WHERE id = $1 FOR UPDATE',
      [orderId]
    );
    if (!orderResult.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Purchase order not found' });
    }
    const duplicate = await client.query(
      'SELECT id FROM purchase_order_receipts WHERE purchase_order_id = $1 AND idempotency_key = $2',
      [orderId, key.trim()]
    );
    if (duplicate.rows[0]) {
      await client.query('COMMIT');
      return res.json({ success: true, duplicate: true, receipt_id: duplicate.rows[0].id });
    }
    if (!['approved', 'partially_received'].includes(orderResult.rows[0].status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'Only approved purchase orders can be received' });
    }
    const receipt = await client.query(
      `INSERT INTO purchase_order_receipts (purchase_order_id, idempotency_key, received_by, notes)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [orderId, key.trim(), req.user.id, req.body.notes || null]
    );
    for (const line of items) {
      const orderItem = await client.query(
        `SELECT poi.id, poi.product_id, poi.quantity, poi.received_quantity, poi.unit_cost
         FROM purchase_order_items poi
         WHERE poi.id = $1 AND poi.purchase_order_id = $2 FOR UPDATE`,
        [line.item_id, orderId]
      );
      const item = orderItem.rows[0];
      if (!item || !isValidReceiptQuantity(item.quantity, item.received_quantity, line.quantity)) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: 'A receipt line exceeds the remaining quantity on the purchase order'
        });
      }
      const stock = await client.query(
        `UPDATE products SET stock_quantity = stock_quantity + $1, cost_price = $2,
         updated_at = CURRENT_TIMESTAMP
         WHERE id = $3 AND stock_quantity <= 2147483647 - $1
         RETURNING id`,
        [line.quantity, item.unit_cost, item.product_id]
      );
      if (!stock.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, message: 'Product stock is missing or would exceed the supported quantity' });
      }
      await client.query(
        'UPDATE purchase_order_items SET received_quantity = received_quantity + $1 WHERE id = $2',
        [line.quantity, item.id]
      );
      const receiptItem = await client.query(
        `INSERT INTO purchase_order_receipt_items
         (receipt_id, purchase_order_item_id, product_id, quantity, unit_cost, expiry_date)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [receipt.rows[0].id, item.id, item.product_id, line.quantity, item.unit_cost, line.expiry_date]
      );
      await createBatch(client, {
        productId: Number(item.product_id),
        supplierId: orderResult.rows[0].supplier_id,
        receiptItemId: receiptItem.rows[0].id,
        quantity: line.quantity,
        unitCost: Number(item.unit_cost),
        expiryDate: line.expiry_date,
        source: 'supplier_receipt',
        createdBy: req.user?.id,
        referenceType: 'purchase_receipt_item',
        referenceId: receiptItem.rows[0].id,
        movementType: 'receipt'
      });
    }
    const remaining = await client.query(
      `SELECT quantity, received_quantity
       FROM purchase_order_items WHERE purchase_order_id = $1`,
      [orderId]
    );
    const nextStatus = getReceivedOrderStatus(remaining.rows);
    await client.query(
      'UPDATE purchase_orders SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [nextStatus, orderId]
    );
    await client.query('COMMIT');
    try {
      await purchaseOrderStatusChanged({
        orderId,
        oldStatus: orderResult.rows[0].status,
        newStatus: nextStatus,
        userId: req.user.id
      });
    } catch (notificationError) {
      logger.warn('Purchase order receipt notification could not be recorded', {
        orderId,
        errorCode: notificationError.code || 'NOTIFICATION_EVENT_ERROR'
      });
    }
    await delPattern('products:*');
    await delPattern('dashboard:stats');
    return res.status(201).json({
      success: true,
      receipt_id: receipt.rows[0].id,
      purchase_order: await getOrderDetails(pool, orderId)
    });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('receivePurchaseOrder failed', { message: error.message });
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Could not receive purchase order goods'
    });
  } finally {
    client.release();
  }
};

const getReplenishmentData = async () => {
    const datasetSignature = await getDatasetSignature();
    const [products, suppliers] = await Promise.all([
      pool.query(
        `SELECT p.id, p.name, p.sku, p.category, p.stock_quantity,
                COALESCE(p.reorder_level, 0) AS reorder_level,
                COALESCE(recent.recent_daily, 0) AS recent_daily,
                COALESCE(recent.previous_daily, 0) AS previous_daily,
                COALESCE(incoming.quantity, 0) AS incoming_quantity,
                COALESCE(fr.daily_values, '[]'::jsonb) AS forecast_daily_values
         FROM products p
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(s.quantity) FILTER (WHERE s.sale_date >= CURRENT_TIMESTAMP - INTERVAL '30 days'), 0) / 30.0 AS recent_daily,
                  COALESCE(SUM(s.quantity) FILTER (
                    WHERE s.sale_date >= CURRENT_TIMESTAMP - INTERVAL '90 days'
                      AND s.sale_date < CURRENT_TIMESTAMP - INTERVAL '30 days'
                  ), 0) / 60.0 AS previous_daily
           FROM sales s WHERE s.product_id = p.id
         ) recent ON TRUE
         LEFT JOIN LATERAL (
           SELECT SUM(poi.quantity - poi.received_quantity) AS quantity
           FROM purchase_order_items poi
           JOIN purchase_orders po ON po.id = poi.purchase_order_id
           WHERE poi.product_id = p.id AND po.status IN ('approved', 'partially_received')
         ) incoming ON TRUE
         LEFT JOIN LATERAL (
           SELECT r.daily_values
           FROM forecast_results r
           JOIN forecast_jobs j ON j.id = r.job_id AND j.status = 'completed'
           WHERE r.product_id = p.id AND j.dataset_signature = $1
           ORDER BY r.job_id DESC LIMIT 1
         ) fr ON TRUE
         WHERE p.is_active = TRUE ORDER BY p.name`,
        [datasetSignature]
      ),
      pool.query(
        `SELECT sp.product_id, s.id AS supplier_id, s.name AS supplier_name,
                sp.unit_cost,
                COALESCE(sp.lead_time_days, s.lead_time_days) AS lead_time_days
         FROM supplier_products sp JOIN suppliers s ON s.id = sp.supplier_id
         WHERE sp.available = TRUE ORDER BY sp.unit_cost, lead_time_days`
      )
    ]);
    const suppliersByProduct = new Map();
    for (const supplier of suppliers.rows) {
      const productId = Number(supplier.product_id);
      if (!suppliersByProduct.has(productId)) suppliersByProduct.set(productId, []);
      suppliersByProduct.get(productId).push({
        supplier_id: Number(supplier.supplier_id),
        supplier_name: supplier.supplier_name,
        unit_cost: Number(supplier.unit_cost),
        lead_time_days: Number(supplier.lead_time_days)
      });
    }
    const recommendations = products.rows.map((row) => {
      const dailyValues = Array.isArray(row.forecast_daily_values)
        ? row.forecast_daily_values.map((day) => Number(day.event_adjusted ?? day.predicted ?? 0))
        : [];
      const candidates = suppliersByProduct.get(Number(row.id)) || [];
      const supplierLead = candidates[0]?.lead_time_days;
      return createReplenishmentRecommendation({
        product: {
          ...row,
          lead_time_days: supplierLead ?? 7,
          incoming_quantity: row.incoming_quantity
        },
        sales: { recent_daily: row.recent_daily, previous_daily: row.previous_daily },
        forecastDemand: dailyValues.length ? dailyValues : undefined,
        suppliers: candidates
      });
    });
    recommendations.sort((a, b) =>
      Number(b.low_stock) - Number(a.low_stock)
      || (a.stockout_in_days ?? Number.MAX_SAFE_INTEGER) - (b.stockout_in_days ?? Number.MAX_SAFE_INTEGER)
      || b.excess_quantity - a.excess_quantity
    );
    return {
      recommendations,
      summary: {
        low_stock: recommendations.filter((item) => item.low_stock).length,
        stockout_risk: recommendations.filter((item) =>
          item.stockout_in_days !== null
          && item.stockout_in_days <= item.lead_time_days + 7
        ).length,
        slow_moving: recommendations.filter((item) => item.slow_moving).length,
        excess: recommendations.filter((item) => item.excess_quantity > 0).length
      }
    };
};

const getReplenishment = async (_req, res) => {
  try {
    return res.json({ success: true, ...(await getReplenishmentData()) });
  } catch (error) {
    logger.error('getReplenishment failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not calculate replenishment recommendations' });
  }
};

const getPurchaseOrderReport = async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT status, COUNT(*)::integer AS order_count,
              COALESCE(SUM(total), 0)::numeric(14,2) AS order_value
       FROM (
         SELECT po.id, po.status, SUM(poi.quantity * poi.unit_cost) AS total
         FROM purchase_orders po LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
         WHERE po.created_at >= CURRENT_TIMESTAMP - INTERVAL '365 days'
         GROUP BY po.id
       ) orders
       GROUP BY status ORDER BY status`
    );
    return res.json({ success: true, report: result.rows });
  } catch (error) {
    logger.error('getPurchaseOrderReport failed', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load purchase order report' });
  }
};

module.exports = {
  getSuppliers,
  getSupplier,
  saveSupplier,
  deleteSupplier,
  getPurchaseOrders,
  getPurchaseOrder,
  createPurchaseOrder,
  updatePurchaseOrder,
  transitionPurchaseOrder,
  receivePurchaseOrder,
  getReplenishment,
  getReplenishmentData,
  getPurchaseOrderReport
};

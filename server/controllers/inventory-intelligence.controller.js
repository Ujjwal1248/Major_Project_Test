const logger = require('../utils/logger');
const pool = require('../db/db');
const {
  buildInventoryIntelligence,
  DEFAULT_BUCKETS
} = require('../utils/inventory-intelligence');
const {
  BatchStockError,
  createBatch,
  recordMovement
} = require('../utils/inventory-batches');

const isPositiveId = (value) => /^\d+$/.test(String(value || '')) && Number(value) > 0;
const isDateOnly = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
};

const getInventoryIntelligence = async (req, res) => {
  const query = req.query || {};
  const alertDays = Number(query.alert_days ?? 30);
  const bucketEnds = {
    first: Number(query.bucket_first ?? DEFAULT_BUCKETS.first),
    second: Number(query.bucket_second ?? DEFAULT_BUCKETS.second),
    third: Number(query.bucket_third ?? DEFAULT_BUCKETS.third)
  };
  const productId = query.product_id == null || query.product_id === '' ? null : Number(query.product_id);
  const supplierId = query.supplier_id == null || query.supplier_id === '' ? null : Number(query.supplier_id);
  const category = typeof query.category === 'string' ? query.category.trim().slice(0, 100) : '';
  const from = query.from || null;
  const to = query.to || null;

  if (![7, 15, 30].includes(alertDays)
      || !Number.isInteger(bucketEnds.first) || !Number.isInteger(bucketEnds.second) || !Number.isInteger(bucketEnds.third)
      || bucketEnds.first < 1 || bucketEnds.first > 365
      || bucketEnds.second <= bucketEnds.first || bucketEnds.second > 730
      || bucketEnds.third <= bucketEnds.second
      || bucketEnds.third > 1095
      || (productId !== null && !isPositiveId(productId))
      || (supplierId !== null && !isPositiveId(supplierId))
      || (from !== null && !isDateOnly(from))
      || (to !== null && !isDateOnly(to))
      || (from && to && from > to)) {
    return res.status(400).json({ success: false, message: 'Invalid inventory intelligence filters.' });
  }

  try {
    const productsResult = await pool.query(
      `SELECT p.id, p.name, p.sku, p.category, p.stock_quantity, p.cost_price, p.reorder_level,
              COALESCE(sales.recent_daily, 0) AS recent_daily,
              COALESCE(sales.previous_daily, 0) AS previous_daily,
              COALESCE(sales.sold_last_30_days, 0) AS sold_last_30_days,
              COALESCE(forecast.daily_values, '[]'::jsonb) AS forecast_daily_values,
              forecast.generated_at AS forecast_generated_at
       FROM products p
       LEFT JOIN LATERAL (
         SELECT
           COALESCE(SUM(s.quantity) FILTER (
             WHERE s.sale_date >= CURRENT_TIMESTAMP - INTERVAL '30 days'
           ), 0) / 30.0 AS recent_daily,
           COALESCE(SUM(s.quantity) FILTER (
             WHERE s.sale_date >= CURRENT_TIMESTAMP - INTERVAL '90 days'
               AND s.sale_date < CURRENT_TIMESTAMP - INTERVAL '30 days'
           ), 0) / 60.0 AS previous_daily,
           COALESCE(SUM(s.quantity) FILTER (
             WHERE s.sale_date >= CURRENT_TIMESTAMP - INTERVAL '30 days'
           ), 0) AS sold_last_30_days
         FROM sales s WHERE s.product_id = p.id
       ) sales ON TRUE
       LEFT JOIN LATERAL (
         SELECT r.daily_values, r.generated_at
         FROM forecast_results r
         JOIN forecast_jobs j ON j.id = r.job_id AND j.status = 'completed'
         WHERE r.product_id = p.id
         ORDER BY r.generated_at DESC, r.job_id DESC
         LIMIT 1
       ) forecast ON TRUE
       WHERE p.is_active = TRUE
         AND ($1::integer IS NULL OR p.id = $1)
         AND ($2::text = '' OR p.category = $2)
         AND ($3::integer IS NULL OR EXISTS (
           SELECT 1 FROM inventory_batches supplier_batch
           WHERE supplier_batch.product_id = p.id AND supplier_batch.supplier_id = $3
         ))
       ORDER BY p.name, p.id
       LIMIT 5000`,
      [productId, category, supplierId]
    );
    const productIds = productsResult.rows.map((product) => Number(product.id));
    if (!productIds.length) {
      return res.json({
        success: true,
        ...buildInventoryIntelligence({
          products: [],
          batches: [],
          incomingOrders: [],
          actualWastage: [],
          alertDays,
          bucketEnds,
          checkStockIntegrity: !productId && !supplierId && !category && !from && !to
        })
      });
    }

    const [batchesResult, incomingResult, wastageResult] = await Promise.all([
      pool.query(
        `SELECT b.id, b.product_id, b.supplier_id, s.name AS supplier_name,
                b.received_at, b.expiry_date, b.quantity_remaining, b.unit_cost
         FROM inventory_batches b
         LEFT JOIN suppliers s ON s.id = b.supplier_id
         WHERE b.product_id = ANY($1::integer[])
           AND b.quantity_remaining > 0
           AND ($2::integer IS NULL OR b.supplier_id = $2)
           AND ($3::date IS NULL OR b.received_at::date >= $3)
           AND ($4::date IS NULL OR b.received_at::date <= $4)
         ORDER BY b.product_id, b.expiry_date ASC NULLS LAST, b.received_at, b.id`,
        [productIds, supplierId, from, to]
      ),
      pool.query(
        `SELECT poi.product_id, (poi.quantity - poi.received_quantity)::integer AS quantity_remaining,
                GREATEST(0, COALESCE(
                  po.expected_delivery_date - CURRENT_DATE,
                  COALESCE(sp.lead_time_days, supplier.lead_time_days, 0)
                ))::integer AS days_until_delivery
         FROM purchase_order_items poi
         JOIN purchase_orders po ON po.id = poi.purchase_order_id
         LEFT JOIN suppliers supplier ON supplier.id = po.supplier_id
         LEFT JOIN supplier_products sp
           ON sp.supplier_id = po.supplier_id AND sp.product_id = poi.product_id
         WHERE poi.product_id = ANY($1::integer[])
           AND po.status IN ('pending', 'approved', 'partially_received')
           AND poi.quantity > poi.received_quantity
           AND ($2::integer IS NULL OR po.supplier_id = $2)
         ORDER BY poi.product_id, days_until_delivery`,
        [productIds, supplierId]
      ),
      pool.query(
        `SELECT TO_CHAR(DATE_TRUNC('month', m.created_at), 'YYYY-MM') AS month,
                SUM(-m.quantity_delta)::integer AS quantity,
                SUM((-m.quantity_delta) * b.unit_cost)::numeric(14,2) AS value
         FROM inventory_batch_movements m
         JOIN inventory_batches b ON b.id = m.batch_id
         WHERE m.movement_type = 'wastage'
           AND m.quantity_delta < 0
           AND m.created_at >= COALESCE($1::date, CURRENT_DATE - INTERVAL '365 days')
           AND m.created_at < COALESCE($2::date + INTERVAL '1 day', CURRENT_DATE + INTERVAL '1 day')
           AND b.product_id = ANY($3::integer[])
           AND ($4::integer IS NULL OR b.supplier_id = $4)
         GROUP BY DATE_TRUNC('month', m.created_at)
         ORDER BY DATE_TRUNC('month', m.created_at)`,
        [from, to, productIds, supplierId]
      )
    ]);

    const report = buildInventoryIntelligence({
      products: productsResult.rows,
      batches: batchesResult.rows,
      incomingOrders: incomingResult.rows,
      actualWastage: wastageResult.rows.map((row) => ({
        ...row,
        quantity: Number(row.quantity),
        unit_cost: Number(row.unit_cost),
        value: Number(row.value)
      })),
      alertDays,
      bucketEnds,
      checkStockIntegrity: !productId && !supplierId && !category && !from && !to
    });
    return res.json({ success: true, ...report });
  } catch (error) {
    logger.error('getInventoryIntelligence failed', { message: error.message, userId: req.user?.id });
    return res.status(500).json({ success: false, message: 'Could not calculate inventory intelligence.' });
  }
};

const recordBatchWastage = async (req, res) => {
  const batchId = Number(req.params.batchId);
  const quantity = Number(req.body?.quantity);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!isPositiveId(batchId) || !Number.isSafeInteger(quantity) || quantity <= 0
      || quantity > 2147483647 || !reason || reason.length > 500) {
    return res.status(400).json({ success: false, message: 'A valid batch, positive quantity, and reason are required.' });
  }
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const batchInfo = await client.query(
      'SELECT product_id FROM inventory_batches WHERE id = $1',
      [batchId]
    );
    if (!batchInfo.rows[0]) {
      const error = new BatchStockError('Inventory batch not found.', 404);
      throw error;
    }
    const productId = Number(batchInfo.rows[0].product_id);
    const product = await client.query(
      'SELECT id, stock_quantity FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );
    if (!product.rows[0]) throw new BatchStockError('Product no longer exists.', 404);
    const batch = await client.query(
      `SELECT id, quantity_remaining FROM inventory_batches
       WHERE id = $1 AND product_id = $2 FOR UPDATE`,
      [batchId, productId]
    );
    if (Number(batch.rows[0]?.quantity_remaining || 0) < quantity
        || Number(product.rows[0].stock_quantity) < quantity) {
      throw new BatchStockError('The disposal quantity exceeds available batch stock.', 409);
    }
    await client.query(
      `UPDATE inventory_batches SET quantity_remaining = quantity_remaining - $1 WHERE id = $2`,
      [quantity, batchId]
    );
    await client.query(
      `UPDATE products SET stock_quantity = stock_quantity - $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND stock_quantity >= $1`,
      [quantity, productId]
    );
    await recordMovement(client, {
      batchId,
      movementType: 'wastage',
      quantityDelta: -quantity,
      referenceType: 'batch_disposal',
      referenceId: batchId,
      reason,
      createdBy: req.user.id
    });
    await client.query('COMMIT');
    transactionStarted = false;
    return res.status(201).json({ success: true, batch_id: batchId, quantity_disposed: quantity });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    logger.error('recordBatchWastage failed', { message: error.message, batchId, userId: req.user?.id });
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Could not record inventory wastage.'
    });
  } finally {
    client.release();
  }
};

const createInvoiceReturn = async (req, res) => {
  const invoiceId = Number(req.params.invoiceId);
  const items = req.body?.items;
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';
  if (!isPositiveId(invoiceId) || !Array.isArray(items) || !items.length || items.length > 100
      || (req.body?.notes != null && (typeof req.body.notes !== 'string' || req.body.notes.length > 2000))) {
    return res.status(400).json({ success: false, message: 'A valid invoice and one or more return lines are required.' });
  }
  const lines = items.map((item) => ({
    invoiceItemId: Number(item?.invoice_item_id),
    quantity: Number(item?.quantity),
    sellable: item?.sellable,
    reason: typeof item?.reason === 'string' ? item.reason.trim() : ''
  }));
  if (lines.some((line) => !isPositiveId(line.invoiceItemId)
      || !Number.isSafeInteger(line.quantity) || line.quantity <= 0
      || typeof line.sellable !== 'boolean'
      || line.reason.length > 500)
      || new Set(lines.map((line) => line.invoiceItemId)).size !== lines.length) {
    return res.status(400).json({ success: false, message: 'Return lines need unique invoice item IDs, positive quantities, and a sellable status.' });
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const invoice = await client.query('SELECT id FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
    if (!invoice.rows[0]) throw new BatchStockError('Invoice not found.', 404);
    const lineIds = lines.map((line) => line.invoiceItemId);
    const invoiceLines = await client.query(
      `SELECT ii.id, ii.product_id, ii.quantity, p.cost_price, p.expiry_date, p.stock_quantity
       FROM invoice_items ii
       JOIN products p ON p.id = ii.product_id
       WHERE ii.invoice_id = $1 AND ii.id = ANY($2::integer[])
       ORDER BY ii.product_id, ii.id
       FOR UPDATE OF ii`,
      [invoiceId, lineIds]
    );
    if (invoiceLines.rows.length !== lines.length) throw new BatchStockError('A return line does not belong to this invoice.', 400);
    const productIds = [...new Set(invoiceLines.rows.map((line) => Number(line.product_id)))].sort((a, b) => a - b);
    const lockedProducts = await client.query(
      'SELECT id, stock_quantity FROM products WHERE id = ANY($1::integer[]) ORDER BY id FOR UPDATE',
      [productIds]
    );
    const productById = new Map(lockedProducts.rows.map((product) => [Number(product.id), product]));
    const previousReturns = await client.query(
      `SELECT invoice_item_id, SUM(quantity)::integer AS quantity
       FROM inventory_return_items
       WHERE invoice_item_id = ANY($1::integer[])
       GROUP BY invoice_item_id`,
      [lineIds]
    );
    const returnedByItem = new Map(previousReturns.rows.map((row) => [Number(row.invoice_item_id), Number(row.quantity)]));
    const saleAllocations = await client.query(
      `SELECT m.reference_id AS invoice_item_id, m.batch_id, b.expiry_date, b.unit_cost,
              SUM(-m.quantity_delta)::integer AS quantity
       FROM inventory_batch_movements m
       JOIN inventory_batches b ON b.id = m.batch_id
       WHERE m.reference_type = 'invoice_item'
         AND m.reference_id = ANY($1::bigint[])
         AND m.movement_type = 'sale'
         AND m.quantity_delta < 0
         AND NOT EXISTS (
           SELECT 1 FROM inventory_batch_movements reversal
           WHERE reversal.reverses_movement_id = m.id
         )
       GROUP BY m.reference_id, m.batch_id, b.expiry_date, b.unit_cost
       ORDER BY m.reference_id, b.expiry_date ASC NULLS LAST, b.id`,
      [lineIds]
    );
    const reservedAllocations = await client.query(
      `SELECT request_item.invoice_item_id, m.batch_id, b.expiry_date, b.unit_cost,
              SUM(-m.quantity_delta)::integer AS quantity
       FROM customer_purchase_request_items request_item
       JOIN inventory_batch_movements m
         ON m.reference_type = 'customer_request_item'
        AND m.reference_id = request_item.id
        AND m.movement_type = 'customer_reservation'
        AND m.quantity_delta < 0
       JOIN inventory_batches b ON b.id = m.batch_id
       WHERE request_item.invoice_item_id = ANY($1::integer[])
         AND NOT EXISTS (
           SELECT 1 FROM inventory_batch_movements reversal
           WHERE reversal.reverses_movement_id = m.id
         )
       GROUP BY request_item.invoice_item_id, m.batch_id, b.expiry_date, b.unit_cost
       ORDER BY request_item.invoice_item_id, b.expiry_date ASC NULLS LAST, b.id`,
      [lineIds]
    );
    const allocationsByItem = new Map();
    for (const allocation of [...saleAllocations.rows, ...reservedAllocations.rows]) {
      const key = Number(allocation.invoice_item_id);
      if (!allocationsByItem.has(key)) allocationsByItem.set(key, []);
      allocationsByItem.get(key).push({
        batchId: Number(allocation.batch_id),
        expiryDate: allocation.expiry_date,
        unitCost: Number(allocation.unit_cost),
        soldQuantity: Number(allocation.quantity)
      });
    }
    for (const line of lines) {
      const invoiceLine = invoiceLines.rows.find((row) => Number(row.id) === line.invoiceItemId);
      const returnable = Number(invoiceLine.quantity) - (returnedByItem.get(line.invoiceItemId) || 0);
      if (line.quantity > returnable) {
        throw new BatchStockError(`Return quantity exceeds the remaining sold quantity for invoice line ${line.invoiceItemId}.`, 409);
      }
      const product = productById.get(Number(invoiceLine.product_id));
      if (line.sellable && Number(product.stock_quantity) + line.quantity > 2147483647) {
        throw new BatchStockError('Returned stock exceeds the supported product quantity.', 409);
      }
    }

    const returnResult = await client.query(
      `INSERT INTO inventory_returns (invoice_id, processed_by, notes)
       VALUES ($1, $2, $3) RETURNING id`,
      [invoiceId, req.user.id, notes || null]
    );
    const returnId = returnResult.rows[0].id;
    for (const line of lines) {
      const invoiceLine = invoiceLines.rows.find((row) => Number(row.id) === line.invoiceItemId);
      const allocations = allocationsByItem.get(line.invoiceItemId) || [];
      const alreadyReturned = await client.query(
        `SELECT source_batch_id, SUM(quantity)::integer AS quantity
         FROM inventory_return_items
         WHERE invoice_item_id = $1
         GROUP BY source_batch_id`,
        [line.invoiceItemId]
      );
      const alreadyByBatch = new Map(alreadyReturned.rows.map((row) => [
        row.source_batch_id == null ? null : Number(row.source_batch_id),
        Number(row.quantity)
      ]));
      const segments = [];
      let remaining = line.quantity;
      for (const allocation of allocations) {
        const available = allocation.soldQuantity - (alreadyByBatch.get(allocation.batchId) || 0);
        const segmentQuantity = Math.min(remaining, Math.max(0, available));
        if (segmentQuantity > 0) {
          segments.push({ ...allocation, quantity: segmentQuantity });
          remaining -= segmentQuantity;
        }
        if (!remaining) break;
      }
      if (remaining > 0) {
        segments.push({
          batchId: null,
          expiryDate: invoiceLine.expiry_date,
          unitCost: Number(invoiceLine.cost_price),
          quantity: remaining
        });
      }

      for (const segment of segments) {
        const expired = segment.expiryDate
          && String(segment.expiryDate).slice(0, 10) < new Date().toISOString().slice(0, 10);
        if (line.sellable && expired) {
          throw new BatchStockError('An expired product cannot be returned to sellable stock.', 409);
        }
        const itemResult = await client.query(
          `INSERT INTO inventory_return_items
             (return_id, invoice_item_id, product_id, source_batch_id, quantity, sellable, unit_cost, reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id`,
          [
            returnId,
            line.invoiceItemId,
            invoiceLine.product_id,
            segment.batchId,
            segment.quantity,
            line.sellable,
            segment.unitCost,
            line.reason || null
          ]
        );
        const batch = await createBatch(client, {
          productId: invoiceLine.product_id,
          quantity: segment.quantity,
          remainingQuantity: segment.quantity,
          unitCost: segment.unitCost,
          expiryDate: segment.expiryDate ? String(segment.expiryDate).slice(0, 10) : null,
          source: 'customer_return',
          createdBy: req.user.id,
          referenceType: 'inventory_return_item',
          referenceId: itemResult.rows[0].id,
          movementType: 'customer_return',
          reason: line.reason || 'Customer return'
        });
        await client.query(
          'UPDATE inventory_return_items SET source_batch_id = COALESCE(source_batch_id, $1) WHERE id = $2',
          [batch.id, itemResult.rows[0].id]
        );
        if (line.sellable) {
          await client.query(
            `UPDATE products SET stock_quantity = stock_quantity + $1, updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [segment.quantity, invoiceLine.product_id]
          );
        } else {
          await client.query(
            'UPDATE inventory_batches SET quantity_remaining = 0 WHERE id = $1',
            [batch.id]
          );
          await recordMovement(client, {
            batchId: batch.id,
            movementType: 'wastage',
            quantityDelta: -segment.quantity,
            referenceType: 'inventory_return_item',
            referenceId: itemResult.rows[0].id,
            reason: line.reason || 'Returned goods not fit for resale',
            createdBy: req.user.id
          });
        }
      }
    }
    await client.query('COMMIT');
    transactionStarted = false;
    return res.status(201).json({
      success: true,
      return_id: returnId,
      message: 'Return recorded. Sellable items were added as new batches; damaged items were recorded as actual wastage.'
    });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    logger.error('createInvoiceReturn failed', { message: error.message, invoiceId, userId: req.user?.id });
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'Could not record invoice return.'
    });
  } finally {
    client.release();
  }
};

module.exports = {
  createInvoiceReturn,
  getInventoryIntelligence,
  recordBatchWastage
};

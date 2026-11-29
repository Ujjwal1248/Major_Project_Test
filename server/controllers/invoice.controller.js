const logger = require("../utils/logger");
const pool = require("../db/db");
const { randomBytes } = require("crypto");
const { calculateInvoiceTotals } = require("../utils/invoice-totals");
const {
  allocateFefo,
  createBatch,
  restoreAllocations
} = require("../utils/inventory-batches");

// ============================================================================
// INVOICES CONTROLLER (Billing System)
// ============================================================================

const generateInvoiceNumber = async (client, customerId) => {
  const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const customerResult = customerId
    ? await client.query('SELECT name FROM customers WHERE id = $1', [customerId])
    : { rows: [] };
  const customerName = customerResult.rows[0]?.name || 'Walk-In';
  const safeName = (customerName.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toUpperCase() || 'WALK-IN').slice(0, 20);
  const suffix = randomBytes(3).toString('hex').toUpperCase();
  return `INV-${timestamp}-${safeName}-${suffix}`;
};

const createInvoice = async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      customerId,
      items,
      taxPercentage = 18,
      discountAmount = 0,
      discountPercentage = 0,
      paymentMethod = 'cash',
      notes = ''
    } = req.body;

    // Validation
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Invoice must contain at least one item"
      });
    }

    await client.query('BEGIN');

    // Generate invoice number
    const invoiceNumber = await generateInvoiceNumber(client, customerId);

    // Calculate totals
    const totals = calculateInvoiceTotals(items, taxPercentage, discountAmount, discountPercentage);
    const processedItems = totals.items;
    const unpricedItem = processedItems.find(item => item.rate <= 0);
    if (unpricedItem) {
      const priceError = new Error(`Selling price is not set for product ${unpricedItem.productId}`);
      priceError.statusCode = 400;
      throw priceError;
    }

    const requestedQuantities = new Map();
    for (const item of processedItems) {
      requestedQuantities.set(
        item.productId,
        (requestedQuantities.get(item.productId) || 0) + item.quantity
      );
    }

    const productIds = [...requestedQuantities.keys()].sort((a, b) => a - b);
    for (const productId of productIds) {
      const quantity = requestedQuantities.get(productId);
      const productResult = await client.query(
        'SELECT stock_quantity, selling_price FROM products WHERE id = $1 FOR UPDATE',
        [productId]
      );
      if (productResult.rows.length === 0) {
        const notFoundError = new Error(`Product ${productId} not found`);
        notFoundError.statusCode = 404;
        throw notFoundError;
      }
      const sellingPrice = Number(productResult.rows[0].selling_price);
      if (!Number.isFinite(sellingPrice) || sellingPrice <= 0) {
        const priceError = new Error(`Selling price is not set for product ${productId}`);
        priceError.statusCode = 400;
        throw priceError;
      }
      const mismatchedPrice = processedItems.find(item =>
        item.productId === productId &&
        Math.round(item.rate * 100) !== Math.round(sellingPrice * 100)
      );
      if (mismatchedPrice) {
        const priceError = new Error(`Price changed for product ${productId}; refresh the catalog and try again`);
        priceError.statusCode = 409;
        throw priceError;
      }
      if (productResult.rows[0].stock_quantity < quantity) {
        const stockError = new Error(`Insufficient stock for product ${productId}`);
        stockError.statusCode = 400;
        throw stockError;
      }
    }

    // Create invoice
    const invoiceResult = await client.query(
      `INSERT INTO invoices (invoice_number, customer_id, subtotal, tax, discount, discount_percentage, total, payment_method, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [invoiceNumber, customerId || null, totals.subtotal, totals.tax, totals.discount, totals.discountPercentage, totals.total, paymentMethod, notes]
    );

    const invoiceId = invoiceResult.rows[0].id;

    // Insert invoice items
    for (const item of processedItems) {
      const invoiceItemResult = await client.query(
        `INSERT INTO invoice_items (invoice_id, product_id, quantity, rate, gst_percentage, gst_amount, total)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [invoiceId, item.productId, item.quantity, item.rate, item.gstPercentage, item.gstAmount, item.lineTotal]
      );
      const invoiceItemId = invoiceItemResult.rows[0]?.id;
      await allocateFefo(client, item.productId, item.quantity, {
        referenceType: 'invoice_item',
        referenceId: invoiceItemId,
        createdBy: req.user?.id
      });

      await client.query(
        `INSERT INTO sales (product_id, quantity, total_amount, payment_method, sale_date, transaction_id)
         VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, $5)`,
        [item.productId, item.quantity, item.lineTotal, paymentMethod, invoiceNumber]
      );

      // Update product stock
      await client.query(
        `UPDATE products SET stock_quantity = stock_quantity - $1 WHERE id = $2`,
        [item.quantity, item.productId]
      );
    }

    // Update/Create customer record if customer exists
    if (customerId) {
      await client.query(
        `UPDATE customers 
         SET total_purchases = total_purchases + 1,
             total_amount_spent = total_amount_spent + $1,
             last_purchase_date = CURRENT_TIMESTAMP,
             is_frequent_customer = CASE WHEN total_purchases >= 5 THEN TRUE ELSE is_frequent_customer END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [totals.total, customerId]
      );

      // Record interaction
      await client.query(
        `INSERT INTO customer_interactions (customer_id, interaction_type, amount)
         VALUES ($1, $2, $3)`,
        [customerId, 'purchase', totals.total]
      );
    }

    await client.query('COMMIT');

    res.status(201).json({
      success: true,
      message: "Invoice created successfully",
      invoice: {
        ...invoiceResult.rows[0],
        items: processedItems.map(item => ({ ...item, product_id: item.productId }))
      }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error("createInvoice error", { message: error.message, stack: error.stack });
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Failed to create invoice",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  } finally {
    client.release();
  }
};

const updateInvoice = async (req, res) => {
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    const { invoiceId } = req.params;
    const {
      items,
      taxPercentage = 18,
      discountAmount = 0,
      discountPercentage = 0,
      paymentMethod = 'cash',
      notes = ''
    } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Invoice must contain at least one item"
      });
    }

    const totals = calculateInvoiceTotals(items, taxPercentage, discountAmount, discountPercentage);
    const unpricedItem = totals.items.find(item => item.rate <= 0);
    if (unpricedItem) {
      const priceError = new Error(`Selling price is not set for product ${unpricedItem.productId}`);
      priceError.statusCode = 400;
      throw priceError;
    }
    const requestedQuantities = new Map();
    for (const item of totals.items) {
      requestedQuantities.set(
        item.productId,
        (requestedQuantities.get(item.productId) || 0) + item.quantity
      );
    }

    await client.query('BEGIN');
    transactionStarted = true;

    const invoiceResult = await client.query(
      'SELECT * FROM invoices WHERE id = $1 FOR UPDATE',
      [invoiceId]
    );
    if (invoiceResult.rows.length === 0) {
      const notFoundError = new Error('Invoice not found');
      notFoundError.statusCode = 404;
      throw notFoundError;
    }

    const invoice = invoiceResult.rows[0];
    const linkedPurchase = await client.query(
      'SELECT 1 FROM customer_purchase_requests WHERE invoice_id = $1 LIMIT 1',
      [invoiceId]
    );
    if (linkedPurchase.rows.length) {
      const error = new Error('Paid customer invoices cannot be edited; use the invoice return workflow instead.');
      error.statusCode = 409;
      throw error;
    }
    const existingReturns = await client.query(
      `SELECT 1 FROM inventory_return_items ri
       JOIN invoice_items ii ON ii.id = ri.invoice_item_id
       WHERE ii.invoice_id = $1 LIMIT 1`,
      [invoiceId]
    );
    if (existingReturns.rows.length) {
      const error = new Error('An invoice with recorded returns cannot be edited.');
      error.statusCode = 409;
      throw error;
    }
    const oldItemsResult = await client.query(
      `SELECT id, product_id, quantity
       FROM invoice_items
       WHERE invoice_id = $1
       ORDER BY product_id, id`,
      [invoiceId]
    );
    const previousQuantities = new Map();
    for (const item of oldItemsResult.rows) {
      const productId = Number(item.product_id);
      previousQuantities.set(productId, (previousQuantities.get(productId) || 0) + Number(item.quantity));
    }
    const productIds = [...new Set([
      ...previousQuantities.keys(),
      ...requestedQuantities.keys()
    ])].sort((a, b) => a - b);
    const productsResult = await client.query(
      `SELECT id, stock_quantity, selling_price, cost_price, expiry_date
       FROM products
       WHERE id = ANY($1::int[])
       ORDER BY id
       FOR UPDATE`,
      [productIds]
    );
    const products = new Map(
      productsResult.rows.map(product => [Number(product.id), product])
    );

    for (const productId of productIds) {
      const product = products.get(productId);
      if (!product) {
        const notFoundError = new Error(`Product ${productId} not found`);
        notFoundError.statusCode = 404;
        throw notFoundError;
      }

      const previousQuantity = previousQuantities.get(productId) || 0;
      const requestedQuantity = requestedQuantities.get(productId) || 0;
      if (requestedQuantity > 0 &&
        (!Number.isFinite(Number(product.selling_price)) || Number(product.selling_price) <= 0)) {
        const priceError = new Error(`Selling price is not set for product ${productId}`);
        priceError.statusCode = 400;
        throw priceError;
      }
      const availableQuantity = Number(product.stock_quantity) + previousQuantity;
      if (requestedQuantity > availableQuantity) {
        const stockError = new Error(`Insufficient stock for product ${productId}`);
        stockError.statusCode = 400;
        throw stockError;
      }
    }

    const updatedInvoiceResult = await client.query(
      `UPDATE invoices
       SET subtotal = $2,
           tax = $3,
           discount = $4,
           discount_percentage = $5,
           total = $6,
           payment_method = $7,
           notes = $8,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [
        invoiceId,
        totals.subtotal,
        totals.tax,
        totals.discount,
        totals.discountPercentage,
        totals.total,
        paymentMethod,
        notes
      ]
    );

    for (const productId of productIds) {
      const previousQuantity = previousQuantities.get(productId) || 0;
      const requestedQuantity = requestedQuantities.get(productId) || 0;
      const product = products.get(productId);
      let restoredQuantity = 0;
      for (const oldItem of oldItemsResult.rows.filter((item) => Number(item.product_id) === productId)) {
        restoredQuantity += await restoreAllocations(client, {
          referenceType: 'invoice_item',
          referenceId: oldItem.id,
          movementTypes: ['sale'],
          restoreMovementType: 'invoice_edit_restore',
          createdBy: req.user?.id
        });
      }
      if (restoredQuantity < previousQuantity) {
        await createBatch(client, {
          productId,
          quantity: previousQuantity - restoredQuantity,
          unitCost: Number(product.cost_price),
          expiryDate: product.expiry_date ? String(product.expiry_date).slice(0, 10) : null,
          source: 'manual_adjustment',
          createdBy: req.user?.id,
          referenceType: 'legacy_invoice_edit_restore',
          referenceId: invoice.id,
          movementType: 'invoice_edit_restore',
          reason: 'Restored stock for an invoice created before batch tracking'
        });
      }
      await client.query(
        `UPDATE products
         SET stock_quantity = stock_quantity + $1 - $2
         WHERE id = $3`,
        [previousQuantity, requestedQuantity, productId]
      );
    }

    await client.query('DELETE FROM invoice_items WHERE invoice_id = $1', [invoiceId]);
    await client.query('DELETE FROM sales WHERE transaction_id = $1', [invoice.invoice_number]);

    for (const item of totals.items) {
      const invoiceItemResult = await client.query(
        `INSERT INTO invoice_items (invoice_id, product_id, quantity, rate, gst_percentage, gst_amount, total)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [invoiceId, item.productId, item.quantity, item.rate, item.gstPercentage, item.gstAmount, item.lineTotal]
      );
      await allocateFefo(client, item.productId, item.quantity, {
        referenceType: 'invoice_item',
        referenceId: invoiceItemResult.rows[0]?.id,
        createdBy: req.user?.id
      });
      await client.query(
        `INSERT INTO sales (product_id, quantity, total_amount, payment_method, sale_date, transaction_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [item.productId, item.quantity, item.lineTotal, paymentMethod, invoice.created_at, invoice.invoice_number]
      );
    }

    if (invoice.customer_id) {
      await client.query(
        `UPDATE customers
         SET total_amount_spent = GREATEST(0, COALESCE(total_amount_spent, 0) + $1),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [totals.total - Number(invoice.total), invoice.customer_id]
      );
    }

    await client.query('COMMIT');
    transactionStarted = false;

    res.status(200).json({
      success: true,
      message: "Invoice updated successfully",
      invoice: {
        ...updatedInvoiceResult.rows[0],
        items: totals.items.map(item => ({ ...item, product_id: item.productId }))
      }
    });
  } catch (error) {
    if (transactionStarted) {
      await client.query('ROLLBACK');
    }
    logger.error("updateInvoice error", { message: error.message, stack: error.stack });
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Failed to update invoice",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  } finally {
    client.release();
  }
};

const getInvoice = async (req, res) => {
  try {
    const { invoiceId } = req.params;

    const [invoiceResult, itemsResult, shopResult] = await Promise.all([
      pool.query(`SELECT * FROM invoices WHERE id = $1`, [invoiceId]),
      pool.query(
        `SELECT ii.*, p.name as product_name, p.sku 
         FROM invoice_items ii
         JOIN products p ON ii.product_id = p.id
         WHERE ii.invoice_id = $1`,
        [invoiceId]
      ),
      pool.query(`SELECT * FROM shop_details ORDER BY created_at DESC LIMIT 1`)
    ]);

    if (invoiceResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Invoice not found"
      });
    }

    const invoice = invoiceResult.rows[0];
    let customer = null;

    if (invoice.customer_id) {
      const customerResult = await pool.query(
        `SELECT * FROM customers WHERE id = $1`,
        [invoice.customer_id]
      );
      customer = customerResult.rows[0] || null;
    }

    res.status(200).json({
      success: true,
      invoice: {
        ...invoice,
        items: itemsResult.rows,
        customer,
        shop: shopResult.rows[0] || null
      }
    });
  } catch (error) {
    logger.error("getInvoice error", { message: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      message: "Failed to fetch invoice",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

const getInvoices = async (req, res) => {
  try {
    const { page = 1, limit = 20, customerId = null } = req.query;
    const offset = (page - 1) * limit;

    let query = `SELECT * FROM invoices`;
    const params = [];

    if (customerId) {
      query += ` WHERE customer_id = $1`;
      params.push(customerId);
    }

    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);

    const [invoicesResult, countResult] = await Promise.all([
      pool.query(query, params),
      pool.query(
        customerId ? `SELECT COUNT(*) FROM invoices WHERE customer_id = $1` : `SELECT COUNT(*) FROM invoices`,
        customerId ? [customerId] : []
      )
    ]);

    res.status(200).json({
      success: true,
      invoices: invoicesResult.rows,
      total: parseInt(countResult.rows[0].count),
      page: parseInt(page),
      limit: parseInt(limit)
    });
  } catch (error) {
    logger.error("getInvoices error", { message: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      message: "Failed to fetch invoices",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

const getLowStockAlerts = async (req, res) => {
  try {
    const { status = 'pending' } = req.query;

    let query = `
      SELECT lsa.*, p.name, p.sku, p.stock_quantity, p.reorder_level
      FROM low_stock_alerts lsa
      JOIN products p ON lsa.product_id = p.id
    `;
    const params = [];

    if (status) {
      query += ` WHERE lsa.alert_status = $1`;
      params.push(status);
    }

    query += ` ORDER BY lsa.created_at DESC`;

    const result = await pool.query(query, params);

    res.status(200).json({
      success: true,
      alerts: result.rows
    });
  } catch (error) {
    logger.error("getLowStockAlerts error", { message: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      message: "Failed to fetch low stock alerts",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

const acknowledgeAlert = async (req, res) => {
  try {
    const { alertId } = req.params;

    const result = await pool.query(
      `UPDATE low_stock_alerts
       SET alert_status = 'acknowledged', acknowledged_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [alertId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Alert not found"
      });
    }

    res.status(200).json({
      success: true,
      message: "Alert acknowledged",
      alert: result.rows[0]
    });
  } catch (error) {
    logger.error("acknowledgeAlert error", { message: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      message: "Failed to acknowledge alert",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

module.exports = {
  createInvoice,
  updateInvoice,
  getInvoice,
  getInvoices,
  getLowStockAlerts,
  acknowledgeAlert
};

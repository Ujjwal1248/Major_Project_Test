const MAX_STOCK_QUANTITY = 2147483647;

class BatchStockError extends Error {
  constructor(message, statusCode = 409) {
    super(message);
    this.name = 'BatchStockError';
    this.statusCode = statusCode;
  }
}

const isValidDateOnly = (value) => {
  if (value == null || value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
};

const selectFefoBatches = (batches, requestedQuantity, now = new Date(), allowExpired = false) => {
  if (!Number.isSafeInteger(requestedQuantity) || requestedQuantity <= 0) {
    throw new BatchStockError('A positive integer quantity is required for batch allocation.', 400);
  }
  const currentDate = now.toISOString().slice(0, 10);
  const eligible = batches
    .filter((batch) => Number(batch.quantity_remaining) > 0)
    .filter((batch) => allowExpired || !batch.expiry_date || String(batch.expiry_date).slice(0, 10) >= currentDate)
    .sort((left, right) => {
      const leftExpiry = left.expiry_date ? String(left.expiry_date).slice(0, 10) : '9999-12-31';
      const rightExpiry = right.expiry_date ? String(right.expiry_date).slice(0, 10) : '9999-12-31';
      return leftExpiry.localeCompare(rightExpiry)
        || new Date(left.received_at || 0) - new Date(right.received_at || 0)
        || Number(left.id) - Number(right.id);
    });

  const totalAvailable = eligible.reduce((total, batch) => total + Number(batch.quantity_remaining), 0);
  if (totalAvailable < requestedQuantity) {
    throw new BatchStockError(
      `Insufficient ${allowExpired ? '' : 'unexpired '}batch stock: requested ${requestedQuantity}, available ${totalAvailable}.`
    );
  }

  let remaining = requestedQuantity;
  return eligible.flatMap((batch) => {
    if (!remaining) return [];
    const quantity = Math.min(remaining, Number(batch.quantity_remaining));
    remaining -= quantity;
    return [{ ...batch, quantity }];
  });
};

const createBatch = async (client, {
  productId,
  quantity,
  unitCost,
  expiryDate = null,
  supplierId = null,
  receiptItemId = null,
  source,
  createdBy = null,
  referenceType = source,
  referenceId = null,
  movementType,
  reason = null,
  remainingQuantity = quantity
}) => {
  if (!Number.isSafeInteger(Number(productId)) || Number(productId) <= 0
      || !Number.isSafeInteger(Number(quantity)) || Number(quantity) <= 0
      || !Number.isSafeInteger(Number(remainingQuantity))
      || Number(remainingQuantity) < 0 || Number(remainingQuantity) > Number(quantity)
      || !Number.isFinite(Number(unitCost)) || Number(unitCost) < 0
      || !isValidDateOnly(expiryDate)) {
    throw new BatchStockError('Invalid inventory batch details.', 400);
  }
  const result = await client.query(
    `INSERT INTO inventory_batches
       (product_id, supplier_id, purchase_order_receipt_item_id, source,
        expiry_date, quantity_received, quantity_remaining, unit_cost, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      productId,
      supplierId,
      receiptItemId,
      source,
      expiryDate || null,
      quantity,
      remainingQuantity,
      unitCost,
      createdBy
    ]
  );
  const batch = result.rows[0];
  if (movementType && Number(remainingQuantity) > 0) {
    await client.query(
      `INSERT INTO inventory_batch_movements
         (batch_id, movement_type, quantity_delta, reference_type, reference_id, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [batch.id, movementType, remainingQuantity, referenceType, referenceId, reason, createdBy]
    );
  }
  return batch;
};

const recordMovement = async (client, {
  batchId,
  movementType,
  quantityDelta,
  referenceType,
  referenceId = null,
  reversesMovementId = null,
  reason = null,
  createdBy = null
}) => {
  if (!Number.isSafeInteger(Number(quantityDelta)) || Number(quantityDelta) === 0) {
    throw new BatchStockError('Inventory movement quantity must be a non-zero integer.', 400);
  }
  const result = await client.query(
    `INSERT INTO inventory_batch_movements
       (batch_id, movement_type, quantity_delta, reference_type, reference_id,
        reverses_movement_id, reason, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      batchId,
      movementType,
      quantityDelta,
      referenceType,
      referenceId,
      reversesMovementId,
      reason,
      createdBy
    ]
  );
  return result.rows[0];
};

const allocateFefo = async (client, productId, quantity, {
  movementType = 'sale',
  referenceType,
  referenceId,
  createdBy = null,
  allowExpired = false,
  reason = null
}) => {
  const batchesResult = await client.query(
    `SELECT id, expiry_date, received_at, quantity_remaining, quantity_received, unit_cost
     FROM inventory_batches
     WHERE product_id = $1 AND quantity_remaining > 0
       AND ($2::boolean OR expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
     ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id ASC
     FOR UPDATE`,
    [productId, allowExpired]
  );
  const allocations = selectFefoBatches(batchesResult.rows, quantity, new Date(), allowExpired);
  for (const allocation of allocations) {
    await client.query(
      `UPDATE inventory_batches
       SET quantity_remaining = quantity_remaining - $1
       WHERE id = $2 AND quantity_remaining >= $1`,
      [allocation.quantity, allocation.id]
    );
    await recordMovement(client, {
      batchId: allocation.id,
      movementType,
      quantityDelta: -allocation.quantity,
      referenceType,
      referenceId,
      createdBy,
      reason
    });
  }
  return allocations;
};

const restoreAllocations = async (client, {
  referenceType,
  referenceId,
  movementTypes,
  restoreMovementType,
  createdBy = null
}) => {
  const result = await client.query(
    `SELECT m.id, m.batch_id, -m.quantity_delta AS quantity
     FROM inventory_batch_movements m
     WHERE m.reference_type = $1 AND m.reference_id = $2
       AND m.movement_type = ANY($3::varchar[])
       AND m.quantity_delta < 0
       AND NOT EXISTS (
         SELECT 1 FROM inventory_batch_movements reversal
         WHERE reversal.reverses_movement_id = m.id
       )
     ORDER BY m.id
     FOR UPDATE`,
    [referenceType, referenceId, movementTypes]
  );
  for (const movement of result.rows) {
    const updated = await client.query(
      `UPDATE inventory_batches
       SET quantity_remaining = quantity_remaining + $1
       WHERE id = $2 AND quantity_remaining <= quantity_received - $1
       RETURNING id`,
      [movement.quantity, movement.batch_id]
    );
    if (!updated.rows[0]) {
      throw new BatchStockError('Could not restore the original batch allocation safely.');
    }
    await recordMovement(client, {
      batchId: movement.batch_id,
      movementType: restoreMovementType,
      quantityDelta: Number(movement.quantity),
      referenceType,
      referenceId,
      reversesMovementId: movement.id,
      createdBy
    });
  }
  return result.rows.reduce((total, movement) => total + Number(movement.quantity), 0);
};

const changeProductStock = async (client, {
  productId,
  delta,
  currentCost,
  expiryDate = null,
  createdBy = null,
  reason = 'Manual stock adjustment'
}) => {
  if (!Number.isSafeInteger(delta) || Math.abs(delta) > MAX_STOCK_QUANTITY) {
    throw new BatchStockError('Stock adjustment must be a supported integer quantity.', 400);
  }
  if (delta > 0) {
    await createBatch(client, {
      productId,
      quantity: delta,
      unitCost: currentCost,
      expiryDate,
      source: 'manual_adjustment',
      createdBy,
      referenceType: 'product_stock_adjustment',
      referenceId: productId,
      movementType: 'stock_adjustment_in',
      reason
    });
  } else if (delta < 0) {
    await allocateFefo(client, productId, Math.abs(delta), {
      movementType: 'stock_adjustment_out',
      referenceType: 'product_stock_adjustment',
      referenceId: productId,
      createdBy,
      allowExpired: true,
      reason
    });
  }
};

module.exports = {
  BatchStockError,
  allocateFefo,
  changeProductStock,
  createBatch,
  isValidDateOnly,
  recordMovement,
  restoreAllocations,
  selectFefoBatches
};

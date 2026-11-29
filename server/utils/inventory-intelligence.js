const DEFAULT_BUCKETS = Object.freeze({ first: 30, second: 60, third: 90 });
const ALLOWED_HORIZONS = [7, 15, 30, 90];
const DAY_MS = 24 * 60 * 60 * 1000;

const dateOnly = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString().slice(0, 10);
};

const daysBetween = (start, end) => {
  const startDate = dateOnly(start);
  const endDate = dateOnly(end);
  if (!startDate || !endDate) return 0;
  return Math.floor((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / DAY_MS);
};

const getInventoryAgeDays = (receivedAt, now = new Date()) => Math.max(0, daysBetween(receivedAt, now));

const getAgingBucket = (ageDays, buckets = DEFAULT_BUCKETS) => {
  if (ageDays <= buckets.first) return `0-${buckets.first}`;
  if (ageDays <= buckets.second) return `${buckets.first + 1}-${buckets.second}`;
  if (ageDays <= buckets.third) return `${buckets.second + 1}-${buckets.third}`;
  return `${buckets.third + 1}+`;
};

const normalizeDailyForecast = (values) => {
  if (!Array.isArray(values)) return [];
  return values.map((value) => Math.max(0, Number(value?.predicted ?? value?.forecast ?? value?.value) || 0));
};

const createDemandEstimator = (product) => {
  const recentDaily = Math.max(0, Number(product.recent_daily) || 0);
  const previousDaily = Math.max(0, Number(product.previous_daily) || 0);
  const historicalDaily = recentDaily * 0.7 + previousDaily * 0.3;
  const forecastValues = normalizeDailyForecast(product.forecast_daily_values);
  const dailyDemand = (dayIndex) => {
    if (dayIndex < forecastValues.length) return forecastValues[dayIndex];
    return historicalDaily;
  };
  const totalDemand = (days) => {
    const wholeDays = Math.max(0, Math.floor(days));
    let total = 0;
    for (let index = 0; index < wholeDays; index += 1) total += dailyDemand(index);
    return total;
  };
  return {
    dailyDemand,
    totalDemand,
    source: forecastValues.length ? 'saved_forecast_with_sales_fallback' : 'weighted_sales_history',
    historicalDaily
  };
};

const getIncomingByHorizon = (orders, horizon) => orders.reduce((total, order) => (
  ['approved', 'partially_received'].includes(order.status)
    && Number(order.days_until_delivery) <= horizon
    ? total + Number(order.quantity_remaining || 0)
    : total
), 0);

const simulateBatchWastage = (batches, demand, today) => {
  const remaining = new Map(batches.map((batch) => [Number(batch.id), Number(batch.quantity_remaining)]));
  const wastage = new Map();
  const datedBatches = batches
    .filter((batch) => batch.expiry_date && Number(batch.quantity_remaining) > 0)
    .sort((left, right) => String(left.expiry_date).localeCompare(String(right.expiry_date))
      || new Date(left.received_at) - new Date(right.received_at)
      || Number(left.id) - Number(right.id));
  const expiringWithinHorizon = [];
  for (const batch of datedBatches) {
    const daysUntilExpiry = daysBetween(today, batch.expiry_date);
    if (daysUntilExpiry < 0) {
      wastage.set(Number(batch.id), remaining.get(Number(batch.id)));
      remaining.set(Number(batch.id), 0);
    } else if (daysUntilExpiry <= 365) {
      expiringWithinHorizon.push({ batch, daysUntilExpiry });
    }
  }

  if (!expiringWithinHorizon.length) return wastage;
  const lastDay = Math.max(...expiringWithinHorizon.map((item) => item.daysUntilExpiry));
  for (let dayIndex = 0; dayIndex <= lastDay; dayIndex += 1) {
    let sales = demand.dailyDemand(dayIndex);
    const projectedDate = dateOnly(new Date(Date.parse(`${today}T00:00:00Z`) + dayIndex * DAY_MS));
    for (const candidate of batches) {
      const candidateId = Number(candidate.id);
      const available = remaining.get(candidateId) || 0;
      if (!available) continue;
      const expiry = candidate.expiry_date ? String(candidate.expiry_date).slice(0, 10) : null;
      if (expiry && expiry < projectedDate) continue;
      const sold = Math.min(available, sales);
      remaining.set(candidateId, available - sold);
      sales -= sold;
      if (sales <= 0) break;
    }
    for (const { batch, daysUntilExpiry } of expiringWithinHorizon) {
      if (daysUntilExpiry === dayIndex) {
        const batchId = Number(batch.id);
        wastage.set(batchId, remaining.get(batchId) || 0);
        remaining.set(batchId, 0);
      }
    }
  }
  return wastage;
};

const classifyRisk = ({ coverDays, overstockQuantity, potentialWastage, expiredQuantity }) => {
  if (expiredQuantity > 0 || (potentialWastage > 0 && overstockQuantity > 0)) return 'high';
  if (coverDays >= 90) return 'high';
  if (potentialWastage > 0 || coverDays >= 45 || overstockQuantity > 0) return 'medium';
  return 'low';
};

const buildInventoryIntelligence = ({
  products,
  batches,
  incomingOrders,
  actualWastage = [],
  now = new Date(),
  alertDays = 30,
  bucketEnds = DEFAULT_BUCKETS,
  checkStockIntegrity = true
}) => {
  const today = dateOnly(now);
  const batchesByProduct = new Map();
  for (const batch of batches) {
    const productId = Number(batch.product_id);
    if (!batchesByProduct.has(productId)) batchesByProduct.set(productId, []);
    batchesByProduct.get(productId).push({
      ...batch,
      id: Number(batch.id),
      product_id: productId,
      quantity_remaining: Number(batch.quantity_remaining),
      unit_cost: Number(batch.unit_cost)
    });
  }
  const ordersByProduct = new Map();
  for (const order of incomingOrders) {
    const productId = Number(order.product_id);
    if (!ordersByProduct.has(productId)) ordersByProduct.set(productId, []);
    ordersByProduct.get(productId).push({
      ...order,
      quantity_remaining: Number(order.quantity_remaining || 0),
      days_until_delivery: Math.max(0, Number(order.days_until_delivery) || 0)
    });
  }

  const aging = new Map();
  const agingValues = new Map();
  const categoryAging = new Map();
  const expiryTimeline = new Map();
  const riskDistribution = { low: 0, medium: 0, high: 0 };
  let totalInventoryValue = 0;
  let agingInventoryValue = 0;
  let nearExpiryQuantity = 0;
  let predictedWastageValue = 0;
  let overstockValue = 0;
  let actualWastageValue = 0;
  const expiryBatches = [];

  const productRows = products.map((product) => {
    const productId = Number(product.id);
    const productBatches = (batchesByProduct.get(productId) || [])
      .filter((batch) => batch.quantity_remaining > 0)
      .sort((left, right) => String(left.expiry_date || '9999-12-31').localeCompare(String(right.expiry_date || '9999-12-31'))
        || new Date(left.received_at) - new Date(right.received_at)
        || left.id - right.id);
    const productOrders = ordersByProduct.get(productId) || [];
    const confirmedOrders = productOrders.filter((order) => ['approved', 'partially_received'].includes(order.status));
    const pendingQuantity = productOrders
      .filter((order) => order.status === 'pending')
      .reduce((total, order) => total + order.quantity_remaining, 0);
    const demand = createDemandEstimator(product);
    const wastageByBatch = simulateBatchWastage(productBatches, demand, today);
    let productValue = 0;
    let productAgingValue = 0;
    let productPotentialWastage = 0;
    let productPotentialWastageValue = 0;
    let productExpiredQuantity = 0;
    let productNearExpiry = 0;
    let oldestAge = null;
    let earliestExpiry = null;
    const agingBands = new Map();

    for (const batch of productBatches) {
      const ageDays = getInventoryAgeDays(batch.received_at, now);
      const value = batch.quantity_remaining * batch.unit_cost;
      const bucket = getAgingBucket(ageDays, bucketEnds);
      const expiryDays = batch.expiry_date ? daysBetween(today, batch.expiry_date) : null;
      const batchWastage = Math.min(
        batch.quantity_remaining,
        Number((wastageByBatch.get(batch.id) || 0).toFixed(2))
      );
      productValue += value;
      oldestAge = oldestAge === null ? ageDays : Math.max(oldestAge, ageDays);
      if (ageDays > bucketEnds.first) productAgingValue += value;
      agingBands.set(bucket, (agingBands.get(bucket) || 0) + batch.quantity_remaining);
      aging.set(bucket, (aging.get(bucket) || 0) + batch.quantity_remaining);
      agingValues.set(bucket, (agingValues.get(bucket) || 0) + value);
      const categoryKey = product.category || 'Uncategorized';
      if (!categoryAging.has(categoryKey)) categoryAging.set(categoryKey, new Map());
      const categoryBuckets = categoryAging.get(categoryKey);
      categoryBuckets.set(bucket, (categoryBuckets.get(bucket) || 0) + value);
      if (expiryDays !== null) {
        earliestExpiry = earliestExpiry === null
          ? batch.expiry_date
          : String(batch.expiry_date) < String(earliestExpiry) ? batch.expiry_date : earliestExpiry;
        if (expiryDays < 0) productExpiredQuantity += batch.quantity_remaining;
        if (expiryDays >= 0 && expiryDays <= alertDays) {
          productNearExpiry += batch.quantity_remaining;
          nearExpiryQuantity += batch.quantity_remaining;
        }
        productPotentialWastage += batchWastage;
        productPotentialWastageValue += batchWastage * batch.unit_cost;
        const expiryMonth = expiryDays < 0 ? 'Expired' : String(batch.expiry_date).slice(0, 7);
        const timeline = expiryTimeline.get(expiryMonth) || { month: expiryMonth, quantity: 0, value: 0 };
        timeline.quantity += batchWastage;
        timeline.value += batchWastage * batch.unit_cost;
        expiryTimeline.set(expiryMonth, timeline);
        expiryBatches.push({
          batch_id: batch.id,
          product_id: productId,
          product_name: product.name,
          sku: product.sku,
          category: product.category || 'Uncategorized',
          supplier_id: batch.supplier_id,
          supplier_name: batch.supplier_name || null,
          received_at: batch.received_at,
          expiry_date: dateOnly(batch.expiry_date),
          days_until_expiry: expiryDays,
          quantity: batch.quantity_remaining,
          unit_cost: batch.unit_cost,
          predicted_wastage_quantity: batchWastage,
          predicted_wastage_value: batchWastage * batch.unit_cost,
          status: expiryDays < 0 ? 'expired' : expiryDays <= alertDays ? 'near_expiry' : 'active'
        });
      }
    }

    const productCost = Number(product.cost_price) || 0;
    const forecastByHorizon = Object.fromEntries(ALLOWED_HORIZONS.map((horizon) => [
      horizon,
      Number(demand.totalDemand(horizon).toFixed(2))
    ]));
    const remainingByHorizon = Object.fromEntries(ALLOWED_HORIZONS.map((horizon) => [
      horizon,
      Math.max(
        0,
        Number(product.stock_quantity)
          + getIncomingByHorizon(productOrders, horizon)
          - forecastByHorizon[horizon]
      )
    ]));
    const overstockQuantity = Math.max(0, Math.ceil(remainingByHorizon[90] - Number(product.reorder_level || 0)));
    const productOverstockValue = overstockQuantity * productCost;
    const totalAvailable = Number(product.stock_quantity)
      + confirmedOrders.reduce((total, order) => total + order.quantity_remaining, 0);
    const coverDays = demand.historicalDaily > 0
      ? totalAvailable / demand.historicalDaily
      : totalAvailable > 0 ? Number.POSITIVE_INFINITY : 0;
    const risk = classifyRisk({
      coverDays,
      overstockQuantity,
      potentialWastage: productPotentialWastage,
      expiredQuantity: productExpiredQuantity
    });
    const soldLast30 = Number(product.sold_last_30_days) || 0;
    const slowMoving = Number(product.stock_quantity) > 0
      && soldLast30 <= 0
      && Number(product.stock_quantity) > Number(product.reorder_level || 0);
    let recommendation = 'Maintain current purchasing cadence and review at the next stock check.';
    if (productExpiredQuantity > 0) recommendation = 'Remove expired stock from sale and record a wastage adjustment.';
    else if (productPotentialWastage > 0) recommendation = 'Prioritize older batches and consider a staff-approved clearance promotion.';
    else if (overstockQuantity > 0 && pendingQuantity > 0) recommendation = 'Review pending supplier orders and defer additional replenishment until demand is reconfirmed.';
    else if (overstockQuantity > 0 && confirmedOrders.length > 0) recommendation = 'Review approved incoming orders and defer replenishment before creating another order.';
    else if (overstockQuantity > 0) recommendation = 'Reduce or delay the next purchase; review a staff-approved discount for slow-moving stock.';
    else if (slowMoving) recommendation = 'Review recent demand before replenishing and prioritize the oldest batch for sale.';
    riskDistribution[risk] += 1;
    totalInventoryValue += productValue;
    agingInventoryValue += productAgingValue;
    overstockValue += productOverstockValue;
    predictedWastageValue += productPotentialWastageValue;

    return {
      id: productId,
      name: product.name,
      sku: product.sku,
      category: product.category || 'Uncategorized',
      stock_quantity: Number(product.stock_quantity),
      batch_stock_quantity: productBatches.reduce((total, batch) => total + batch.quantity_remaining, 0),
      stock_age_days: oldestAge,
      expiry_date: earliestExpiry,
      reorder_level: Number(product.reorder_level || 0),
      cost_price: productCost,
      inventory_value: Number(productValue.toFixed(2)),
      aging_inventory_value: Number(productAgingValue.toFixed(2)),
      forecast_source: demand.source,
      daily_demand: Number(demand.historicalDaily.toFixed(2)),
      forecast_demand: forecastByHorizon,
      expected_remaining_stock: remainingByHorizon,
      incoming_quantity: confirmedOrders.reduce((total, order) => total + order.quantity_remaining, 0),
      pending_order_quantity: pendingQuantity,
      overstock_quantity: overstockQuantity,
      overstock_value: Number(productOverstockValue.toFixed(2)),
      potential_wastage_quantity: productPotentialWastage,
      potential_wastage_value: Number(productPotentialWastageValue.toFixed(2)),
      expired_quantity: productExpiredQuantity,
      near_expiry_quantity: productNearExpiry,
      risk_level: risk,
      slow_moving: slowMoving,
      recommendation,
      aging_buckets: Object.fromEntries(agingBands)
    };
  });

  for (const entry of actualWastage) {
    actualWastageValue += entry.value == null
      ? Number(entry.quantity) * Number(entry.unit_cost)
      : Number(entry.value);
  }

  const byCategory = [...categoryAging.entries()].map(([category, values]) => ({
    category,
    value: Number([...values.values()].reduce((total, value) => total + value, 0).toFixed(2)),
    buckets: Object.fromEntries(values)
  })).sort((left, right) => right.value - left.value);
  const agingDistribution = [...aging.entries()].map(([bucket, quantity]) => ({
    bucket,
    quantity,
    value: Number((agingValues.get(bucket) || 0).toFixed(2))
  }));
  const riskRows = productRows.filter((product) => product.risk_level !== 'low' || product.slow_moving);
  const topDemandVsStock = [...productRows]
    .sort((left, right) => right.forecast_demand[30] - left.forecast_demand[30])
    .slice(0, 12)
    .map((product) => ({
      product: product.name,
      stock: product.stock_quantity,
      demand: product.forecast_demand[30],
      incoming: product.incoming_quantity
    }));

  return {
    generated_at: now.toISOString(),
    settings: { alert_days: alertDays, bucket_ends: bucketEnds },
    summary: {
      total_inventory_value: Number(totalInventoryValue.toFixed(2)),
      aging_inventory_value: Number(agingInventoryValue.toFixed(2)),
      overstock_value: Number(overstockValue.toFixed(2)),
      predicted_wastage_value: Number(predictedWastageValue.toFixed(2)),
      actual_wastage_value: Number(actualWastageValue.toFixed(2)),
      near_expiry_quantity: nearExpiryQuantity,
      high_risk_products: riskDistribution.high,
      slow_moving_products: productRows.filter((product) => product.slow_moving).length,
      untracked_stock_quantity: checkStockIntegrity
        ? productRows.reduce(
          (total, product) => total + Math.max(0, product.stock_quantity - product.batch_stock_quantity),
          0
        )
        : null
    },
    charts: {
      aging_distribution: agingDistribution,
      category_aging: byCategory,
      overstock_risk_distribution: Object.entries(riskDistribution)
        .map(([risk, count]) => ({ risk, count })),
      expiry_timeline: [...expiryTimeline.values()].sort((left, right) => left.month.localeCompare(right.month)),
      demand_vs_stock: topDemandVsStock,
      actual_wastage_by_month: actualWastage
    },
    products: productRows,
    risk_products: riskRows,
    expiry_batches: expiryBatches.sort((left, right) => (
      Number(left.days_until_expiry) - Number(right.days_until_expiry)
      || String(left.expiry_date).localeCompare(String(right.expiry_date))
    )),
    filters: {
      categories: [...new Set(products.map((product) => product.category).filter(Boolean))].sort(),
      suppliers: [...new Map(batches
        .filter((batch) => batch.supplier_id)
        .map((batch) => [Number(batch.supplier_id), { id: Number(batch.supplier_id), name: batch.supplier_name }])
      ).values()].sort((left, right) => String(left.name).localeCompare(String(right.name)))
    }
  };
};

const validateBucketEnds = (value = {}) => {
  const buckets = {
    first: Number(value.first ?? DEFAULT_BUCKETS.first),
    second: Number(value.second ?? DEFAULT_BUCKETS.second),
    third: Number(value.third ?? DEFAULT_BUCKETS.third)
  };
  if (!Number.isInteger(buckets.first) || !Number.isInteger(buckets.second) || !Number.isInteger(buckets.third)
      || buckets.first < 1 || buckets.first > 365
      || buckets.second <= buckets.first || buckets.second > 730
      || buckets.third <= buckets.second || buckets.third > 1095) {
    return null;
  }
  return buckets;
};

module.exports = {
  ALLOWED_HORIZONS,
  DEFAULT_BUCKETS,
  buildInventoryIntelligence,
  createDemandEstimator,
  getAgingBucket,
  getInventoryAgeDays,
  simulateBatchWastage,
  validateBucketEnds
};

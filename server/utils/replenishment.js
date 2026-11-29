const nonNegative = (value) => Math.max(0, Number(value) || 0);

const createReplenishmentRecommendation = ({
  product,
  sales,
  forecastDemand,
  suppliers
}) => {
  const stock = nonNegative(product.stock_quantity);
  const reorderLevel = nonNegative(product.reorder_level);
  const leadTime = nonNegative(product.lead_time_days);
  const recentDaily = nonNegative(sales.recent_daily);
  const previousDaily = nonNegative(sales.previous_daily);
  const forecastValues = Array.isArray(forecastDemand)
    ? forecastDemand.map(nonNegative)
    : [];
  const forecastRate = forecastValues.length
    ? forecastValues.reduce((total, value) => total + value, 0) / forecastValues.length
    : null;
  const dailyDemand = forecastRate ?? (recentDaily * 0.7 + previousDaily * 0.3);
  const safetyStock = Math.max(reorderLevel, Math.ceil(dailyDemand * 7));
  const targetStock = Math.ceil(dailyDemand * (leadTime + 14)) + safetyStock;
  const incoming = nonNegative(product.incoming_quantity);

  let stockoutInDays = stock <= 0 ? 0 : null;
  if (stock > 0 && forecastValues.length) {
    let cumulativeDemand = 0;
    for (const [index, demand] of forecastValues.entries()) {
      cumulativeDemand += demand;
      if (cumulativeDemand >= stock) {
        stockoutInDays = index + 1;
        break;
      }
    }
    if (stockoutInDays === null && cumulativeDemand > 0) {
      stockoutInDays = forecastValues.length + Math.ceil((stock - cumulativeDemand) / dailyDemand);
    }
  } else if (stock > 0 && dailyDemand > 0) {
    stockoutInDays = Math.ceil(stock / dailyDemand);
  }

  const lowStock = stock <= reorderLevel
    || (stockoutInDays !== null && stockoutInDays <= leadTime + 7);
  const reorderQuantity = lowStock
    ? Math.min(2147483647, Math.max(0, targetStock - stock - incoming))
    : 0;
  const slowMoving = dailyDemand < 0.1;
  const excessQuantity = !lowStock && stock > targetStock
    ? Math.max(0, stock - targetStock - incoming)
    : 0;

  return {
    ...product,
    stock_quantity: stock,
    reorder_level: reorderLevel,
    lead_time_days: leadTime,
    daily_demand: Number(dailyDemand.toFixed(2)),
    safety_stock: safetyStock,
    target_stock: targetStock,
    incoming_quantity: incoming,
    stockout_in_days: stockoutInDays,
    reorder_quantity: reorderQuantity,
    low_stock: lowStock,
    slow_moving: slowMoving,
    excess_quantity: excessQuantity,
    suppliers: [...(suppliers || [])].sort((a, b) =>
      Number(a.unit_cost) - Number(b.unit_cost)
      || Number(a.lead_time_days) - Number(b.lead_time_days)
    )
  };
};

module.exports = { createReplenishmentRecommendation };

const pool = require('../db/db');
const { getReplenishmentData } = require('../controllers/purchasing.controller');

const PERIODS = [
  'today', 'yesterday', 'this_week', 'last_week',
  'this_month', 'last_month', 'this_year', 'last_30_days',
  'all_time', 'custom'
];
const ASSISTANT_ROLES = ['admin', 'staff'];
const ADMIN_ONLY = ['admin'];
const TOOL_LIMIT = 10;

const periodSchema = {
  period: {
    type: 'string',
    enum: PERIODS,
    description: 'A supported period. Use custom only when both dates are supplied.'
  },
  start_date: { type: 'string', description: 'Inclusive YYYY-MM-DD date, only for custom periods.' },
  end_date: { type: 'string', description: 'Inclusive YYYY-MM-DD date, only for custom periods.' }
};

const toolDefinitions = [
  {
    name: 'get_sales_summary',
    description: 'Get actual transaction count, revenue, units sold, and average order value for a period.',
    roles: ASSISTANT_ROLES,
    parameters: { properties: periodSchema, required: ['period'] }
  },
  {
    name: 'compare_sales_periods',
    description: 'Compare actual revenue, orders, and units between two supported periods.',
    roles: ASSISTANT_ROLES,
    parameters: {
      properties: {
        period_one: { type: 'string', enum: PERIODS },
        start_date_one: { type: 'string' },
        end_date_one: { type: 'string' },
        period_two: { type: 'string', enum: PERIODS },
        start_date_two: { type: 'string' },
        end_date_two: { type: 'string' }
      },
      required: ['period_one', 'period_two']
    }
  },
  {
    name: 'get_top_products',
    description: 'Get the highest-selling products by units sold and revenue for a period.',
    roles: ASSISTANT_ROLES,
    parameters: {
      properties: { ...periodSchema, limit: { type: 'integer', description: 'Number of products, from 1 to 10.' } },
      required: ['period']
    }
  },
  {
    name: 'get_low_stock_products',
    description: 'List active products at or below their configured reorder level.',
    roles: ASSISTANT_ROLES,
    parameters: {
      properties: { limit: { type: 'integer', description: 'Number of products, from 1 to 10.' } },
      required: []
    }
  },
  {
    name: 'get_slow_moving_products',
    description: 'Find active in-stock products with the fewest sales over a supported period.',
    roles: ADMIN_ONLY,
    parameters: {
      properties: {
        period: { type: 'string', enum: ['last_30_days', 'this_month', 'last_3_months'] },
        limit: { type: 'integer', description: 'Number of products, from 1 to 10.' }
      },
      required: ['period']
    }
  },
  {
    name: 'get_estimated_profit',
    description: 'Calculate estimated gross profit using sales and each product current cost_price; admin-only.',
    roles: ADMIN_ONLY,
    parameters: { properties: periodSchema, required: ['period'] }
  },
  {
    name: 'get_inventory_summary',
    description: 'Summarize active stock counts, low/out-of-stock counts, and cost/retail inventory valuation.',
    roles: ASSISTANT_ROLES,
    parameters: { properties: {}, required: [] }
  },
  {
    name: 'get_reorder_recommendations',
    description: 'Get current forecast/sales-based reorder recommendations and available supplier options.',
    roles: ASSISTANT_ROLES,
    parameters: { properties: { limit: { type: 'integer', description: 'Number of products, from 1 to 10.' } }, required: [] }
  },
  {
    name: 'get_business_summary',
    description: 'Get current-month sales and inventory summary; includes estimated gross profit for admins only.',
    roles: ASSISTANT_ROLES,
    parameters: { properties: {}, required: [] }
  }
];

const definitionsForRole = (role) => toolDefinitions
  .filter((tool) => tool.roles.includes(role))
  .map(({ name, description, parameters }) => ({ name, description, parameters }));

const isValidDate = (value) => (
  typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
);

const addDays = (date, offset) => {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + offset);
  return parsed.toISOString().slice(0, 10);
};

const dateDifference = (start, end) => (
  (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000
);

const resolvePeriodRange = (period, today, startDate, endDate) => {
  if (!PERIODS.includes(period) && period !== 'last_3_months') {
    throw new Error('Unsupported reporting period');
  }
  const current = new Date(`${today}T00:00:00Z`);
  if (!isValidDate(today)) throw new Error('Store date is unavailable');
  const day = current.getUTCDay();
  const mondayOffset = (day + 6) % 7;
  const weekStart = addDays(today, -mondayOffset);
  const monthStart = `${today.slice(0, 7)}-01`;
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const priorMonthEnd = addDays(monthStart, -1);
  const priorMonthStart = `${priorMonthEnd.slice(0, 7)}-01`;
  const ranges = {
    today: [today, today, 'Today'],
    yesterday: [addDays(today, -1), addDays(today, -1), 'Yesterday'],
    this_week: [weekStart, today, 'This week to date'],
    last_week: [addDays(weekStart, -7), addDays(weekStart, -1), 'Last week'],
    this_month: [monthStart, today, 'This month to date'],
    last_month: [priorMonthStart, priorMonthEnd, 'Last month'],
    this_year: [yearStart, today, 'This year to date'],
    last_30_days: [addDays(today, -29), today, 'Last 30 days'],
    last_3_months: [addDays(today, -89), today, 'Last 90 days']
  };
  if (period === 'all_time') return { period, start_date: null, end_date: null, label: 'All time' };
  if (period === 'custom') {
    if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
      throw new Error('Custom periods need valid start_date and end_date values in YYYY-MM-DD format');
    }
    if (dateDifference(startDate, endDate) > 730) {
      throw new Error('Custom periods cannot exceed 731 days');
    }
    return { period, start_date: startDate, end_date: endDate, label: `${startDate} to ${endDate}` };
  }
  const [rangeStart, rangeEnd, label] = ranges[period];
  return { period, start_date: rangeStart, end_date: rangeEnd, label };
};

const round = (value) => Number(Number(value || 0).toFixed(2));
const numeric = (value) => Number(value || 0);
const assertKeys = (args, allowed) => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Tool arguments must be an object');
  }
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new Error('Tool arguments include unsupported fields');
  }
};
const resolveDateToday = async () => {
  const result = await pool.query('SELECT CURRENT_DATE::text AS today');
  return result.rows[0].today;
};
const periodWhere = (range, alias = 's') => range.start_date
  ? {
      clause: `WHERE ${alias}.sale_date >= $1::date AND ${alias}.sale_date < ($2::date + INTERVAL '1 day')`,
      values: [range.start_date, range.end_date]
    }
  : { clause: '', values: [] };
const sumSummary = (row) => ({
  total_orders: numeric(row.total_orders),
  total_revenue: round(row.total_revenue),
  total_items_sold: numeric(row.total_items_sold),
  average_order_value: round(row.average_order_value)
});

const validateArguments = (name, args) => {
  const keys = {
    get_sales_summary: ['period', 'start_date', 'end_date'],
    compare_sales_periods: [
      'period_one', 'start_date_one', 'end_date_one',
      'period_two', 'start_date_two', 'end_date_two'
    ],
    get_top_products: ['period', 'start_date', 'end_date', 'limit'],
    get_low_stock_products: ['limit'],
    get_slow_moving_products: ['period', 'limit'],
    get_estimated_profit: ['period', 'start_date', 'end_date'],
    get_inventory_summary: [],
    get_reorder_recommendations: ['limit'],
    get_business_summary: []
  }[name];
  assertKeys(args, keys);
  const periods = {
    compare_sales_periods: [args.period_one, args.period_two],
    get_slow_moving_products: [args.period],
    get_sales_summary: [args.period],
    get_top_products: [args.period],
    get_estimated_profit: [args.period]
  }[name] || [];
  const validPeriods = name === 'get_slow_moving_products'
    ? ['last_30_days', 'this_month', 'last_3_months']
    : PERIODS;
  if (periods.some((period) => !validPeriods.includes(period))) {
    throw new Error('Unsupported reporting period');
  }
  const datePairs = name === 'compare_sales_periods'
    ? [
        [args.period_one, args.start_date_one, args.end_date_one],
        [args.period_two, args.start_date_two, args.end_date_two]
      ]
    : [[args.period, args.start_date, args.end_date]];
  if (['get_sales_summary', 'compare_sales_periods', 'get_top_products', 'get_estimated_profit'].includes(name)) {
    for (const [period, startDate, endDate] of datePairs) {
      if (period === 'custom') resolvePeriodRange(period, '2000-01-01', startDate, endDate);
      else if (startDate !== undefined || endDate !== undefined) {
        throw new Error('Date bounds are only accepted for custom periods');
      }
    }
  }
  const limits = ['get_top_products', 'get_low_stock_products', 'get_slow_moving_products', 'get_reorder_recommendations'];
  if (limits.includes(name) && args.limit !== undefined
      && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > TOOL_LIMIT)) {
    throw new Error('limit must be an integer from 1 to 10');
  }
  return keys;
};

const getSalesSummary = async (range) => {
  const filter = periodWhere(range);
  const result = await pool.query(
    `SELECT
       COUNT(DISTINCT COALESCE(NULLIF(TRIM(s.transaction_id), ''), 'SALE-' || s.id::text)) AS total_orders,
       COALESCE(SUM(s.total_amount), 0) AS total_revenue,
       COALESCE(SUM(s.quantity), 0) AS total_items_sold,
       CASE WHEN COUNT(DISTINCT COALESCE(NULLIF(TRIM(s.transaction_id), ''), 'SALE-' || s.id::text)) > 0
         THEN COALESCE(SUM(s.total_amount), 0)
           / COUNT(DISTINCT COALESCE(NULLIF(TRIM(s.transaction_id), ''), 'SALE-' || s.id::text))
         ELSE 0 END AS average_order_value
     FROM sales s ${filter.clause}`,
    filter.values
  );
  const summary = sumSummary(result.rows[0] || {});
  return {
    title: `Sales · ${range.label}`,
    period: range,
    metrics: [
      { label: 'Revenue', value: summary.total_revenue, format: 'currency' },
      { label: 'Transactions', value: summary.total_orders, format: 'number' },
      { label: 'Units sold', value: summary.total_items_sold, format: 'number' },
      { label: 'Average order', value: summary.average_order_value, format: 'currency' }
    ],
    note: 'Computed from recorded sales for the selected store-date range.'
  };
};

const queryProfit = async (range) => {
  const filter = periodWhere(range);
  const result = await pool.query(
    `SELECT COALESCE(SUM(s.total_amount), 0) AS revenue,
            COALESCE(SUM(p.cost_price * s.quantity), 0) AS estimated_cost,
            COALESCE(SUM(s.total_amount - (p.cost_price * s.quantity)), 0) AS estimated_gross_profit
     FROM sales s JOIN products p ON p.id = s.product_id
     ${filter.clause}`,
    filter.values
  );
  return {
    revenue: round(result.rows[0].revenue),
    estimated_cost: round(result.rows[0].estimated_cost),
    estimated_gross_profit: round(result.rows[0].estimated_gross_profit),
    estimated_margin_percent: numeric(result.rows[0].revenue) > 0
      ? round((numeric(result.rows[0].estimated_gross_profit) / numeric(result.rows[0].revenue)) * 100)
      : null
  };
};

const executeAllowedTool = async (name, args, role) => {
  const definition = toolDefinitions.find((tool) => tool.name === name);
  if (!definition) {
    const error = new Error('Requested assistant tool is not available');
    error.status = 400;
    throw error;
  }
  if (!definition.roles.includes(role)) {
    const error = new Error('Your role is not permitted to access this business data');
    error.status = 403;
    throw error;
  }
  validateArguments(name, args);

  if (name === 'get_sales_summary') {
    const today = await resolveDateToday();
    const range = resolvePeriodRange(args.period, today, args.start_date, args.end_date);
    return getSalesSummary(range);
  }

  if (name === 'compare_sales_periods') {
    const today = await resolveDateToday();
    const firstRange = resolvePeriodRange(args.period_one, today, args.start_date_one, args.end_date_one);
    const secondRange = resolvePeriodRange(args.period_two, today, args.start_date_two, args.end_date_two);
    const [firstResult, secondResult] = await Promise.all([
      getSalesSummary(firstRange),
      getSalesSummary(secondRange)
    ]);
    const first = firstResult.metrics;
    const second = secondResult.metrics;
    const findMetric = (metrics, label) => metrics.find((metric) => metric.label === label).value;
    const firstRevenue = findMetric(first, 'Revenue');
    const secondRevenue = findMetric(second, 'Revenue');
    const revenueChange = round(firstRevenue - secondRevenue);
    const revenueChangePercent = secondRevenue === 0 ? null : round((revenueChange / secondRevenue) * 100);
    return {
      title: 'Sales period comparison',
      periods: [firstRange, secondRange],
      metrics: [
        { label: `${firstRange.label} revenue`, value: firstRevenue, format: 'currency' },
        { label: `${secondRange.label} revenue`, value: secondRevenue, format: 'currency' },
        { label: 'Revenue change', value: revenueChange, format: 'currency' },
        { label: 'Revenue change percent', value: revenueChangePercent, format: 'percent' }
      ],
      table: {
        columns: [
          { key: 'period', label: 'Period' },
          { key: 'revenue', label: 'Revenue', format: 'currency' },
          { key: 'orders', label: 'Transactions', format: 'number' },
          { key: 'units', label: 'Units sold', format: 'number' }
        ],
        rows: [
          { period: firstRange.label, revenue: firstRevenue, orders: findMetric(first, 'Transactions'), units: findMetric(first, 'Units sold') },
          { period: secondRange.label, revenue: secondRevenue, orders: findMetric(second, 'Transactions'), units: findMetric(second, 'Units sold') }
        ]
      },
      chart: {
        type: 'bar',
        labels: [firstRange.label, secondRange.label],
        series: [{ name: 'Revenue', values: [firstRevenue, secondRevenue] }]
      }
    };
  }

  if (name === 'get_top_products') {
    const today = await resolveDateToday();
    const range = resolvePeriodRange(args.period, today, args.start_date, args.end_date);
    const filter = periodWhere(range);
    const limit = args.limit ?? 5;
    const result = await pool.query(
      `SELECT p.id, p.name, COALESCE(SUM(s.quantity), 0) AS units_sold,
              COALESCE(SUM(s.total_amount), 0) AS revenue
       FROM sales s JOIN products p ON p.id = s.product_id
       ${filter.clause}
       GROUP BY p.id, p.name
       ORDER BY units_sold DESC, revenue DESC LIMIT $${filter.values.length + 1}`,
      [...filter.values, limit]
    );
    return {
      title: `Top products · ${range.label}`,
      period: range,
      table: {
        columns: [
          { key: 'name', label: 'Product' },
          { key: 'units_sold', label: 'Units sold', format: 'number' },
          { key: 'revenue', label: 'Revenue', format: 'currency' }
        ],
        rows: result.rows.map((row) => ({
          id: row.id,
          name: row.name,
          units_sold: numeric(row.units_sold),
          revenue: round(row.revenue)
        }))
      }
    };
  }

  if (name === 'get_low_stock_products') {
    const limit = args.limit ?? 10;
    const result = await pool.query(
      `SELECT id, name, sku, stock_quantity, reorder_level
       FROM products
       WHERE is_active = TRUE AND stock_quantity <= COALESCE(reorder_level, 0)
       ORDER BY stock_quantity ASC, name ASC LIMIT $1`,
      [limit]
    );
    return {
      title: 'Products at or below reorder level',
      metrics: [{ label: 'Low-stock products', value: result.rows.length, format: 'number' }],
      table: {
        columns: [
          { key: 'name', label: 'Product' },
          { key: 'sku', label: 'SKU' },
          { key: 'stock_quantity', label: 'On hand', format: 'number' },
          { key: 'reorder_level', label: 'Reorder level', format: 'number' }
        ],
        rows: result.rows.map((row) => ({
          id: row.id,
          name: row.name,
          sku: row.sku || '—',
          stock_quantity: numeric(row.stock_quantity),
          reorder_level: numeric(row.reorder_level)
        }))
      }
    };
  }

  if (name === 'get_slow_moving_products') {
    const today = await resolveDateToday();
    const range = resolvePeriodRange(args.period, today);
    const limit = args.limit ?? 5;
    const result = await pool.query(
      `SELECT p.id, p.name, p.stock_quantity,
              COALESCE(SUM(s.quantity), 0) AS units_sold,
              COALESCE(SUM(s.total_amount), 0) AS revenue
       FROM products p
       LEFT JOIN sales s ON s.product_id = p.id
         AND s.sale_date >= $1::date AND s.sale_date < ($2::date + INTERVAL '1 day')
       WHERE p.is_active = TRUE AND p.stock_quantity > 0
       GROUP BY p.id, p.name, p.stock_quantity
       ORDER BY units_sold ASC, p.stock_quantity DESC, p.name ASC LIMIT $3`,
      [range.start_date, range.end_date, limit]
    );
    return {
      title: `Slow-moving in-stock products · ${range.label}`,
      note: 'Sorted by fewest recorded units sold; this is a sales-volume indicator, not a forecast.',
      table: {
        columns: [
          { key: 'name', label: 'Product' },
          { key: 'stock_quantity', label: 'On hand', format: 'number' },
          { key: 'units_sold', label: 'Units sold', format: 'number' },
          { key: 'revenue', label: 'Revenue', format: 'currency' }
        ],
        rows: result.rows.map((row) => ({
          id: row.id,
          name: row.name,
          stock_quantity: numeric(row.stock_quantity),
          units_sold: numeric(row.units_sold),
          revenue: round(row.revenue)
        }))
      }
    };
  }

  if (name === 'get_estimated_profit') {
    const today = await resolveDateToday();
    const range = resolvePeriodRange(args.period, today, args.start_date, args.end_date);
    const profit = await queryProfit(range);
    return {
      title: `Estimated gross profit · ${range.label}`,
      period: range,
      metrics: [
        { label: 'Revenue', value: profit.revenue, format: 'currency' },
        { label: 'Estimated cost of goods', value: profit.estimated_cost, format: 'currency' },
        { label: 'Estimated gross profit', value: profit.estimated_gross_profit, format: 'currency' },
        { label: 'Estimated margin', value: profit.estimated_margin_percent, format: 'percent' }
      ],
      note: 'Estimate uses each product current cost_price against recorded sales and is not an accounting statement.'
    };
  }

  if (name === 'get_inventory_summary') {
    const result = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE is_active = TRUE) AS active_products,
              COALESCE(SUM(stock_quantity) FILTER (WHERE is_active = TRUE), 0) AS stock_units,
              COUNT(*) FILTER (WHERE is_active = TRUE AND stock_quantity = 0) AS out_of_stock,
              COUNT(*) FILTER (WHERE is_active = TRUE AND stock_quantity <= COALESCE(reorder_level, 0)) AS low_stock,
              COALESCE(SUM(stock_quantity * cost_price) FILTER (WHERE is_active = TRUE), 0) AS cost_value,
              COALESCE(SUM(stock_quantity * selling_price) FILTER (WHERE is_active = TRUE), 0) AS retail_value
       FROM products`
    );
    const row = result.rows[0];
    return {
      title: 'Current inventory summary',
      metrics: [
        { label: 'Active products', value: numeric(row.active_products), format: 'number' },
        { label: 'Units on hand', value: numeric(row.stock_units), format: 'number' },
        { label: 'Low stock', value: numeric(row.low_stock), format: 'number' },
        { label: 'Out of stock', value: numeric(row.out_of_stock), format: 'number' },
        { label: 'Inventory cost value', value: round(row.cost_value), format: 'currency' },
        { label: 'Potential retail value', value: round(row.retail_value), format: 'currency' }
      ],
      note: 'Valuations use current product cost and selling prices; retail value is not realized revenue.'
    };
  }

  if (name === 'get_reorder_recommendations') {
    const limit = args.limit ?? 10;
    const data = await getReplenishmentData();
    const rows = data.recommendations
      .filter((item) => item.low_stock || item.excess_quantity > 0)
      .slice(0, limit);
    return {
      title: 'Reorder recommendations',
      metrics: [
        { label: 'Low stock / at risk', value: data.summary.low_stock, format: 'number' },
        { label: 'Products with excess', value: data.summary.excess, format: 'number' }
      ],
      note: 'Recommendations use current saved forecasts when fresh, otherwise recent sales, supplier lead time, safety stock, and open approved orders.',
      table: {
        columns: [
          { key: 'name', label: 'Product' },
          { key: 'stock_quantity', label: 'On hand', format: 'number' },
          { key: 'stockout_in_days', label: 'Stockout days', format: 'number' },
          { key: 'reorder_quantity', label: 'Suggested order', format: 'number' },
          { key: 'supplier_name', label: 'Best available supplier' },
          { key: 'supplier_cost', label: 'Unit cost', format: 'currency' }
        ],
        rows: rows.map((item) => ({
          id: item.id,
          name: item.name,
          stock_quantity: item.stock_quantity,
          stockout_in_days: item.stockout_in_days,
          reorder_quantity: item.reorder_quantity,
          supplier_name: item.suppliers[0]?.supplier_name || 'No supplier linked',
          supplier_cost: item.suppliers[0]?.unit_cost ?? null
        }))
      }
    };
  }

  if (name === 'get_business_summary') {
    const today = await resolveDateToday();
    const monthRange = resolvePeriodRange('this_month', today);
    const [sales, inventory] = await Promise.all([
      getSalesSummary(monthRange),
      executeAllowedTool('get_inventory_summary', {}, role)
    ]);
    const metrics = [...sales.metrics, ...inventory.metrics];
    if (role === 'admin') {
      const profit = await queryProfit(monthRange);
      metrics.push({ label: 'Estimated gross profit · this month', value: profit.estimated_gross_profit, format: 'currency' });
    }
    return {
      title: 'Business summary',
      metrics,
      note: role === 'admin'
        ? 'Includes recorded current-month sales, current inventory, and estimated gross profit based on current product costs.'
        : 'Includes recorded current-month sales and current inventory. Profit data is restricted to admins.'
    };
  }

  throw new Error('Tool execution is not implemented');
};

module.exports = {
  PERIODS,
  toolDefinitions,
  definitionsForRole,
  resolvePeriodRange,
  executeAllowedTool
};

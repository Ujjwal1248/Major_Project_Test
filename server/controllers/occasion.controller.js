const axios = require('axios');
const pool = require('../db/db');
const logger = require('../utils/logger');

const ML_BASE_URL = (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');

const getBaseForecasts = async () => {
  if (!process.env.ML_API_KEY) return {};
  try {
    const response = await axios.get(`${ML_BASE_URL}/product-forecast`, {
      headers: { 'X-API-Key': process.env.ML_API_KEY }
    });
    return response.data?.product_forecasts || {};
  } catch (error) {
    logger.warn('Occasion forecast could not load ML forecasts', { message: error.message });
    return {};
  }
};

const getOccasions = async (req, res) => {
  try {
    const occasions = await pool.query(`
      SELECT o.id, o.name, o.occasion_date, o.active, o.region,
             o.occasion_type, o.pre_event_days, o.post_event_days,
             COALESCE(json_agg(m.category ORDER BY m.category)
               FILTER (WHERE m.id IS NOT NULL), '[]') AS categories
      FROM occasions o
      LEFT JOIN occasion_category_mappings m ON m.occasion_id = o.id
      GROUP BY o.id
      ORDER BY o.occasion_date
    `);
    res.json({ success: true, occasions: occasions.rows });
  } catch (error) {
    logger.error('getOccasions error', { message: error.message });
    res.status(500).json({ success: false, message: 'Failed to load occasion calendar' });
  }
};

const isValidDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
};
const validImpactDays = (value) => Number.isInteger(value) && value >= 0 && value <= 90;
const allowedOccasionTypes = new Set(['festival', 'holiday', 'promotion', 'local_event']);

const saveOccasion = async (req, res) => {
  const {
    name, occasionDate, categories = [], active = true, region = null,
    occasionType = 'festival', preEventDays = 7, postEventDays = 7
  } = req.body;
  if (typeof name !== 'string' || !name.trim() || !isValidDate(occasionDate)
      || !Array.isArray(categories) || typeof active !== 'boolean'
      || !validImpactDays(preEventDays) || !validImpactDays(postEventDays)
      || !allowedOccasionTypes.has(occasionType)
      || (region !== null && typeof region !== 'string')) {
    return res.status(400).json({ success: false, message: 'Invalid occasion name, date, category, region, type, or impact window' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO occasions
         (name, occasion_date, active, region, occasion_type, pre_event_days, post_event_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, occasion_date, active, region, occasion_type, pre_event_days, post_event_days`,
      [name.trim(), occasionDate, active, region?.trim() || null, occasionType, preEventDays, postEventDays]
    );
    for (const category of categories.map(String).map(value => value.trim()).filter(Boolean)) {
      await client.query(
        `INSERT INTO occasion_category_mappings (occasion_id, category)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [result.rows[0].id, category]
      );
    }
    await client.query('COMMIT');
    res.status(201).json({ success: true, occasion: { ...result.rows[0], categories } });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('saveOccasion error', { message: error.message });
    res.status(500).json({ success: false, message: 'Failed to save occasion' });
  } finally {
    client.release();
  }
};

const updateOccasion = async (req, res) => {
  const { id } = req.params;
  const {
    name, occasionDate, categories, active, region, occasionType,
    preEventDays, postEventDays
  } = req.body;
  if ((name !== undefined && (typeof name !== 'string' || !name.trim()))
      || (occasionDate !== undefined && !isValidDate(occasionDate))
      || (categories !== undefined && !Array.isArray(categories))
      || (active !== undefined && typeof active !== 'boolean')
      || (region !== undefined && region !== null && typeof region !== 'string')
      || (occasionType !== undefined && !allowedOccasionTypes.has(occasionType))
      || (preEventDays !== undefined && !validImpactDays(preEventDays))
      || (postEventDays !== undefined && !validImpactDays(postEventDays))) {
    return res.status(400).json({ success: false, message: 'Invalid occasion update' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE occasions
       SET name = COALESCE($1, name),
           occasion_date = COALESCE($2::date, occasion_date),
           active = COALESCE($3, active),
           region = CASE WHEN $4 THEN $5 ELSE region END,
           occasion_type = COALESCE($6, occasion_type),
           pre_event_days = COALESCE($7, pre_event_days),
           post_event_days = COALESCE($8, post_event_days),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $9
       RETURNING id, name, occasion_date, active, region, occasion_type, pre_event_days, post_event_days`,
      [
        name?.trim() || null,
        occasionDate || null,
        typeof active === 'boolean' ? active : null,
        region !== undefined,
        region?.trim() || null,
        occasionType || null,
        preEventDays ?? null,
        postEventDays ?? null,
        id
      ]
    );
    if (!result.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Occasion not found' });
    }
    if (Array.isArray(categories)) {
      await client.query('DELETE FROM occasion_category_mappings WHERE occasion_id = $1', [id]);
      for (const category of categories.map(String).map(value => value.trim()).filter(Boolean)) {
        await client.query(
          `INSERT INTO occasion_category_mappings (occasion_id, category)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [id, category]
        );
      }
    }
    await client.query('COMMIT');
    res.json({ success: true, occasion: result.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('updateOccasion error', { message: error.message });
    res.status(500).json({ success: false, message: 'Failed to update occasion' });
  } finally {
    client.release();
  }
};

const deleteOccasion = async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM occasions WHERE id = $1 RETURNING id', [req.params.id]);
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Occasion not found' });
    }
    res.json({ success: true, message: 'Occasion deleted successfully' });
  } catch (error) {
    logger.error('deleteOccasion error', { message: error.message });
    res.status(500).json({ success: false, message: 'Failed to delete occasion' });
  }
};

const getOccasionForecast = async (req, res) => {
  try {
    const occasionResult = await pool.query(`
      SELECT o.id, o.name, o.occasion_date,
             COALESCE(array_agg(m.category ORDER BY m.category)
               FILTER (WHERE m.category IS NOT NULL), '{}') AS categories
      FROM occasions o
      LEFT JOIN occasion_category_mappings m ON m.occasion_id = o.id
      WHERE o.active = TRUE
        AND o.occasion_date >= CURRENT_DATE
        AND o.occasion_date <= CURRENT_DATE + INTERVAL '30 days'
      GROUP BY o.id
      ORDER BY o.occasion_date
    `);
    const baseForecasts = await getBaseForecasts();
    const occasions = [];

    for (const occasion of occasionResult.rows) {
      const categoryResults = [];
      for (const category of occasion.categories) {
        const history = await pool.query(`
          WITH event_sales AS (
            SELECT COALESCE(SUM(s.quantity), 0)::numeric AS units,
                   COUNT(DISTINCT s.sale_date::date)::int AS active_days
            FROM sales s
            JOIN products p ON p.id = s.product_id
            WHERE LOWER(p.category) = LOWER($1)
              AND s.sale_date < $2::date
              AND s.sale_date >= $2::date - INTERVAL '5 years'
              AND ABS(
                s.sale_date::date - make_date(
                  EXTRACT(YEAR FROM s.sale_date)::int,
                  EXTRACT(MONTH FROM $2::date)::int,
                  EXTRACT(DAY FROM $2::date)::int
                )
              ) <= 3
          ),
          baseline AS (
            SELECT COALESCE(SUM(s.quantity), 0)::numeric AS units,
                   COUNT(DISTINCT s.sale_date::date)::int AS active_days
            FROM sales s
            JOIN products p ON p.id = s.product_id
            WHERE LOWER(p.category) = LOWER($1)
              AND s.sale_date < $2::date - INTERVAL '3 days'
              AND s.sale_date >= $2::date - INTERVAL '33 days'
          )
          SELECT event_sales.units AS event_units, event_sales.active_days AS event_days,
                 baseline.units AS baseline_units, baseline.active_days AS baseline_days
          FROM event_sales, baseline
        `, [category, occasion.occasion_date]);
        const row = history.rows[0];
        const hasHistory = Number(row.event_days) >= 3 && Number(row.baseline_days) >= 7;
        const eventDaily = hasHistory ? Number(row.event_units) / 7 : null;
        const baselineDaily = hasHistory ? Number(row.baseline_units) / 30 : null;
        const increasePercent = hasHistory && baselineDaily > 0
          ? Math.round(((eventDaily / baselineDaily) - 1) * 100)
          : null;
        const products = await pool.query(`
          SELECT id, name, category
          FROM products
          WHERE is_active = TRUE AND LOWER(category) = LOWER($1)
          ORDER BY name
          LIMIT 100
        `, [category]);

        categoryResults.push({
          category,
          historyAvailable: hasHistory,
          expectedDemandChangePercent: increasePercent,
          products: products.rows.map(product => {
            const base = Number(baseForecasts[product.id]?.forecast_total_next_7_days || 0);
            return {
              id: product.id,
              name: product.name,
              baseForecastNext7Days: base,
              adjustedForecastNext7Days: increasePercent === null
                ? null
                : Math.round(base * (1 + Math.max(increasePercent, 0) / 100) * 100) / 100
            };
          })
        });
      }
      occasions.push({
        id: occasion.id,
        name: occasion.name,
        date: occasion.occasion_date,
        categories: categoryResults
      });
    }

    res.json({ success: true, occasions, generatedAt: new Date().toISOString() });
  } catch (error) {
    logger.error('getOccasionForecast error', { message: error.message, stack: error.stack });
    res.status(500).json({ success: false, message: 'Failed to calculate occasion demand forecast' });
  }
};

module.exports = {
  getOccasions,
  saveOccasion,
  updateOccasion,
  deleteOccasion,
  getOccasionForecast
};

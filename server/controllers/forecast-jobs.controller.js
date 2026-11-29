const crypto = require('crypto');
const axios = require('axios');
const pool = require('../db/db');
const logger = require('../utils/logger');

const ML_BASE_URL = process.env.ML_SERVICE_URL || 'http://127.0.0.1:8000';
const apiKey = () => process.env.ML_API_KEY;
let workerRunning = false;

const getDatasetSignature = async () => {
  const result = await pool.query(`
    SELECT
      COALESCE((
        SELECT CONCAT_WS(':', COUNT(*), MAX(id), MAX(sale_date),
                         COALESCE(SUM(quantity), 0), COALESCE(SUM(total_amount), 0),
                         COALESCE(SUM(product_id::numeric * quantity), 0))
        FROM sales
      ), '') AS sales_signature,
      COALESCE((
        SELECT CONCAT_WS(':', COUNT(*), MAX(updated_at), COALESCE(SUM(stock_quantity), 0),
                         COALESCE(SUM(id::numeric * stock_quantity), 0),
                         COALESCE(SUM(id::numeric * COALESCE(reorder_level, 0)), 0))
        FROM products
        WHERE is_active = TRUE
      ), '') AS inventory_signature,
      COALESCE((
        SELECT CONCAT_WS(':', COUNT(*), MAX(updated_at),
                         COALESCE(SUM(id::numeric * pre_event_days), 0),
                         COUNT(*) FILTER (WHERE active = TRUE))
        FROM occasions
      ), '') AS occasion_signature,
      COALESCE((
        SELECT CONCAT_WS(':', city, state)
        FROM shop_details
        ORDER BY created_at DESC
        LIMIT 1
      ), '') AS shop_location
  `);
  return crypto.createHash('sha256')
    .update(Object.values(result.rows[0]).join('|'))
    .digest('hex');
};

const normalizeProductId = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const productId = Number(value);
  return Number.isInteger(productId) && productId > 0 ? productId : NaN;
};

const serializeJob = (row) => row ? ({
  ...row,
  id: Number(row.id),
  progress: Number(row.progress),
  horizon_days: Number(row.horizon_days),
  elapsed_seconds: row.started_at
    ? Math.max(0, Math.floor((Date.now() - new Date(row.started_at).getTime()) / 1000))
    : 0
}) : null;

const refreshForecastStock = (rows) => rows.map((row) => {
  const stockQuantity = Number(row.current_stock ?? row.stock_quantity);
  const reorderLevel = Number(row.current_reorder_level ?? row.reorder_level);
  const forecastTotal = Number(row.forecast_total);
  let stockoutInDays = stockQuantity <= 0 ? 0 : null;
  let cumulativeDemand = 0;
  for (const [index, day] of (row.daily_values || []).entries()) {
    cumulativeDemand += Number(day.event_adjusted ?? day.predicted ?? 0);
    if (stockoutInDays === null && cumulativeDemand >= stockQuantity) {
      stockoutInDays = index + 1;
    }
  }
  const {
    current_stock: _currentStock,
    current_reorder_level: _currentReorderLevel,
    ...forecast
  } = row;
  return {
    ...forecast,
    stock_quantity: stockQuantity,
    reorder_level: reorderLevel,
    recommended_reorder_quantity: Math.max(
      0,
      Math.ceil(forecastTotal - stockQuantity),
      reorderLevel - stockQuantity
    ),
    stockout_in_days: stockoutInDays
  };
});

const createForecastJob = async (req, res) => {
  const horizonDays = Number(req.body?.horizon_days);
  const productId = normalizeProductId(req.body?.product_id);
  const fullRetrain = req.body?.full_retrain === true;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null;

  if (![7, 15, 30, 90].includes(horizonDays)) {
    return res.status(400).json({ success: false, message: 'Forecast horizon must be 7, 15, 30, or 90 days' });
  }
  if (Number.isNaN(productId)) {
    return res.status(400).json({ success: false, message: 'product_id must be a positive integer or omitted for all products' });
  }
  if (fullRetrain && req.body?.confirmed !== true) {
    return res.status(400).json({ success: false, message: 'Full retraining requires explicit confirmation' });
  }
  if (!apiKey()) {
    return res.status(503).json({ success: false, message: 'ML_API_KEY is not configured' });
  }

  const client = await pool.connect();
  try {
    const datasetSignature = await getDatasetSignature();
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      datasetSignature, horizonDays, productId, fullRetrain
    })).digest('hex');

    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [requestHash]);
    const activeJob = await client.query(
      `SELECT * FROM forecast_jobs
       WHERE request_hash = $1 AND status IN ('queued', 'running')
       ORDER BY id DESC LIMIT 1`,
      [requestHash]
    );
    if (activeJob.rows[0]) {
      await client.query('COMMIT');
      return res.status(202).json({ success: true, duplicate: true, job: serializeJob(activeJob.rows[0]) });
    }

    const inserted = await client.query(
      `INSERT INTO forecast_jobs
       (request_hash, dataset_signature, horizon_days, product_id, full_retrain,
        status, progress, status_message, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, 'queued', 0, 'Waiting for an available forecast worker', $6, $7)
       RETURNING *`,
      [requestHash, datasetSignature, horizonDays, productId, fullRetrain, reason, req.user?.id || null]
    );
    await client.query('COMMIT');
    return res.status(202).json({ success: true, job: serializeJob(inserted.rows[0]) });
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error('createForecastJob error', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Could not queue forecast generation' });
  } finally {
    client.release();
  }
};

const getForecastJob = async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM forecast_jobs WHERE id = $1', [req.params.jobId]);
    if (!result.rows[0]) return res.status(404).json({ success: false, message: 'Forecast job not found' });
    const job = result.rows[0];
    let forecasts = [];
    if (job.status === 'completed' && req.query?.include_forecasts === 'true') {
      const forecastRows = await pool.query(
        `SELECT r.*, p.stock_quantity AS current_stock,
                p.reorder_level AS current_reorder_level
         FROM forecast_results r
         JOIN products p ON p.id = r.product_id
         WHERE r.job_id = $1
         ORDER BY r.forecast_total DESC
         LIMIT 100`,
        [job.id]
      );
      forecasts = refreshForecastStock(forecastRows.rows);
    }
    return res.json({ success: true, job: serializeJob(job), forecasts });
  } catch (error) {
    logger.error('getForecastJob error', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load forecast job' });
  }
};

const getLatestForecast = async (req, res) => {
  try {
    const [datasetSignature, jobsResult] = await Promise.all([
      getDatasetSignature(),
      pool.query(
        `SELECT * FROM forecast_jobs
         ORDER BY id DESC
         LIMIT 20`
      )
    ]);
    const jobs = jobsResult.rows;
    const currentJob = jobs.find((job) => ['queued', 'running'].includes(job.status)) || null;
    const latestJob = jobs[0] || null;
    const completedJob = jobs.find((job) => job.status === 'completed') || null;
    let forecasts = [];
    if (completedJob) {
      const productId = normalizeProductId(req.query.product_id);
      if (Number.isNaN(productId)) {
        return res.status(400).json({ success: false, message: 'product_id must be a positive integer' });
      }
      const params = [completedJob.id];
      let whereProduct = '';
      if (productId) {
        params.push(productId);
        whereProduct = 'AND product_id = $2';
      }
      const result = await pool.query(
        `SELECT r.*, p.stock_quantity AS current_stock,
                p.reorder_level AS current_reorder_level
         FROM forecast_results r
         JOIN products p ON p.id = r.product_id
         WHERE r.job_id = $1 ${whereProduct}
         ORDER BY r.forecast_total DESC LIMIT 100`,
        params
      );
      forecasts = refreshForecastStock(result.rows);
    }
    return res.json({
      success: true,
      current_job: serializeJob(currentJob),
      latest_job: serializeJob(latestJob),
      latest_completed: serializeJob(completedJob),
      is_up_to_date: Boolean(completedJob && completedJob.dataset_signature === datasetSignature),
      reason_outdated: completedJob && completedJob.dataset_signature !== datasetSignature
        ? 'Sales, inventory, or event data changed after the latest completed forecast.'
        : null,
      forecasts
    });
  } catch (error) {
    logger.error('getLatestForecast error', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Could not load the latest forecast' });
  }
};

const cancelForecastJob = async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE forecast_jobs
       SET status = 'cancelled', progress = 0, status_message = 'Cancelled by user',
           completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'queued'
       RETURNING *`,
      [req.params.jobId]
    );
    if (!result.rows[0]) {
      return res.status(409).json({ success: false, message: 'Only queued forecast jobs can be cancelled' });
    }
    return res.json({ success: true, job: serializeJob(result.rows[0]) });
  } catch (error) {
    logger.error('cancelForecastJob error', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not cancel forecast job' });
  }
};

const getForecastProducts = async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 100);
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  try {
    const result = await pool.query(
      `SELECT id, name, category
       FROM products
       WHERE is_active = TRUE
         AND ($1 = '' OR name ILIKE '%' || $1 || '%' OR sku ILIKE '%' || $1 || '%')
       ORDER BY name
       LIMIT $2`,
      [search, limit]
    );
    return res.json({ success: true, products: result.rows });
  } catch (error) {
    logger.error('getForecastProducts error', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load forecast product list' });
  }
};

const runForecastWorker = async () => {
  if (workerRunning || !apiKey()) return;
  workerRunning = true;
  let job = null;
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const claimed = await client.query(`
        WITH next_job AS (
          SELECT id FROM forecast_jobs
          WHERE status = 'queued'
          ORDER BY created_at, id
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        UPDATE forecast_jobs j
        SET status = 'running', progress = 10,
            status_message = 'Reading sales history and evaluating product models',
            started_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        FROM next_job
        WHERE j.id = next_job.id
        RETURNING j.*
      `);
      await client.query('COMMIT');
      job = claimed.rows[0] || null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    if (!job) return;

    const response = await axios.post(
      `${ML_BASE_URL}/regenerate-forecasts`,
      {
        horizon_days: Number(job.horizon_days),
        product_id: job.product_id ? Number(job.product_id) : null,
        full_retrain: Boolean(job.full_retrain)
      },
      {
        headers: { 'X-API-Key': apiKey() },
        timeout: 15 * 60 * 1000
      }
    );

    const resultClient = await pool.connect();
    try {
      await resultClient.query('BEGIN');
      for (const forecast of response.data.forecasts || []) {
        await resultClient.query(
          `INSERT INTO forecast_results
           (job_id, product_id, product_name, category, horizon_days,
            forecast_total, base_forecast_total, stock_quantity, reorder_level,
            recommended_reorder_quantity, stockout_in_days, method, model_version,
            model_reused, history_days, active_days, validation_mae, uncertainty,
            daily_values, event_factors_applied, recommendation_reason, generated_at)
           VALUES
           ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
            $18::jsonb,$19::jsonb,$20::jsonb,$21,$22)`,
          [
            job.id,
            forecast.product_id,
            forecast.product_name,
            forecast.category,
            job.horizon_days,
            forecast.forecast_total,
            forecast.base_forecast_total,
            forecast.stock_quantity,
            forecast.reorder_level,
            forecast.recommended_reorder_quantity,
            forecast.stockout_in_days,
            forecast.method,
            forecast.model_version,
            forecast.model_reused,
            forecast.history_days,
            forecast.active_days,
            forecast.validation_mae,
            JSON.stringify(forecast.uncertainty),
            JSON.stringify(forecast.daily_values),
            JSON.stringify(forecast.event_factors_applied),
            forecast.recommendation_reason,
            forecast.generated_at
          ]
        );
      }
      await resultClient.query(
        `UPDATE forecast_jobs
         SET status = 'completed', progress = 100, status_message = 'Forecast generation completed',
             result_metadata = $1::jsonb, completed_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2 AND status = 'running'`,
        [JSON.stringify(response.data.metadata || {}), job.id]
      );
      await resultClient.query('COMMIT');
    } catch (error) {
      await resultClient.query('ROLLBACK');
      throw error;
    } finally {
      resultClient.release();
    }
  } catch (error) {
    logger.error('Forecast worker failed', {
      jobId: job?.id,
      message: error.response?.data?.detail || error.message,
      stack: error.stack
    });
    if (job) {
      await pool.query(
        `UPDATE forecast_jobs
         SET status = 'failed', progress = 100,
             status_message = 'Forecast generation failed',
             error = $1, completed_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2 AND status = 'running'`,
        [String(error.response?.data?.detail || error.message).slice(0, 2000), job.id]
      ).catch((updateError) => logger.error('Could not mark forecast job failed', { message: updateError.message, jobId: job.id }));
    }
  } finally {
    workerRunning = false;
  }
};

module.exports = {
  getDatasetSignature,
  createForecastJob,
  getForecastJob,
  getLatestForecast,
  cancelForecastJob,
  getForecastProducts,
  runForecastWorker
};

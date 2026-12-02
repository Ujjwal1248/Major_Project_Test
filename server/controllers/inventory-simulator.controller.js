const axios = require('axios');
const pool = require('../db/db');
const logger = require('../utils/logger');
const { explainInventoryScenario } = require('../services/business-assistant.service');

const ML_BASE_URL = (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const MAX_PRODUCTS = 100;
const MAX_ORDER_QUANTITY = 2147483647;
const VALID_HORIZONS = new Set([7, 14, 30, 60]);

const parseConfiguration = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const productIds = value.product_ids;
  const horizonDays = Number(value.horizon_days);
  const demandChangePercent = Number(value.demand_change_percent ?? 0);
  const deliveryDelayDays = Number(value.delivery_delay_days ?? 0);
  const additionalOrderQuantity = Number(value.additional_order_quantity ?? 0);
  if (!Array.isArray(productIds) || productIds.length < 1 || productIds.length > MAX_PRODUCTS) {
    return null;
  }
  const normalizedIds = productIds.map(Number);
  if (normalizedIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
      || new Set(normalizedIds).size !== normalizedIds.length
      || !VALID_HORIZONS.has(horizonDays)
      || !Number.isFinite(demandChangePercent)
      || demandChangePercent < -100 || demandChangePercent > 1000
      || !Number.isSafeInteger(deliveryDelayDays)
      || deliveryDelayDays < 0 || deliveryDelayDays > 3650
      || !Number.isSafeInteger(additionalOrderQuantity)
      || additionalOrderQuantity < 0 || additionalOrderQuantity > MAX_ORDER_QUANTITY) {
    return null;
  }
  return {
    product_ids: normalizedIds,
    horizon_days: horizonDays,
    demand_change_percent: demandChangePercent,
    delivery_delay_days: deliveryDelayDays,
    additional_order_quantity: additionalOrderQuantity
  };
};

const callSimulator = async (configuration) => {
  const apiKey = process.env.ML_API_KEY;
  if (!apiKey) {
    const error = new Error('ML_API_KEY is not configured');
    error.statusCode = 500;
    throw error;
  }
  const response = await axios.post(
    `${ML_BASE_URL}/inventory-simulator/simulate`,
    configuration,
    {
      headers: { 'X-API-Key': apiKey },
      timeout: 60000
    }
  );
  return response.data;
};

const respondWithSimulatorError = (res, error, action) => {
  const upstreamMessage = error.response?.data?.detail;
  const message = typeof upstreamMessage === 'string'
    ? upstreamMessage
    : error.statusCode === 500
      ? error.message
      : `Could not ${action}.`;
  if (error.response) {
    return res.status(error.response.status === 422 ? 422 : 502).json({
      success: false,
      message
    });
  }
  logger.error(`Inventory simulator ${action} failed`, {
    message: error.message,
    statusCode: error.statusCode
  });
  return res.status(error.statusCode || 502).json({ success: false, message });
};

const getCatalog = async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.id, p.name, p.sku, p.category, p.stock_quantity,
              p.reorder_level, p.cost_price, p.selling_price,
              p.discount_percentage, lead.lead_time_days
       FROM products p
       LEFT JOIN LATERAL (
         SELECT COALESCE(sp.lead_time_days, supplier.lead_time_days) AS lead_time_days
         FROM supplier_products sp
         JOIN suppliers supplier ON supplier.id = sp.supplier_id
         WHERE sp.product_id = p.id AND sp.available = TRUE
         ORDER BY sp.unit_cost, COALESCE(sp.lead_time_days, supplier.lead_time_days)
         LIMIT 1
       ) lead ON TRUE
       WHERE p.is_active = TRUE
       ORDER BY p.category NULLS LAST, p.name, p.id
       LIMIT 5000`
    );
    const categories = [...new Set(
      result.rows
        .map((product) => product.category?.trim())
        .filter(Boolean)
    )].sort((left, right) => left.localeCompare(right));
    return res.json({ success: true, products: result.rows, categories });
  } catch (error) {
    logger.error('Could not load inventory simulator catalog', { message: error.message });
    return res.status(500).json({
      success: false,
      message: 'Could not load the simulator catalog.'
    });
  }
};

const simulate = async (req, res) => {
  const configuration = parseConfiguration(req.body);
  if (!configuration) {
    return res.status(400).json({
      success: false,
      message: 'Provide valid products, a 7/14/30/60-day period, and supported scenario controls.'
    });
  }
  try {
    const simulation = await callSimulator(configuration);
    return res.json({ success: true, simulation });
  } catch (error) {
    return respondWithSimulatorError(res, error, 'run the simulation');
  }
};

const explain = async (req, res) => {
  const configuration = parseConfiguration(req.body);
  if (!configuration) {
    return res.status(400).json({
      success: false,
      message: 'Provide valid products, a 7/14/30/60-day period, and supported scenario controls.'
    });
  }
  try {
    const simulation = await callSimulator(configuration);
    const ai = await explainInventoryScenario(simulation);
    return res.json({ success: true, simulation, ...ai });
  } catch (error) {
    if (error.response || error.statusCode) {
      return respondWithSimulatorError(res, error, 'explain the simulation');
    }
    if (error.status) {
      logger.warn('Inventory simulator AI explanation unavailable', {
        status: error.status,
        message: error.message
      });
      return res.status(error.status).json({ success: false, message: error.message });
    }
    logger.error('Inventory simulator explanation failed', { message: error.message });
    return res.status(502).json({
      success: false,
      message: 'Could not explain the verified simulation results.'
    });
  }
};

const getScenarios = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, configuration, result, created_at
       FROM inventory_simulator_scenarios
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 50`,
      [req.user.id]
    );
    return res.json({
      success: true,
      scenarios: result.rows.map((row) => ({ ...row, id: Number(row.id) }))
    });
  } catch (error) {
    logger.error('Could not load inventory simulator scenarios', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not load saved scenarios.' });
  }
};

const saveScenario = async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const configuration = parseConfiguration(req.body?.configuration);
  if (!name || name.length > 100 || !configuration) {
    return res.status(400).json({
      success: false,
      message: 'Provide a scenario name (up to 100 characters) and valid configuration.'
    });
  }
  try {
    const simulation = await callSimulator(configuration);
    const saved = await pool.query(
      `INSERT INTO inventory_simulator_scenarios
         (user_id, name, configuration, result)
       VALUES ($1, $2, $3::jsonb, $4::jsonb)
       RETURNING id, name, configuration, result, created_at`,
      [
        req.user.id,
        name,
        JSON.stringify(configuration),
        JSON.stringify(simulation)
      ]
    );
    return res.status(201).json({
      success: true,
      scenario: { ...saved.rows[0], id: Number(saved.rows[0].id) }
    });
  } catch (error) {
    if (error.response || error.statusCode) {
      return respondWithSimulatorError(res, error, 'save the scenario');
    }
    logger.error('Could not save inventory simulator scenario', { message: error.message });
    return res.status(500).json({ success: false, message: 'Could not save the scenario.' });
  }
};

module.exports = {
  getCatalog,
  getScenarios,
  parseConfiguration,
  saveScenario,
  explain,
  simulate
};

const express = require('express');
const pool = require('../db/db');
const logger = require('../utils/logger');

const router = express.Router();

router.get('/', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'orvix-server' });
});

router.get('/notifications', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT last_seen_at,
              last_seen_at >= CURRENT_TIMESTAMP - INTERVAL '3 minutes' AS healthy
       FROM notification_worker_heartbeat
       WHERE worker_name = 'orvix-notifications'`
    );
    const worker = result.rows[0];
    return res.status(worker?.healthy ? 200 : 503).json({
      status: worker?.healthy ? 'ok' : 'degraded',
      worker: worker?.healthy ? 'running' : 'stale_or_not_configured',
      last_seen_at: worker?.last_seen_at || null
    });
  } catch (error) {
    logger.warn('Notification worker health check unavailable', {
      errorCode: error.code || 'NOTIFICATION_HEALTH_CHECK_ERROR'
    });
    return res.status(503).json({
      status: 'degraded',
      worker: 'not_initialized'
    });
  }
});

module.exports = router;

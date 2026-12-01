const pool = require('../db/db');
const logger = require('../utils/logger');
const { runNotificationWorker } = require('../services/notification-worker');

const intervalMs = Math.max(10000, Number(process.env.NOTIFICATIONS_WORKER_INTERVAL_MS || 30000));
let running = false;
let stopped = false;

const runTick = async () => {
  if (running || stopped) return;
  running = true;
  try {
    await runNotificationWorker();
  } catch (error) {
    logger.error('Notification worker tick failed', {
      errorCode: error.code || 'NOTIFICATION_WORKER_ERROR',
      message: error.message
    });
  } finally {
    running = false;
  }
};

const start = async () => {
  await pool.query('SELECT 1');
  logger.info('Notification worker started', { intervalMs });
  await runTick();
  const timer = setInterval(runTick, intervalMs);

  const stop = async (signal) => {
    stopped = true;
    clearInterval(timer);
    logger.info('Notification worker stopping', { signal });
    await pool.end();
    process.exit(0);
  };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
};

start().catch(async (error) => {
  logger.error('Notification worker could not start', {
    errorCode: error.code || 'NOTIFICATION_WORKER_START_ERROR',
    message: error.message
  });
  await pool.end();
  process.exitCode = 1;
});

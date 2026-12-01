const pool = require("../db/db");
const logger = require("./logger");
const { recordEvent } = require("../services/notification-worker");

const createNotification = async (message, role, alert) => {
  try {
    await pool.query(
      "INSERT INTO notifications (message, role) VALUES ($1, $2)",
      [message, role]
    );
  } catch (error) {
    logger.warn("Legacy notification could not be recorded", {
      errorCode: error.code || "LEGACY_NOTIFICATION_ERROR"
    });
  }

  if (!alert) return;

  try {
    const shop = await pool.query("SELECT id FROM shop_details ORDER BY id LIMIT 1");
    if (!shop.rows[0]) return;
    await recordEvent({
      shopId: Number(shop.rows[0].id),
      category: alert.category,
      priority: alert.priority,
      title: alert.title,
      message,
      deduplicationKey: alert.deduplicationKey,
      productId: alert.productId,
      metadata: alert.metadata
    });
  } catch (error) {
    logger.warn("Notification event could not be recorded", {
      category: alert.category,
      errorCode: error.code || "NOTIFICATION_EVENT_ERROR"
    });
  }
};

module.exports = { createNotification };
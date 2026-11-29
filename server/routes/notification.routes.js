const express = require("express");
const router = express.Router();
const verifyToken = require("../middleware/auth.middleware");
const pool = require("../db/db");
const NOTIFICATION_LIMIT = 10;

/* ================= GET NOTIFICATIONS ================= */
router.get("/", verifyToken, async (req, res) => {
  try {
    const role = req.user.role;

    let result;

    if (role === "admin") {
      result = await pool.query(
        "SELECT * FROM notifications ORDER BY created_at DESC, id DESC LIMIT $1",
        [NOTIFICATION_LIMIT]
      );
    } else {
      result = await pool.query(
        "SELECT * FROM notifications WHERE role = $1 ORDER BY created_at DESC, id DESC LIMIT $2",
        [role, NOTIFICATION_LIMIT]
      );
    }

    res.status(200).json({
      success: true,
      message: "Notifications retrieved successfully",
      count: result.rows.length,
      notifications: result.rows
    });

  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch notifications", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
  }
});

/* ================= MARK AS READ ================= */
router.put("/:id/read", verifyToken, async (req, res) => {
  try {
    await pool.query(
      "UPDATE notifications SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND (role = $2 OR $2 = 'admin')",
      [req.params.id, req.user.role]
    );

    res.status(200).json({ success: true, message: "Notification marked as read ✅" });

  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to update notification", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
  }
});

router.put("/read-all", verifyToken, async (req, res) => {
  try {
    await pool.query(
      "UPDATE notifications SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP WHERE role = $1 OR $1 = 'admin'",
      [req.user.role]
    );
    res.status(200).json({ success: true, message: "All notifications marked as read" });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to update notifications", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
  }
});

module.exports = router;
const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const businessAssistantLimiter = require('../middleware/business-assistant-rate-limit.middleware');
const { chat } = require('../controllers/business-assistant.controller');

router.use(verifyToken, authorizeRoles('admin', 'staff'), businessAssistantLimiter);
router.post('/chat', chat);

module.exports = router;

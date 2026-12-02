const express = require('express');
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const businessAssistantLimiter = require('../middleware/business-assistant-rate-limit.middleware');
const controller = require('../controllers/inventory-simulator.controller');

const router = express.Router();
router.use(verifyToken, authorizeRoles('admin'));

router.get('/catalog', controller.getCatalog);
router.post('/simulate', controller.simulate);
router.post('/explain', businessAssistantLimiter, controller.explain);
router.get('/scenarios', controller.getScenarios);
router.post('/scenarios', controller.saveScenario);

module.exports = router;

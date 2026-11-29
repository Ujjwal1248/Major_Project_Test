const express = require('express');
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const controller = require('../controllers/inventory-intelligence.controller');

const router = express.Router();
router.use(verifyToken, authorizeRoles('admin', 'staff'));

router.get('/overview', controller.getInventoryIntelligence);
router.post('/batches/:batchId/wastage', controller.recordBatchWastage);
router.post('/invoices/:invoiceId/returns', controller.createInvoiceReturn);

module.exports = router;

const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const {
  createPaymentOrder,
  verifyPayment,
  cancelPayment
} = require('../controllers/payment.controller');

router.post('/orders', verifyToken, authorizeRoles('admin', 'staff'), createPaymentOrder);
router.post('/verify', verifyToken, authorizeRoles('admin', 'staff'), verifyPayment);
router.post('/:orderId/cancel', verifyToken, authorizeRoles('admin', 'staff'), cancelPayment);

module.exports = router;

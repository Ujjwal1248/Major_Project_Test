const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const {
  createPurchaseRequest,
  getMyPurchaseRequests,
  getPurchaseRequests,
  approvePurchaseRequest,
  rejectPurchaseRequest,
  cancelApprovedPurchaseRequest,
  createPurchasePaymentOrder,
  verifyPurchasePayment,
  handleRazorpayWebhook
} = require('../controllers/purchase-request.controller');

router.post('/webhook', handleRazorpayWebhook);
router.use(verifyToken);

router.get('/mine', authorizeRoles('customer'), getMyPurchaseRequests);
router.post('/', authorizeRoles('customer'), createPurchaseRequest);
router.post('/:requestId/payment-order', authorizeRoles('customer'), createPurchasePaymentOrder);
router.post('/:requestId/verify-payment', authorizeRoles('customer'), verifyPurchasePayment);

router.get('/', authorizeRoles('admin', 'staff'), getPurchaseRequests);
router.patch('/:requestId/approve', authorizeRoles('admin', 'staff'), approvePurchaseRequest);
router.patch('/:requestId/reject', authorizeRoles('admin', 'staff'), rejectPurchaseRequest);
router.patch('/:requestId/cancel', authorizeRoles('admin', 'staff'), cancelApprovedPurchaseRequest);

module.exports = router;

const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const controller = require('../controllers/purchasing.controller');

router.use(verifyToken, authorizeRoles('admin', 'staff'));

router.get('/suppliers', controller.getSuppliers);
router.post('/suppliers', controller.saveSupplier);
router.get('/suppliers/:id', controller.getSupplier);
router.put('/suppliers/:id', controller.saveSupplier);
router.delete('/suppliers/:id', controller.deleteSupplier);

router.get('/replenishment', controller.getReplenishment);
router.get('/purchase-orders/report', controller.getPurchaseOrderReport);
router.get('/purchase-orders', controller.getPurchaseOrders);
router.post('/purchase-orders', controller.createPurchaseOrder);
router.get('/purchase-orders/:id', controller.getPurchaseOrder);
router.put('/purchase-orders/:id', controller.updatePurchaseOrder);
router.post('/purchase-orders/:id/submit', (req, res) => {
  req.params.action = 'submit';
  return controller.transitionPurchaseOrder(req, res);
});
router.post('/purchase-orders/:id/approve', (req, res) => {
  req.params.action = 'approve';
  return controller.transitionPurchaseOrder(req, res);
});
router.post('/purchase-orders/:id/cancel', (req, res) => {
  req.params.action = 'cancel';
  return controller.transitionPurchaseOrder(req, res);
});
router.post('/purchase-orders/:id/receipts', controller.receivePurchaseOrder);

module.exports = router;

const express = require('express');
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const controller = require('../controllers/notification.controller');

const router = express.Router();
router.use(verifyToken, authorizeRoles('admin', 'staff'));

router.get('/settings', authorizeRoles('admin'), controller.getSettings);
router.patch('/settings', authorizeRoles('admin'), controller.updateSettings);
router.post('/recipients', authorizeRoles('admin'), controller.addRecipient);
router.post('/recipients/:id/verify', authorizeRoles('admin'), controller.verifyRecipient);
router.delete('/recipients/:id', authorizeRoles('admin'), controller.removeRecipient);
router.post('/test-email', authorizeRoles('admin'), controller.sendTestEmail);
router.post('/test-telegram', authorizeRoles('admin'), controller.sendTestTelegram);
router.post('/daily-report', authorizeRoles('admin'), controller.sendDailyReportNow);
router.get('/export.csv', controller.exportCsv);
router.post('/read-all', controller.markAllRead);
router.put('/read-all', controller.markAllRead);
router.post('/deliveries/:id/retry', authorizeRoles('admin'), controller.retryDelivery);

router.get('/', controller.listNotifications);
router.put('/:id/read', controller.markRead);
router.post('/:id/read', controller.markRead);
router.post('/:id/acknowledge', controller.acknowledge);
router.post('/:id/snooze', controller.snooze);
router.post('/:id/restock-ordered', controller.markRestockOrdered);
router.post('/:id/resolve', controller.resolveEvent);
router.get('/:id/deliveries', controller.getDeliveryHistory);

module.exports = router;

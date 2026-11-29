const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const shoppingLimiter = require('../middleware/customer-shopping-rate-limit.middleware');
const { chat, validateCart } = require('../controllers/customer-shopping.controller');

router.use(verifyToken, authorizeRoles('customer'), shoppingLimiter);
router.post('/chat', chat);
router.post('/cart', validateCart);

module.exports = router;

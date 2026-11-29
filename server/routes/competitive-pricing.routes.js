const express = require('express');
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const { searchPrices, updatePrice } = require('../controllers/competitive-pricing.controller');

const router = express.Router();
router.get('/:productId/search', verifyToken, authorizeRoles('admin', 'staff'), searchPrices);
router.patch('/:productId/price', verifyToken, authorizeRoles('admin', 'staff'), updatePrice);

module.exports = router;

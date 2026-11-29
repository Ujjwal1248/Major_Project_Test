const express = require('express');
const verifyToken = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/role.middleware');
const {
  getOccasions,
  saveOccasion,
  updateOccasion,
  deleteOccasion,
  getOccasionForecast
} = require('../controllers/occasion.controller');

const router = express.Router();

router.get('/forecast', verifyToken, authorizeRoles('admin'), getOccasionForecast);
router.get('/', verifyToken, authorizeRoles('admin'), getOccasions);
router.post('/', verifyToken, authorizeRoles('admin'), saveOccasion);
router.put('/:id', verifyToken, authorizeRoles('admin'), updateOccasion);
router.delete('/:id', verifyToken, authorizeRoles('admin'), deleteOccasion);

module.exports = router;

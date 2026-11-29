const rateLimit = require('express-rate-limit');

const businessAssistantLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Assistant request limit reached. Please wait a minute and try again.'
  }
});

module.exports = businessAssistantLimiter;

const logger = require('../utils/logger');
const { getCartSnapshot } = require('../services/customer-shopping-tools');
const { runCustomerShoppingAssistant } = require('../services/customer-shopping.service');

const validateChatRequest = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'A valid shopping chat request is required.' };
  }
  if (typeof body.question !== 'string' || !body.question.trim() || body.question.trim().length > 1200) {
    return { error: 'question is required and must be 1-1200 characters.' };
  }
  const history = body.history ?? [];
  if (!Array.isArray(history) || history.length > 6) {
    return { error: 'history must contain no more than 6 prior user messages.' };
  }
  const validHistory = [];
  for (const message of history) {
    if (!message || message.role !== 'user' || typeof message.content !== 'string'
        || !message.content.trim() || message.content.trim().length > 1200) {
      return { error: 'history may contain only non-empty prior user messages up to 1200 characters each.' };
    }
    validHistory.push({ role: 'user', content: message.content.trim() });
  }

  const cart = body.cart ?? [];
  if (!Array.isArray(cart) || cart.length > 100 || cart.some((item) => (
    !item || !Number.isSafeInteger(Number(item.productId ?? item.product_id ?? item.id))
    || Number(item.productId ?? item.product_id ?? item.id) <= 0
    || !Number.isSafeInteger(Number(item.quantity))
    || Number(item.quantity) <= 0
  ))) {
    return { error: 'cart must contain valid product IDs and positive whole-number quantities.' };
  }

  const contextTokens = body.contextTokens ?? [];
  if (!Array.isArray(contextTokens) || contextTokens.length > 5
      || contextTokens.some((token) => typeof token !== 'string' || token.length > 4096)) {
    return { error: 'contextTokens must contain no more than 5 valid product context tokens.' };
  }

  return {
    question: body.question.trim(),
    history: validHistory,
    cart,
    contextTokens
  };
};

const chat = async (req, res) => {
  const validated = validateChatRequest(req.body);
  if (validated.error) {
    return res.status(400).json({ success: false, message: validated.error });
  }
  try {
    const response = await runCustomerShoppingAssistant({
      ...validated,
      userId: req.user.id
    });
    return res.json({ success: true, ...response });
  } catch (error) {
    logger.error('Customer shopping chat failed', {
      userId: req.user.id,
      status: error.statusCode || error.status || 500,
      message: error.message
    });
    return res.status(error.statusCode || error.status || 502).json({
      success: false,
      message: error.statusCode || error.status
        ? error.message
        : 'The shopping assistant could not complete the request. Please try again.'
    });
  }
};

const validateCart = async (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || items.length > 100) {
    return res.status(400).json({ success: false, message: 'items must be a cart array with no more than 100 products.' });
  }
  try {
    const cart = await getCartSnapshot(items, req.user.id);
    return res.json({ success: true, cart });
  } catch (error) {
    logger.warn('Customer cart validation failed', {
      userId: req.user.id,
      status: error.statusCode || 500,
      message: error.message
    });
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : 'The cart could not be validated. Please try again.'
    });
  }
};

module.exports = { chat, validateCart, validateChatRequest };

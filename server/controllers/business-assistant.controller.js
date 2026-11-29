const logger = require('../utils/logger');
const { runBusinessAssistant } = require('../services/business-assistant.service');

const validateChatRequest = (body) => {
  if (!body || typeof body.question !== 'string'
      || !body.question.trim() || body.question.trim().length > 1200) {
    return { error: 'question is required and must be 1–1200 characters' };
  }
  const history = body.history ?? [];
  if (!Array.isArray(history) || history.length > 6) {
    return { error: 'history must contain no more than 6 prior user messages' };
  }
  const validHistory = [];
  for (const message of history) {
    if (!message || message.role !== 'user' || typeof message.content !== 'string'
        || !message.content.trim() || message.content.trim().length > 1200) {
      return { error: 'history may contain only non-empty prior user messages up to 1200 characters each' };
    }
    validHistory.push({ role: 'user', content: message.content.trim() });
  }
  return { question: body.question.trim(), history: validHistory };
};

const chat = async (req, res) => {
  const validated = validateChatRequest(req.body);
  if (validated.error) {
    return res.status(400).json({ success: false, message: validated.error });
  }

  try {
    const response = await runBusinessAssistant({
      ...validated,
      role: req.user.role
    });
    return res.json({ success: true, ...response });
  } catch (error) {
    logger.error('Business assistant request failed', {
      role: req.user.role,
      status: error.status || 500,
      message: error.message
    });
    return res.status(error.status || 502).json({
      success: false,
      message: error.status ? error.message : 'The assistant could not complete the request. Please try again.'
    });
  }
};

module.exports = { chat, validateChatRequest };

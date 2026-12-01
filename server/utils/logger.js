const winston = require('winston');
const path = require('path');
const fs = require('fs');

// Create logs directory if it doesn't exist
const logsDir = path.join(__dirname, '..', 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'intellistock-server' },
  transports: [
    new winston.transports.File({ filename: path.join(logsDir, 'error.log'), level: 'error' }),
    new winston.transports.File({ filename: path.join(logsDir, 'combined.log') })
  ]
});

const consoleLevel = process.env.LOG_CONSOLE_LEVEL || 'warn';
const consoleFormat = process.env.NODE_ENV === 'production'
  ? winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  )
  : winston.format.combine(
    winston.format.colorize(),
    winston.format.simple()
  );
logger.add(new winston.transports.Console({
  level: consoleLevel,
  format: consoleFormat
}));

// Create a stream for Morgan HTTP request logging middleware
logger.stream = {
  write: (message) => {
    logger.info(message.trim())
  }
};

module.exports = logger;

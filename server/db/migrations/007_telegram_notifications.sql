ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS telegram_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS telegram_chat_id VARCHAR(32),
  ADD COLUMN IF NOT EXISTS telegram_opt_in_at TIMESTAMPTZ;

UPDATE notification_delivery_attempts
SET status = 'cancelled',
    safe_error = 'Automated WhatsApp Cloud API retired',
    updated_at = CURRENT_TIMESTAMP
WHERE channel = 'whatsapp'
  AND status IN ('queued', 'retrying');

ALTER TABLE notification_delivery_attempts
  DROP CONSTRAINT IF EXISTS notification_delivery_attempts_channel_check;
ALTER TABLE notification_delivery_attempts
  ADD CONSTRAINT notification_delivery_attempts_channel_check
  CHECK (channel IN ('email', 'telegram', 'whatsapp'));

ALTER TABLE notification_preferences
  DROP COLUMN IF EXISTS whatsapp_enabled,
  DROP COLUMN IF EXISTS whatsapp_number,
  DROP COLUMN IF EXISTS whatsapp_opt_in_at,
  DROP COLUMN IF EXISTS whatsapp_verified_at;

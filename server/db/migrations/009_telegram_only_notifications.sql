UPDATE notification_delivery_attempts
SET status = 'cancelled',
    recipient_address = 'removed',
    safe_error = 'Email notifications have been retired',
    updated_at = CURRENT_TIMESTAMP
WHERE channel = 'email'
  AND status IN ('queued', 'retrying');

UPDATE notification_delivery_attempts
SET recipient_address = 'removed',
    updated_at = CURRENT_TIMESTAMP
WHERE channel = 'email'
  AND recipient_address <> 'removed';

ALTER TABLE notification_delivery_attempts
  DROP CONSTRAINT IF EXISTS notification_delivery_attempts_recipient_id_fkey;
ALTER TABLE notification_delivery_attempts
  DROP COLUMN IF EXISTS recipient_id;

DROP TABLE IF EXISTS notification_recipients;

ALTER TABLE notification_preferences
  DROP COLUMN IF EXISTS email_enabled;

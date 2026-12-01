UPDATE notification_recipients
SET is_verified = TRUE,
    verified_at = COALESCE(verified_at, CURRENT_TIMESTAMP),
    verification_token_hash = NULL,
    verification_expires_at = NULL,
    verification_attempts = 0
WHERE is_verified = FALSE;

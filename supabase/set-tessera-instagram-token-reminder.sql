-- Instagram login for Tessera Lumen: expiry date.
-- Instagram tokens last 60 days. The daily check (/api/cron/token-reminder) emails a warning from
-- about a week before the date saved here.
-- AFTER EVERY RENEWAL: change the ONE date below to the day the token was created, then run this
-- whole file in the Supabase SQL Editor.

WITH token AS (
  SELECT DATE '2026-12-28' + 60 AS expires_on   -- <- day the token was created
)
INSERT INTO app_settings (key, value, updated_at)
SELECT
  'token_reminder_instagram_tessera',
  jsonb_build_object(
    'enabled',    true,
    'expiresOn',  to_char(expires_on, 'YYYY-MM-DD'),
    'emailTo',    'privacy@sae963.com',
    'tokenLabel', 'Tessera Lumen Instagram access token',
    'provider',   'instagram',
    'brand',      'Tessera Lumen'
  ),
  NOW()
FROM token
ON CONFLICT (key) DO UPDATE SET
  value = EXCLUDED.value,
  updated_at = NOW();

-- Should show one row: Tessera Lumen, privacy@sae963.com, 2027-02-26
SELECT value->>'brand' AS brand, value->>'emailTo' AS email, value->>'expiresOn' AS expires_on
FROM app_settings
WHERE key = 'token_reminder_instagram_tessera';

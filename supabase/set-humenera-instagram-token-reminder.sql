-- ---------------------------------------------------------------------------
-- Instagram login for Humenera.com: expiry date
-- ---------------------------------------------------------------------------
-- Token created : 2026-12-04
-- Token expires : 2027-02-02 (Instagram long-lived tokens last 60 days)
-- Brand contact : digital@humenera.com
--
-- The daily check (/api/cron/token-reminder, 08:00 UTC) reads expiresOn and
-- emails a warning every day from about a week before that date.
--
-- The key below is the internal label the live site looks up. It still has the
-- old brand name in it and must stay as it is until the site is changed too.
--
-- AFTER EVERY RENEWAL: change the ONE date below to the day the new token was
-- created, then run this whole file in the Supabase SQL Editor.
-- ---------------------------------------------------------------------------

WITH token AS (
  SELECT DATE '2026-12-04' + 60 AS expires_on   -- <- day the token was created
)
INSERT INTO app_settings (key, value, updated_at)
SELECT
  'token_reminder_instagram_hoaws',
  jsonb_build_object(
    'enabled',    true,
    'expiresOn',  to_char(expires_on, 'YYYY-MM-DD'),
    'emailTo',    'digital@humenera.com',
    'tokenLabel', 'Humenera.com Instagram access token',
    'provider',   'instagram',
    'brand',      'Humenera.com'
  ),
  NOW()
FROM token
ON CONFLICT (key) DO UPDATE SET
  value = EXCLUDED.value,
  updated_at = NOW();

-- Should show one row: Humenera.com, digital@humenera.com, 2027-02-02
SELECT value->>'brand' AS brand, value->>'emailTo' AS email, value->>'expiresOn' AS expires_on
FROM app_settings
WHERE key = 'token_reminder_instagram_hoaws';

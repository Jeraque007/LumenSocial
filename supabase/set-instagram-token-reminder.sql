-- ---------------------------------------------------------------------------
-- Instagram login for S.A.E Method + Tessera Lumen: expiry date
-- ---------------------------------------------------------------------------
-- Token created : 2026-12-27 (Vercel variable INSTAGRAM_ACCESS_TOKEN_SAE)
-- Token expires : 2027-02-25 (Instagram long-lived tokens last 60 days)
--
-- The daily check (/api/cron/token-reminder, 08:00 UTC) reads expiresOn and
-- emails a warning every day from 7 days before that date. Instagram does not
-- report the date itself, which is why it is stored here.
--
-- AFTER EVERY RENEWAL: change the ONE date below to the day the new token was
-- created, then run this whole file in the Supabase SQL Editor.
-- ---------------------------------------------------------------------------

WITH token AS (
  SELECT DATE '2026-12-27' + 60 AS expires_on   -- <- day the token was created
)
INSERT INTO app_settings (key, value, updated_at)
SELECT
  'token_reminder_instagram_sae',
  jsonb_build_object(
    'enabled',    true,
    'expiresOn',  to_char(expires_on, 'YYYY-MM-DD'),
    'tokenLabel', 'Instagram access token for S.A.E Method + Tessera Lumen',
    'provider',   'instagram',
    'brand',      'S.A.E Method / Tessera Lumen',
    'envVar',     'INSTAGRAM_ACCESS_TOKEN_SAE'
  ),
  NOW()
FROM token
ON CONFLICT (key) DO UPDATE SET
  value = EXCLUDED.value,
  updated_at = NOW();

-- Should show one row with expires_on = 2027-02-25
SELECT key, value->>'expiresOn' AS expires_on
FROM app_settings
WHERE key = 'token_reminder_instagram_sae';

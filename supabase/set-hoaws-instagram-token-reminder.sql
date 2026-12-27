-- HOAWS Instagram access token - renewal reminder
-- Reminder date: 2027-02-02
-- Recipient: digital@hoaws.co.za
-- Token refreshed: 2026-12-04.

INSERT INTO app_settings (key, value, updated_at)
VALUES (
  'token_reminder_instagram_hoaws',
  jsonb_build_object(
    'enabled', true,
    'month', 2,
    'day', 2,
    'emailTo', 'digital@hoaws.co.za',
    'tokenLabel', 'HOAWS Instagram access token',
    'expiresOn', '2027-02-02',
    'lastSentOn', NULL,
    'provider', 'instagram',
    'brand', 'HOAWS',
    'envVar', 'HOAWS_INSTAGRAM_ACCESS_TOKEN',
    'renewalSteps', jsonb_build_array(
      'Get a fresh short-lived IGAA token for the HOAWS Instagram professional account.',
      'Open /api/auth/instagram-token, select HOAWS, and exchange the IGAA token for a 60-day long-lived token.',
      'Update HOAWS_INSTAGRAM_ACCESS_TOKEN in the hosting provider production environment.',
      'Redeploy the application and verify HOAWS_INSTAGRAM_BUSINESS_ACCOUNT_ID and HOAWS_INSTAGRAM_GRAPH_USER_ID.',
      'Publish a test post with supabase/test-hoaws-instagram.sql.'
    )
  ),
  NOW()
)
ON CONFLICT (key) DO UPDATE SET
  value = EXCLUDED.value,
  updated_at = NOW();

SELECT
  key,
  value->>'emailTo' AS email_to,
  value->>'tokenLabel' AS token_label,
  (value->>'month')::INT AS reminder_month,
  (value->>'day')::INT AS reminder_day,
  value->>'expiresOn' AS expires_on,
  value->>'lastSentOn' AS last_sent_on,
  COALESCE((value->>'enabled')::BOOLEAN, TRUE) AS enabled
FROM app_settings
WHERE key = 'token_reminder_instagram_hoaws';

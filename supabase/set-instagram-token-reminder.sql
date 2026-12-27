-- ---------------------------------------------------------------------------
-- INSTAGRAM_ACCESS_TOKEN - expiry reminder (email to privacy@sae963.com)
-- ---------------------------------------------------------------------------
-- Token expiry being tracked : 2026-12-12 (INSTAGRAM_ACCESS_TOKEN, the IGAA
--                              long-lived token shared by S.A.E Method AND
--                              Tessera Lumen)
-- Reminder email sent on     : 2026-12-11, i.e. exactly ONE DAY BEFORE expiry.
-- Recipient                  : privacy@sae963.com
--
-- WHY THIS FILE EXISTS
-- The previous token was written 2026-08-11 and silently died on
-- 2026-10-10 08:58 PDT ("Session has expired", Meta error 190), which broke
-- Instagram publishing for BOTH brands until it was noticed. Facebook and
-- LinkedIn already had reminder rows; Instagram had none. This adds it.
--
-- How it works (existing LumenSocial reminder pattern - no other change needed):
--   1. This file stores the reminder in app_settings under the key
--      'token_reminder_instagram_sae'.
--   2. The Vercel cron /api/cron/token-reminder runs daily at 08:00 UTC
--      (see vercel.json) and loads every app_settings row whose key is
--      LIKE 'token_reminder_%'.
--   3. On the day whose month/day match that row it emails emailTo through
--      Resend and stamps lastSentOn, so it sends at most once per day.
--
-- Required Vercel (Production) env vars for the cron:
--   CRON_SECRET, RESEND_API_KEY, REMINDER_EMAIL_FROM, SUPABASE_URL,
--   SUPABASE_SERVICE_ROLE_KEY
--
-- Re-run this whole file after every renewal with the new expiry date: month/day
-- are DERIVED from expiresOn below, so the reminder always lands exactly one day
-- before the token dies and can never drift out of sync with the expiry date.
--
-- IMPORTANT - CONFIRM THE DATE: Instagram long-lived tokens last 60 days. The
-- token renewed on 2026-10-13 therefore expires on 2026-12-12. If your exchange
-- response shows a different date, change ONLY the DATE '...' literal below and
-- re-run.
-- ---------------------------------------------------------------------------

WITH reminder_date AS (
  SELECT (DATE '2026-12-12' - INTERVAL '1 day')::DATE AS remind_on
)
INSERT INTO app_settings (key, value, updated_at)
SELECT
  'token_reminder_instagram_sae',
  jsonb_build_object(
    'enabled',    true,
    'month',      EXTRACT(MONTH FROM remind_on)::INT,   -- 12
    'day',        EXTRACT(DAY   FROM remind_on)::INT,   -- 11 (one day before expiry)
    'emailTo',    'privacy@sae963.com',
    'tokenLabel', 'Instagram access token for S.A.E Method + Tessera Lumen',
    'expiresOn',  '2026-12-12',
    'lastSentOn', NULL,                                 -- reset so the next run can send
    'provider',   'instagram',
    'brand',      'S.A.E Method / Tessera Lumen',
    'envVar',     'INSTAGRAM_ACCESS_TOKEN',
    'accountIds', jsonb_build_array('17841400152764725', '26909618248713086'),
    'renewalSteps', jsonb_build_array(
      'Get a fresh SHORT-LIVED IGAA token from Meta (Graph API Explorer or App Dashboard > Instagram > API setup with Instagram login) with instagram_basic + instagram_content_publish.',
      'Open /api/auth/instagram-token and paste the IGAA token (or GET /api/auth/instagram-token?token=IGAA...) - it exchanges it for a 60-day long-lived token and discovers the publishable account IDs from /me.',
      'Copy the resulting long-lived token into Vercel Production as INSTAGRAM_ACCESS_TOKEN and redeploy. ONE variable serves BOTH S.A.E Method and Tessera Lumen (HOAWS uses the separate HOAWS_INSTAGRAM_ACCESS_TOKEN).',
      'Confirm with GET https://graph.instagram.com/v25.0/me?fields=id,user_id,username&access_token=NEW_TOKEN - it must return 200 with a user_id (not just an id).',
      'Publish a test post with supabase/test-sae-facebook-instagram.sql, then re-run supabase/set-instagram-token-reminder.sql with the new expiry date.'
    )
  ),
  NOW()
FROM reminder_date
ON CONFLICT (key) DO UPDATE SET
  value = EXCLUDED.value,
  updated_at = NOW();

-- ---------------------------------------------------------------------------
-- Verification: recipient, the date the email fires, the expiry it refers to
-- and whether it is enabled. Expect month=12, day=11, enabled=t,
-- last_sent_on=NULL.
-- ---------------------------------------------------------------------------
SELECT
  key,
  value->>'emailTo'    AS email_to,
  value->>'tokenLabel' AS token_label,
  (value->>'month')::INT AS fires_month,
  (value->>'day')::INT   AS fires_day,
  value->>'expiresOn'  AS expires_on,
  value->>'lastSentOn' AS last_sent_on,
  COALESCE((value->>'enabled')::BOOLEAN, TRUE) AS enabled
FROM app_settings
WHERE key = 'token_reminder_instagram_sae';

-- ---------------------------------------------------------------------------
-- OPTIONAL: send a test email TODAY (UTC) to prove the whole path works
-- ---------------------------------------------------------------------------
-- 1. Temporarily move this reminder to today (UTC):
--
-- UPDATE app_settings
-- SET value = jsonb_set(
--               jsonb_set(value, '{month}', to_jsonb(EXTRACT(MONTH FROM CURRENT_DATE)::INT)),
--               '{day}',                    to_jsonb(EXTRACT(DAY   FROM CURRENT_DATE)::INT)
--             ),
--     updated_at = NOW()
-- WHERE key = 'token_reminder_instagram_sae';
--
-- 2. Trigger the cron by hand (returns JSON with sent/errors):
--
-- curl -X POST https://<your-app>/api/cron/token-reminder -H "Authorization: Bearer <CRON_SECRET>"
--
-- 3. Re-run the INSERT part of this file to restore the real 11 December date
--    (it also clears lastSentOn).
--
-- ---------------------------------------------------------------------------
-- Notes
-- ---------------------------------------------------------------------------
-- * The cron compares only month + day, so the reminder repeats every 11 December.
--   After a renewal, re-run this file with the new expiry date so the date stays correct.
-- * One recipient per row: the cron sends to a single emailTo address. For extra
--   recipients, add another row (e.g. 'token_reminder_instagram_sae_cc') with the
--   same month/day but the other emailTo.
-- * This covers INSTAGRAM_ACCESS_TOKEN only. HOAWS publishes with
--   HOAWS_INSTAGRAM_ACCESS_TOKEN - if that token is also a 60-day IGAA token,
--   duplicate this file with key 'token_reminder_instagram_hoaws' and the HOAWS
--   expiry date.
-- * To pause the reminder: UPDATE app_settings SET value = jsonb_set(value, '{enabled}', 'false')
--   WHERE key = 'token_reminder_instagram_sae';
--
-- ---------------------------------------------------------------------------
-- OPTIONAL alternative: let Supabase send the email itself (pg_cron + pg_net)
-- ---------------------------------------------------------------------------
-- Only use this if you do NOT want the Vercel cron to send it. It needs the pg_cron
-- and pg_net extensions plus the Resend key stored in Vault (never in plain SQL).
--
-- CREATE EXTENSION IF NOT EXISTS pg_cron;
-- CREATE EXTENSION IF NOT EXISTS pg_net;
-- SELECT vault.create_secret('re_your_resend_api_key', 'resend_api_key', 'Resend key for LumenSocial reminders');
--
-- SELECT cron.schedule(
--   'instagram-token-reminder',
--   '0 8 11 12 *',                    -- 08:00 UTC on 11 December, every year
--   $$
--   SELECT net.http_post(
--     url     := 'https://api.resend.com/emails',
--     headers := jsonb_build_object(
--                  'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'resend_api_key'),
--                  'Content-Type', 'application/json'
--                ),
--     body    := jsonb_build_object(
--                  'from',    'LumenSocial <reminders@your-verified-domain>',
--                  'to',      jsonb_build_array('privacy@sae963.com'),
--                  'subject', 'LumenSocial reminder: renew INSTAGRAM_ACCESS_TOKEN',
--                  'text',    'The Instagram access token shared by S.A.E Method and Tessera Lumen expires on 2026-12-12. Re-issue it via /api/auth/instagram-token, update INSTAGRAM_ACCESS_TOKEN in Vercel, run supabase/test-sae-facebook-instagram.sql, then re-run supabase/set-instagram-token-reminder.sql.'
--                )
--   );
--   $$
-- );
--
-- Check the queue/results:  SELECT * FROM net._http_response ORDER BY created DESC LIMIT 5;
-- Remove the job:           SELECT cron.unschedule('instagram-token-reminder');


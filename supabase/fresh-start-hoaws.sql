-- ---------------------------------------------------------------------------
-- HOAWS FRESH START - free Monday 12 / Tuesday 13 October and reset the pull
-- to a clean calendar, WITHOUT losing what is already live on the networks.
-- ---------------------------------------------------------------------------
-- WHERE TO RUN: Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- RUN STEP 0 BY ITSELF FIRST. Then STEPS 1-4 in one go. Then STEP 5.
--
-- HOW "SQL FIXES THE CODE" WITHOUT TOUCHING IT: the code never hard-codes any
-- date. Every decision it makes - where the anchor is, which days are
-- occupied - is read live from scheduled_posts and mymarky_seen. Change the
-- data (this file) and the code's behaviour changes with it:
--
--   * Mon 12 / Tue 13 are "skipped" because 6 PUBLISHED rows sit on them
--     (the posts you Release Now'd on Oct 5/6 - they went out a week early).
--     The pull will never stack a second post on an occupied day. Delete those
--     rows and the days become fillable again. Their CONTENT is already on
--     the networks, so before deleting we save their source ids into the
--     ledger - they can never be re-imported and posted twice.
--   * After the wipe the anchor (MAX scheduled_at) falls back to the last
--     real post day, so the next pull starts filling from Mon Oct 12 onward
--     instead of jumping over it.
--   * The HOAWS ledger is cleared so every NOT-yet-live post becomes
--     importable again = the fresh start you asked for. Everything that IS
--     live stays blocked: past published rows stay in place (rule 3) AND
--     their source ids are written into the rebuilt ledger (rule 2).
--
-- NOT TOUCHED: published history from the past (your Post History), the other
-- two brands, anything manual unless you explicitly run the optional step.
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- STEP 0 - LOOK. Read-only. Answers: what will the next pull see?
-- ===========================================================================

-- 0a. THE CALENDAR. Every HOAWS day from last week through three weeks out.
--     'PAST' rows are history; future rows are what blocks Mon/Tue.
--     ALSO check the END of last week: if the last published day is NOT
--     Friday 9 Oct (i.e. there is an empty weekday right after it), the next
--     pull will place a post on that PAST day and it will fire the moment
--     you approve it - see the RUNBOOK before approving.
SELECT
  left(scheduled_at::text, 10)                    AS day,
  CASE WHEN scheduled_at < NOW() THEN 'PAST'
       ELSE 'future (blocks or fills)' END        AS side,
  status,
  count(*)                                        AS rows,
  count(*) FILTER (WHERE mymarky_id IS NULL)      AS manual,
  min(left(content, 40))                          AS sample
FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND scheduled_at >= '2026-10-05'
  AND scheduled_at <  '2026-11-07'
GROUP BY 1, 2, 3
ORDER BY 1, 3;

-- 0b. THE PIN ROWS - everything dated on/after Mon 12 Oct that the wipe will
--     free up. Published ones = the early releases; the rest = queue drafts.
SELECT
  left(scheduled_at::text, 10) AS day, status, platform,
  CASE WHEN mymarky_id IS NULL THEN 'manual' ELSE 'mymarky' END AS origin,
  published_at::text           AS went_out_at,
  left(content, 50)            AS preview
FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND scheduled_at >= '2026-10-12'
ORDER BY scheduled_at, platform;

-- 0c. TOTALS - what exists now vs what will exist after STEPS 1-4.
SELECT
  (SELECT count(*) FROM scheduled_posts
    WHERE brand = 'HOAWS' AND scheduled_at >= '2026-10-12')   AS rows_will_be_deleted,
  (SELECT count(*) FROM scheduled_posts
    WHERE brand = 'HOAWS' AND scheduled_at <  '2026-10-12'
      AND status NOT IN ('draft','pending','failed','rejected'))
                                     AS history_kept,
  (SELECT count(*) FROM mymarky_seen WHERE brand = 'HOAWS')   AS hoaws_ledger_now;

-- ===========================================================================
-- STEP 1 - WIPE HOAWS'S MEMORY. Fresh start: every post that is not live
--           yet becomes importable again. Other brands untouched.
-- ===========================================================================
DELETE FROM mymarky_seen WHERE brand = 'HOAWS';

-- ===========================================================================
-- STEP 2 - REBUILD THE MEMORY AROUND WHAT IS ALREADY LIVE.
--           Before any row is deleted, every source post behind a PUBLISHED
--           HOAWS row gets a permanent ledger entry (source id stripped from
--           the '<source>_<platform>' mymarky_id, plus the content signature).
--           Result: nothing that has ever been posted can be pulled again -
--           even after its row is deleted, even if you edited it before
--           publishing, even if MyMarky regenerated the caption under a new
--           id (the signature still catches that).
-- ===========================================================================
INSERT INTO mymarky_seen (mymarky_id, brand, signature)
SELECT DISTINCT
  regexp_replace(mymarky_id, '_(linkedin|facebook|instagram|youtube)$', ''),
  brand,
  lower(trim(brand)) || '::' ||
    left(lower(regexp_replace(content, '^\s+|\s+$', '', 'g')), 300)
FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND status = 'published'
  AND mymarky_id IS NOT NULL
ON CONFLICT (mymarky_id, brand) DO NOTHING;

-- ===========================================================================
-- STEP 3 - DELETE THE QUEUE. Every unpublished MyMarky-sourced HOAWS row -
--           the 10-day and 5-day pull drafts, anything stuck. This empties
--           the calendar beyond Mon/Tue so the next pull re-fills it in the
--           right order. Rejected rows too (they pin days forever and no
--           normal flow ever clears them).
-- ===========================================================================
DELETE FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND mymarky_id IS NOT NULL
  AND (
    status IN ('draft', 'pending', 'failed', 'rejected')
    OR (status = 'publishing' AND updated_at < NOW() - INTERVAL '15 minutes')
  );

-- ===========================================================================
-- STEP 4 - DELETE THE PINS: the early-released posts dated Mon 12 Oct onward.
--           These are the rows that made Mon/Tue permanently unfillable.
--           Their content is already on the networks - its source ids were
--           preserved in the ledger by STEP 2, so it can never re-post.
--           Past published history stays exactly where it is.
--           (Date literal is deliberate: run this BEFORE Mon 12 16:00 UTC,
--           or change '2026-10-12' to the first day you want freed.)
-- ===========================================================================
DELETE FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND status = 'published'
  AND scheduled_at >= '2026-10-12';

-- ===========================================================================
-- STEP 5 - OPTIONAL. Only if 0a/0b showed MANUAL rows (mymarky_id IS NULL)
--           dated in the future. Manual unfinished posts also pin days and
--           survive every reset. Skip this if those rows are yours on
--           purpose - they will keep their days occupied.
-- ===========================================================================
-- DELETE FROM scheduled_posts
-- WHERE brand = 'HOAWS'
--   AND mymarky_id IS NULL
--   AND scheduled_at >= '2026-10-12'
--   AND status IN ('draft', 'pending', 'failed', 'rejected');

-- ===========================================================================
-- STEP 6 - VERIFY. Run after STEPS 1-4. Three checks, all must pass:
-- ===========================================================================

-- 6a. THE ANCHOR. anchor_before_12_oct MUST be a date BEFORE Mon 12 Oct and
--     future_rows MUST be 0. This is the single number that decides where the
--     next pull starts. If future_rows > 0, a pin survived - show me.
SELECT
  max(scheduled_at)::text  AS anchor_before_12_oct,
  count(*) FILTER (WHERE scheduled_at >= '2026-10-12') AS future_rows,
  count(*) FILTER (WHERE scheduled_at < '2026-10-12'
                     AND status = 'published')         AS history_kept
FROM scheduled_posts
WHERE brand = 'HOAWS';

-- 6b. THE LEDGER. Posts_remembered = every source that has ever gone live.
--     Nothing else remains remembered, so not-yet-live material is pullable.
SELECT brand, count(*) AS posts_remembered
FROM mymarky_seen WHERE brand = 'HOAWS' GROUP BY brand;

-- 6c. THE CALENDAR - Mon 12 and Tue 13 must now be ABSENT (free days).
SELECT left(scheduled_at::text, 10) AS day, status, count(*)
FROM scheduled_posts
WHERE brand = 'HOAWS' AND scheduled_at >= '2026-10-05'
GROUP BY 1, 2 ORDER BY 1, 2;


-- ===========================================================================
-- STEP 7 - THE UNBLOCKER. Run this if Mon/Tue are STILL not pulling after
--           STEPS 1-4. Idempotent: safe to run whether or not 1-4 ran, and
--           safe to run twice. Self-contained.
--
--   WHY DATES CAN STILL BE BLOCKED (the part that confuses everyone):
--   The mymarky_seen ledger ("already pulled") NEVER blocks a DATE - it only
--   blocks individual source posts. Calendar days are blocked by one thing
--   only: ROWS sitting on those days, plus the anchor (MAX scheduled_at).
--   So if Mon 12 / Tue 13 do not fill, either (a) rows still exist on them
--   (manual rows survive STEPs 3-4; run 0b to see), or (b) the anchor sits
--   after them. 7b+7c remove both possibilities.
--
--   And "NOT the same post data" is guaranteed: 7a writes every live post's
--   source into the ledger first, so the pull CANNOT offer that content
--   again - what lands on 12/13 will be fresh material.
-- ===========================================================================

-- 7a. PROTECT LIVE CONTENT FIRST (idempotent). Whatever is published right
--     now gets its source id + signature pinned in the ledger BEFORE any
--     row disappears. This is what makes "new posts, not the old ones" true.
INSERT INTO mymarky_seen (mymarky_id, brand, signature)
SELECT DISTINCT
  regexp_replace(mymarky_id, '_(linkedin|facebook|instagram|youtube)$', ''),
  brand,
  lower(trim(brand)) || '::' ||
    left(lower(regexp_replace(content, '^\s+|\s+$', '', 'g')), 300)
FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND status = 'published'
  AND mymarky_id IS NOT NULL
ON CONFLICT (mymarky_id, brand) DO NOTHING;

-- 7b. FREE MON 12 OCT ONWARD - EVERY row on/after 12 Oct, any status, any
--     origin (published pins, drafts, rejected, manual - all of them).
--     WARNING: any hand-made (manual) post dated 12 Oct or later dies here
--     too. Run 0b first if you think you have any - tell me and I will give
--     you the filtered version instead.
DELETE FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND scheduled_at >= '2026-10-12';

-- 7c. DELETE STALE UNPUBLISHED ROWS ANYWHERE ELSE. Past-dated drafts are
--     dangerous (approve them and they fire instantly) and they would
--     consume slots before Mon/Tue. Manual or MyMarky, both go.
DELETE FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND scheduled_at < '2026-10-12'
  AND (
    status IN ('draft', 'pending', 'failed', 'rejected')
    OR (status = 'publishing' AND updated_at < NOW() - INTERVAL '15 minutes')
  );

-- 7d. VERIFY - all three numbers must be right:
--       future_rows = 0        (nothing blocks Mon/Tue anymore)
--       anchor       NULL or a date before 12 Oct (next pull starts at Mon)
--       ledger       > 0       (live content protected => new posts only)
SELECT
  max(scheduled_at)::text AS anchor,
  count(*) FILTER (WHERE scheduled_at >= '2026-10-12') AS future_rows,
  (SELECT count(*) FROM mymarky_seen WHERE brand = 'HOAWS') AS ledger
FROM scheduled_posts
WHERE brand = 'HOAWS';

-- THEN: one FRESH pull, days = 10. placedOn[0] must be
--       "2026-10-12T16:00:00.000Z", placedOn[1] = Tue 13.
-- IF placedOn[0] is a PAST date instead (possible if last week had an empty
-- day right after the anchor): approve NOTHING yet - the Mon/Tue rows are
-- still fine, just tell me and we delete only the past-dated ones.
-- ===========================================================================
-- AFTER THE SQL - THE RUNBOOK
-- ===========================================================================
--   1. Autopilot -> mode FRESH (not reset - this file already did better than
--      reset), days = 10, since_days = 30.
--   2. READ placedOn IN THE HOAWS REPORT BEFORE APPROVING ANYTHING:
--        placedOn[0] MUST be "2026-10-12T16:00:00.000Z" (Monday!), then
--        Tue 13, Wed 14, ... in order. That is the proof the wipe worked.
--   3. PAST-DATE RULE: if ANY placedOn date is earlier than today, do NOT
--      approve yet - tell me. That can only happen if 0a showed an empty
--      weekday right after your last published post (a gap in last week);
--      the pull backfills it and the post would fire on approval. Two
--      options exist (catch-up post, or shift-SQL) - your call, but decide
--      consciously.
--   4. imported < 10 is fine: `days` is a ceiling; the report's skipped*
--      fields say what filtered the rest. Expect skippedAlreadyPulled > 0
--      now only for the sources behind live posts (STEP 2 entries) - correct
--      behaviour.
--   5. Re-run 6c to watch the week fill day by day.
--
-- WHY "THIS WILL NEVER STOP" IS NOW ANSWERABLE:
--   The only way to re-create the Mon/Tue pin is to publish a FUTURE-dated
--   row again - and the only path that can do that is the Post History
--   "Release Now" button (every cron/ticker path checks the date; verified).
--   You confirmed you clicked it during the Sunday patch-session. If you
--   want that foot-gun disabled, I will patch api/release-now.ts to refuse
--   (or hard-confirm) releasing a post whose scheduled date is in the
--   future, and fix the mymarky-probe verdict bug in the same pass.
-- ===========================================================================



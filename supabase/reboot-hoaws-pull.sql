-- ---------------------------------------------------------------------------
-- REBOOT THE HOAWS PULL - diagnose the stuck calendar, then wipe it back to
-- the last published day so the next fresh pull can move again.
-- ---------------------------------------------------------------------------
-- WHERE TO RUN: Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- RUN STEP 1 BY ITSELF FIRST. Only run STEP 2 once STEP 1 has shown what is
-- pinning the calendar. STEP 3 verifies.
--
-- WHY THE SYMPTOMS HAPPEN (each maps to api/pull-mymarky.ts):
--
--   1. NO BACKFILL - THE MAIN GREMLIN.
--      The pull anchors on MAX(scheduled_at) for the brand (ANY status) and
--      only ever moves FORWARD from that anchor (~422-440 builds it, ~634-652
--      place every slot after it). Empty days BEFORE the latest row can never
--      be filled - not by fresh, not by force, not by a bigger `days` value.
--      One stray row dated Wednesday and Mon/Tue of that week stay empty
--      forever. That is your missing Monday/Tuesday.
--
--   2. "5 days" IS A CAP, NOT A PROMISE.
--      `if (slots >= maxPosts) break;` stops at 5, it never guarantees 5. A
--      slot is consumed only by a source post that survives all three rules.
--      After you DELETE rows (Delete keeps the already-pulled ledger entry),
--      those sources are skipped forever, so a weekly pull can legitimately
--      land only 2 posts: Monday and Tuesday of the following week. The pull
--      report's imported / skippedAlreadyPulled / skippedReleased / placedOn
--      per brand says which rule ate the rest.
--
--   3. RESET WIPES THE LEDGER FOR EVERY BRAND, NOT JUST HOAWS.
--      mode=reset empties ALL of mymarky_seen. From then on the only thing
--      stopping already-posted content coming back is rule 3: an exact match
--      against the first 300 chars of a PUBLISHED row. That match fails if
--      the caption was edited before publishing, if the published row was
--      deleted from Post History, or if MyMarky regenerated the caption.
--      Check 1c proves which one happened to your Wednesday-Friday posts.
--
--   4. NO "DON'T SCHEDULE IN THE PAST" GUARD.
--      From a stale anchor the first slots land on past weekdays; once
--      approved the cron posts them immediately (it takes every pending row
--      with scheduled_at <= now). Check 1a flags these as PAST.
-- ===========================================================================

-- ===========================================================================
-- STEP 1 - LOOK BEFORE YOU LEAP. Every query here is read-only.
-- ===========================================================================

-- 1a. HOAWS DAY-BY-DAY CALENDAR, two weeks back and three weeks forward.
--     The map of what you are seeing: where the gaps are, which days hold
--     rows, in what status, and whether the slot is already in the past.
SELECT
  left(scheduled_at::text, 10)                    AS day,
  CASE WHEN scheduled_at < NOW() THEN 'PAST'
       WHEN scheduled_at < NOW() + INTERVAL '7 days' THEN 'this week'
       ELSE 'later' END                           AS bucket,
  status,
  platform,
  CASE WHEN mymarky_id IS NULL THEN 'manual'
       ELSE 'mymarky' END                         AS origin,
  scheduled_at::text                              AS exact_slot,
  left(content, 50)                               AS preview
FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND scheduled_at >= NOW() - INTERVAL '14 days'
  AND scheduled_at <  NOW() + INTERVAL '21 days'
ORDER BY scheduled_at, platform;

-- 1b. THE ANCHOR + THE ROWS A RESET CAN NEVER DELETE.
--     Result 1 = where the NEXT pull continues from (max per brand).
--     Result 2 = what pins that anchor: published rows (by design), manual
--     rows (mymarky_id IS NULL - Reset leaves them too), stale 'publishing'
--     rows, and 'rejected' rows (Reset deletes only draft/pending/failed).
--     Any future-dated row here is the block standing between HOAWS and its
--     empty Monday/Tuesday.
SELECT
  brand,
  max(scheduled_at)::text                         AS latest_anchor,
  count(*) FILTER (WHERE scheduled_at > NOW())    AS future_rows,
  count(*)                                        AS total_rows
FROM scheduled_posts
GROUP BY brand
ORDER BY brand;

SELECT
  left(scheduled_at::text, 10)                    AS day,
  status,
  platform,
  CASE WHEN mymarky_id IS NULL THEN 'manual (survives reset)'
       ELSE 'mymarky' END                         AS origin,
  left(content, 50)                               AS preview
FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND scheduled_at > NOW() - INTERVAL '14 days'
  AND (status NOT IN ('draft', 'pending', 'failed') OR mymarky_id IS NULL)
ORDER BY scheduled_at, platform;

-- 1c. THE DUPLICATE PROOF - queued rows whose content was ALREADY POSTED.
--     Mirrors signature() from pull-mymarky.ts exactly:
--       lower(trim(brand)) || '::' || first 300 chars of lower(trim(content))
--     If your Wednesday-Friday rows appear here, rule 3 SHOULD have blocked
--     them and the match fails because the published text no longer equals
--     the caption (edited before publishing, deleted from Post History, or
--     regenerated by MyMarky). If they do NOT appear here, the captions
--     genuinely changed upstream - MyMarky regenerated, not a local bug.
WITH sig AS (
  SELECT
    lower(trim(brand)) || '::' ||
      left(lower(regexp_replace(content, '^\s+|\s+$', '', 'g')), 300) AS s,
    brand, platform, status, scheduled_at, content
  FROM scheduled_posts
  WHERE brand = 'HOAWS'
)
SELECT
  q.platform                                      AS queued_for,
  left(q.content, 60)                             AS queued_preview,
  q.scheduled_at::text                            AS queued_slot,
  p.platform                                      AS already_out_on,
  p.scheduled_at::text                            AS went_out_at
FROM sig q
JOIN sig p
  ON q.s = p.s
 AND p.status = 'published'
WHERE q.status IN ('draft', 'pending', 'failed')
ORDER BY q.scheduled_at;

-- 1d. THE ALREADY-PULLED LEDGER, per brand.
--     HOAWS near zero (after your reset) means deleted material is
--     importable again. If a brand shows rows while its queue looks starved,
--     rule 2 is what is eating the slots.
SELECT
  brand,
  count(*)                                        AS posts_remembered,
  min(recorded_at)::text                          AS first_seen,
  max(recorded_at)::text                          AS last_seen
FROM mymarky_seen
GROUP BY brand
ORDER BY brand;

-- ===========================================================================
-- STEP 2 - THE WIPE. Run ONLY after reviewing STEP 1.
--           Deletes unpublished HOAWS material and HOAWS's ledger memory.
--           PUBLISHED ROWS ARE NEVER TOUCHED - your release history stays,
--           so rule 3 still blocks anything that actually went out.
-- ===========================================================================

-- 2a. Delete every unpublished MyMarky-sourced HOAWS row, including
--     'rejected' and stale 'publishing' rows that Reset leaves behind and
--     that can pin the anchor. This removes the stray future-dated row
--     blocking Monday/Tuesday.
DELETE FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND mymarky_id IS NOT NULL
  AND (
    status IN ('draft', 'pending', 'failed', 'rejected')
    OR (status = 'publishing' AND updated_at < NOW() - INTERVAL '15 minutes')
  );

-- 2b. OPTIONAL - manual (non-MyMarky) HOAWS drafts also survive Reset and
--     also pin the anchor. Run ONLY if check 1b showed manual rows on days
--     you want freed. Skip it if you made those posts on purpose.
DELETE FROM scheduled_posts
WHERE brand = 'HOAWS'
  AND mymarky_id IS NULL
  AND status IN ('draft', 'pending', 'failed', 'rejected');

-- 2c. Release ONLY HOAWS's already-pulled memory, so material you deleted in
--     a panic becomes importable again (this un-sticks the "only 2 slots
--     move per week" pattern). Other brands keep their ledger. Rule 3
--     (published content) still blocks already-released material, so on its
--     own this cannot duplicate live posts.
DELETE FROM mymarky_seen WHERE brand = 'HOAWS';


-- ===========================================================================
-- STEP 3 - VERIFY. Run after STEP 2.
-- ===========================================================================

-- 3a. HOAWS should now show ONLY published (and untouched manual) rows, and
--     the anchor must be the last day that actually went out - exactly where
--     the next fresh pull will continue from.
SELECT
  brand,
  count(*) FILTER (WHERE status = 'draft')       AS drafts,
  count(*) FILTER (WHERE status = 'pending')     AS pending,
  count(*) FILTER (WHERE status = 'failed')      AS failed,
  count(*) FILTER (WHERE status = 'published')   AS published,
  max(scheduled_at)::text                        AS anchor_after_reboot
FROM scheduled_posts
WHERE brand = 'HOAWS'
GROUP BY brand;

SELECT (SELECT count(*) FROM mymarky_seen WHERE brand = 'HOAWS')
         AS hoaws_ledger_should_be_0;

-- 3b. Duplicate guard - must return ZERO rows after the reboot.
WITH sig AS (
  SELECT
    lower(trim(brand)) || '::' ||
      left(lower(regexp_replace(content, '^\s+|\s+$', '', 'g')), 300) AS s,
    platform, status, left(content, 60) AS preview
  FROM scheduled_posts
  WHERE brand = 'HOAWS'
)
SELECT q.platform, q.preview
FROM sig q
JOIN sig p ON q.s = p.s
WHERE q.status IN ('draft', 'pending', 'failed')
  AND p.status = 'published';


-- ===========================================================================
-- AFTER THE SQL - THE RUNBOOK
-- ===========================================================================
--   1. Autopilot -> Pull mode FRESH (not reset - the SQL already did the
--      reset's job), days = 5, since_days as you normally use.
--   2. Read the HOAWS entry in the pull report BEFORE approving anything:
--        imported           -> how many posts actually landed
--        placedOn           -> the exact weekdays chosen (catches past dates)
--        skippedAlreadyPulled / skippedReleased / skippedTooOld
--                         -> which rule consumed the other slots
--        importableInWindow -> how many sources MyMarky offered in window
--      If imported < 5 the rules rejected the rest - that is CORRECT
--      behaviour, not a bug: `days` is a ceiling.
--   3. If placedOn contains any PAST weekday, do NOT approve - tell me,
--      because that means the anchor is still stale.
--   4. Re-run check 1a to see the rebuilt calendar.
--
-- GOING FORWARD (keeps the gremlin from coming back):
--   - DELETE keeps the already-pulled entry (deliberate: "never use this").
--     REJECT is the one that returns a post to MyMarky. Deleting material
--     you simply disliked is how the weekly import count silently drops to 2.
--   - Reset clears the ledger for ALL THREE brands - prefer this file's
--     brand-scoped wipe when only one brand is stuck.
--   - One stray future-dated row blocks every empty day before it. Re-run
--     check 1b any time a brand "loses" its early-week slots again.
-- ===========================================================================



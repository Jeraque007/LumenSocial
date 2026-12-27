-- ============================================================================
-- LINKEDIN THREE-BRAND ROUTING TEST
-- ============================================================================
-- 1. Deploy the latest code to Vercel.
-- 2. Run this whole script in the Supabase SQL Editor.
-- 3. Release each returned "id" from the Post History page or /api/release-now.
-- 4. Verify the destination, then manually delete each TEST post:
--      1. Tessera Lumen -> Sylvana Ellis personal LinkedIn profile
--      2. S.A.E Method -> S.A.E organization/profile
--      3. HOAWS -> https://www.linkedin.com/company/147080384/
-- HOAWS prerequisite variables:
--   LINKEDIN_CLIENT_ID_HOAWS
--   LINKEDIN_PRIMARY_CLIENT_SECRET_HOAWS
--   LINKEDIN_ACCESS_TOKEN_HOAWS
--   LINKEDIN_REFRESH_TOKEN_HOAWS
--   HOAWS_LINKEDIN_AUTHOR_URN=urn:li:organization:147080384
-- ============================================================================

BEGIN;

DELETE FROM scheduled_posts
WHERE platform = 'linkedin'
  AND brand IN ('Tessera Lumen', 'S.A.E Method', 'HOAWS')
  AND pillar = 'LinkedIn routing test';

INSERT INTO scheduled_posts (
  content,
  media_url,
  platform,
  scheduled_at,
  status,
  brand,
  pillar
) VALUES (
  'TEST - Sylvana Ellis LinkedIn personal profile routing for Tessera Lumen. Please delete this post after testing.',
  NULL,
  'linkedin',
  NOW() - INTERVAL '1 minute',
  'pending',
  'Tessera Lumen',
  'LinkedIn routing test'
), (
  'TEST - S.A.E Method LinkedIn routing. Please delete this post after testing.',
  NULL,
  'linkedin',
  NOW() - INTERVAL '1 minute',
  'pending',
  'S.A.E Method',
  'LinkedIn routing test'
), (
  'TEST - HOAWS LinkedIn Company Page routing for https://www.linkedin.com/company/147080384/. Please delete this post after testing.',
  NULL,
  'linkedin',
  NOW() - INTERVAL '1 minute',
  'pending',
  'HOAWS',
  'LinkedIn routing test'
);

COMMIT;

-- Copy each id and release it separately. The brand value controls the credentials
-- and author URN in src/lib/connectors/linkedin.ts.
SELECT
  id,
  platform,
  brand,
  status,
  scheduled_at,
  COALESCE(error_message, '') AS error_message,
  content
FROM scheduled_posts
WHERE platform = 'linkedin'
  AND pillar = 'LinkedIn routing test'
ORDER BY
  CASE brand
    WHEN 'Tessera Lumen' THEN 1
    WHEN 'S.A.E Method' THEN 2
    WHEN 'HOAWS' THEN 3
  END;

-- EXPECTED RESULT after successful release:
--   Tessera Lumen -> Sylvana Ellis personal profile
--   S.A.E Method  -> S.A.E LinkedIn organisation
--   HOAWS         -> urn:li:organization:147080384
--
-- Re-run this status check after releasing all three IDs:
-- SELECT id, brand, status, COALESCE(error_message, '') AS error_message, published_at
-- FROM scheduled_posts
-- WHERE platform = 'linkedin'
--   AND pillar = 'LinkedIn routing test'
-- ORDER BY CASE brand
--   WHEN 'Tessera Lumen' THEN 1
--   WHEN 'S.A.E Method' THEN 2
--   WHEN 'HOAWS' THEN 3
-- END;

// Vercel Cron Job: Post Scheduler
import { createClient } from '@supabase/supabase-js';
import { parseMediaUrls } from '../../src/lib/connectors/media.js';
import { postToLinkedin } from '../../src/lib/connectors/linkedin.js';
import { postToFacebook } from '../../src/lib/connectors/facebook.js';
import { postToInstagram } from '../../src/lib/connectors/instagram.js';
import { postToYoutube } from '../../src/lib/connectors/youtube.js';

const supabase = createClient(
  process.env.VITE_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

type Platform = 'linkedin' | 'facebook' | 'instagram' | 'youtube';

async function postToPlatform(platform: Platform, content: string, mediaUrl?: string | string[], brand?: string) {
  switch (platform) {
    case 'linkedin': { return postToLinkedin(content, mediaUrl, brand); }
    case 'facebook': { return postToFacebook(content, mediaUrl, brand); }
    case 'instagram': { return postToInstagram(content, mediaUrl, brand); }
    // YouTube routes by the scheduled post's brand: 'HOAWS' uploads with HOAWS_YOUTUBE_* (the
    // @HOAWS-963 channel), everything else with YOUTUBE_* (the @sylvana_sae channel). Both grants
    // come from the same Google account, but each token only ever posts to its own channel - the
    // connector verifies that before uploading. postToYoutube derives title/description from
    // `content` itself.
    case 'youtube': { return postToYoutube(content, Array.isArray(mediaUrl) ? mediaUrl[0] : mediaUrl, brand); }
    default: return { success: false, error: 'Unsupported platform: ' + platform };
  }
}

// Stop starting new posts after this long, so the one in progress always has time to finish and save
// its result before the 300-second limit. Anything left stays pending for the next run.
const START_BUDGET_MS = 120 * 1000;

async function releaseDuePosts(req: Request) {
  const startedAt = Date.now();
  // Vercel's daily cron sends the CRON_SECRET; the in-app scheduler ticker (Layout.tsx)
  // sends the admin password instead, so due posts still release within a minute when the
  // single daily Vercel run already fired or has not fired yet (Hobby plans run cron only
  // once per day, at an arbitrary minute within the scheduled hour). The admin password
  // grants nothing here that /api/release-now does not already grant.
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const adminPassword = process.env.ADMIN_PASSWORD;
  const authorized =
    (cronSecret && authHeader === 'Bearer ' + cronSecret) ||
    (adminPassword && authHeader === 'Bearer ' + adminPassword);
  if (!authorized) {
    return new Response('Unauthorized', { status: 401 });
  }

  const now = new Date().toISOString();
  const stalePublishingCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const stalePublishingMessage = 'Publishing was interrupted and its outcome is unknown. It was not retried automatically to avoid duplicate posts. Verify the destination account before taking further action.';
  const { data: stalePublishing, error: staleError } = await supabase.from('scheduled_posts')
    .update({
      status: 'failed',
      error_message: stalePublishingMessage,
      updated_at: now,
    })
    .eq('status', 'publishing')
    .lt('updated_at', stalePublishingCutoff)
    .select('id, platform');
  if (staleError) {
    return new Response(JSON.stringify({ error: 'Failed to quarantine stale publishing posts: ' + staleError.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }

  const { data: duePosts, error: fetchError } = await supabase
    .from('scheduled_posts').select('*')
    .eq('status', 'pending')
    .lte('scheduled_at', now).order('scheduled_at', { ascending: true }).limit(20);

  if (fetchError) {
    return new Response(JSON.stringify({ error: fetchError.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }

  const results: Array<{ id: string; platform: string; success: boolean; error?: string; attempts: number }> = (stalePublishing || []).map(post => ({
    id: post.id,
    platform: post.platform,
    success: false,
    error: stalePublishingMessage,
    attempts: 0,
  }));

  if (!duePosts || duePosts.length === 0) {
    return new Response(JSON.stringify({ message: results.length === 0 ? 'No posts due' : 'Stale publishing posts need review', processed: results.length, results }), { headers: { 'Content-Type': 'application/json' } });
  }

  for (const post of duePosts) {
    if (Date.now() - startedAt > START_BUDGET_MS) break;
    // Claim pending rows atomically so concurrent scheduler runs cannot publish the same row.
    const { data: claimed, error: claimError } = await supabase.from('scheduled_posts')
      .update({ status: 'publishing', updated_at: new Date().toISOString() })
      .eq('id', post.id)
      .eq('status', 'pending')
      .select('id');
    if (claimError) {
      results.push({ id: post.id, platform: post.platform, success: false, error: 'Claim failed: ' + claimError.message, attempts: 0 });
      continue;
    }
    if (!claimed || claimed.length === 0) continue; // another run claimed this post first

    const parsedMedia = post.video_url
      ? { urls: [] as string[] }
      : parseMediaUrls(post.media_urls, post.media_url);
    const media = post.video_url || parsedMedia.urls;
    let result: { success: boolean; error?: string };
    const heartbeat = setInterval(() => {
      void supabase.from('scheduled_posts')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', post.id)
        .eq('status', 'publishing');
    }, 30 * 1000);
    try {
      result = parsedMedia.error
        ? { success: false, error: parsedMedia.error }
        : await postToPlatform(post.platform as Platform, post.content, media, post.brand);
    } catch (error: unknown) {
      result = {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearInterval(heartbeat);
    }

    if (result.success) {
      const { error: updateError } = await supabase.from('scheduled_posts')
        .update({ status: 'published', published_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', post.id);
      if (updateError) {
        results.push({
          id: post.id,
          platform: post.platform,
          success: false,
          error: 'The platform confirmed publication, but HumeneraSocial could not save that result. Do not retry; verify the destination account. Database error: ' + updateError.message,
          attempts: 1,
        });
        continue;
      }
      results.push({ id: post.id, platform: post.platform, success: true, attempts: 1 });
    } else {
      const failureMessage = 'Publishing was not confirmed and was not retried automatically to avoid duplicate posts. Verify the destination account before taking further action. Provider error: ' + (result.error || 'No success response received');
      const { error: updateError } = await supabase.from('scheduled_posts')
        .update({ status: 'failed', error_message: failureMessage, updated_at: new Date().toISOString() }).eq('id', post.id);
      results.push({
        id: post.id,
        platform: post.platform,
        success: false,
        error: updateError ? failureMessage + ' Could not save the failure status: ' + updateError.message : failureMessage,
        attempts: 1,
      });
    }
  }

  return new Response(JSON.stringify({ processed: results.length, results }), { headers: { 'Content-Type': 'application/json' } });
}

// GET: Vercel's daily cron and the open app. POST: the Supabase job that runs every 5 minutes.
export const GET = releaseDuePosts;
export const POST = releaseDuePosts;

// Runs on Node, not edge: Vercel cuts an edge function off after 25 seconds whatever maxDuration says,
// which killed multi-picture posts halfway (1 January 2027). Node needs '.js' on every local import,
// here and in the connectors, and a named method export to receive a web Request.
export const config = { maxDuration: 300 };
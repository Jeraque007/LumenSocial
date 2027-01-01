// Immediate post release endpoint
// POST /api/release-now with body { id: "post-id" }
// Publishes a single pending post immediately, bypassing its scheduled time.

import { createClient } from '@supabase/supabase-js';
import { parseMediaUrls } from '../src/lib/connectors/media.js';
import { postToLinkedin } from '../src/lib/connectors/linkedin.js';
import { postToFacebook } from '../src/lib/connectors/facebook.js';
import { postToInstagram } from '../src/lib/connectors/instagram.js';
import { postToYoutube } from '../src/lib/connectors/youtube.js';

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
    // YouTube routes by brand: 'HOAWS' -> HOAWS_YOUTUBE_* (@HOAWS-963), otherwise YOUTUBE_*
    // (@sylvana_sae). One Google account, one channel per grant - the connector verifies it.
    case 'youtube': { return postToYoutube(content, Array.isArray(mediaUrl) ? mediaUrl[0] : mediaUrl, brand); }
    default: return { success: false, error: 'Unsupported platform: ' + platform };
  }
}

export async function POST(req: Request) {
  // Auth check — same password used elsewhere in the app
  const authHeader = req.headers.get('authorization');
  const adminPw = process.env.ADMIN_PASSWORD;
  if (adminPw && authHeader !== 'Bearer ' + adminPw) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }

  let id: string;
  try {
    const body = await req.json();
    id = body.id;
    if (!id) throw new Error('missing id');
  } catch {
    return new Response(JSON.stringify({ error: 'Request body must be JSON with an "id" field' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }

  // Fetch the post — must be pending status
  const { data: post, error: fetchError } = await supabase
    .from('scheduled_posts')
    .select('*')
    .eq('id', id)
    .single();

  if (fetchError || !post) {
    return new Response(JSON.stringify({ error: 'Post not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  }

  if (post.status !== 'pending') {
    return new Response(JSON.stringify({ error: `Post status is "${post.status}" — only pending posts can be released immediately` }), { status: 409, headers: { 'Content-Type': 'application/json' } });
  }

  // Claim the post atomically — only the caller that flips pending → publishing may proceed,
  // so a concurrent cron/in-app scheduler run can never double-publish. If no row matched,
  // another run claimed it (or the status changed) between our fetch and this update.
  const { data: claimed, error: claimError } = await supabase.from('scheduled_posts')
    .update({ status: 'publishing', updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id');
  if (claimError) {
    return new Response(JSON.stringify({ error: 'Failed to claim post: ' + claimError.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
  if (!claimed || claimed.length === 0) {
    return new Response(JSON.stringify({ error: 'Post was already claimed by another release attempt (scheduled cron or background scheduler)' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
  }

  // A platform may accept a post even if its response is lost, so retries can create duplicates.
  const parsedMedia = post.video_url
    ? { urls: [] as string[] }
    : parseMediaUrls(post.media_urls, post.media_url);
  const media = post.video_url || parsedMedia.urls;
  let result: { success: boolean; error?: string };
  const heartbeat = setInterval(() => {
    void supabase.from('scheduled_posts')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'publishing');
  }, 30 * 1000);
  try {
    result = parsedMedia.error
      ? { success: false, error: parsedMedia.error }
      : await postToPlatform(post.platform as Platform, post.content, media, post.brand);
  } catch (error: unknown) {
    result = { success: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearInterval(heartbeat);
  }

  if (result.success) {
    const { error: updateError } = await supabase.from('scheduled_posts')
      .update({ status: 'published', published_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', id);
    if (updateError) {
      return new Response(JSON.stringify({
        success: false,
        error: 'The platform confirmed publication, but HumeneraSocial could not save that result. Do not retry; verify the destination account. Database error: ' + updateError.message,
      }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ success: true, platform: post.platform }), { headers: { 'Content-Type': 'application/json' } });
  } else {
    const failureMessage = 'Publishing was not confirmed and was not retried automatically to avoid duplicate posts. Verify the destination account before taking further action. Provider error: ' + (result.error || 'No success response received');
    const { error: updateError } = await supabase.from('scheduled_posts')
      .update({ status: 'failed', error_message: failureMessage, updated_at: new Date().toISOString() })
      .eq('id', id);
    return new Response(JSON.stringify({
      success: false,
      error: updateError ? failureMessage + ' Could not save the failure status: ' + updateError.message : failureMessage,
    }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

// Runs on Node, not edge: Vercel cuts an edge function off after 25 seconds whatever maxDuration says,
// which killed multi-picture posts halfway (1 January 2027). Node needs '.js' on every local import,
// here and in the connectors, and a named method export to receive a web Request.
export const config = { maxDuration: 300 };

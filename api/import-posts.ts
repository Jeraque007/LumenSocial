// Saves posts read from a folder on the PC as drafts. The browser reads the folder and uploads the
// files straight to storage (Vercel rejects request bodies over 4.5 MB, and the clips are bigger).
//   { action: 'check', sourceIds }  -> which of these were imported before
//   { action: 'sign',  paths }      -> one-time upload links
//   { action: 'save',  posts }      -> insert ONE source post's platform rows as drafts
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const BRANDS = new Set(['Humenera.com', 'Tessera Lumen', 'S.A.E Method']);
const PLATFORMS = new Set(['linkedin', 'facebook', 'instagram', 'youtube']);
const SOURCE_ID = /^folder:(humenera|tessera|sae):\d{4}-\d{2}-\d{2}:(main|site)$/;
// Files are named by their content, so the same picture is stored once however often it is used.
const MEDIA_PATH = /^import\/[0-9a-f]{64}\.(jpg|mp4)$/;

interface IncomingPost {
  sourceId: string; brand: string; platform: string; content: string;
  scheduledAt: string; images: string[]; video: string | null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const isStrings = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string');

// The ledger outlives a deleted post, so DELETE in the queue keeps a post out for good, while
// REJECT releases the ledger entry and lets it be imported again.
async function importedBefore(sourceIds: string[]): Promise<Set<string>> {
  const { data, error } = await supabase.from('mymarky_seen').select('mymarky_id').in('mymarky_id', sourceIds);
  if (error) throw new Error('Could not check earlier imports: ' + error.message);
  const seen = new Set((data || []).map(r => r.mymarky_id as string));
  const rowIds = sourceIds.flatMap(id => [...PLATFORMS].map(p => id + '_' + p));
  const { data: rows, error: rowError } = await supabase.from('scheduled_posts').select('mymarky_id').in('mymarky_id', rowIds);
  if (rowError) throw new Error('Could not check the queue: ' + rowError.message);
  for (const r of rows || []) seen.add(String(r.mymarky_id).replace(/_[a-z]+$/, ''));
  return seen;
}

function problemWith(p: IncomingPost, first: IncomingPost): string | null {
  if (!p || !SOURCE_ID.test(p.sourceId) || p.sourceId !== first.sourceId) return 'bad source';
  if (!BRANDS.has(p.brand) || p.brand !== first.brand) return 'unknown brand';
  if (!PLATFORMS.has(p.platform)) return 'unknown platform';
  if (p.brand === 'Tessera Lumen' && p.platform === 'linkedin') return 'Tessera Lumen does not post to LinkedIn';
  if (typeof p.content !== 'string' || !p.content.trim()) return 'empty caption';
  if (!isStrings(p.images, 20) || !p.images.every(x => MEDIA_PATH.test(x))) return 'bad pictures';
  if (p.video !== null && !(typeof p.video === 'string' && MEDIA_PATH.test(p.video))) return 'bad video';
  if (!p.images.length && !p.video) return 'no media';
  const when = Date.parse(p.scheduledAt);
  if (Number.isNaN(when)) return 'bad date';
  // Approving a post whose time has passed publishes it at once, so a stale day is never queued.
  if (when <= Date.now()) return 'its date has already passed';
  return null;
}

export default async function handler(req: Request) {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const adminPw = process.env.ADMIN_PASSWORD;
  if (!adminPw) return json({ error: 'Server not configured' }, 500);
  if (req.headers.get('authorization') !== 'Bearer ' + adminPw) return json({ error: 'Unauthorized' }, 401);

  try {
    const body = await req.json().catch(() => null);

    if (body?.action === 'check') {
      if (!isStrings(body.sourceIds, 100) || !body.sourceIds.every((s: string) => SOURCE_ID.test(s))) return json({ error: 'Bad request' }, 400);
      return json({ imported: body.sourceIds.length ? [...await importedBefore(body.sourceIds)] : [] });
    }

    if (body?.action === 'sign') {
      if (!isStrings(body.paths, 50) || !body.paths.every((p: string) => MEDIA_PATH.test(p))) return json({ error: 'Bad request' }, 400);
      const uploads = await Promise.all(body.paths.map(async (path: string) => {
        const { data, error } = await supabase.storage.from('media').createSignedUploadUrl(path);
        if (error && /already exists|duplicate/i.test(error.message)) return { path, token: null };
        if (error || !data) throw new Error('Could not prepare the upload: ' + error?.message);
        return { path, token: data.token };
      }));
      return json({ uploads });
    }

    if (body?.action === 'save') {
      const posts = body.posts as IncomingPost[];
      if (!Array.isArray(posts) || !posts.length || posts.length > PLATFORMS.size) return json({ error: 'Bad request' }, 400);
      for (const p of posts) {
        const problem = problemWith(p, posts[0]);
        if (problem) return json({ error: 'Not saved: ' + problem }, 400);
      }
      if (new Set(posts.map(p => p.platform)).size !== posts.length) return json({ error: 'Not saved: platform listed twice' }, 400);
      const { sourceId, brand } = posts[0];
      if ((await importedBefore([sourceId])).size) return json({ saved: 0, alreadyImported: true });

      const publicUrl = (path: string) => supabase.storage.from('media').getPublicUrl(path).data.publicUrl;
      const { error } = await supabase.from('scheduled_posts').insert(posts.map(p => ({
        content: p.content,
        media_url: publicUrl(p.video || p.images[0]),
        media_urls: JSON.stringify(p.images.map(publicUrl)),
        video_url: p.video ? publicUrl(p.video) : null,
        platform: p.platform,
        scheduled_at: new Date(p.scheduledAt).toISOString(),
        status: 'draft',
        brand,
        mymarky_id: sourceId + '_' + p.platform,
      })));
      if (error) throw new Error('Could not save the drafts: ' + error.message);
      const { error: ledgerError } = await supabase.from('mymarky_seen')
        .upsert({ mymarky_id: sourceId, brand, signature: sourceId }, { onConflict: 'mymarky_id,brand' });
      return json({ saved: posts.length, warning: ledgerError ? 'Drafts saved, but the import record was not: ' + ledgerError.message : undefined });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

export const config = { runtime: 'edge' };

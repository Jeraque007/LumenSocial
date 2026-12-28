import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { readPostFolder } from '../lib/folderPosts';
import type { Edition, FolderPost, FolderResult } from '../lib/folderPosts';

const NAMES: Record<string, string> = { linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube' };

async function callImport(body: unknown) {
  const res = await fetch('/api/import-posts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (sessionStorage.getItem('lumensocial_pw') || '') },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || 'the server answered with error ' + res.status);
  return data;
}

async function storagePath(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return `import/${hash}.${/\.mp4$/i.test(file.name) ? 'mp4' : 'jpg'}`;
}

export function FolderImport({ onImported }: { onImported: () => void }) {
  const [files, setFiles] = useState<Map<string, File>>(new Map());
  const [result, setResult] = useState<FolderResult | null>(null);
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [edition, setEdition] = useState<Edition | 'both'>('main');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');

  async function handlePick(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = new Map(Array.from(e.target.files || []).map(f => [f.webkitRelativePath, f] as const));
    e.target.value = '';
    if (!picked.size) return;
    setMessage('');
    setResult(null);
    setBusy('Reading the folder...');
    try {
      const read = await readPostFolder([...picked.keys()], p => picked.get(p)!.text());
      const sourceIds = [...new Set(read.posts.map(p => p.sourceId))];
      const check = sourceIds.length ? await callImport({ action: 'check', sourceIds }) : { imported: [] };
      setFiles(picked);
      setImported(new Set(check.imported));
      setResult(read);
    } catch (err) {
      setMessage('Could not read that folder: ' + (err instanceof Error ? err.message : err));
    }
    setBusy('');
  }

  const groups = new Map<string, FolderPost[]>();
  for (const post of result?.posts || []) {
    if (edition !== 'both' && post.edition !== edition) continue;
    groups.set(post.sourceId, [...(groups.get(post.sourceId) || []), post]);
  }
  const stateOf = (posts: FolderPost[]) =>
    imported.has(posts[0].sourceId) ? 'Already imported'
      : Date.parse(posts[0].scheduledAt) <= Date.now() ? 'Date has passed' : 'Ready';
  const ready = [...groups.values()].filter(posts => stateOf(posts) === 'Ready');
  const hasSiteSet = !!result?.posts.some(p => p.edition === 'site');

  async function handleImport() {
    let saved = 0;
    const problems: string[] = [];
    const done = new Set(imported);
    const paths = new Map<string, string>(); // file on the PC -> its place in storage
    const stored = new Set<string>();
    setMessage('');

    for (const [index, posts] of ready.entries()) {
      setBusy(`Importing ${index + 1} of ${ready.length}: ${posts[0].date}...`);
      try {
        const needed = new Map<string, File>();
        for (const name of new Set(posts.flatMap(p => [...p.images, ...(p.video ? [p.video] : [])]))) {
          const file = files.get(name)!;
          if (!paths.has(name)) paths.set(name, await storagePath(file));
          if (!stored.has(paths.get(name)!)) needed.set(paths.get(name)!, file);
        }
        if (needed.size) {
          const { uploads } = await callImport({ action: 'sign', paths: [...needed.keys()] });
          for (const { path, token } of uploads as { path: string; token: string | null }[]) {
            if (token) {
              const { error } = await supabase.storage.from('media').uploadToSignedUrl(path, token, needed.get(path)!, {
                contentType: path.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg',
              });
              if (error && !/already exists|duplicate/i.test(error.message)) throw new Error('upload failed: ' + error.message);
            }
            stored.add(path);
          }
        }
        const answer = await callImport({
          action: 'save',
          posts: posts.map(p => ({
            sourceId: p.sourceId, brand: p.brand, platform: p.platform, content: p.content, scheduledAt: p.scheduledAt,
            images: p.images.map(i => paths.get(i)!), video: p.video ? paths.get(p.video)! : null,
          })),
        });
        saved += answer.saved;
        if (answer.warning) problems.push(posts[0].date + ': ' + answer.warning);
        done.add(posts[0].sourceId);
      } catch (err) {
        problems.push(posts[0].date + ': ' + (err instanceof Error ? err.message : err));
      }
    }
    setImported(done);
    setBusy('');
    setMessage(`${saved} drafts added.` + (problems.length ? '\nProblems:\n' + problems.join('\n') : ' Check them below, then approve.'));
    if (saved) onImported();
  }

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <label className="btn btn-primary" style={{ cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.5 : 1 }}>
          Import from folder
          <input type="file" multiple disabled={!!busy} onChange={handlePick} style={{ display: 'none' }} {...{ webkitdirectory: '' }} />
        </label>
        <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>
          Choose one brand's month folder. Each post keeps its own date and arrives as a draft. The words come from the Notepad file in each day's folder.
        </span>
      </div>

      {busy && <p style={{ marginTop: '0.75rem' }}><span className="spinner" /> {busy} Keep this page open.</p>}
      {message && <p style={{ marginTop: '0.75rem', whiteSpace: 'pre-wrap' }}>{message}</p>}

      {result && !busy && (
        <div style={{ marginTop: '1rem' }}>
          {result.brand && <h3>{result.brand}</h3>}
          {result.warnings.length > 0 && (
            <ul style={{ color: 'var(--warning)', fontSize: '0.8rem', margin: '0.5rem 0 0.5rem 1.25rem' }}>
              {result.warnings.map(w => <li key={w}>{w}</li>)}
            </ul>
          )}
          {hasSiteSet && (
            <label style={{ display: 'block', margin: '0.5rem 0' }}>
              This folder has two sets of posts per day. Import{' '}
              <select value={edition} onChange={e => setEdition(e.target.value as Edition | 'both')}
                style={{ padding: '0.3rem', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)' }}>
                <option value="main">the main set</option>
                <option value="site">the website set</option>
                <option value="both">both sets</option>
              </select>
            </label>
          )}
          {groups.size > 0 && (
            <>
              <div style={{ maxHeight: '18rem', overflow: 'auto', margin: '0.5rem 0' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', textAlign: 'left' }}>
                  <thead><tr><th>Goes out</th><th>Post</th><th>Platforms</th><th>Status</th></tr></thead>
                  <tbody>
                    {[...groups.values()].map(posts => (
                      <tr key={posts[0].sourceId} style={{ borderTop: '1px solid var(--border)' }}>
                        <td style={{ padding: '0.3rem 0.5rem 0.3rem 0' }}>
                          {new Date(posts[0].scheduledAt).toLocaleString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td>{posts[0].title}</td>
                        <td>{posts.map(p => NAMES[p.platform]).join(', ')}</td>
                        <td>{stateOf(posts)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button className="btn btn-primary" onClick={handleImport} disabled={!ready.length}>
                {ready.length ? `Import ${ready.length} posts as drafts` : 'Nothing new to import'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

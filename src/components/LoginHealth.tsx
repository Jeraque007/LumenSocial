import { useEffect, useState } from 'react';

interface Login { name: string; state: 'ok' | 'expiring' | 'broken' | 'unknown'; detail: string; setting: string }

const COLOURS = { ok: 'var(--success)', expiring: 'var(--warning)', broken: 'var(--error)', unknown: 'var(--text-muted)' };
const WORDS = { ok: 'Working', expiring: 'Expires soon', broken: 'Not working', unknown: 'Could not check' };

export function LoginHealth() {
  const [logins, setLogins] = useState<Login[]>([]);
  const [emailReady, setEmailReady] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  async function ask(method: 'GET' | 'POST') {
    const res = await fetch('/api/cron/token-reminder', {
      method, headers: { Authorization: 'Bearer ' + (sessionStorage.getItem('lumensocial_pw') || '') },
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new Error(data?.error || 'the server answered with error ' + res.status);
    return data;
  }

  async function check() {
    setBusy(true);
    setError('');
    try {
      const data = await ask('GET');
      setLogins(data.logins);
      setEmailReady(data.emailReady);
    } catch (err) {
      setError('Could not check your logins: ' + (err instanceof Error ? err.message : err));
    }
    setBusy(false);
  }

  async function testEmail() {
    setBusy(true);
    try { setNote('Test email sent to ' + (await ask('POST')).to + '.'); }
    catch (err) { setNote('Test email failed: ' + (err instanceof Error ? err.message : err)); }
    setBusy(false);
  }

  useEffect(() => { check(); }, []);

  const problems = logins.filter(l => l.state === 'broken' || l.state === 'expiring');
  const unchecked = logins.filter(l => l.state === 'unknown').length;
  const summary = error || (!logins.length ? 'Checking your logins...'
    : problems.length ? `${problems.length} of ${logins.length} logins need attention`
    : unchecked ? `No problems found, but ${unchecked} could not be checked`
    : `All ${logins.length} logins are working`);

  return (
    <details className="card" open={problems.length > 0} style={{ marginBottom: '1rem', borderColor: problems.length || error ? 'var(--error)' : undefined }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{summary}</summary>
      <ul style={{ listStyle: 'none', padding: 0, margin: '0.75rem 0', fontSize: '0.85rem' }}>
        {logins.map(l => (
          <li key={l.name} style={{ padding: '0.3rem 0', borderTop: '1px solid var(--border)' }}>
            <strong>{l.name}</strong>: <span style={{ color: COLOURS[l.state] }}>{WORDS[l.state]}</span>
            {l.state !== 'ok' && <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>{l.detail}. Vercel setting: {l.setting}</div>}
          </li>
        ))}
      </ul>
      {!emailReady && <p style={{ color: 'var(--warning)', fontSize: '0.85rem' }}>Warning emails are off: SMTP_USER and SMTP_PASSWORD are not set in Vercel.</p>}
      {note && <p style={{ fontSize: '0.85rem' }}>{note}</p>}
      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
        <button className="btn" style={{ background: 'var(--border)', color: 'var(--text)' }} disabled={busy} onClick={check}>Check again</button>
        <button className="btn" style={{ background: 'var(--border)', color: 'var(--text)' }} disabled={busy} onClick={testEmail}>Send test email</button>
      </div>
    </details>
  );
}

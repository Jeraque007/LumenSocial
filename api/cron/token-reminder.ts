// Watches every social login and emails a warning while anything needs attention.
//
// WHY IT WAS REWRITTEN (2026-12-27): no reminder had ever been sent. RESEND_API_KEY,
// REMINDER_EMAIL_FROM and SUPABASE_URL were never set in Vercel, so each daily run stopped at
// "Missing reminder configuration" and nobody saw the error. It also relied on hand-typed dates
// and only sent on one exact day. Now each login is tested against the platform itself, email goes
// through the existing Purelymail mailbox, and the warning repeats daily until it is fixed.
//
//   GET  (Vercel cron, CRON_SECRET)        test every login, email if something needs attention
//   GET  (app, ADMIN_PASSWORD)             test every login and return the result, no email
//   POST (app, ADMIN_PASSWORD)             send a test email
//
// Runs on Node, not edge: SMTP needs a real network socket. Keep it free of local imports.
import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';

const WARN_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const META_APP_ID = process.env.FACEBOOK_APP_ID || '1358945715605007';

interface LoginStatus {
  name: string;
  state: 'ok' | 'expiring' | 'broken' | 'unknown';
  detail: string;
  setting: string;
  expiresOn?: string;
}

const env = (name: string) => (process.env[name] || '').trim();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function call(url: string, form?: Record<string, string>) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    ...(form ? { method: 'POST', body: new URLSearchParams(form) } : {}),
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

// A platform being down is not the same as a login being dead, so it must not raise a false alarm.
const outage = (status: number) => status === 429 || status >= 500;

function withExpiry(base: { name: string; setting: string }, expiresMs: number | null): LoginStatus {
  if (!expiresMs) return { ...base, state: 'ok', detail: 'Working' };
  const days = Math.floor((expiresMs - Date.now()) / DAY_MS);
  const expiresOn = new Date(expiresMs).toISOString().slice(0, 10);
  return days <= WARN_DAYS
    ? { ...base, state: 'expiring', detail: `Working, but expires on ${expiresOn}`, expiresOn }
    : { ...base, state: 'ok', detail: 'Working', expiresOn };
}

async function checkInstagram(name: string, setting: string, storedExpiry?: string): Promise<LoginStatus> {
  const base = { name, setting };
  const token = env(setting) || (setting === 'INSTAGRAM_ACCESS_TOKEN_SAE' ? env('INSTAGRAM_ACCESS_TOKEN') : '');
  if (!token) return { ...base, state: 'broken', detail: 'Not set in Vercel' };
  const host = token.startsWith('IG') ? 'https://graph.instagram.com/v25.0/me?fields=user_id' : 'https://graph.facebook.com/v25.0/me?fields=id';
  const r = await call(`${host}&access_token=${encodeURIComponent(token)}`);
  if (outage(r.status)) return { ...base, state: 'unknown', detail: 'Instagram did not answer' };
  if (!r.ok) return { ...base, state: 'broken', detail: r.data?.error?.message || 'Instagram refused this login' };
  // Instagram does not report an expiry date, so the stored one is the only early warning. A stored
  // date in the past on a login that still works just means it was renewed.
  const stored = Date.parse(storedExpiry || '');
  return withExpiry(base, stored > Date.now() - DAY_MS ? stored : null);
}

async function checkFacebook(name: string, setting: string): Promise<LoginStatus> {
  const page = await checkFacebookToken(name, setting);
  // Posting (see connectors/facebook.ts) replaces an expired page token with a fresh one made from
  // the user token, so an expired page token only matters when that backup fails too.
  const userSetting = setting.replace('_PAGE_', '_USER_');
  const pageId = env(setting.replace('_ACCESS_TOKEN', '_ID'));
  if (page.state === 'ok' || page.state === 'unknown' || !env(setting) || !env(userSetting) || !pageId) return page;
  if (page.state === 'broken' && !/expired/i.test(page.detail)) return page;
  const r = await call(`https://graph.facebook.com/v25.0/${pageId}?fields=access_token&access_token=${encodeURIComponent(env(userSetting))}`);
  if (r.ok && r.data?.access_token) return checkFacebookToken(name, userSetting);
  if (page.state === 'expiring') return page;
  if (outage(r.status)) return { ...page, state: 'unknown', detail: 'Facebook did not answer' };
  return { name, setting: userSetting, state: 'broken', detail: 'The main and backup logins have both stopped working. Backup: ' + (r.data?.error?.message || 'Facebook gave no page login') };
}

async function checkFacebookToken(name: string, setting: string): Promise<LoginStatus> {
  const base = { name, setting };
  const token = env(setting);
  if (!token) return { ...base, state: 'broken', detail: 'Not set in Vercel' };
  const secret = env('FACEBOOK_APP_SECRET');
  if (secret) {
    const r = await call(`https://graph.facebook.com/v25.0/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(META_APP_ID + '|' + secret)}`);
    const info = r.data?.data;
    if (r.ok && info?.is_valid === true) return withExpiry(base, info.expires_at ? info.expires_at * 1000 : null);
    if (r.ok && info?.is_valid === false) return { ...base, state: 'broken', detail: info.error?.message || 'Facebook says this login is no longer valid' };
  }
  const me = await call(`https://graph.facebook.com/v25.0/me?fields=id&access_token=${encodeURIComponent(token)}`);
  if (outage(me.status)) return { ...base, state: 'unknown', detail: 'Facebook did not answer' };
  return me.ok
    ? { ...base, state: 'ok', detail: 'Working' }
    : { ...base, state: 'broken', detail: me.data?.error?.message || 'Facebook refused this login' };
}

async function checkLinkedIn(name: string, setting: string, refreshSetting: string, id: string, secret: string): Promise<LoginStatus> {
  const base = { name, setting };
  const client = { client_id: id, client_secret: secret };
  const token = env(setting);
  const refresh = env(refreshSetting);
  if (!token && !refresh) return { ...base, state: 'broken', detail: 'Not set in Vercel' };
  let expires: number | null = null;
  if (token) {
    const r = await call('https://www.linkedin.com/oauth/v2/introspectToken', { token, ...client });
    if (outage(r.status)) return { ...base, state: 'unknown', detail: 'LinkedIn did not answer' };
    if (r.ok && r.data?.active === true) expires = Number(r.data.expires_at) * 1000 || null;
    if (r.ok && r.data?.active === true && (!expires || expires - Date.now() > WARN_DAYS * DAY_MS)) return withExpiry(base, expires);
  }
  // Posting renews an expired access token from the refresh token, so only a dead refresh token matters.
  if (refresh) {
    const r = await call('https://www.linkedin.com/oauth/v2/accessToken', { grant_type: 'refresh_token', refresh_token: refresh, ...client });
    if (r.ok && r.data?.access_token) {
      const left = Number(r.data.refresh_token_expires_in);
      return withExpiry(base, left ? Date.now() + left * 1000 : null);
    }
    if (outage(r.status)) return { ...base, state: 'unknown', detail: 'LinkedIn did not answer' };
  }
  return expires ? withExpiry(base, expires) : { ...base, state: 'broken', detail: 'Expired and could not be renewed automatically' };
}

async function checkYouTube(name: string, setting: string): Promise<LoginStatus> {
  const base = { name, setting };
  const refresh = env(setting);
  if (!refresh) return { ...base, state: 'broken', detail: 'Not set in Vercel' };
  const r = await call('https://oauth2.googleapis.com/token', {
    grant_type: 'refresh_token', refresh_token: refresh, client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
  });
  if (r.ok) return { ...base, state: 'ok', detail: 'Working' };
  if (outage(r.status)) return { ...base, state: 'unknown', detail: 'Google did not answer' };
  return { ...base, state: 'broken', detail: 'Google refused this login: ' + (r.data?.error_description || r.data?.error || r.status) };
}

async function storedExpiries(): Promise<Record<string, string>> {
  const url = env('SUPABASE_URL') || env('VITE_SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return {};
  const { data, error } = await createClient(url, key).from('app_settings').select('key, value').like('key', 'token_reminder_%');
  if (error) console.error('token-reminder: could not read stored dates:', error.message);
  return Object.fromEntries((data || []).map(r => [r.key as string, String(r.value?.expiresOn || '')]));
}

async function checkAll(): Promise<LoginStatus[]> {
  const dates = await storedExpiries().catch(() => ({} as Record<string, string>));
  const liId = env('LINKEDIN_CLIENT_ID');
  const liSecret = env('LINKEDIN_CLIENT_SECRET');
  const checks: [string, string, Promise<LoginStatus>][] = [
    ['S.A.E Facebook', 'FACEBOOK_PAGE_ACCESS_TOKEN', checkFacebook('S.A.E Facebook', 'FACEBOOK_PAGE_ACCESS_TOKEN')],
    ['S.A.E Instagram', 'INSTAGRAM_ACCESS_TOKEN_SAE', checkInstagram('S.A.E Instagram', 'INSTAGRAM_ACCESS_TOKEN_SAE', dates.token_reminder_instagram_sae)],
    ['S.A.E YouTube', 'YOUTUBE_REFRESH_TOKEN', checkYouTube('S.A.E YouTube', 'YOUTUBE_REFRESH_TOKEN')],
    ['Tessera Lumen Facebook', 'TESSERA_FACEBOOK_PAGE_ACCESS_TOKEN', checkFacebook('Tessera Lumen Facebook', 'TESSERA_FACEBOOK_PAGE_ACCESS_TOKEN')],
    ['Tessera Lumen Instagram', 'TESSERA_INSTAGRAM_ACCESS_TOKEN', checkInstagram('Tessera Lumen Instagram', 'TESSERA_INSTAGRAM_ACCESS_TOKEN', dates.token_reminder_instagram_tessera)],
    ['Tessera Lumen YouTube', 'TESSERA_YOUTUBE_REFRESH_TOKEN', checkYouTube('Tessera Lumen YouTube', 'TESSERA_YOUTUBE_REFRESH_TOKEN')],
    ['S.A.E LinkedIn page', 'LINKEDIN_ACCESS_TOKEN', checkLinkedIn('S.A.E LinkedIn page', 'LINKEDIN_ACCESS_TOKEN', 'LINKEDIN_REFRESH_TOKEN', liId, liSecret)],
    ['Humenera Facebook', 'HOAWS_FACEBOOK_PAGE_ACCESS_TOKEN', checkFacebook('Humenera Facebook', 'HOAWS_FACEBOOK_PAGE_ACCESS_TOKEN')],
    ['Humenera Instagram', 'HOAWS_INSTAGRAM_ACCESS_TOKEN', checkInstagram('Humenera Instagram', 'HOAWS_INSTAGRAM_ACCESS_TOKEN', dates.token_reminder_instagram_hoaws)],
    ['Humenera YouTube', 'HOAWS_YOUTUBE_REFRESH_TOKEN', checkYouTube('Humenera YouTube', 'HOAWS_YOUTUBE_REFRESH_TOKEN')],
    ['Humenera LinkedIn page', 'LINKEDIN_ACCESS_TOKEN_HOAWS', checkLinkedIn('Humenera LinkedIn page', 'LINKEDIN_ACCESS_TOKEN_HOAWS', 'LINKEDIN_REFRESH_TOKEN_HOAWS',
      env('LINKEDIN_CLIENT_ID_HOAWS') || liId, env('LINKEDIN_PRIMARY_CLIENT_SECRET_HOAWS') || env('LINKEDIN_PRIMARY_CLIENT_SECRET') || liSecret)],
  ];
  return Promise.all(checks.map(([name, setting, check]) =>
    check.catch((): LoginStatus => ({ name, setting, state: 'unknown', detail: 'Could not reach the platform' }))));
}

const emailReady = () => !!(env('SMTP_USER') && env('SMTP_PASSWORD'));

async function sendEmail(subject: string, text: string): Promise<string> {
  if (!emailReady()) throw new Error('SMTP_USER and SMTP_PASSWORD are not set in Vercel');
  const to = env('REMINDER_EMAIL_TO') || 'privacy@sae963.com';
  const port = Number(env('SMTP_PORT') || 465);
  await nodemailer.createTransport({
    host: env('SMTP_HOST') || 'smtp.purelymail.com', port, secure: port === 465,
    auth: { user: env('SMTP_USER'), pass: env('SMTP_PASSWORD') },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
  }).sendMail({ from: { name: 'HumeneraSocial', address: env('SMTP_USER') }, to, subject, text });
  return to;
}

function callerOf(req: Request): 'cron' | 'admin' | null {
  const auth = req.headers.get('authorization');
  if (env('CRON_SECRET') && auth === 'Bearer ' + env('CRON_SECRET')) return 'cron';
  if (env('ADMIN_PASSWORD') && auth === 'Bearer ' + env('ADMIN_PASSWORD')) return 'admin';
  return null;
}

export async function GET(req: Request) {
  const caller = callerOf(req);
  if (!caller) return json({ error: 'Unauthorized' }, 401);
  const logins = await checkAll();
  if (caller === 'admin') return json({ logins, emailReady: emailReady() });

  // Names and states only, so the daily result can be read in the Vercel logs.
  console.log('token-reminder:', logins.map(l => `${l.name}=${l.state}${l.expiresOn ? ' until ' + l.expiresOn : ''}`).join('; '));
  const attention = logins.filter(l => l.state === 'broken' || l.state === 'expiring');
  if (!attention.length) return json({ success: true, sent: false, logins });
  const broken = attention.filter(l => l.state === 'broken').length;
  const subject = broken
    ? `HumeneraSocial: ${broken} login${broken > 1 ? 's have' : ' has'} stopped working`
    : `HumeneraSocial: ${attention.length} login${attention.length > 1 ? 's expire' : ' expires'} soon`;
  const text = 'Posts to these accounts will fail until the login is renewed:\n\n' +
    attention.map(l => `${l.name}\n  ${l.detail}\n  Setting to replace in Vercel: ${l.setting}`).join('\n\n') +
    '\n\nAfter replacing a setting, the site must be published again.\nThis email repeats every day until everything works.\n';
  try {
    return json({ success: true, sent: true, to: await sendEmail(subject, text), logins });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error('token-reminder: WARNING EMAIL NOT SENT:', error);
    return json({ success: false, error, logins }, 500);
  }
}

export async function POST(req: Request) {
  if (callerOf(req) !== 'admin') return json({ error: 'Unauthorized' }, 401);
  try {
    return json({ success: true, to: await sendEmail('HumeneraSocial test email', 'Login warnings from HumeneraSocial will arrive at this address.\n') });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

export const config = { maxDuration: 60 };

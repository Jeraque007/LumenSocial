// Starts the LinkedIn OAuth flow
// Visit this URL to begin authorization: https://humenera.social.sae963.com/api/auth/linkedin

export default async function handler(_req: Request) {
  const url = new URL(_req.url);
  const isHoaws = (url.searchParams.get('brand') || '').trim().toLowerCase() === 'hoaws';
  const clientId = isHoaws
    ? (process.env.LINKEDIN_CLIENT_ID_HOAWS || process.env.LINKEDIN_CLIENT_ID)
    : process.env.LINKEDIN_CLIENT_ID;
  if (!clientId) return new Response('LINKEDIN_CLIENT_ID is not configured', { status: 500 });
  // Same address the visit came in on. Each address used must be registered with the provider.
  const redirectUri = url.origin + '/api/auth/linkedin-callback';

  // Requested OAuth 2.0 scopes for LinkedIn consent.
  const scopes = [
    'openid',
    'profile',
    'offline_access',
    ...(isHoaws
      ? ['w_organization_social', 'rw_organization_admin', 'r_organization_social']
      : ['w_member_social', 'email']),
  ].join(' ');

  const state = isHoaws ? 'HOAWS' : 'default';

  const authUrl = new URL('https://www.linkedin.com/oauth/v2/authorization');
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', scopes);
  authUrl.searchParams.set('state', state);

  return Response.redirect(authUrl.toString(), 302);
}

export const config = { runtime: 'edge' };
import { createSign } from 'node:crypto';

// Minimal Google OAuth helpers over fetch, so the site does not need the
// googleapis package. Tokens are cached in memory per credential and scope.

export const SCOPE_FREEBUSY = 'https://www.googleapis.com/auth/calendar.freebusy';
export const SCOPE_EVENTS = 'https://www.googleapis.com/auth/calendar.events';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export type GoogleCredential =
  | { type: 'service-account'; email: string; privateKey: string }
  | { type: 'oauth-refresh'; clientId: string; clientSecret: string; refreshToken: string };

const cache = new Map<string, { token: string; expiresAt: number }>();

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

export function buildServiceAccountAssertion(
  email: string,
  privateKey: string,
  scope: string,
  nowSeconds: number,
): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({ iss: email, scope, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600 }),
  );
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(privateKey.replace(/\\n/g, '\n'));
  return `${header}.${claims}.${b64url(signature)}`;
}

export async function getAccessToken(credential: GoogleCredential, scope: string): Promise<string> {
  const id = credential.type === 'service-account' ? credential.email : credential.clientId;
  const key = `${credential.type}:${id}:${scope}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;

  const body = new URLSearchParams();
  if (credential.type === 'service-account') {
    body.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    body.set(
      'assertion',
      buildServiceAccountAssertion(
        credential.email,
        credential.privateKey,
        scope,
        Math.floor(Date.now() / 1000),
      ),
    );
  } else {
    body.set('grant_type', 'refresh_token');
    body.set('client_id', credential.clientId);
    body.set('client_secret', credential.clientSecret);
    body.set('refresh_token', credential.refreshToken);
  }
  const res = await fetch(TOKEN_URL, { method: 'POST', body, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`google token request failed (${res.status})`);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error('google token response had no access token');
  cache.set(key, {
    token: json.access_token,
    expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
  });
  return json.access_token;
}

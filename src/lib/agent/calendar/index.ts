import type { GoogleCredential } from './google-auth';
import { GoogleFreeBusyReader } from './google';
import { MockCalendar } from './mock';
import type { FreeBusyReader } from './types';

// The reader factory lives here. The writer factory is in ./writer and is
// imported only by the confirm route.

export function readCredential(env: NodeJS.ProcessEnv = process.env): GoogleCredential | undefined {
  if (env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
    return {
      type: 'service-account',
      email: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      privateKey: env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY,
    };
  }
  if (env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_REFRESH_TOKEN) {
    return {
      type: 'oauth-refresh',
      clientId: env.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      refreshToken: env.GOOGLE_OAUTH_REFRESH_TOKEN,
    };
  }
  return undefined;
}

/** `google` when requested or when its read credentials are present, otherwise `mock`. */
export function adapterMode(env: NodeJS.ProcessEnv = process.env): 'google' | 'mock' {
  const requested = env.AGENT_CALENDAR_ADAPTER;
  if (requested === 'mock') return 'mock';
  if (requested === 'google') return 'google';
  return readCredential(env) && env.GOOGLE_CALENDAR_ID ? 'google' : 'mock';
}

export function getFreeBusyReader(env: NodeJS.ProcessEnv = process.env): FreeBusyReader {
  const credential = readCredential(env);
  const calendarId = env.GOOGLE_CALENDAR_ID;
  if (adapterMode(env) === 'mock') return new MockCalendar();
  if (!credential || !calendarId) {
    throw new Error('AGENT_CALENDAR_ADAPTER=google needs Google credentials and GOOGLE_CALENDAR_ID');
  }
  return new GoogleFreeBusyReader(credential, calendarId);
}

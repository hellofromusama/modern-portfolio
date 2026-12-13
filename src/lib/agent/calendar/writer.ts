import { GoogleEventWriter } from './google';
import type { GoogleCredential } from './google-auth';
import { adapterMode } from './index';
import { MockCalendar } from './mock';
import type { EventWriter } from './types';

// Imported only by the confirm route. Nothing in the chat path may import this file.

function writeCredential(env: NodeJS.ProcessEnv): GoogleCredential | undefined {
  if (env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
    return {
      type: 'service-account',
      email: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      privateKey: env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY,
    };
  }
  // A separate refresh token, granted only the events scope, keeps the write
  // privilege apart from the read-only free/busy token used by the chat path.
  if (env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_WRITE_REFRESH_TOKEN) {
    return {
      type: 'oauth-refresh',
      clientId: env.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      refreshToken: env.GOOGLE_OAUTH_WRITE_REFRESH_TOKEN,
    };
  }
  return undefined;
}

export function getEventWriter(env: NodeJS.ProcessEnv = process.env): EventWriter {
  // Same adapter decision as the reader, so a half-configured Google setup
  // fails loudly instead of quietly writing to the mock.
  if (adapterMode(env) === 'mock') return new MockCalendar();
  const credential = writeCredential(env);
  const calendarId = env.GOOGLE_CALENDAR_ID;
  if (!credential || !calendarId) {
    throw new Error('calendar write credentials are not configured');
  }
  return new GoogleEventWriter(credential, calendarId);
}

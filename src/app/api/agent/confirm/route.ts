import { getFreeBusyReader } from '@/lib/agent/calendar';
import { getEventWriter } from '@/lib/agent/calendar/writer';
import { handleConfirmGet, handleConfirmPost, type ConfirmDeps } from '@/lib/agent/confirm';
import { isAgentEnabled } from '@/lib/agent/config';
import { defaultRuntime } from '@/lib/agent/runtime';

// Owner-only confirmation. The only place in the app that can write to the calendar.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function deps(): ConfirmDeps {
  return {
    secret: process.env.AGENT_CONFIRM_SECRET,
    reader: getFreeBusyReader(),
    getWriter: () => getEventWriter(),
    limiter: defaultRuntime().confirmLimiter,
  };
}

const NOT_FOUND = () => new Response('Not found', { status: 404 });

const UNAVAILABLE = () => new Response('Booking is not configured on the server.', { status: 503 });

export async function GET(req: Request) {
  if (!isAgentEnabled()) return NOT_FOUND();
  try {
    return await handleConfirmGet(req, deps());
  } catch {
    return UNAVAILABLE();
  }
}

export async function POST(req: Request) {
  if (!isAgentEnabled()) return NOT_FOUND();
  try {
    return await handleConfirmPost(req, deps());
  } catch {
    return UNAVAILABLE();
  }
}

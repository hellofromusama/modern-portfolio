import { handleDeclineGet } from '@/lib/agent/confirm';
import { isAgentEnabled } from '@/lib/agent/config';
import { defaultRuntime } from '@/lib/agent/runtime';

// Owner-only decline link. Shows a page and nothing else: it sends no email
// and never reads or writes the calendar.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  if (!isAgentEnabled()) return new Response('Not found', { status: 404 });
  try {
    return await handleDeclineGet(req, {
      secret: process.env.AGENT_CONFIRM_SECRET,
      limiter: defaultRuntime().confirmLimiter,
    });
  } catch {
    return new Response('Booking is not configured on the server.', { status: 503 });
  }
}

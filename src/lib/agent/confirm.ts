import { OWNER_TIMEZONE, getWorkingHours } from './config';
import type { EventWriter, FreeBusyReader } from './calendar/types';
import { escapeHtml } from './notify/message';
import { agentLog } from './log';
import { clientKey, type SlidingWindowLimiter } from './rate-limit';
import { formatSlotLabel } from './time';
import { verifyBookingToken, type BookingAction, type BookingClaims } from './tokens';
import { computeFreeSlots, findFreeSlot } from './slots';
import { LIMITS } from './config';

// Owner confirmation flow. GET shows the request and a Confirm button and
// changes nothing. Only an explicit POST from that page creates the event, and
// only after the signed token is verified and the slot is re-checked as free.
// The event invites the visitor, so Google (not this site) sends the invitation.
// Decline is a separate token action and only shows a page: it sends nothing
// and never touches the calendar.

export interface ConfirmDeps {
  secret: string | undefined;
  reader: FreeBusyReader;
  getWriter: () => EventWriter;
  limiter: SlidingWindowLimiter;
  now?: () => Date;
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  // The token is in the URL: never leak it through the Referer header. The meta
  // tag in the page repeats this because next.config sets a site-wide default.
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
} as const;

function page(status: number, title: string, bodyHtml: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#0a0a0f;color:#fff;margin:0;padding:24px}
main{max-width:520px;margin:8vh auto;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:24px;background:rgba(255,255,255,.03)}
dt{color:rgba(255,255,255,.55);font-size:13px;margin-top:12px}dd{margin:2px 0 0;overflow-wrap:anywhere}
button{margin-top:20px;background:#fff;color:#000;border:0;border-radius:999px;padding:12px 22px;font-size:15px;cursor:pointer}
button:focus-visible{outline:2px solid #60a5fa;outline-offset:2px}p.note{color:rgba(255,255,255,.55);font-size:13px}</style>
</head><body><main><h1 style="font-size:20px;margin:0 0 8px">${escapeHtml(title)}</h1>${bodyHtml}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

function failure(reason: string, action: BookingAction = 'confirm'): Response {
  const noun = action === 'decline' ? 'decline' : 'confirmation';
  const messages: Record<string, [number, string]> = {
    expired: [410, `This ${noun} link has expired.`],
    bad_signature: [400, `This ${noun} link is not valid.`],
    malformed: [400, `This ${noun} link is not valid.`],
    invalid_claims: [400, `This ${noun} link is not valid.`],
    missing: [400, `This ${noun} link is not valid.`],
    unavailable: [409, 'That slot is no longer free, so nothing was booked.'],
    already: [409, 'This request was already confirmed.'],
    not_configured: [503, 'Booking is not configured on the server.'],
    rate_limited: [429, 'Too many attempts. Try again later.'],
    error: [502, 'The calendar could not be updated. Nothing was booked. Try again.'],
  };
  const [status, text] = messages[reason] ?? messages.error;
  return page(status, action === 'decline' ? 'Decline booking' : 'Booking confirmation', `<p>${escapeHtml(text)}</p>`);
}

function details(claims: BookingClaims): string {
  const when = formatSlotLabel(new Date(claims.start), OWNER_TIMEZONE);
  return `<dl><dt>Name</dt><dd>${escapeHtml(claims.name)}</dd>
<dt>Email</dt><dd>${escapeHtml(claims.email)}</dd>
<dt>Topic</dt><dd>${escapeHtml(claims.topic)}</dd>
<dt>Slot</dt><dd>${escapeHtml(when)}</dd></dl>`;
}

function check(deps: ConfirmDeps, req: Request, token: string | null | undefined, action: BookingAction) {
  const now = deps.now ? deps.now() : new Date();
  if (!deps.limiter.check(clientKey(req.headers)).allowed) return { response: failure('rate_limited', action) };
  if (!deps.secret) return { response: failure('not_configured', action) };
  const verified = verifyBookingToken(token, deps.secret, now, action);
  if (!verified.ok) return { response: failure(verified.reason, action) };
  return { claims: verified.claims, now };
}

export async function handleConfirmGet(req: Request, deps: ConfirmDeps): Promise<Response> {
  const token = new URL(req.url).searchParams.get('token');
  const result = check(deps, req, token, 'confirm');
  if (!result.claims) return result.response;
  // The token goes in a hidden field of a POST form. GET itself never writes.
  return page(
    200,
    'Confirm this booking?',
    `${details(result.claims)}
<form method="post" action="/api/agent/confirm">
<input type="hidden" name="token" value="${escapeHtml(token ?? '')}">
<button type="submit">Confirm and add to calendar</button></form>
<p class="note">Nothing is booked until you press the button. Confirming adds the event to your calendar and Google sends the visitor a calendar invitation with a Meet link.</p>`,
  );
}

export async function handleConfirmPost(req: Request, deps: ConfirmDeps): Promise<Response> {
  let token: string | null = null;
  try {
    const form = await req.formData();
    const value = form.get('token');
    token = typeof value === 'string' ? value : null;
  } catch {
    return failure('missing');
  }
  const result = check(deps, req, token, 'confirm');
  if (!result.claims) return result.response;
  const { claims, now } = result;
  let booked: { kind: EventWriter['kind']; meetLink?: string; htmlLink?: string };

  const start = new Date(claims.start);
  const end = new Date(claims.end);
  if (start.getTime() <= now.getTime()) return failure('expired');

  try {
    // Re-check at confirm time: working hours, grid alignment and calendar.
    const busy = await deps.reader.getBusy(
      new Date(start.getTime() - 86_400_000),
      new Date(end.getTime() + 86_400_000),
    );
    const slots = computeFreeSlots({
      now: new Date(start.getTime() - 86_400_000),
      busy,
      hours: getWorkingHours(),
      horizonDays: 3,
      slotMinutes: LIMITS.slotMinutes,
    });
    if (!findFreeSlot(slots, claims.start)) return failure('unavailable');

    const writer = deps.getWriter();
    const outcome = await writer.createEvent({
      id: claims.id,
      start,
      end,
      summary: `Call: ${claims.topic.slice(0, 80)}`,
      description: `Booked through the portfolio assistant.\nName: ${claims.name}\nEmail: ${claims.email}\nTopic: ${claims.topic}`,
      attendee: { email: claims.email, name: claims.name },
    });
    if (!outcome.created) return failure('already');
    booked = { kind: writer.kind, meetLink: outcome.meetLink, htmlLink: outcome.htmlLink };
  } catch {
    agentLog('confirm_failed');
    return failure('error');
  }

  agentLog('booking_confirmed');
  const meet = booked.meetLink
    ? `<dt>Google Meet</dt><dd><a style="color:#93c5fd" href="${escapeHtml(booked.meetLink)}">${escapeHtml(booked.meetLink)}</a></dd>`
    : '';
  const cal = booked.htmlLink
    ? `<p><a style="color:#93c5fd" href="${escapeHtml(booked.htmlLink)}">Open the event in Google Calendar</a></p>`
    : '';
  const invite =
    booked.kind === 'google'
      ? `Google sent the invitation to ${claims.email}.`
      : `Mock calendar: no invitation was sent. With Google Calendar, Google would send the invitation to ${claims.email}.`;
  return page(
    200,
    'Booked',
    `${details(claims)}<dl>${meet}</dl><p>The event was added to your calendar. ${escapeHtml(invite)}</p>${cal}`,
  );
}

/**
 * Decline link. Verifies a decline token and shows a page. It has no other
 * effect: no email to the visitor, no calendar call.
 */
export async function handleDeclineGet(req: Request, deps: Pick<ConfirmDeps, 'secret' | 'limiter' | 'now'>): Promise<Response> {
  const token = new URL(req.url).searchParams.get('token');
  const now = deps.now ? deps.now() : new Date();
  if (!deps.limiter.check(clientKey(req.headers)).allowed) return failure('rate_limited', 'decline');
  if (!deps.secret) return failure('not_configured', 'decline');
  const verified = verifyBookingToken(token, deps.secret, now, 'decline');
  if (!verified.ok) return failure(verified.reason, 'decline');
  agentLog('booking_declined');
  return page(
    200,
    'Request declined',
    `${details(verified.claims)}<p>Nothing was booked and nothing was sent to the visitor. You can close this page.</p>`,
  );
}

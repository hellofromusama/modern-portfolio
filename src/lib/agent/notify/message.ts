import { OWNER_TIMEZONE } from '../config';
import { formatSlotLabel } from '../time';
import type { BookingClaims } from '../tokens';
import type { OwnerMessage } from './types';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BUTTON =
  'display:inline-block;padding:12px 22px;border-radius:8px;font-size:15px;font-weight:bold;text-decoration:none;';

export function buildBookingMessage(
  claims: Pick<BookingClaims, 'name' | 'email' | 'topic' | 'start' | 'exp'>,
  confirmUrl: string,
  declineUrl: string,
): OwnerMessage {
  const when = formatSlotLabel(new Date(claims.start), OWNER_TIMEZONE);
  const expires = formatSlotLabel(new Date(claims.exp * 1000), OWNER_TIMEZONE);
  // Visitor text is untrusted: it is escaped in HTML and never used in headers.
  const text = [
    'A visitor asked the portfolio assistant for a call. Nothing is booked yet.',
    '',
    `Name: ${claims.name}`,
    `Email: ${claims.email}`,
    `Topic: ${claims.topic}`,
    `Slot: ${when}`,
    '',
    `Confirm (Google then sends the visitor a calendar invitation with a Meet link):`,
    confirmUrl,
    '',
    'Decline (nothing is booked and nothing is sent to the visitor):',
    declineUrl,
    '',
    `Both links expire ${expires}.`,
    'If you do not recognise this request, ignore this message.',
  ].join('\n');
  const row = (label: string, value: string) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;font-size:13px;vertical-align:top;white-space:nowrap">${label}</td>` +
    `<td style="padding:6px 0;color:#111827;font-size:15px;word-break:break-word">${escapeHtml(value)}</td></tr>`;
  const html = `<div style="background:#f3f4f6;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px">
<tr><td style="padding:24px">
<p style="margin:0 0 4px;color:#6b7280;font-size:12px;text-transform:uppercase;letter-spacing:.05em">Booking request</p>
<h1 style="margin:0 0 12px;font-size:20px;color:#111827">${escapeHtml(when)}</h1>
<p style="margin:0 0 16px;color:#374151;font-size:14px">A visitor asked the portfolio assistant for a call. <strong>Nothing is booked yet.</strong></p>
<table role="presentation" cellpadding="0" cellspacing="0">
${row('Name', claims.name)}
${row('Email', claims.email)}
${row('Topic', claims.topic)}
${row('Slot', when)}
</table>
<p style="margin:24px 0 8px">
<a href="${escapeHtml(confirmUrl)}" style="${BUTTON}background:#111827;color:#ffffff">Confirm</a>
&nbsp;
<a href="${escapeHtml(declineUrl)}" style="${BUTTON}background:#ffffff;color:#b91c1c;border:1px solid #fca5a5">Decline</a>
</p>
<p style="margin:8px 0 0;color:#6b7280;font-size:12px">Confirm opens a page with a final button. Google then sends the visitor a calendar invitation with a Meet link. Decline sends nothing. Both links expire ${escapeHtml(expires)}.</p>
<p style="margin:12px 0 0;color:#9ca3af;font-size:12px">If you do not recognise this request, ignore this message.</p>
</td></tr></table></div>`;
  return { subject: 'Portfolio assistant: booking request to confirm', text, html };
}

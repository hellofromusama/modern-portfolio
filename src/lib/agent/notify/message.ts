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

export function buildBookingMessage(
  claims: Pick<BookingClaims, 'name' | 'email' | 'topic' | 'start' | 'exp'>,
  confirmUrl: string,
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
    `Review and confirm (link expires ${expires}):`,
    confirmUrl,
    '',
    'If you do not recognise this request, ignore this message.',
  ].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;padding:16px">
<p>A visitor asked the portfolio assistant for a call. <strong>Nothing is booked yet.</strong></p>
<p><strong>Name:</strong> ${escapeHtml(claims.name)}<br>
<strong>Email:</strong> ${escapeHtml(claims.email)}<br>
<strong>Topic:</strong> ${escapeHtml(claims.topic)}<br>
<strong>Slot:</strong> ${escapeHtml(when)}</p>
<p><a href="${escapeHtml(confirmUrl)}">Review and confirm</a> (link expires ${escapeHtml(expires)})</p>
<p style="color:#666;font-size:12px">If you do not recognise this request, ignore this message.</p>
</div>`;
  return { subject: 'Portfolio assistant: booking request to confirm', text, html };
}

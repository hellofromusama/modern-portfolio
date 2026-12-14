import { tool } from 'ai';
import { LIMITS, OWNER_TIMEZONE, getMinNoticeHours, getTokenTtlMinutes, getWorkingHours, type WorkingHours } from './config';
import type { FreeBusyReader } from './calendar/types';
import { buildBookingMessage } from './notify/message';
import type { OwnerNotifier } from './notify/types';
import type { SlidingWindowLimiter } from './rate-limit';
import { computeFreeSlots, resolveSlot, summariseSlots } from './slots';
import { signBookingTokenPair } from './tokens';
import { bookingInputSchema, freeSlotsInputSchema } from './validation';
import { agentLog } from './log';

// The agent has exactly two tools. Nothing else is ever registered.
// This file must never import a calendar writer: booking here only creates a
// PENDING request that the owner confirms on a separate page.

export const TOOL_NAMES = ['get_free_slots', 'request_booking'] as const;

export interface AgentToolDeps {
  /** Read-only. The tools have no write path to the calendar. */
  calendar: FreeBusyReader;
  /** Lazy so that listing slots works even before email is configured. */
  getNotifier: () => OwnerNotifier;
  secret: string | undefined;
  /** Public origin for the owner's confirm link, for example https://example.com */
  baseUrl: string | undefined;
  clientKey: string;
  bookingPerIp: SlidingWindowLimiter;
  bookingGlobal: SlidingWindowLimiter;
  now?: () => Date;
  hours?: WorkingHours;
  minNoticeHours?: number;
  tokenTtlMinutes?: number;
}

export async function loadSlots(deps: AgentToolDeps, now: Date) {
  const to = new Date(now.getTime() + (LIMITS.horizonDays + 1) * 86_400_000);
  const busy = await deps.calendar.getBusy(now, to);
  return computeFreeSlots({
    now,
    busy,
    hours: deps.hours ?? getWorkingHours(),
    minNoticeHours: deps.minNoticeHours ?? getMinNoticeHours(),
  });
}

export function createAgentTools(deps: AgentToolDeps) {
  const clock = () => (deps.now ? deps.now() : new Date());

  return {
    get_free_slots: tool({
      description:
        'List the owner\'s free 30-minute call slots for the next 14 days. ' +
        'Returns only start times and labels in the owner\'s timezone (Australia/Perth). ' +
        'It never returns anything about what the owner is doing at other times.',
      inputSchema: freeSlotsInputSchema,
      execute: async (input) => {
        const parsed = freeSlotsInputSchema.safeParse(input ?? {});
        if (!parsed.success) return { status: 'rejected' as const, code: 'invalid_input' as const };
        try {
          const now = clock();
          let slots = await loadSlots(deps, now);
          if (parsed.data.within_days) {
            const cutoff = now.getTime() + parsed.data.within_days * 86_400_000;
            slots = slots.filter((s) => Date.parse(s.start) < cutoff);
          }
          const shown = summariseSlots(slots);
          return {
            status: 'ok' as const,
            timezone: OWNER_TIMEZONE,
            slot_minutes: LIMITS.slotMinutes,
            slots: shown.map(({ start, label }) => ({ start, label })),
          };
        } catch {
          agentLog('calendar_unavailable', { adapter: deps.calendar.kind });
          return { status: 'error' as const, code: 'calendar_unavailable' as const };
        }
      },
    }),

    request_booking: tool({
      description:
        'Ask the owner for a call. This only sends a PENDING request to the owner, who must confirm it. ' +
        'Nothing is booked by this call. Needs the visitor\'s name, email, a short topic, and a slot_start ' +
        'copied exactly from get_free_slots. Only call it after the visitor has given all four.',
      inputSchema: bookingInputSchema,
      execute: async (input) => {
        const parsed = bookingInputSchema.safeParse(input);
        if (!parsed.success) {
          return {
            status: 'rejected' as const,
            code: 'invalid_input' as const,
            fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? 'input')))],
          };
        }
        const { visitor_name, visitor_email, topic, slot_start } = parsed.data;

        const now = clock();
        let slot;
        try {
          slot = resolveSlot(await loadSlots(deps, now), slot_start);
        } catch {
          agentLog('calendar_unavailable', { adapter: deps.calendar.kind });
          return { status: 'error' as const, code: 'calendar_unavailable' as const };
        }
        if (!slot) return { status: 'rejected' as const, code: 'slot_unavailable' as const };

        if (!deps.secret || !deps.baseUrl) {
          agentLog('booking_not_configured');
          return { status: 'error' as const, code: 'not_configured' as const };
        }

        // Only requests that would really notify the owner use up the quota, so a
        // visitor who picks a just-taken slot is not punished. Calendar reads are
        // already bounded by the per-IP chat limit.
        if (!deps.bookingPerIp.check(deps.clientKey).allowed || !deps.bookingGlobal.check('global').allowed) {
          agentLog('booking_rate_limited');
          return { status: 'rejected' as const, code: 'rate_limited' as const };
        }

        try {
          const { confirm, decline } = signBookingTokenPair(
            { name: visitor_name, email: visitor_email, topic, start: slot.start, end: slot.end },
            deps.secret,
            now,
            deps.tokenTtlMinutes ?? getTokenTtlMinutes(),
          );
          const origin = deps.baseUrl.replace(/\/+$/, '');
          const confirmUrl = `${origin}/api/agent/confirm?token=${confirm.token}`;
          const declineUrl = `${origin}/api/agent/decline?token=${decline.token}`;
          // The only email this step sends goes to the owner. The visitor is
          // invited by Google later, and only if the owner confirms.
          await deps.getNotifier().notifyOwner(buildBookingMessage(confirm.claims, confirmUrl, declineUrl));
        } catch {
          agentLog('notify_failed');
          return { status: 'error' as const, code: 'notify_failed' as const };
        }

        agentLog('booking_requested');
        // The result never contains the token or the confirm link.
        return {
          status: 'pending' as const,
          slot: { start: slot.start, label: slot.label },
          message: 'The request was sent to the owner. The call is NOT booked until the owner confirms.',
        };
      },
    }),
  };
}

export type AgentTools = ReturnType<typeof createAgentTools>;

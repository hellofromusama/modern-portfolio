import type { LanguageModel } from 'ai';
import { LIMITS } from './config';
import { getFreeBusyReader } from './calendar';
import type { FreeBusyReader } from './calendar/types';
import { getModel } from './model';
import { getOwnerNotifier } from './notify';
import type { OwnerNotifier } from './notify/types';
import { SlidingWindowLimiter } from './rate-limit';

export interface AgentRuntime {
  getModel: () => Promise<LanguageModel | null>;
  getCalendar: () => FreeBusyReader;
  getNotifier: () => OwnerNotifier;
  chatLimiter: SlidingWindowLimiter;
  bookingPerIpLimiter: SlidingWindowLimiter;
  bookingGlobalLimiter: SlidingWindowLimiter;
  confirmLimiter: SlidingWindowLimiter;
  /** Test seam for the clock; production uses the real time. */
  now?: () => Date;
}

// Module-level limiters: shared by requests that hit the same warm instance.
const limiters = {
  chat: new SlidingWindowLimiter(LIMITS.chatPerIp.limit, LIMITS.chatPerIp.windowMs),
  bookingPerIp: new SlidingWindowLimiter(LIMITS.bookingPerIp.limit, LIMITS.bookingPerIp.windowMs),
  bookingGlobal: new SlidingWindowLimiter(LIMITS.bookingGlobal.limit, LIMITS.bookingGlobal.windowMs, 10),
  confirm: new SlidingWindowLimiter(LIMITS.confirmPerIp.limit, LIMITS.confirmPerIp.windowMs),
};

export function defaultRuntime(): AgentRuntime {
  return {
    getModel: () => getModel(),
    getCalendar: () => getFreeBusyReader(),
    getNotifier: () => getOwnerNotifier(),
    chatLimiter: limiters.chat,
    bookingPerIpLimiter: limiters.bookingPerIp,
    bookingGlobalLimiter: limiters.bookingGlobal,
    confirmLimiter: limiters.confirm,
  };
}

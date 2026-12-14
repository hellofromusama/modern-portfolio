import { SlidingWindowLimiter } from '../agent/rate-limit';
import type { LimitCheck } from './estimate';
import { BUDGET_LIMITS } from './schema';

// Free-tier guard: a per-IP limit plus a global daily cap. In memory, best effort per instance.
interface LimitWindow {
  limit: number;
  windowMs: number;
}

export function createBudgetLimits(
  perIp: LimitWindow = BUDGET_LIMITS.perIp,
  globalDaily: LimitWindow = BUDGET_LIMITS.globalDaily,
): (clientKey: string, now: number) => LimitCheck {
  const ipLimiter = new SlidingWindowLimiter(perIp.limit, perIp.windowMs);
  const dailyLimiter = new SlidingWindowLimiter(globalDaily.limit, globalDaily.windowMs);
  return (clientKey, now) => {
    const ip = ipLimiter.check(clientKey, now);
    if (!ip.allowed) return { allowed: false, retryAfterMs: ip.retryAfterMs };
    const day = dailyLimiter.check('global', now);
    if (!day.allowed) return { allowed: false, retryAfterMs: day.retryAfterMs };
    return { allowed: true, retryAfterMs: 0 };
  };
}

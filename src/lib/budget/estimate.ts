import { ESTIMATOR_SYSTEM, buildEstimatorPrompt } from './prompt';
import {
  budgetInputSchema,
  modelOutputSchema,
  type BudgetEstimate,
  type PriceRange,
} from './schema';

export const DAYS_PER_WEEK = 5;
export const PRICE_NOTE = 'Indicative, not a quote.';

export type BudgetErrorCode = 'invalid_input' | 'rate_limited' | 'not_a_project' | 'model_failed';

export type BudgetResult =
  | { ok: true; estimate: BudgetEstimate }
  | { ok: false; error: BudgetErrorCode; status: number; message: string; retryAfterMs?: number };

export interface LimitCheck {
  allowed: boolean;
  retryAfterMs: number;
}

export interface BudgetDeps {
  /** Calls the model with the system prompt and the wrapped visitor prompt. Returns the raw structured output. */
  generate: (args: { system: string; prompt: string }) => Promise<unknown>;
  now: () => number;
  /** AUD per day. null or non-positive: no money is ever shown. */
  dayRate: number | null;
  /** Optional rate limit, checked before the model is called. */
  limit?: (clientKey: string, now: number) => LimitCheck;
  clientKey?: string;
}

export const MESSAGES = {
  invalid_input: 'Please describe your project in up to 2000 characters.',
  rate_limited: 'The estimator is busy or you have reached the limit for now. Please try again later.',
  not_a_project: 'I can only estimate software projects such as websites, apps, automations or AI pipelines.',
  model_failed: 'The estimator could not produce a reliable estimate right now. Please try again later.',
} as const;

/** Parses ESTIMATE_DAY_RATE_AUD. Anything but a positive finite number means "no rate". */
export function parseDayRate(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function priceFor(weeks: { low: number; high: number }, dayRate: number | null): PriceRange | null {
  if (dayRate === null || !(dayRate > 0)) return null;
  return {
    currency: 'AUD',
    low: Math.round(weeks.low * DAYS_PER_WEEK * dayRate),
    high: Math.round(weeks.high * DAYS_PER_WEEK * dayRate),
    dayRate,
    note: PRICE_NOTE,
  };
}

function fail(error: BudgetErrorCode, status: number, retryAfterMs?: number): BudgetResult {
  return { ok: false, error, status, message: MESSAGES[error], ...(retryAfterMs ? { retryAfterMs } : {}) };
}

/**
 * Validates the input, checks limits, calls the model and validates its output.
 * Any failure returns a clean error. It never makes up an estimate.
 */
export async function estimateBudget(rawInput: unknown, deps: BudgetDeps): Promise<BudgetResult> {
  const parsedInput = budgetInputSchema.safeParse(rawInput);
  if (!parsedInput.success) return fail('invalid_input', 400);

  if (deps.limit) {
    const check = deps.limit(deps.clientKey ?? 'unknown', deps.now());
    if (!check.allowed) return fail('rate_limited', 429, check.retryAfterMs);
  }

  let raw: unknown;
  try {
    raw = await deps.generate({ system: ESTIMATOR_SYSTEM, prompt: buildEstimatorPrompt(parsedInput.data) });
  } catch {
    return fail('model_failed', 502);
  }

  const parsed = modelOutputSchema.safeParse(raw);
  if (!parsed.success) return fail('model_failed', 502);
  const out = parsed.data;
  if (!out.isSoftwareProject) return fail('not_a_project', 422);

  return {
    ok: true,
    estimate: {
      summary: out.summary,
      effortPersonWeeks: out.effortPersonWeeks,
      teamSize: out.teamSize,
      phases: out.phases,
      costDrivers: out.costDrivers,
      risks: out.risks,
      assumptions: out.assumptions,
      price: priceFor(out.effortPersonWeeks, deps.dayRate),
    },
  };
}

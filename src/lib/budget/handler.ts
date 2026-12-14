import { generateText, Output, type LanguageModel } from 'ai';
import { clientKey } from '../agent/rate-limit';
import { estimateBudget, MESSAGES, parseDayRate, type BudgetDeps } from './estimate';
import { createBudgetLimits } from './limits';
import { renderError, renderEstimate } from './render';
import { BUDGET_LIMITS, modelOutputSchema } from './schema';

export interface BudgetHandlerDeps {
  /** Null when no model is configured: the route answers 503 without calling anything. */
  generate: BudgetDeps['generate'] | null;
  now: () => number;
  dayRate: number | null;
  limit: NonNullable<BudgetDeps['limit']>;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

const errorBody = (error: string, message: string) => ({ error, message, response: renderError(message) });

/** Accepts the page's { userMessage } shape or the structured { description, ... } shape. */
function toInput(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.userMessage === 'string') return { description: b.userMessage };
  const { description, projectType, features, timeline } = b;
  return { description, projectType, features, timeline };
}

export async function handleBudgetRequest(req: Request, deps: BudgetHandlerDeps): Promise<Response> {
  const text = await req.text().catch(() => '');
  if (!text || text.length > BUDGET_LIMITS.maxBodyBytes) {
    return json(400, errorBody('invalid_input', MESSAGES.invalid_input));
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, errorBody('invalid_input', MESSAGES.invalid_input));
  }

  if (!deps.generate) {
    return json(503, errorBody('not_configured', MESSAGES.model_failed));
  }

  const result = await estimateBudget(toInput(body), {
    generate: deps.generate,
    now: deps.now,
    dayRate: deps.dayRate,
    limit: deps.limit,
    clientKey: clientKey(req.headers),
  });

  if (!result.ok) {
    const headers: Record<string, string> = result.retryAfterMs
      ? { 'Retry-After': String(Math.ceil(result.retryAfterMs / 1000)) }
      : {};
    return json(result.status, errorBody(result.error, result.message), headers);
  }
  return json(200, { estimate: result.estimate, response: renderEstimate(result.estimate) });
}

/** Real model call: Gemini through the AI SDK with schema-constrained output. */
export function geminiGenerate(model: LanguageModel): BudgetDeps['generate'] {
  return async ({ system, prompt }) => {
    const { output } = await generateText({
      model,
      instructions: system,
      prompt,
      output: Output.object({ schema: modelOutputSchema }),
      maxOutputTokens: BUDGET_LIMITS.maxOutputTokens,
      temperature: 0.2,
      maxRetries: 1,
      timeout: { totalMs: BUDGET_LIMITS.requestTimeoutMs },
    });
    return output;
  };
}

let limits: BudgetHandlerDeps['limit'] | null = null;

/** Module-level limiter so limits hold across requests on a warm instance. */
export function sharedBudgetLimits(): BudgetHandlerDeps['limit'] {
  limits ??= createBudgetLimits();
  return limits;
}

export function dayRateFromEnv(env: NodeJS.ProcessEnv = process.env): number | null {
  return parseDayRate(env.ESTIMATE_DAY_RATE_AUD);
}

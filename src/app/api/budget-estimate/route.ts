import { getModel } from '@/lib/agent/model';
import { dayRateFromEnv, geminiGenerate, handleBudgetRequest, sharedBudgetLimits } from '@/lib/budget/handler';

// Thin route over estimateBudget (src/lib/budget). Gemini with schema-checked output,
// per-IP and daily limits, and no made-up numbers on failure.
export async function POST(request: Request) {
  const model = await getModel();
  return handleBudgetRequest(request, {
    generate: model ? geminiGenerate(model) : null,
    now: Date.now,
    dayRate: dayRateFromEnv(),
    limit: sharedBudgetLimits(),
  });
}

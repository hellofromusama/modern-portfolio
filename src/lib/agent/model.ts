import { createGoogle } from '@ai-sdk/google';
import type { LanguageModel } from 'ai';
import { getModelId, isProduction } from './config';

/**
 * Gemini Flash through the AI SDK (free tier key from Google AI Studio).
 * Returns null when no key is configured; the route then answers 503.
 * AGENT_LLM=mock selects a scripted model, and only outside production.
 */
export async function getModel(env: NodeJS.ProcessEnv = process.env): Promise<LanguageModel | null> {
  if (env.AGENT_LLM === 'mock' && !isProduction()) {
    const { createScriptedModel } = await import('./mock-model');
    return createScriptedModel();
  }
  const apiKey = env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) return null;
  return createGoogle({ apiKey })(getModelId());
}

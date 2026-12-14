import type { ContentToolName } from '../content-tools';
import { CONTENT_TOOL_PROMPTS } from './content-tools';
import { GUARDRAILS, ROLE, buildGuardrails } from './guardrails';
import { KNOWLEDGE } from './knowledge';

/** With no content tools the prompt is exactly the booking-only prompt. */
export function buildSystemPrompt(contentTools: readonly ContentToolName[] = []): string {
  return [ROLE, KNOWLEDGE, buildGuardrails(contentTools.map((n) => CONTENT_TOOL_PROMPTS[n]))].join('\n\n');
}

export const SYSTEM_PROMPT = buildSystemPrompt();
export { GUARDRAILS, KNOWLEDGE, ROLE };

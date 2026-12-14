import { GUARDRAILS, ROLE } from './guardrails';
import { KNOWLEDGE } from './knowledge';

export function buildSystemPrompt(): string {
  return [ROLE, KNOWLEDGE, GUARDRAILS].join('\n\n');
}

export const SYSTEM_PROMPT = buildSystemPrompt();
export { GUARDRAILS, KNOWLEDGE, ROLE };

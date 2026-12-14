import { handleAgentRequest } from '@/lib/agent/handler';
import { defaultRuntime } from '@/lib/agent/runtime';

// Streaming chat endpoint for the portfolio assistant. See docs/portfolio-agent.md.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: Request) {
  return handleAgentRequest(req, defaultRuntime());
}

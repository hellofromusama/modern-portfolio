import { handleVoiceTool, defaultVoiceRuntime } from '@/lib/agent/voice/handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return handleVoiceTool(req, defaultVoiceRuntime());
}

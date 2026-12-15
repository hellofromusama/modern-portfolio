import { handleVoiceToken, defaultVoiceRuntime } from '@/lib/agent/voice/handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return handleVoiceToken(req, defaultVoiceRuntime());
}

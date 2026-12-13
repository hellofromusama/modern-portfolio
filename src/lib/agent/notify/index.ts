import { ConsoleNotifier } from './console';
import { createSmtpNotifier } from './smtp';
import type { OwnerNotifier } from './types';

/**
 * AGENT_NOTIFY_ADAPTER = console | smtp. Default: console in dev, smtp in production.
 * The console adapter prints the confirm link, so it is refused in production.
 */
export function getOwnerNotifier(env: NodeJS.ProcessEnv = process.env): OwnerNotifier {
  const production = env.NODE_ENV === 'production';
  const requested = env.AGENT_NOTIFY_ADAPTER || (production ? 'smtp' : 'console');
  if (requested === 'smtp') return createSmtpNotifier(env);
  if (requested === 'console') {
    if (production) throw new Error('console notifier is not allowed in production');
    return new ConsoleNotifier();
  }
  throw new Error(`unknown AGENT_NOTIFY_ADAPTER: ${requested}`);
}

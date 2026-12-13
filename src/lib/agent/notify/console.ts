import type { OwnerMessage, OwnerNotifier } from './types';

/**
 * Local-dev notifier: prints the owner message to the server console.
 * The confirm link is the whole point of this adapter, so it is printed.
 * Refused in production (see notify/index.ts).
 */
export class ConsoleNotifier implements OwnerNotifier {
  readonly kind = 'console' as const;

  async notifyOwner(message: OwnerMessage): Promise<void> {
    console.log(`[agent:notify:console] ${message.subject}\n${message.text}`);
  }
}

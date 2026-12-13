// The notifier has no recipient parameter by design. Whatever the adapter,
// the only address it can ever reach is the owner's, read from env inside the
// adapter. Visitors and model output cannot choose where a message goes.

export interface OwnerMessage {
  subject: string;
  text: string;
  html: string;
}

export interface OwnerNotifier {
  readonly kind: 'console' | 'smtp';
  notifyOwner(message: OwnerMessage): Promise<void>;
}

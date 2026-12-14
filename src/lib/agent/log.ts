// Structured logging with no personal data. Only an event name and a small
// allow-list of non-identifying fields (counts, status codes, adapter kinds)
// are ever written. Visitor names, emails, topics, message text and IP
// addresses must never be passed in here.

type SafeValue = string | number | boolean;

export function agentLog(event: string, fields: Record<string, SafeValue> = {}): void {
  const safe: Record<string, SafeValue> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'number' || typeof v === 'boolean') safe[k] = v;
    else if (typeof v === 'string' && v.length <= 32 && /^[\w.-]+$/.test(v)) safe[k] = v;
  }
  console.log(`[agent] ${event} ${JSON.stringify(safe)}`);
}

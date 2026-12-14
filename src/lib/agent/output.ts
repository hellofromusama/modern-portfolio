// Defence in depth for model output. The client also renders replies as plain
// text, so markup could not execute anyway. The real protection against leaks
// is that secrets are never placed in the prompt or tool results.

const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g, // Google API keys
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b[0-9a-f]{40,}\b/gi, // long hex (HMAC secrets, hashes)
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, // JWT-shaped
];

export function sanitizeModelText(text: string): string {
  let out = text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[<>]/g, '');
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[removed]');
  return out;
}

/** Apply sanitizeModelText to every text delta of a UI message stream. */
export function sanitizeUiStream<T extends { type: string }>(): TransformStream<T, T> {
  return new TransformStream<T, T>({
    transform(chunk, controller) {
      const c = chunk as T & { delta?: unknown };
      if (c.type === 'text-delta' && typeof c.delta === 'string') {
        controller.enqueue({ ...c, delta: sanitizeModelText(c.delta) });
      } else {
        controller.enqueue(chunk);
      }
    },
  });
}

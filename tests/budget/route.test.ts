import { describe, expect, it, vi } from 'vitest';
import { handleBudgetRequest, type BudgetHandlerDeps } from '@/lib/budget/handler';
import { createBudgetLimits } from '@/lib/budget/limits';
import { VALID } from './fixtures';

const post = (body: unknown, ip = '9.9.9.9') =>
  new Request('http://localhost/api/budget-estimate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

function deps(over: Partial<BudgetHandlerDeps> = {}): BudgetHandlerDeps {
  return {
    generate: vi.fn(async () => structuredClone(VALID)),
    now: () => 1_800_000_000_000,
    dayRate: null,
    limit: createBudgetLimits(),
    ...over,
  };
}

const MONEY = /\$|A\$|AUD|price is/i;

describe('POST /api/budget-estimate (stub model)', () => {
  it('answers the page shape with an effort estimate and no money when no rate is set', async () => {
    const res = await handleBudgetRequest(post({ userMessage: 'A landing page', conversationHistory: [] }), deps());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(typeof data.response).toBe('string');
    expect(data.response).toContain('2 to 4 person-weeks');
    expect(data.response).toContain('href="/contact"');
    expect(data.response).not.toMatch(MONEY);
    expect(data.estimate.price).toBeNull();
  });

  it('shows an indicative price range when the rate is set', async () => {
    const res = await handleBudgetRequest(post({ userMessage: 'A landing page' }), deps({ dayRate: 1000 }));
    const data = await res.json();
    expect(data.estimate.price).toMatchObject({ low: 10000, high: 20000 });
    expect(data.response).toContain('A$10,000 to A$20,000');
    expect(data.response).toContain('Indicative, not a quote.');
  });

  it('accepts the structured input shape', async () => {
    const res = await handleBudgetRequest(
      post({ description: 'Shop', projectType: 'ecommerce', features: ['payments'], timeline: '3 months' }),
      deps(),
    );
    expect(res.status).toBe(200);
  });

  it('escapes HTML from the model', async () => {
    const generate = vi.fn(async () => ({ ...VALID, summary: '<img src=x onerror=alert(1)>' }));
    const data = await (await handleBudgetRequest(post({ userMessage: 'x' }), deps({ generate }))).json();
    expect(data.response).not.toContain('<img');
    expect(data.response).toContain('&lt;img');
  });

  it('malformed model output gives 502 with an honest message and no numbers', async () => {
    const res = await handleBudgetRequest(post({ userMessage: 'x' }), deps({ generate: async () => ({ bad: 1 }) }));
    expect(res.status).toBe(502);
    const data = await res.json();
    expect(data.error).toBe('model_failed');
    expect(data.estimate).toBeUndefined();
    expect(data.response).toContain('href="/contact"');
    expect(data.response).not.toMatch(/\d+ to \d+/);
  });

  it('no model configured gives 503 and never calls anything', async () => {
    const res = await handleBudgetRequest(post({ userMessage: 'x' }), deps({ generate: null }));
    expect(res.status).toBe(503);
  });

  it.each([
    ['not JSON', '{oops'],
    ['empty message', { userMessage: '' }],
    ['too long', { userMessage: 'x'.repeat(2001) }],
    ['oversized body', { userMessage: 'x', pad: 'y'.repeat(20_000) }],
  ])('bad input (%s) gives 400', async (_l, body) => {
    const d = deps();
    const res = await handleBudgetRequest(post(body), d);
    expect(res.status).toBe(400);
    expect(d.generate).not.toHaveBeenCalled();
  });

  it('answers 429 with Retry-After after the per-IP cap', async () => {
    const d = deps({ limit: createBudgetLimits({ limit: 5, windowMs: 3_600_000 }, { limit: 150, windowMs: 86_400_000 }) });
    for (let i = 0; i < 5; i++) expect((await handleBudgetRequest(post({ userMessage: 'app' }), d)).status).toBe(200);
    const res = await handleBudgetRequest(post({ userMessage: 'app' }), d);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    const data = await res.json();
    expect(data.response).toMatch(/try again later/i);
  });
});

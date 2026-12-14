import { describe, expect, it } from 'vitest';
import { stopAfterSlots } from '@/lib/agent/stop';

type Step = { toolResults?: Array<{ toolName: string; output: unknown }> };
const run = (steps: Step[]) => stopAfterSlots({ steps } as unknown as Parameters<typeof stopAfterSlots>[0]);

describe('stopAfterSlots', () => {
  it('stops when get_free_slots returned slots', async () => {
    expect(await run([{ toolResults: [{ toolName: 'get_free_slots', output: { status: 'ok', slots: [{ start: 'x', label: 'y' }] } }] }])).toBe(true);
  });

  it('keeps going when the slot list is empty, so the model can explain', async () => {
    expect(await run([{ toolResults: [{ toolName: 'get_free_slots', output: { status: 'ok', slots: [] } }] }])).toBe(false);
  });

  it('keeps going on an error result', async () => {
    expect(await run([{ toolResults: [{ toolName: 'get_free_slots', output: { status: 'error', code: 'calendar_unavailable' } }] }])).toBe(false);
  });

  it('keeps going after request_booking, so the model confirms the request', async () => {
    expect(await run([{ toolResults: [{ toolName: 'request_booking', output: { status: 'pending' } }] }])).toBe(false);
  });

  it('keeps going when the last step has no tool results', async () => {
    expect(await run([{}])).toBe(false);
    expect(await run([])).toBe(false);
  });

  it('only looks at the last step', async () => {
    expect(
      await run([
        { toolResults: [{ toolName: 'get_free_slots', output: { slots: [{ start: 'x', label: 'y' }] } }] },
        { toolResults: [{ toolName: 'request_booking', output: { status: 'pending' } }] },
      ]),
    ).toBe(false);
  });
});

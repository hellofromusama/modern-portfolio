import type { StopCondition, ToolSet } from 'ai';

type ToolResultLike = { toolName?: string; output?: unknown };

/**
 * Stop the model loop once get_free_slots has returned real slots.
 * The chat UI draws the slots as tappable chips under a "Pick a time" title,
 * so a second model call that writes one more sentence only adds latency.
 * An empty list or an error does not stop the loop: the model must explain it.
 */
export const stopAfterSlots: StopCondition<ToolSet> = ({ steps }) => {
  const last = steps[steps.length - 1] as { toolResults?: ToolResultLike[] } | undefined;
  const results = last?.toolResults;
  if (!results) return false;
  return results.some((r) => {
    if (r.toolName !== 'get_free_slots') return false;
    const slots = (r.output as { slots?: unknown } | null | undefined)?.slots;
    return Array.isArray(slots) && slots.length > 0;
  });
};

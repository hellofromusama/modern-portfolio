import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockCalendar } from '@/lib/agent/calendar/mock';
import { CONTENT_TOOL_NAMES, getEnabledContentTools, parseEnabledContentTools } from '@/lib/agent/content-tools';
import { handleAgentRequest } from '@/lib/agent/handler';
import { SYSTEM_PROMPT, buildSystemPrompt } from '@/lib/agent/prompt';
import { createScriptedModel } from '@/lib/agent/mock-model';
import { SECRET } from './helpers';
import { chat, makeRuntime, scriptedModel, text, toolCall, userMsg } from './runtime-helpers';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_AGENT_ENABLED', 'true');
  vi.stubEnv('AGENT_CONFIRM_SECRET', SECRET);
  vi.stubEnv('AGENT_PUBLIC_BASE_URL', 'https://portfolio.example.test');
  resetMockCalendar();
});
afterEach(() => vi.unstubAllEnvs());

async function toolsSent(envValue: string | undefined) {
  if (envValue === undefined) vi.stubEnv('AGENT_TOOLS_ENABLED', undefined as unknown as string);
  else vi.stubEnv('AGENT_TOOLS_ENABLED', envValue);
  const model = scriptedModel([text('ok')]);
  const { runtime } = makeRuntime(model);
  await (await handleAgentRequest(chat([userMsg('hello')]), runtime)).text();
  const call = model.doStreamCalls[0];
  const system = call.prompt.find((m: { role: string }) => m.role === 'system')?.content as string;
  return { names: (call.tools ?? []).map((t: { name: string }) => t.name).sort(), system };
}

describe('AGENT_TOOLS_ENABLED', () => {
  it('parses strictly: unset or empty is none, unknown names and case variants are ignored', () => {
    expect(parseEnabledContentTools(undefined)).toEqual([]);
    expect(parseEnabledContentTools('')).toEqual([]);
    expect(parseEnabledContentTools(' , ,')).toEqual([]);
    expect(parseEnabledContentTools('resume_link, skills_overview')).toEqual(['skills_overview', 'resume_link']);
    expect(parseEnabledContentTools('resume_link,RESUME_LINK,shell,get_free_slots,resume_link')).toEqual(['resume_link']);
    expect(getEnabledContentTools({ AGENT_TOOLS_ENABLED: CONTENT_TOOL_NAMES.join(',') } as unknown as NodeJS.ProcessEnv)).toEqual([...CONTENT_TOOL_NAMES]);
  });

  it('unset means only the two booking tools and the booking-only prompt', async () => {
    for (const v of [undefined, '', 'nonsense']) {
      const { names, system } = await toolsSent(v);
      expect(names).toEqual(['get_free_slots', 'request_booking']);
      expect(system).toBe(SYSTEM_PROMPT);
      for (const n of CONTENT_TOOL_NAMES) expect(system).not.toContain(n);
    }
  });

  it('a list enables exactly those tools, and the prompt names only them', async () => {
    const { names, system } = await toolsSent('project_explainer,resume_link,bogus');
    expect(names).toEqual(['get_free_slots', 'project_explainer', 'request_booking', 'resume_link']);
    expect(system).toContain('project_explainer:');
    expect(system).toContain('resume_link:');
    expect(system).toContain('You have exactly these tools: get_free_slots, request_booking, project_explainer, resume_link.');
    for (const n of CONTENT_TOOL_NAMES.filter((x) => x !== 'project_explainer' && x !== 'resume_link')) expect(system).not.toContain(n);
    expect(system).not.toContain('bogus');
  });

  it('prompt text for a tool appears only when it is on', () => {
    expect(buildSystemPrompt()).toBe(SYSTEM_PROMPT);
    expect(SYSTEM_PROMPT).toContain('exactly two tools: get_free_slots and request_booking');
    for (const n of CONTENT_TOOL_NAMES) {
      const on = buildSystemPrompt([n]);
      expect(on).toContain(`- ${n}:`);
      for (const other of CONTENT_TOOL_NAMES.filter((x) => x !== n)) expect(on).not.toContain(other);
      expect(on).not.toMatch(/—/);
    }
    expect(buildSystemPrompt([...CONTENT_TOOL_NAMES]).length).toBeLessThan(8000);
  });
});

describe('handler with a content tool', () => {
  it('runs project_explainer through the scripted model and streams the card data', async () => {
    vi.stubEnv('AGENT_TOOLS_ENABLED', 'project_explainer');
    const model = scriptedModel([toolCall('project_explainer', { project: 'kashmir' }), text('Here is that project.')]);
    const { runtime, notifier } = makeRuntime(model);
    const body = await (await handleAgentRequest(chat([userMsg('tell me about kashmir')]), runtime)).text();
    expect(body).toContain('tool-output-available');
    expect(body).toContain('Fund for Azad Kashmir');
    expect(body).toContain('Here is that project.'); // no early stop: the model adds one sentence
    expect(model.doStreamCalls).toHaveLength(2);
    expect(notifier.messages).toHaveLength(0);
  });

  it('a tool that is off cannot be run even if the model calls it', async () => {
    vi.stubEnv('AGENT_TOOLS_ENABLED', '');
    const model = scriptedModel([toolCall('resume_link', {}), text('done')]);
    const { runtime } = makeRuntime(model);
    const body = await (await handleAgentRequest(chat([userMsg('resume')]), runtime)).text();
    expect(body).not.toContain('Usama-Javed-Resume.pdf');
  });

  it('the dev mock model calls each enabled tool by keyword', async () => {
    vi.stubEnv('AGENT_TOOLS_ENABLED', CONTENT_TOOL_NAMES.join(','));
    const cases: Array<[string, string]> = [
      ['tell me about project kashmir', 'Fund for Azad Kashmir'],
      ['what skills', 'LLM Engineering'],
      ['show the timeline', 'undated'],
      ['resume please', '/Usama-Javed-Resume.pdf'],
      ['next availability', 'free_in_next_7_days'],
      ['how are you built', 'Gemini'],
    ];
    for (const [q, expected] of cases) {
      const { runtime } = makeRuntime(createScriptedModel());
      const body = await (await handleAgentRequest(chat([userMsg(q)]), runtime)).text();
      expect(body, q).toContain(expected);
    }
  });
});

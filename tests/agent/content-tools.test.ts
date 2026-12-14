import { describe, expect, it } from 'vitest';
import { projectList } from '@/content/projects';
import { skills } from '@/content/skills';
import type { Project } from '@/content/types';
import { MockCalendar } from '@/lib/agent/calendar/mock';
import {
  ARCHITECTURE_POINTS,
  CONTENT_TOOL_NAMES,
  createContentTools,
  explainProject,
  findProject,
  nextAvailability,
  projectTimeline,
  resumeLink,
  skillsOverview,
  timelineDate,
  architectureSummary,
} from '@/lib/agent/content-tools';
import { execute, toolDeps } from './helpers';

// Anything a tool must never output: contact details, credentials, work rights,
// pay, years of experience, employer names that appear on project cards.
const FORBIDDEN: RegExp[] = [
  /@/,
  /[\w.+-]+@[\w-]+\.[\w.]+/,
  /\+?\d[\d\s()-]{7,}\d/,
  /certif/i,
  /\bvisa\b/i,
  /salary/i,
  /\brates?\b/i,
  /\b\d+\+?\s*(years?|yrs)\b/i,
  /years? of experience/i,
  /date of birth|\bborn\b/i,
  /—/,
  /lakestone|\besia\b/i,
];

function expectClean(output: unknown) {
  // ISO timestamps and day keys would trip the phone pattern; they are checked elsewhere.
  const text = JSON.stringify(output).replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, 'DATE');
  for (const re of FORBIDDEN) expect(text, `matched ${re}`).not.toMatch(re);
}

const card = (id: string, title: string, timeline: string, extra: Partial<Project> = {}): Project => ({
  id,
  title,
  subtitle: 's',
  description: `${title} description.`,
  longDescription: 'long',
  tech: [],
  category: 'c',
  timeline,
  team: 'Engineer at Some Employer',
  features: [],
  challenges: [],
  results: [],
  gradient: 'g',
  ...extra,
});

const fixture: Project[] = [
  card('alpha-tool', 'Alpha Tool \u2014 Concept', 'March 2025', { description: 'Does alpha things \u2014 well.', tech: ['@scope/TypeScript'] }),
  card('beta-service', 'Beta Service', '2 months', { tech: ['Go'] }),
  card('gamma', 'Gamma', '2026'),
];

describe('project_explainer', () => {
  it('returns only the public card fields, never the team line', () => {
    const out = explainProject('alpha-tool', fixture);
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(out.project).toEqual({
      title: 'Alpha Tool - Concept',
      status: 'March 2025',
      description: 'Does alpha things - well.',
      tech: ['scope/TypeScript'],
    });
    expect(JSON.stringify(out)).not.toContain('Employer');
  });

  it('matches fuzzily by id, title fragment and words', () => {
    expect(findProject('Beta Service', fixture)?.id).toBe('beta-service');
    expect(findProject('beta', fixture)?.id).toBe('beta-service');
    expect(findProject('the alpha project', fixture)?.id).toBe('alpha-tool');
    expect(findProject('ALPHA_TOOL', fixture)?.id).toBe('alpha-tool');
    // Real list
    expect(findProject('e-signature')?.id).toBe('lakestone-esign');
    expect(findProject('kashmir')?.id).toBe('kashmir-fund');
    expect(findProject('voice booking agent')?.id).toBe('voice-ai-agent');
    expect(findProject('mcp netsuite bridge')?.id).toBe('mcp-netsuite-ollama-bridge');
  });

  it('returns the list of names for an unknown project', () => {
    expect(explainProject('quantum toaster', fixture)).toEqual({
      status: 'not_found',
      projects: ['Alpha Tool - Concept', 'Beta Service', 'Gamma'],
    });
    expect(explainProject('   ', fixture).status).toBe('not_found');
  });

  it('never outputs anything forbidden for any real project', () => {
    for (const p of projectList) expectClean(explainProject(p.id));
    expectClean(explainProject('nothing like this'));
  });

  it('rejects bad input through the tool', async () => {
    const { deps } = toolDeps();
    const t = createContentTools(deps, ['project_explainer']).project_explainer;
    expect(await execute(t, { project: '' })).toEqual({ status: 'rejected', code: 'invalid_input' });
    expect(await execute(t, { project: 'x'.repeat(101) })).toEqual({ status: 'rejected', code: 'invalid_input' });
    expect(await execute<{ status: string }>(t, { project: 'kashmir' })).toMatchObject({ status: 'ok' });
  });
});

describe('skills_overview', () => {
  it('returns the site groups exactly, with no ratings or years', () => {
    const out = skillsOverview();
    expect(out.groups).toEqual(skills.map((g) => ({ title: g.title, items: g.items })));
    for (const g of out.groups) expect(Object.keys(g).sort()).toEqual(['items', 'title']);
    expectClean(out);
  });
});

describe('project_timeline', () => {
  it('reads only explicit years from the timeline text', () => {
    expect(timelineDate('March 2025')).toEqual({ sort: 2025 * 12 + 2, label: 'March 2025' });
    expect(timelineDate('2026')?.label).toBe('2026');
    expect(timelineDate('2 months')).toBeNull();
    expect(timelineDate('Live in production')).toBeNull();
    expect(timelineDate('v1.2, in production')).toBeNull();
  });

  it('orders dated items newest first and puts the rest in undated', () => {
    const out = projectTimeline(fixture);
    expect(out.dated.map((d) => d.title)).toEqual(['Gamma', 'Alpha Tool - Concept']);
    expect(out.dated[0]).toEqual({ title: 'Gamma', when: '2026', status: '2026' });
    expect(out.undated).toEqual([{ title: 'Beta Service', status: '2 months' }]);
  });

  it('invents no dates for the real list and stays clean', () => {
    const out = projectTimeline();
    expect(out.dated.length + out.undated.length).toBe(projectList.length);
    for (const d of out.dated) expect(projectList.some((p) => p.timeline.includes(d.when))).toBe(true);
    expectClean(out);
  });
});

describe('resume_link', () => {
  it('returns the public resume path and label only', () => {
    expect(resumeLink()).toEqual({ status: 'ok', path: '/Usama-Javed-Resume.pdf', label: 'Download resume' });
    expectClean(resumeLink());
  });
});

describe('next_availability', () => {
  it('gives the earliest slot, a 7-day count and at most 3 days', async () => {
    const { deps } = toolDeps();
    const out = await nextAvailability(deps);
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(Object.keys(out).sort()).toEqual(['earliest', 'free_in_next_7_days', 'next_days', 'slot_minutes', 'status', 'timezone']);
    expect(out.next_days).toHaveLength(3);
    expect(new Set(out.next_days.map((d) => d.date)).size).toBe(3);
    expect(out.free_in_next_7_days).toBeGreaterThan(0);
    expectClean(out);
  });

  it('counts only slots within 7 days and skips busy time', async () => {
    // NOW is Mon 14 Dec 08:00 Perth, 12h notice. 7 days ends Mon 21 Dec 08:00 Perth,
    // so Tue to Fri count: 4 days x 16 half-hour slots from 09:00 to 17:00.
    const { deps: free } = toolDeps({ calendar: { kind: 'mock', getBusy: async () => [] } });
    const all = await nextAvailability(free);
    expect(all.status === 'ok' && all.earliest?.start).toBe('2026-12-15T01:00:00.000Z');
    expect(all.status === 'ok' && all.free_in_next_7_days).toBe(64);
    const { deps: busy } = toolDeps({
      calendar: { kind: 'mock', getBusy: async () => [{ start: '2026-12-15T00:00:00.000Z', end: '2026-12-15T10:00:00.000Z' }] },
    });
    const out = await nextAvailability(busy);
    expect(out.status === 'ok' && out.earliest?.start).toBe('2026-12-16T01:00:00.000Z');
    expect(out.status === 'ok' && out.free_in_next_7_days).toBe(48);
  });

  it('returns an error code when the calendar fails', async () => {
    const { deps } = toolDeps({
      calendar: {
        kind: 'mock',
        getBusy: async () => {
          throw new Error('down');
        },
      },
    });
    expect(await nextAvailability(deps)).toEqual({ status: 'error', code: 'calendar_unavailable' });
  });

  it('runs through the tool with the mock calendar', async () => {
    const { deps } = toolDeps({ calendar: new MockCalendar() });
    const t = createContentTools(deps, ['next_availability']).next_availability;
    expect(await execute<{ status: string }>(t, {})).toMatchObject({ status: 'ok' });
  });
});

describe('architecture_explainer', () => {
  it('returns the fixed list, with no secrets, env names or contact details', () => {
    const out = architectureSummary();
    expect(out.points).toEqual([...ARCHITECTURE_POINTS]);
    const text = out.points.join(' ');
    expect(text).not.toMatch(/[A-Z]{3,}_[A-Z_]+/);
    expect(text).not.toMatch(/AIza|secret|\bkeys?\b|token|password/i);
    for (const fact of ['Next.js', 'Vercel', 'Gemini', 'AI SDK', 'confirms every booking by email', 'sends the invitation', 'off by default', 'plain text'])
      expect(text).toContain(fact);
    expectClean(out);
  });
});

describe('createContentTools', () => {
  it('creates only the named tools', () => {
    const { deps } = toolDeps();
    expect(Object.keys(createContentTools(deps, []))).toEqual([]);
    expect(Object.keys(createContentTools(deps, ['resume_link', 'skills_overview'])).sort()).toEqual(['resume_link', 'skills_overview']);
    expect(Object.keys(createContentTools(deps, CONTENT_TOOL_NAMES)).sort()).toEqual([...CONTENT_TOOL_NAMES].sort());
  });
});

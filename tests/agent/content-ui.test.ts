import { describe, expect, it } from 'vitest';
import { architectureSummary, explainProject, projectTimeline, resumeLink, skillsOverview } from '@/lib/agent/content-tools';
import {
  readArchitecture,
  readAvailability,
  readProject,
  readProjectNames,
  readResume,
  readSkillGroups,
  readTimeline,
} from '@/lib/agent/content-ui';

describe('content card readers', () => {
  it('read real tool outputs', () => {
    expect(readProject(explainProject('kashmir'))?.title).toBe('Fund for Azad Kashmir');
    expect(readProjectNames(explainProject('zzz')).length).toBeGreaterThan(5);
    expect(readSkillGroups(skillsOverview()).length).toBe(skillsOverview().groups.length);
    expect(readTimeline(projectTimeline())?.undated.length).toBeGreaterThan(0);
    expect(readResume(resumeLink())).toEqual({ path: '/Usama-Javed-Resume.pdf', label: 'Download resume' });
    expect(readArchitecture(architectureSummary()).length).toBeGreaterThan(3);
    expect(
      readAvailability({ status: 'ok', earliest: { start: 'x', label: 'Tue 15 Dec' }, free_in_next_7_days: 3, next_days: [1, 2, 3, 4].map((i) => ({ label: `d${i}` })) }),
    ).toEqual({ earliest: 'Tue 15 Dec', freeInNext7Days: 3, days: ['d1', 'd2', 'd3'] });
  });

  it('reject bad shapes and outside links', () => {
    for (const bad of [undefined, null, 'x', { status: 'error' }]) {
      expect(readProject(bad)).toBeNull();
      expect(readProjectNames(bad)).toEqual([]);
      expect(readSkillGroups(bad)).toEqual([]);
      expect(readTimeline(bad)).toBeNull();
      expect(readResume(bad)).toBeNull();
      expect(readAvailability(bad)).toBeNull();
      expect(readArchitecture(bad)).toEqual([]);
    }
    expect(readResume({ status: 'ok', path: 'https://evil.example/x.pdf', label: 'x' })).toBeNull();
    expect(readResume({ status: 'ok', path: 'javascript:alert(1)', label: 'x' })).toBeNull();
    expect(readProject({ status: 'ok', project: { title: 't', status: 's' } })).toBeNull();
  });
});

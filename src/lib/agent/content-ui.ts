// Pure readers for the content tool results, used by the chat widget.
// Each one returns null unless the output has the expected shape, so a card is
// drawn only from a well-formed tool result. Display only: React escapes all text.

const isStr = (v: unknown): v is string => typeof v === 'string';
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isStr) : []);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null);

export interface UiProject {
  title: string;
  status: string;
  description: string;
  tech: string[];
}

export function readProject(output: unknown): UiProject | null {
  const o = obj(output);
  const p = obj(o?.project);
  if (o?.status !== 'ok' || !p) return null;
  if (![p.title, p.status, p.description].every(isStr)) return null;
  return { title: p.title as string, status: p.status as string, description: p.description as string, tech: strList(p.tech) };
}

/** Project names returned when no project matched. */
export function readProjectNames(output: unknown): string[] {
  const o = obj(output);
  return o?.status === 'not_found' ? strList(o.projects) : [];
}

export interface UiSkillGroup {
  title: string;
  items: string[];
}

export function readSkillGroups(output: unknown): UiSkillGroup[] {
  const o = obj(output);
  if (o?.status !== 'ok' || !Array.isArray(o.groups)) return [];
  return o.groups
    .map(obj)
    .filter((g): g is Record<string, unknown> => !!g && isStr(g.title))
    .map((g) => ({ title: g.title as string, items: strList(g.items) }));
}

export interface UiTimeline {
  dated: Array<{ title: string; when: string; status: string }>;
  undated: Array<{ title: string; status: string }>;
}

export function readTimeline(output: unknown): UiTimeline | null {
  const o = obj(output);
  if (o?.status !== 'ok' || !Array.isArray(o.dated) || !Array.isArray(o.undated)) return null;
  const dated = o.dated.map(obj).filter((x): x is Record<string, unknown> => !!x && isStr(x.title) && isStr(x.when) && isStr(x.status));
  const undated = o.undated.map(obj).filter((x): x is Record<string, unknown> => !!x && isStr(x.title) && isStr(x.status));
  return {
    dated: dated.map((x) => ({ title: x.title as string, when: x.when as string, status: x.status as string })),
    undated: undated.map((x) => ({ title: x.title as string, status: x.status as string })),
  };
}

export function readResume(output: unknown): { path: string; label: string } | null {
  const o = obj(output);
  if (o?.status !== 'ok' || !isStr(o.path) || !isStr(o.label)) return null;
  // Only a same-site PDF path, never an outside URL.
  if (!/^\/[A-Za-z0-9._-]+\.pdf$/.test(o.path)) return null;
  return { path: o.path, label: o.label };
}

export interface UiAvailability {
  earliest: string | null;
  freeInNext7Days: number;
  days: string[];
}

export function readAvailability(output: unknown): UiAvailability | null {
  const o = obj(output);
  if (o?.status !== 'ok' || typeof o.free_in_next_7_days !== 'number') return null;
  const earliest = obj(o.earliest);
  return {
    earliest: earliest && isStr(earliest.label) ? earliest.label : null,
    freeInNext7Days: o.free_in_next_7_days,
    days: (Array.isArray(o.next_days) ? o.next_days : [])
      .map(obj)
      .filter((d): d is Record<string, unknown> => !!d && isStr(d.label))
      .map((d) => d.label as string)
      .slice(0, 3),
  };
}

export function readArchitecture(output: unknown): string[] {
  const o = obj(output);
  return o?.status === 'ok' ? strList(o.points) : [];
}

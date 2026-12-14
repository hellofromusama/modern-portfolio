import { tool } from 'ai';
import { z } from 'zod';
import { projectList } from '@/content/projects';
import { skills } from '@/content/skills';
import type { Project } from '@/content/types';
import { groupSlotsByDay } from './chat-ui';
import { LIMITS, OWNER_TIMEZONE } from './config';
import { agentLog } from './log';
import { loadSlots, type AgentToolDeps } from './tools';

// Read-only content tools. Every fact comes from the site's own content files
// (src/content/*) or from this repository. No network, no file reads, no email,
// no calendar write. next_availability is the only one that reads anything at
// runtime, and it uses the same free-busy read as get_free_slots.
//
// Each tool is off unless its name is listed in AGENT_TOOLS_ENABLED.
// Left out on purpose (they would need invented content): tech comparison,
// reading list, and a skill matrix with levels.

export const CONTENT_TOOL_NAMES = [
  'project_explainer',
  'skills_overview',
  'project_timeline',
  'resume_link',
  'next_availability',
  'architecture_explainer',
] as const;

export type ContentToolName = (typeof CONTENT_TOOL_NAMES)[number];

/** Strict parse of a comma list. Unknown names, blanks and case variants are ignored. */
export function parseEnabledContentTools(raw: string | undefined): ContentToolName[] {
  if (!raw) return [];
  const wanted = new Set(raw.split(',').map((s) => s.trim()));
  return CONTENT_TOOL_NAMES.filter((name) => wanted.has(name));
}

export function getEnabledContentTools(env: NodeJS.ProcessEnv = process.env): ContentToolName[] {
  return parseEnabledContentTools(env.AGENT_TOOLS_ENABLED);
}

// ---------- project_explainer ----------

/** Plain dash instead of an em dash, so no tool output shows one. */
const plain = (s: string) => s.replace(/\s*—\s*/g, ' - ');

export interface ProjectCard {
  title: string;
  status: string;
  description: string;
  tech: string[];
}

/**
 * The public card fields only. Left out on purpose: the card's `team` line and
 * the project id (and so its page URL), because on some cards they name an employer.
 * An npm scope "@" is dropped from tech names so no output carries an "@".
 */
export function toProjectCard(p: Project): ProjectCard {
  return {
    title: plain(p.title),
    status: plain(p.timeline),
    description: plain(p.description),
    tech: p.tech.map((t) => t.replace(/^@/, '')),
  };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const STOP = new Set(['the', 'a', 'an', 'for', 'and', 'of', 'project', 'concept', 'app', 'platform', 'about', 'tell', 'me', 'your']);
const words = (s: string) => norm(s).split(' ').filter((w) => w.length > 1 && !STOP.has(w));

/** Fuzzy lookup over the real project list: id, then title, then word overlap. */
export function findProject(query: string, list: Project[] = projectList): Project | undefined {
  const q = norm(query);
  if (!q) return undefined;
  const byId = list.find((p) => norm(p.id) === q);
  if (byId) return byId;
  const byTitle = list.find((p) => norm(p.title) === q || norm(p.title).includes(q));
  if (byTitle) return byTitle;
  const qWords = words(query);
  if (qWords.length === 0) return undefined;
  let best: { p: Project; score: number } | undefined;
  for (const p of list) {
    const hay = [...new Set([...words(p.title), ...words(p.id)])];
    const hits = qWords.filter((w) => hay.some((h) => h === w || (Math.min(h.length, w.length) > 3 && (h.startsWith(w) || w.startsWith(h))))).length;
    const score = hits / qWords.length;
    if (hits > 0 && (!best || score > best.score)) best = { p, score };
  }
  return best && best.score >= 0.5 ? best.p : undefined;
}

export function explainProject(query: string, list: Project[] = projectList) {
  const p = findProject(query, list);
  if (!p) {
    return { status: 'not_found' as const, projects: list.map((x) => plain(x.title)) };
  }
  return { status: 'ok' as const, project: toProjectCard(p) };
}

// ---------- skills_overview ----------

export function skillsOverview() {
  return {
    status: 'ok' as const,
    groups: skills.map((g) => ({ title: g.title, items: [...g.items] })),
  };
}

// ---------- project_timeline ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A sortable date from the card's timeline text, or null. Only an explicit
 * year (optionally with a month) counts. Durations like "2 months" are not dates.
 */
export function timelineDate(text: string): { sort: number; label: string } | null {
  const m = /\b(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+)?((?:19|20)\d{2})\b/i.exec(text);
  if (!m) return null;
  const year = Number(m[2]);
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : 0;
  return { sort: year * 12 + month, label: m[0] };
}

export function projectTimeline(list: Project[] = projectList) {
  const dated: Array<{ title: string; when: string; status: string; sort: number }> = [];
  const undated: Array<{ title: string; status: string }> = [];
  for (const p of list) {
    const d = timelineDate(p.timeline);
    if (d) dated.push({ title: plain(p.title), when: d.label, status: plain(p.timeline), sort: d.sort });
    else undated.push({ title: plain(p.title), status: plain(p.timeline) });
  }
  // Newest first.
  dated.sort((a, b) => b.sort - a.sort);
  return {
    status: 'ok' as const,
    dated: dated.map(({ title, when, status }) => ({ title, when, status })),
    undated,
  };
}

// ---------- resume_link ----------

/** The same public file the home page, navigation and footer link to. */
export const RESUME_PATH = '/Usama-Javed-Resume.pdf';

export function resumeLink() {
  return { status: 'ok' as const, path: RESUME_PATH, label: 'Download resume' };
}

// ---------- next_availability ----------

const DAY_MS = 86_400_000;

export async function nextAvailability(deps: AgentToolDeps) {
  const now = deps.now ? deps.now() : new Date();
  try {
    const slots = await loadSlots(deps, now);
    const weekEnd = now.getTime() + 7 * DAY_MS;
    const first = slots[0];
    return {
      status: 'ok' as const,
      timezone: OWNER_TIMEZONE,
      slot_minutes: LIMITS.slotMinutes,
      earliest: first ? { start: first.start, label: first.label } : null,
      free_in_next_7_days: slots.filter((s) => Date.parse(s.start) < weekEnd).length,
      next_days: groupSlotsByDay(slots)
        .slice(0, 3)
        .map((d) => ({ date: d.key, label: d.heading })),
    };
  } catch {
    agentLog('calendar_unavailable', { adapter: deps.calendar.kind });
    return { status: 'error' as const, code: 'calendar_unavailable' as const };
  }
}

// ---------- architecture_explainer ----------

// Written from the code in src/lib/agent and src/app/api/agent. Keep it in step.
export const ARCHITECTURE_POINTS: readonly string[] = [
  'A Next.js app on Vercel. The chat calls one API route on the same site.',
  'The model is Google Gemini, called through the Vercel AI SDK.',
  'Two booking tools: one reads free 30-minute slots, one sends a booking request.',
  'Content tools read only what this site already publishes: projects, skills, the resume link and availability.',
  'A booking request is only pending. The owner confirms every booking by email.',
  'After the owner confirms, Google Calendar sends the invitation.',
  'Each visitor has limits on how many messages and booking requests they can send.',
  'Tracing is off by default. When it is on, personal details are redacted first.',
  'Replies are plain text. The cards you see come from tool results, not from the model.',
];

export function architectureSummary() {
  return { status: 'ok' as const, points: [...ARCHITECTURE_POINTS] };
}

// ---------- tool definitions ----------

const emptyInput = z.object({}).strict();
const projectInput = z.object({ project: z.string().trim().min(1).max(100) }).strict();

const ONE_SENTENCE = ' The website shows the result as a card, so reply with one short sentence only.';

function buildAll(deps: AgentToolDeps) {
  return {
    project_explainer: tool({
      description:
        'Show one project from the site: title, status, description and tech. Input a project id or name. ' +
        'If no project matches, it returns the list of project names.' + ONE_SENTENCE,
      inputSchema: projectInput,
      execute: async (input) => {
        const parsed = projectInput.safeParse(input);
        if (!parsed.success) return { status: 'rejected' as const, code: 'invalid_input' as const };
        return explainProject(parsed.data.project);
      },
    }),
    skills_overview: tool({
      description: 'Show the skills listed on the site, grouped by area.' + ONE_SENTENCE,
      inputSchema: emptyInput,
      execute: async () => skillsOverview(),
    }),
    project_timeline: tool({
      description: 'Show the site\'s projects in timeline order, with projects that have no date in an undated list.' + ONE_SENTENCE,
      inputSchema: emptyInput,
      execute: async () => projectTimeline(),
    }),
    resume_link: tool({
      description: 'Give the link to the public resume PDF.' + ONE_SENTENCE,
      inputSchema: emptyInput,
      execute: async () => resumeLink(),
    }),
    next_availability: tool({
      description:
        'Summarise call availability: the earliest free 30-minute slot, how many slots are free in the next 7 days, ' +
        'and the next 3 days that have slots, in Perth time.' + ONE_SENTENCE,
      inputSchema: emptyInput,
      execute: async () => nextAvailability(deps),
    }),
    architecture_explainer: tool({
      description: 'Explain how this assistant is built, as a short fixed list.' + ONE_SENTENCE,
      inputSchema: emptyInput,
      execute: async () => architectureSummary(),
    }),
  };
}

export type ContentTools = Partial<ReturnType<typeof buildAll>>;

/** Only the tools named in `enabled` are created. The booking tools are not here. */
export function createContentTools(deps: AgentToolDeps, enabled: readonly ContentToolName[]): ContentTools {
  const all = buildAll(deps);
  const out: Record<string, unknown> = {};
  for (const name of enabled) out[name] = all[name];
  return out as ContentTools;
}

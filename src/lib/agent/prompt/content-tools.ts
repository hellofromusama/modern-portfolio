import type { ContentToolName } from '../content-tools';

// Prompt line for each content tool. A line is added only when its tool is on.
export const CONTENT_TOOL_PROMPTS: Record<ContentToolName, string> = {
  project_explainer: 'project_explainer: when the visitor asks about one project. Pass the project name or id they used.',
  skills_overview: 'skills_overview: when the visitor asks what skills or technologies the owner works with.',
  project_timeline: 'project_timeline: when the visitor asks for the projects in order or a timeline.',
  resume_link: 'resume_link: when the visitor asks for a resume or CV.',
  next_availability:
    'next_availability: when the visitor asks when the owner is free in general. If they want to pick a time, use get_free_slots instead.',
  architecture_explainer: 'architecture_explainer: when the visitor asks how this assistant is built.',
};

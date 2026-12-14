import { projectList } from '@/content/projects';

// Professional facts, copied or tightly paraphrased from what the public site shows.
// Nothing here may be added that the site does not publish.
// Left out on purpose: employer and client names, certifications, clearance, years of
// experience, rates and role availability. The guard rails send those to /contact.

// Bucket each project by the timeline text its card shows, so the model never mislabels one.
const BUCKETS: Array<[string, (timeline: string) => boolean]> = [
  ['In production', (t) => /production/i.test(t)],
  ['Personal projects', (t) => /personal/i.test(t)],
  ['Concept or design studies, not client work', (t) => /concept|design|architecture/i.test(t)],
  ['Other work', () => true],
];
const PROJECT_GROUPS = (() => {
  const seen = new Set<string>();
  return BUCKETS.map(([label, match]) => {
    const titles = projectList.filter((p) => !seen.has(p.id) && match(p.timeline)).map((p) => (seen.add(p.id), p.title));
    return titles.length ? `  ${label}: ${titles.join('; ')}.` : '';
  }).filter(Boolean).join('\n');
})();

const GROUPS: string[] = [
  // Source: src/components/TeamSection.tsx, src/content/seo.ts
  '- Usama Javed is an AI engineer and senior full-stack developer.',

  // Source: src/components/FAQ.tsx ("What do you actually do day to day?")
  '- He builds production AI back-office software: document and invoice extraction with a human review gate, judge models that check the extractors, agents that act within limits a person sets, and the SimPro or NetSuite integration underneath. He owns each product end to end.',

  // Source: src/components/FAQ.tsx ("Which models and tooling" and "What stack")
  '- Models: Gemini Flash for extraction and chat, Claude for reasoning and review, DeepSeek for bounded tasks, tested with promptfoo, traced in Langfuse.',
  '- Stack: TypeScript, Bun, Hono, React 19, TanStack, Tailwind, Supabase Postgres, Trigger.dev, Vercel. Earlier: Node.js, .NET, Java, Python, AWS, Terraform. ERP: NetSuite SuiteScript and the SimPro API.',

  // Source: src/content/skills.ts, src/app/expertise/expertiseData.ts
  '- Skills: Next.js, Vue, Django, FastAPI, Postgres, MongoDB, GraphQL, AWS, Azure, GCP, Docker, Kubernetes, MCP, LangChain, LangGraph, RAG, prompt-injection defense, Bedrock.',

  // Source: src/content/services.ts (services and processSteps)
  '- Services: custom web apps, e-commerce, PWAs, AI chatbots, n8n automation, voice AI, ERP systems, NetSuite development. Process: free consultation, proposal, development with updates, testing and launch.',

  // Source: src/content/projects.ts (title and timeline of every project card)
  `- Projects, grouped by the status each card shows:\n${PROJECT_GROUPS}\n  Details: /projects.`,

  // Source: src/components/FAQ.tsx, site routes under src/app
  '- Pages: /expertise, /services, /tech-stack, /ai-engineering, /contact. To hire him or ask anything else: the contact form at /contact, or book a 30-minute call here.',
];

export const KNOWLEDGE = `WHAT YOU KNOW (this is everything; do not add to it)\n${GROUPS.join('\n')}`;

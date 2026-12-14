import { z } from 'zod';

// Hard caps for the budget estimator. Input is untrusted visitor text.
export const BUDGET_LIMITS = {
  maxDescriptionChars: 2000,
  maxTypeChars: 80,
  maxFeatures: 15,
  maxFeatureChars: 120,
  maxTimelineChars: 120,
  maxBodyBytes: 16 * 1024,
  maxOutputTokens: 1500,
  requestTimeoutMs: 30_000,
  perIp: { limit: 5, windowMs: 60 * 60 * 1000 },
  globalDaily: { limit: 150, windowMs: 24 * 60 * 60 * 1000 },
} as const;

export const budgetInputSchema = z
  .object({
    description: z.string().trim().min(1).max(BUDGET_LIMITS.maxDescriptionChars),
    projectType: z.string().trim().max(BUDGET_LIMITS.maxTypeChars).optional(),
    features: z
      .array(z.string().trim().min(1).max(BUDGET_LIMITS.maxFeatureChars))
      .max(BUDGET_LIMITS.maxFeatures)
      .optional(),
    timeline: z.string().trim().max(BUDGET_LIMITS.maxTimelineChars).optional(),
  })
  .strict();

export type BudgetInput = z.infer<typeof budgetInputSchema>;

const shortText = z.string().trim().min(1).max(200);

// What the model must return. Kept flat (no unions) so it maps cleanly to Gemini's schema support.
export const modelOutputSchema = z
  .object({
    isSoftwareProject: z
      .boolean()
      .describe('true only when the request describes software, a website, an app, an automation or similar build work'),
    refusalReason: z
      .string()
      .max(200)
      .describe('When isSoftwareProject is false: one short neutral sentence why no estimate is given. Otherwise empty.'),
    summary: z.string().max(400).describe('One or two sentences restating the project scope. Empty when refused.'),
    effortPersonWeeks: z
      .object({
        low: z.number().min(0).max(1000),
        high: z.number().min(0).max(1000),
      })
      .strict()
      .describe('Total effort range in person-weeks. Zeros when refused.'),
    teamSize: z
      .object({
        min: z.number().int().min(0).max(30),
        max: z.number().int().min(0).max(30),
      })
      .strict()
      .describe('Suggested team size range. Zeros when refused.'),
    phases: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(80),
            weeksLow: z.number().min(0).max(200),
            weeksHigh: z.number().min(0).max(200),
          })
          .strict(),
      )
      .max(8),
    costDrivers: z.array(shortText).max(6),
    risks: z.array(shortText).max(6),
    assumptions: z.array(shortText).max(8),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (!o.isSoftwareProject) return;
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (o.effortPersonWeeks.low <= 0) fail('effort low must be positive');
    if (o.effortPersonWeeks.high <= o.effortPersonWeeks.low) fail('effort must be a range, high above low');
    if (o.teamSize.min < 1 || o.teamSize.max < o.teamSize.min) fail('team size range invalid');
    if (o.phases.length < 1) fail('at least one phase');
    for (const p of o.phases) if (p.weeksHigh < p.weeksLow) fail('phase range invalid');
    if (o.assumptions.length < 1) fail('at least one assumption');
  });

export type ModelOutput = z.infer<typeof modelOutputSchema>;

export interface PriceRange {
  currency: 'AUD';
  low: number;
  high: number;
  dayRate: number;
  note: string;
}

export interface BudgetEstimate {
  summary: string;
  effortPersonWeeks: { low: number; high: number };
  teamSize: { min: number; max: number };
  phases: ModelOutput['phases'];
  costDrivers: string[];
  risks: string[];
  assumptions: string[];
  price: PriceRange | null;
}

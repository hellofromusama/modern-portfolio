import type { BudgetEstimate } from './schema';

// The budget page renders the reply with innerHTML after a light **bold** pass,
// so every model-written string is HTML-escaped here before it leaves the server.
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\*/g, '&#42;');
}

export const BOOKING_LINK = '<a href="/contact" style="text-decoration: underline;">book a call</a>';

const range = (low: number, high: number) => `${fmt(low)} to ${fmt(high)}`;
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const aud = (n: number) => `A$${n.toLocaleString('en-AU')}`;
const list = (items: string[]) => items.map((i) => `- ${escapeHtml(i)}`).join('\n');

export function renderEstimate(e: BudgetEstimate): string {
  const parts: string[] = [];
  parts.push(`**Scope:** ${escapeHtml(e.summary)}`);
  parts.push(`**Effort:** ${range(e.effortPersonWeeks.low, e.effortPersonWeeks.high)} person-weeks`);
  parts.push(`**Suggested team:** ${range(e.teamSize.min, e.teamSize.max)} people`);
  parts.push(
    `**Phases:**\n${e.phases.map((p) => `- ${escapeHtml(p.name)}: ${range(p.weeksLow, p.weeksHigh)} weeks`).join('\n')}`,
  );
  if (e.costDrivers.length) parts.push(`**Main effort drivers:**\n${list(e.costDrivers)}`);
  if (e.risks.length) parts.push(`**Risks:**\n${list(e.risks)}`);
  if (e.assumptions.length) parts.push(`**Assumptions:**\n${list(e.assumptions)}`);
  if (e.price) {
    parts.push(
      `**Indicative price:** ${aud(e.price.low)} to ${aud(e.price.high)} (${e.price.note} Based on effort days at A$${e.price.dayRate.toLocaleString('en-AU')} per day.)`,
    );
    parts.push(`For a real quote, ${BOOKING_LINK}.`);
  } else {
    parts.push(`This is an effort estimate, not a price. For a quote, ${BOOKING_LINK}.`);
  }
  return parts.join('\n\n');
}

export function renderError(message: string): string {
  return `${escapeHtml(message)} You can also ${BOOKING_LINK}.`;
}

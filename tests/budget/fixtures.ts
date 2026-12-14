// A valid model output used by the budget tests.
export const VALID = {
  isSoftwareProject: true,
  refusalReason: '',
  summary: 'A small marketing landing page with a contact form.',
  effortPersonWeeks: { low: 2, high: 4 },
  teamSize: { min: 1, max: 2 },
  phases: [
    { name: 'Design', weeksLow: 0.5, weeksHigh: 1 },
    { name: 'Build', weeksLow: 1, weeksHigh: 2 },
  ],
  costDrivers: ['Custom design'],
  risks: ['Content arrives late'],
  assumptions: ['Copy is supplied by the client'],
};

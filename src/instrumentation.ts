// Next.js calls register() once per server instance.
// With LANGFUSE_ENABLED off (production default) nothing is registered.
// Imports stay inside the nodejs branch: this file is also compiled for the
// edge runtime, where node:crypto and the OpenTelemetry SDK are not available.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { isLangfuseEnabled } = await import('./lib/agent/telemetry');
    if (!isLangfuseEnabled()) return;
    const { setupAgentTelemetry } = await import('./lib/agent/telemetry-setup');
    setupAgentTelemetry();
  }
}

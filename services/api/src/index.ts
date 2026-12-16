/**
 * API entrypoint.
 */
import { createContext } from './context.js';
import { createApp } from './app.js';

const env = process.env;
const ctx = createContext(env);
const app = createApp(ctx, env);

const port = Number(env.PORT ?? 8787);

async function main() {
  // Health check + restart recovery for interrupted agent runs
  const recovered = await ctx.engine.recoverActiveRuns().catch((e) => {
    console.error('[api] recovery failed:', e);
    return 0;
  });
  if (recovered > 0) console.log(`[api] recovered ${recovered} interrupted agent run(s)`);

  app.listen(port, '0.0.0.0', () => {
    console.log(`[api] NEXUS AI API listening on http://0.0.0.0:${port}`);
    const configured = ctx.router.healthSnapshot().map((h) => h.provider);
    console.log(`[api] providers: ${configured.join(', ') || 'none'}`);
    if (configured.includes('mock')) {
      console.log('[api] running with MOCK provider (no NVIDIA/Groq API keys configured)');
    }
  });
}

main().catch((err) => {
  console.error('[api] fatal:', err);
  process.exit(1);
});

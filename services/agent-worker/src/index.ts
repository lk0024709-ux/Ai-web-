/**
 * Standalone agent worker.
 *
 * Long-running agent jobs must NOT run inside short-lived serverless
 * functions (Vercel Functions have execution time limits). This worker is an
 * independently deployable process that:
 *   1. shares the same repository/store as the API (DATA_DIR or DATABASE_URL),
 *   2. claims runs left in active states (queued/running/planning),
 *   3. executes them through the same AgentEngine with checkpointing.
 *
 * The API can run with INLINE_AGENT_WORKER=false to leave execution entirely
 * to this process (production topology — see docs/ARCHITECTURE.md §7).
 */
import { createContext } from '../../api/src/context.js';

const env: NodeJS.ProcessEnv = { ...process.env };

async function main() {
  const ctx = createContext(env);
  console.log('[worker] NEXUS agent worker starting…');

  const recovered = await ctx.engine.recoverActiveRuns();
  console.log(`[worker] claimed ${recovered} active run(s)`);

  // Poll for runs that became active after startup (e.g. created via API
  // while worker owns execution).
  const POLL_MS = 5_000;
  setInterval(async () => {
    try {
      const runs = await ctx.repo.listRuns('*');
      for (const run of runs) {
        if (run.status === 'queued' || run.status === 'running' || run.status === 'planning') {
          const settings = await ctx.repo.getSettings(run.userId);
          await ctx.engine.execute(run.userId, run.id, settings, settings.autonomy);
        }
      }
    } catch (err) {
      console.error('[worker] poll error:', err);
    }
  }, POLL_MS);

  console.log(`[worker] polling every ${POLL_MS}ms for active runs`);
}

main().catch((err) => {
  console.error('[worker] fatal:', err);
  process.exit(1);
});

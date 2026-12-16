/**
 * verify-providers — connectivity check against live provider APIs.
 *
 * Run AFTER configuring NVIDIA_API_KEY / GROQ_API_KEY in .env:
 *   npm run verify:providers
 *
 * It queries each provider's /models endpoint (the supported way to discover
 * currently available model ids) and verifies the configured NVIDIA_MODEL /
 * GROQ_MODEL exist. This is the required verification step before assuming
 * any model id works — see docs/SETUP.md.
 */
import { NvidiaAdapter, GroqAdapter } from '../packages/provider-adapters/src/index.js';

async function main() {
  const results: { name: string; ok: boolean; detail: string }[] = [];

  const nvidia = new NvidiaAdapter({
    apiKey: process.env.NVIDIA_API_KEY,
    baseUrl: process.env.NVIDIA_BASE_URL,
    model: process.env.NVIDIA_MODEL,
  });
  const nres = await nvidia.healthCheck();
  results.push({
    name: 'NVIDIA',
    ok: nres.ok,
    detail: nres.ok
      ? `OK — ${nres.models?.length ?? 0} models available${process.env.NVIDIA_MODEL ? `, configured model "${process.env.NVIDIA_MODEL}" verified` : ' (set NVIDIA_MODEL)'}. Sample: ${(nres.models ?? []).slice(0, 5).join(', ')}`
      : `FAIL — ${nres.error}`,
  });

  const groq = new GroqAdapter({
    apiKey: process.env.GROQ_API_KEY,
    baseUrl: process.env.GROQ_BASE_URL,
    model: process.env.GROQ_MODEL,
  });
  const gres = await groq.healthCheck();
  results.push({
    name: 'Groq',
    ok: gres.ok,
    detail: gres.ok
      ? `OK — ${gres.models?.length ?? 0} models available${process.env.GROQ_MODEL ? `, configured model "${process.env.GROQ_MODEL}" verified` : ''}. Sample: ${(gres.models ?? []).slice(0, 5).join(', ')}`
      : `FAIL — ${gres.error}`,
  });

  for (const r of results) {
    console.log(`${r.ok ? '✅' : '❌'} ${r.name}: ${r.detail}`);
  }
  if (!results.some((r) => r.ok)) {
    console.log('\nNo providers reachable. The app will run in labelled mock mode (ALLOW_MOCK_PROVIDER=true).');
    process.exitCode = 1;
  }
}

// Load .env if present (no dotenv dependency: tiny parser)
import { readFileSync, existsSync } from 'node:fs';
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

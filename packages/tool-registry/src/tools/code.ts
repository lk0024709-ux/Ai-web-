/**
 * code.run — executes a Node or Python script inside the run's workspace.
 *
 * Isolation measures (defense-in-depth, not a full sandbox):
 *  - no shell: execFile with argv array
 *  - cwd locked to the run workspace (path-jail)
 *  - hard timeout with SIGKILL escalation
 *  - output byte caps
 *  - explicit `exec` permission + dangerous flag (approval in supervised modes)
 * For untrusted code at scale, run the agent-worker under the Docker profile
 * (see docker-compose.yml) — the API process never exposes a raw shell.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolDefinition } from '@nexus/shared-types';

function runProcess(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, NEXUS_SANDBOX: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const onAbort = () => child.kill('SIGKILL');
    signal.addEventListener('abort', onAbort, { once: true });

    const cap = (s: string) => (s.length > maxBytes ? s.slice(0, maxBytes) + '\n…[truncated]' : s);

    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < maxBytes * 2) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < maxBytes * 2) stderr += d.toString('utf8');
    });

    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve({ code, stdout: cap(stdout), stderr: cap(stderr), timedOut });
    };
    child.on('error', (err) => {
      stderr += String(err);
      done(-1);
    });
    child.on('close', done);
  });
}

export const codeRunTool: ToolDefinition = {
  name: 'code.run',
  description:
    'Run a script file (node/python) inside the run workspace and return its output. ' +
    'Writes the source first if `code` is provided instead of `path`.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', maxLength: 500, description: 'Script path relative to workspace' },
      code: { type: 'string', maxLength: 200_000, description: 'Inline source (mutually exclusive with path)' },
      language: { enum: ['node', 'python'], description: 'Runtime for inline code' },
      args: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    },
  },
  permissions: ['exec', 'fs:write', 'fs:read'],
  limits: { timeoutMs: 30_000, maxOutputBytes: 64_000, maxCalls: 30 },
  dangerous: true,
  async execute(ctx, input) {
    let scriptRel = input.path as string | undefined;
    const code = input.code as string | undefined;

    if (!scriptRel && !code) {
      return { ok: false, output: '', error: 'Provide either `path` or `code`' };
    }
    if (code) {
      const lang = (input.language as string) ?? 'node';
      scriptRel = lang === 'python' ? `scratch_${Date.now()}.py` : `scratch_${Date.now()}.mjs`;
      const abs = path.resolve(ctx.workspaceRoot, scriptRel);
      if (!abs.startsWith(path.resolve(ctx.workspaceRoot) + path.sep)) {
        return { ok: false, output: '', error: 'Path escapes workspace' };
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, code, 'utf8');
    }

    const absScript = path.resolve(ctx.workspaceRoot, scriptRel!);
    if (!absScript.startsWith(path.resolve(ctx.workspaceRoot) + path.sep)) {
      return { ok: false, output: '', error: 'Path escapes workspace' };
    }

    const isPy = absScript.endsWith('.py');
    const cmd = isPy ? 'python3' : 'node';
    const args = [absScript, ...(((input.args as string[]) ?? []).slice(0, 20))];

    const res = await runProcess(
      cmd,
      args,
      ctx.workspaceRoot,
      codeRunTool.limits.timeoutMs,
      codeRunTool.limits.maxOutputBytes,
      ctx.signal,
    );

    const output = [
      res.stdout && `--- stdout ---\n${res.stdout}`,
      res.stderr && `--- stderr ---\n${res.stderr}`,
      res.timedOut ? '--- killed: timeout ---' : `--- exit code: ${res.code} ---`,
    ]
      .filter(Boolean)
      .join('\n');

    return {
      ok: res.code === 0 && !res.timedOut,
      output,
      artifacts: code ? [scriptRel!] : [],
      data: { exitCode: res.code, timedOut: res.timedOut },
    };
  },
};

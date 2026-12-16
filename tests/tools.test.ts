/**
 * Tool registry tests: schema validation, permissions, approval gate,
 * call limits, path-jail, real code execution, ZIP archive.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ToolRegistry, defaultTools } from '@nexus/tool-registry';
import type { Permission, ToolContext } from '@nexus/shared-types';

let workspace: string;
let registry: ToolRegistry;

beforeAll(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-test-'));
  registry = new ToolRegistry();
  registry.registerAll(defaultTools());
});

afterAll(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
});

function ctx(perms: Permission[], runId = 'run-1'): ToolContext {
  return {
    runId,
    userId: 'u1',
    workspaceRoot: workspace,
    permissions: new Set(perms),
    signal: new AbortController().signal,
    log: () => {},
  };
}

describe('ToolRegistry guards', () => {
  it('rejects unknown tools', async () => {
    const r = await registry.execute(ctx(['fs:read']), 'no.such.tool', {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Unknown tool');
  });

  it('enforces permissions', async () => {
    const r = await registry.execute(ctx([]), 'file.read', { path: 'x.txt' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Permission denied');
  });

  it('enforces approval for dangerous tools', async () => {
    const r = await registry.execute(ctx(['exec', 'fs:write', 'fs:read']), 'code.run', { code: 'console.log(1)' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('APPROVAL_REQUIRED');
  });

  it('validates input schema', async () => {
    const r = await registry.execute(ctx(['fs:read']), 'file.read', { wrong: true });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Invalid input');
  });

  it('enforces call limits', async () => {
    const limited = new ToolRegistry();
    limited.register({
      name: 'tiny',
      description: 'test',
      inputSchema: { type: 'object', properties: {} },
      permissions: [],
      limits: { timeoutMs: 1000, maxOutputBytes: 100, maxCalls: 2 },
      dangerous: false,
      execute: async () => ({ ok: true, output: 'x' }),
    });
    const c = ctx([], 'run-limit');
    expect((await limited.execute(c, 'tiny', {})).ok).toBe(true);
    expect((await limited.execute(c, 'tiny', {})).ok).toBe(true);
    const third = await limited.execute(c, 'tiny', {});
    expect(third.ok).toBe(false);
    expect(third.error).toContain('Call limit');
  });
});

describe('file tools (path-jail)', () => {
  it('writes and reads inside the workspace', async () => {
    const c = ctx(['fs:read', 'fs:write']);
    const w = await registry.execute(c, 'file.write', { path: 'a/b.txt', content: 'hello nexus' });
    expect(w.ok).toBe(true);
    const r = await registry.execute(c, 'file.read', { path: 'a/b.txt' });
    expect(r.output).toBe('hello nexus');
  });

  it('blocks path traversal', async () => {
    const c = ctx(['fs:read']);
    const r = await registry.execute(c, 'file.read', { path: '../../etc/passwd' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/escapes|Invalid/);
  });

  it('lists files', async () => {
    const c = ctx(['fs:read']);
    const r = await registry.execute(c, 'file.list', {});
    expect(r.ok).toBe(true);
    expect(r.output).toContain('a/');
  });
});

describe('code.run (real execution)', () => {
  it('runs an inline node script with approval', async () => {
    const c = ctx(['exec', 'fs:read', 'fs:write']);
    const r = await registry.execute(c, 'code.run', { code: 'console.log("nexus-exec-ok")', language: 'node' }, { approved: true });
    expect(r.ok).toBe(true);
    expect(r.output).toContain('nexus-exec-ok');
    expect(r.output).toContain('exit code: 0');
  });

  it('captures non-zero exit as failure', async () => {
    const c = ctx(['exec', 'fs:read', 'fs:write'], 'run-2');
    const r = await registry.execute(c, 'code.run', { code: 'process.exit(3)', language: 'node' }, { approved: true });
    expect(r.ok).toBe(false);
    expect(r.output).toContain('exit code: 3');
  });
});

describe('report + website + zip', () => {
  it('generates a markdown report artifact', async () => {
    const c = ctx(['fs:write', 'fs:read'], 'run-3');
    const r = await registry.execute(c, 'report.generate', { title: 'Test Report', body: '## findings\n- ok' });
    expect(r.ok).toBe(true);
    expect(r.artifacts).toContain('report.md');
    const content = await fs.readFile(path.join(workspace, 'report.md'), 'utf8');
    expect(content).toContain('# Test Report');
  });

  it('builds a static website', async () => {
    const c = ctx(['fs:write'], 'run-4');
    const r = await registry.execute(c, 'website.build', { title: 'My Site', content: '<p>hi</p>' });
    expect(r.ok).toBe(true);
    const html = await fs.readFile(path.join(workspace, 'site/index.html'), 'utf8');
    expect(html).toContain('My Site');
  });

  it('creates a valid ZIP archive of the workspace', async () => {
    const c = ctx(['fs:read', 'fs:write'], 'run-5');
    const r = await registry.execute(c, 'archive.zip', { name: 'testzip' });
    expect(r.ok).toBe(true);
    const zip = await fs.readFile(path.join(workspace, 'testzip.zip'));
    // ZIP local file header magic
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.length).toBeGreaterThan(100);
  });
});

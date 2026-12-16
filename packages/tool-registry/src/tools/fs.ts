/**
 * File tools — path-jailed to the run's workspace root.
 * All paths are resolved and verified to stay inside workspaceRoot.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolDefinition } from '@nexus/shared-types';

function resolveJailed(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const rootWithSep = path.resolve(root) + path.sep;
  if (abs !== path.resolve(root) && !abs.startsWith(rootWithSep)) {
    throw new Error(`Path escapes workspace: ${rel}`);
  }
  return abs;
}

export const fileListTool: ToolDefinition = {
  name: 'file.list',
  description: 'List files and directories in the run workspace (recursive).',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path inside workspace', maxLength: 500 },
    },
  },
  permissions: ['fs:read'],
  limits: { timeoutMs: 10_000, maxOutputBytes: 32_000, maxCalls: 50 },
  dangerous: false,
  async execute(ctx, input) {
    const rel = (input.path as string) || '.';
    const base = resolveJailed(ctx.workspaceRoot, rel);
    const entries: string[] = [];

    async function walk(dir: string, depth: number) {
      if (depth > 6 || entries.length > 500) return;
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch {
        return;
      }
      for (const name of names.sort()) {
        if (name === 'node_modules' || name === '.git') continue;
        const full = path.join(dir, name);
        const stat = await fs.stat(full).catch(() => null);
        if (!stat) continue;
        const relPath = path.relative(ctx.workspaceRoot, full);
        if (stat.isDirectory()) {
          entries.push(`${relPath}/`);
          await walk(full, depth + 1);
        } else {
          entries.push(`${relPath} (${stat.size}B)`);
        }
      }
    }

    await walk(base, 0);
    if (entries.length === 0) return { ok: true, output: '(empty workspace)' };
    return { ok: true, output: entries.join('\n'), data: { count: entries.length } };
  },
};

export const fileReadTool: ToolDefinition = {
  name: 'file.read',
  description: 'Read a text file from the run workspace.',
  inputSchema: {
    type: 'object',
    required: ['path'],
    properties: {
      path: { type: 'string', maxLength: 500 },
      maxBytes: { type: 'integer', description: 'Cap on bytes returned' },
    },
  },
  permissions: ['fs:read'],
  limits: { timeoutMs: 10_000, maxOutputBytes: 128_000, maxCalls: 100 },
  dangerous: false,
  async execute(ctx, input) {
    const abs = resolveJailed(ctx.workspaceRoot, input.path as string);
    const maxBytes = Math.min((input.maxBytes as number) || 64_000, 128_000);
    const buf = await fs.readFile(abs);
    const text = buf.subarray(0, maxBytes).toString('utf8');
    const truncated = buf.length > maxBytes;
    return {
      ok: true,
      output: truncated ? `${text}\n…[truncated at ${maxBytes} bytes]` : text,
      data: { bytes: buf.length, truncated },
    };
  },
};

export const fileWriteTool: ToolDefinition = {
  name: 'file.write',
  description: 'Write a text file into the run workspace (creates parent dirs).',
  inputSchema: {
    type: 'object',
    required: ['path', 'content'],
    properties: {
      path: { type: 'string', maxLength: 500 },
      content: { type: 'string', maxLength: 500_000 },
    },
  },
  permissions: ['fs:write'],
  limits: { timeoutMs: 10_000, maxOutputBytes: 4_000, maxCalls: 100 },
  dangerous: false,
  async execute(ctx, input) {
    const abs = resolveJailed(ctx.workspaceRoot, input.path as string);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const content = input.content as string;
    await fs.writeFile(abs, content, 'utf8');
    const rel = path.relative(ctx.workspaceRoot, abs);
    return { ok: true, output: `Wrote ${Buffer.byteLength(content)} bytes to ${rel}`, artifacts: [rel] };
  },
};

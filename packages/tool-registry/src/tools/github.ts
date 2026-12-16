/**
 * GitHub agent tools — read-only by default; write ops are `dangerous`
 * (approval-gated). Uses the GitHub REST API with GITHUB_TOKEN server-side.
 */
import type { ToolDefinition } from '@nexus/shared-types';

const API = 'https://api.github.com';

function ghHeaders(token?: string): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    'user-agent': 'NexusAI-Agent/1.0',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

export const githubReadTool: ToolDefinition = {
  name: 'github.read',
  description:
    'Read GitHub repository information: repo metadata, file contents, or recent commits. ' +
    'Input: owner/repo, optional path, optional kind (repo|file|commits).',
  inputSchema: {
    type: 'object',
    required: ['repo'],
    properties: {
      repo: { type: 'string', maxLength: 200, description: 'owner/name' },
      path: { type: 'string', maxLength: 500 },
      kind: { enum: ['repo', 'file', 'commits'], description: 'What to read (default repo)' },
      ref: { type: 'string', maxLength: 200 },
    },
  },
  permissions: ['net'],
  limits: { timeoutMs: 20_000, maxOutputBytes: 48_000, maxCalls: 20 },
  dangerous: false,
  async execute(ctx, input) {
    const repo = input.repo as string;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, output: '', error: 'repo must be owner/name' };
    const kind = (input.kind as string) ?? 'repo';
    const token = process.env.GITHUB_TOKEN;
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]);

    try {
      if (kind === 'repo') {
        const res = await fetch(`${API}/repos/${repo}`, { headers: ghHeaders(token), signal });
        if (!res.ok) return { ok: false, output: '', error: `GitHub ${res.status}: ${(await res.text()).slice(0, 200)}` };
        const j = (await res.json()) as Record<string, unknown>;
        return {
          ok: true,
          output: JSON.stringify(
            {
              full_name: j.full_name,
              description: j.description,
              default_branch: j.default_branch,
              stars: j.stargazers_count,
              language: j.language,
              open_issues: j.open_issues_count,
              pushed_at: j.pushed_at,
              html_url: j.html_url,
            },
            null,
            2,
          ),
        };
      }
      if (kind === 'file') {
        const p = (input.path as string) || 'README.md';
        const ref = input.ref ? `?ref=${encodeURIComponent(input.ref as string)}` : '';
        const res = await fetch(`${API}/repos/${repo}/contents/${encodeURIComponent(p).replace(/%2F/g, '/')}${ref}`, {
          headers: { ...ghHeaders(token), accept: 'application/vnd.github.raw+json' },
          signal,
        });
        if (!res.ok) return { ok: false, output: '', error: `GitHub ${res.status}: ${(await res.text()).slice(0, 200)}` };
        const text = await res.text();
        return { ok: true, output: text.slice(0, 40_000) };
      }
      // commits
      const res = await fetch(`${API}/repos/${repo}/commits?per_page=10`, { headers: ghHeaders(token), signal });
      if (!res.ok) return { ok: false, output: '', error: `GitHub ${res.status}` };
      const j = (await res.json()) as { sha: string; commit: { message: string; author: { name: string; date: string } } }[];
      const lines = j.map((c) => `${c.sha.slice(0, 7)}  ${c.commit.author.date}  ${c.commit.author.name}  ${c.commit.message.split('\n')[0]}`);
      return { ok: true, output: lines.join('\n') || '(no commits)' };
    } catch (err) {
      return { ok: false, output: '', error: (err as Error).message };
    }
  },
};

export const githubPrTool: ToolDefinition = {
  name: 'github.pr',
  description:
    'Create a pull request on GitHub (head → base). DANGEROUS: requires approval. ' +
    'Input: repo, head, base, title, body.',
  inputSchema: {
    type: 'object',
    required: ['repo', 'head', 'base', 'title'],
    properties: {
      repo: { type: 'string', maxLength: 200 },
      head: { type: 'string', maxLength: 200 },
      base: { type: 'string', maxLength: 200 },
      title: { type: 'string', maxLength: 300 },
      body: { type: 'string', maxLength: 20_000 },
    },
  },
  permissions: ['net', 'github'],
  limits: { timeoutMs: 30_000, maxOutputBytes: 8_000, maxCalls: 5 },
  dangerous: true,
  async execute(ctx, input) {
    const repo = input.repo as string;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, output: '', error: 'repo must be owner/name' };
    const token = process.env.GITHUB_TOKEN;
    if (!token) return { ok: false, output: '', error: 'GITHUB_TOKEN not configured on the server' };

    try {
      const res = await fetch(`${API}/repos/${repo}/pulls`, {
        method: 'POST',
        headers: { ...ghHeaders(token), 'content-type': 'application/json' },
        body: JSON.stringify({
          title: input.title,
          head: input.head,
          base: input.base,
          body: input.body ?? '',
        }),
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]),
      });
      if (!res.ok) return { ok: false, output: '', error: `GitHub ${res.status}: ${(await res.text()).slice(0, 300)}` };
      const j = (await res.json()) as { html_url: string; number: number };
      return { ok: true, output: `PR #${j.number} created: ${j.html_url}`, data: { url: j.html_url, number: j.number } };
    } catch (err) {
      return { ok: false, output: '', error: (err as Error).message };
    }
  },
};

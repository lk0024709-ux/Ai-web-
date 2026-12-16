/**
 * Website builder + archive tools.
 * website.build writes a static site (HTML/CSS/JS) into the workspace and
 * returns artifact paths that the API serves under /api/agent/runs/:id/preview.
 * archive.zip bundles the workspace for download (built with `zip` CLI or
 * a stored-method fallback written in pure JS).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolDefinition } from '@nexus/shared-types';

export const websiteBuildTool: ToolDefinition = {
  name: 'website.build',
  description:
    'Generate a static website (index.html + assets) into the run workspace. ' +
    'Input: site title, body HTML/markdown-ish content, optional css.',
  inputSchema: {
    type: 'object',
    required: ['title', 'content'],
    properties: {
      title: { type: 'string', maxLength: 300 },
      content: { type: 'string', maxLength: 300_000, description: 'Main HTML/markup for the page body' },
      css: { type: 'string', maxLength: 100_000, description: 'Optional stylesheet' },
      dir: { type: 'string', maxLength: 100, description: 'Output dir (default: site)' },
    },
  },
  permissions: ['fs:write'],
  limits: { timeoutMs: 15_000, maxOutputBytes: 8_000, maxCalls: 10 },
  dangerous: false,
  async execute(ctx, input) {
    const dir = ((input.dir as string) || 'site').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
    const css =
      (input.css as string | undefined) ??
      `:root{color-scheme:dark}
body{font-family:ui-sans-serif,system-ui,sans-serif;background:#0b0d12;color:#e6e9ef;margin:0;padding:2rem;line-height:1.6}
main{max-width:760px;margin:0 auto}
h1{font-size:2rem;background:linear-gradient(90deg,#7c9cff,#b48cff);-webkit-background-clip:text;background-clip:text;color:transparent}
a{color:#7c9cff}
.card{background:#141824;border:1px solid #232a3d;border-radius:12px;padding:1.25rem;margin:1rem 0}`;
    const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escapeHtml(input.title as string)}</title>
<link rel="stylesheet" href="./styles.css"/>
</head>
<body>
<main>
<h1>${escapeHtml(input.title as string)}</h1>
${input.content as string}
<footer><small>Built by NEXUS AI Website Builder Agent</small></footer>
</main>
</body>
</html>`;

    const root = path.resolve(ctx.workspaceRoot, dir);
    if (!root.startsWith(path.resolve(ctx.workspaceRoot) + path.sep)) {
      return { ok: false, output: '', error: 'Path escapes workspace' };
    }
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, 'index.html'), page, 'utf8');
    await fs.writeFile(path.join(root, 'styles.css'), css, 'utf8');
    const artifacts = [`${dir}/index.html`, `${dir}/styles.css`];
    return {
      ok: true,
      output: `Site generated at ${dir}/index.html — preview via the workspace preview pane.`,
      artifacts,
    };
  },
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export const archiveZipTool: ToolDefinition = {
  name: 'archive.zip',
  description: 'Bundle the run workspace into a ZIP archive for download.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 100 },
    },
  },
  permissions: ['fs:read', 'fs:write'],
  limits: { timeoutMs: 60_000, maxOutputBytes: 4_000, maxCalls: 5 },
  dangerous: false,
  async execute(ctx, input) {
    const name = ((input.name as string) || 'workspace').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    const zipName = name.endsWith('.zip') ? name : `${name}.zip`;
    const zipPath = path.resolve(ctx.workspaceRoot, zipName);
    if (!zipPath.startsWith(path.resolve(ctx.workspaceRoot) + path.sep)) {
      return { ok: false, output: '', error: 'Path escapes workspace' };
    }

    // Collect files (exclude the zip itself)
    const files: string[] = [];
    async function walk(dir: string) {
      for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === zipName) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else files.push(full);
      }
    }
    await walk(ctx.workspaceRoot);
    if (files.length === 0) return { ok: false, output: '', error: 'Workspace is empty' };

    // Stored-method ZIP writer (no external deps): local headers + central dir.
    const { crc32 } = await import('./crc32.js');
    const chunks: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
    const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

    for (const full of files) {
      const rel = path.relative(ctx.workspaceRoot, full);
      const data = await fs.readFile(full);
      const nameBuf = Buffer.from(rel.split(path.sep).join('/'), 'utf8');
      const crc = crc32(data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0, 6);
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt16LE(dosTime, 10);
      local.writeUInt16LE(dosDate, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28);
      chunks.push(local, nameBuf, data);

      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(0x02014b50, 0);
      cen.writeUInt16LE(20, 4);
      cen.writeUInt16LE(20, 6);
      cen.writeUInt16LE(0, 8);
      cen.writeUInt16LE(0, 10);
      cen.writeUInt16LE(dosTime, 12);
      cen.writeUInt16LE(dosDate, 14);
      cen.writeUInt32LE(crc, 16);
      cen.writeUInt32LE(data.length, 20);
      cen.writeUInt32LE(data.length, 24);
      cen.writeUInt16LE(nameBuf.length, 28);
      cen.writeUInt32LE(offset, 42);
      central.push(cen, nameBuf);

      offset += local.length + nameBuf.length + data.length;
    }

    const centralBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);

    const zip = Buffer.concat([...chunks, centralBuf, eocd]);
    await fs.writeFile(zipPath, zip);

    return {
      ok: true,
      output: `Created ${zipName} (${files.length} files, ${zip.length} bytes)`,
      artifacts: [zipName],
      data: { fileCount: files.length, bytes: zip.length },
    };
  },
};

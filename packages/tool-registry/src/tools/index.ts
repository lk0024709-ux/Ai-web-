import type { ToolDefinition } from '@nexus/shared-types';
import { fileListTool, fileReadTool, fileWriteTool } from './fs.js';
import { codeRunTool } from './code.js';
import { webFetchTool, reportGenerateTool } from './research.js';
import { websiteBuildTool, archiveZipTool } from './website.js';
import { githubReadTool, githubPrTool } from './github.js';

/** All tools shipped with the MVP registry. */
export function defaultTools(): ToolDefinition[] {
  return [
    fileListTool,
    fileReadTool,
    fileWriteTool,
    codeRunTool,
    webFetchTool,
    reportGenerateTool,
    websiteBuildTool,
    archiveZipTool,
    githubReadTool,
    githubPrTool,
  ];
}

export * from './fs.js';
export * from './code.js';
export * from './research.js';
export * from './website.js';
export * from './github.js';

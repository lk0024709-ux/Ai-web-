/**
 * Tool registry — schema validation, permission gating, call limits,
 * structured audit logging and error wrapping for every tool.
 */
import type { Permission, ToolContext, ToolDefinition, ToolResult } from '@nexus/shared-types';

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();
  private callCounts = new Map<string, number>(); // `${runId}:${tool}`

  register(tool: ToolDefinition): void {
    if (this.tools.has(tool.name)) throw new Error(`Tool already registered: ${tool.name}`);
    this.tools.set(tool.name, tool);
  }

  registerAll(tools: ToolDefinition[]): void {
    tools.forEach((t) => this.register(t));
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): { name: string; description: string; dangerous: boolean; permissions: Permission[] }[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      dangerous: t.dangerous,
      permissions: t.permissions,
    }));
  }

  /** Minimal JSON-Schema subset validation (type/required/properties/enum). */
  validateInput(schema: Record<string, unknown>, input: unknown): string[] {
    const errors: string[] = [];
    const obj = (input ?? {}) as Record<string, unknown>;
    if (typeof obj !== 'object' || Array.isArray(obj)) return ['input must be an object'];
    const required = (schema.required as string[] | undefined) ?? [];
    const props = (schema.properties as Record<string, Record<string, unknown>> | undefined) ?? {};
    for (const key of required) {
      if (obj[key] === undefined || obj[key] === null) errors.push(`missing required property: ${key}`);
    }
    for (const [key, spec] of Object.entries(props)) {
      const v = obj[key];
      if (v === undefined) continue;
      const type = spec.type as string | undefined;
      if (type === 'string' && typeof v !== 'string') errors.push(`${key} must be a string`);
      if (type === 'number' && typeof v !== 'number') errors.push(`${key} must be a number`);
      if (type === 'integer' && !Number.isInteger(v)) errors.push(`${key} must be an integer`);
      if (type === 'boolean' && typeof v !== 'boolean') errors.push(`${key} must be a boolean`);
      if (type === 'array' && !Array.isArray(v)) errors.push(`${key} must be an array`);
      if (Array.isArray(spec.enum) && !spec.enum.includes(v)) {
        errors.push(`${key} must be one of: ${(spec.enum as unknown[]).join(', ')}`);
      }
      if (spec.type === 'string' && typeof v === 'string') {
        const min = spec.minLength as number | undefined;
        const max = spec.maxLength as number | undefined;
        if (min !== undefined && v.length < min) errors.push(`${key} is shorter than ${min}`);
        if (max !== undefined && v.length > max) errors.push(`${key} is longer than ${max}`);
      }
    }
    return errors;
  }

  /**
   * Execute a tool with the full guard stack:
   * existence → permissions → dangerous-approval → schema → limits → audit.
   */
  async execute(
    ctx: ToolContext,
    name: string,
    input: Record<string, unknown>,
    opts: { approved?: boolean } = {},
  ): Promise<ToolResult> {
    const startedAt = new Date();
    const summarize = (v: unknown) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      return s.length > 500 ? `${s.slice(0, 500)}…` : s;
    };

    const finish = (result: ToolResult): ToolResult => {
      try {
        ctx.log({
          tool: name,
          inputSummary: summarize(input),
          ok: result.ok,
          outputSummary: result.error ? summarize(result.error) : summarize(result.output),
          startedAt: startedAt.toISOString(),
        });
      } catch {
        /* logging must never break execution */
      }
      return result;
    };

    const tool = this.tools.get(name);
    if (!tool) {
      return finish({ ok: false, output: '', error: `Unknown tool: ${name}` });
    }

    // Permission gate
    const missing = tool.permissions.filter((p) => !ctx.permissions.has(p));
    if (missing.length > 0) {
      return finish({ ok: false, output: '', error: `Permission denied for ${name}: ${missing.join(', ')}` });
    }

    // Dangerous-tool approval gate
    if (tool.dangerous && opts.approved !== true) {
      return finish({
        ok: false,
        output: '',
        error: `APPROVAL_REQUIRED: tool "${name}" is dangerous and requires explicit approval`,
      });
    }

    // Schema validation
    const errors = this.validateInput(tool.inputSchema, input);
    if (errors.length > 0) {
      return finish({ ok: false, output: '', error: `Invalid input: ${errors.join('; ')}` });
    }

    // Call limits
    const key = `${ctx.runId}:${name}`;
    const used = this.callCounts.get(key) ?? 0;
    if (used >= tool.limits.maxCalls) {
      return finish({ ok: false, output: '', error: `Call limit reached for ${name} (${tool.limits.maxCalls})` });
    }
    this.callCounts.set(key, used + 1);

    // Execute with timeout
    try {
      const timeout = new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Tool ${name} timed out after ${tool.limits.timeoutMs}ms`)),
          tool.limits.timeoutMs,
        );
        ctx.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        }, { once: true });
      });
      const result = await Promise.race([tool.execute(ctx, input), timeout]);

      // Output cap
      if (result.output.length > tool.limits.maxOutputBytes) {
        return finish({
          ...result,
          output: result.output.slice(0, tool.limits.maxOutputBytes) + '\n…[output truncated]',
        });
      }
      return finish({ ...result, artifacts: result.artifacts ?? [] });
    } catch (err) {
      return finish({ ok: false, output: '', error: (err as Error).message });
    }
  }

  /** Reset per-run counters (called when a run is retried). */
  resetRun(runId: string): void {
    for (const key of [...this.callCounts.keys()]) {
      if (key.startsWith(`${runId}:`)) this.callCounts.delete(key);
    }
  }
}

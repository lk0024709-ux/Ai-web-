/**
 * Chat routes: SSE streaming, conversation CRUD, export.
 */
import { Router } from 'express';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { ChatRequestPayload, UnifiedMessage } from '@nexus/shared-types';
import type { AppContext } from '../context.js';
import { sse } from '../middleware.js';

const messageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().min(1).max(100_000),
});

const chatSchema = z.object({
  conversationId: z.string().uuid().optional(),
  messages: z.array(messageSchema).min(1).max(200),
  provider: z.enum(['nvidia', 'groq', 'mock']).optional(),
  model: z.string().max(200).optional(),
  taskKind: z.enum(['reasoning', 'coding', 'research', 'conversation', 'summarization', 'lightweight']).optional(),
});

export function chatRoutes(ctx: AppContext): Router {
  const r = Router();

  /** POST /api/chat — stream assistant response as SSE. */
  r.post('/chat', async (req, res) => {
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', code: 'validation', details: parsed.error.flatten() });
      return;
    }
    const payload: ChatRequestPayload = parsed.data;

    // Rate limit is applied by app-level middleware; here we stream.
    const out = sse(res);
    const controller = new AbortController();
    // res 'close' = client disconnected mid-stream (req 'close' fires when the
    // request body is complete, which would abort immediately)
    res.on('close', () => controller.abort());

    // Persist user messages + ensure conversation
    let conversationId = payload.conversationId;
    try {
      if (!conversationId) {
        const firstUser = payload.messages.find((m) => m.role === 'user');
        const conv = await ctx.repo.createConversation(req.userId, {
          title: (firstUser?.content ?? 'New chat').slice(0, 80),
          model: payload.model,
          provider: payload.provider,
        });
        conversationId = conv.id;
        for (const m of payload.messages) {
          await ctx.repo.appendMessage(req.userId, conv.id, toUnified(m));
        }
      } else {
        const conv = await ctx.repo.getConversation(req.userId, conversationId);
        if (!conv) {
          out.send({ type: 'error', code: 'not_found', message: 'conversation not found', retryable: false });
          out.close();
          return;
        }
        // Append only the last user message if it isn't stored yet
        const stored = await ctx.repo.listMessages(req.userId, conversationId);
        const last = payload.messages[payload.messages.length - 1]!;
        const alreadyStored = stored.some((m) => m.role === last.role && m.content === last.content);
        if (!alreadyStored) await ctx.repo.appendMessage(req.userId, conversationId, toUnified(last));
      }
      out.send({ type: 'conversation', conversationId });
    } catch (err) {
      out.send({ type: 'error', code: 'persist_failed', message: (err as Error).message, retryable: false });
      out.close();
      return;
    }

    // Build unified message list for the provider
    const unified: UnifiedMessage[] = payload.messages.map((m, i) => ({
      id: `m${i}`,
      role: m.role,
      content: m.content,
      createdAt: new Date().toISOString(),
    }));

    const assistantParts: string[] = [];
    let sawSwitch = false;

    try {
      for await (const chunk of ctx.router.stream({
        messages: unified,
        taskKind: payload.taskKind,
        provider: payload.provider,
        model: payload.model,
        signal: controller.signal,
      })) {
        if (chunk.type === 'provider_switch') sawSwitch = true;
        if (chunk.type === 'delta') assistantParts.push(chunk.text);
        out.send(chunk);
        if (chunk.type === 'error') break;
      }

      // Persist assistant message
      const text = assistantParts.join('');
      if (text) {
        await ctx.repo.appendMessage(req.userId, conversationId!, {
          id: randomUUID(),
          role: 'assistant',
          content: text,
          createdAt: new Date().toISOString(),
        });
        await ctx.repo.updateConversation(req.userId, conversationId!, { updatedAt: new Date().toISOString() });
        if (sawSwitch) {
          await ctx.repo.audit({
            userId: req.userId,
            action: 'provider_switch',
            detail: `conversation ${conversationId}: fallback used during chat`,
          });
        }
      }
    } catch (err) {
      out.send({ type: 'error', code: 'stream_failed', message: (err as Error).message, retryable: true });
    } finally {
      out.close();
    }
  });

  /** GET /api/conversations */
  r.get('/conversations', async (req, res) => {
    const list = await ctx.repo.listConversations(req.userId);
    res.json({ conversations: list });
  });

  /** GET /api/conversations/:id */
  r.get('/conversations/:id', async (req, res) => {
    const conv = await ctx.repo.getConversation(req.userId, req.params.id!);
    if (!conv) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    const messages = await ctx.repo.listMessages(req.userId, conv.id);
    res.json({ conversation: conv, messages });
  });

  /** PATCH /api/conversations/:id */
  r.patch('/conversations/:id', async (req, res) => {
    const title = z.string().min(1).max(200).parse(req.body?.title);
    const conv = await ctx.repo.updateConversation(req.userId, req.params.id!, { title });
    if (!conv) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    res.json({ conversation: conv });
  });

  /** DELETE /api/conversations/:id */
  r.delete('/conversations/:id', async (req, res) => {
    const ok = await ctx.repo.deleteConversation(req.userId, req.params.id!);
    res.json({ deleted: ok });
  });

  /** GET /api/conversations/:id/export?format=json|markdown */
  r.get('/conversations/:id/export', async (req, res) => {
    const conv = await ctx.repo.getConversation(req.userId, req.params.id!);
    if (!conv) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    const messages = await ctx.repo.listMessages(req.userId, conv.id);
    const format = req.query.format === 'markdown' ? 'markdown' : 'json';
    if (format === 'markdown') {
      const md = [`# ${conv.title}`, '', `Exported: ${new Date().toISOString()}`, ''].concat(
        messages.map((m) => `**${m.role}**:\n\n${m.content}\n`),
      ).join('\n');
      res.setHeader('content-type', 'text/markdown; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="${conv.title.replace(/[^\w-]+/g, '_').slice(0, 60)}.md"`);
      res.send(md);
      return;
    }
    res.setHeader('content-disposition', `attachment; filename="conversation-${conv.id}.json"`);
    res.json({ conversation: conv, messages });
  });

  return r;
}

function toUnified(m: { role: string; content: string }): UnifiedMessage {
  return {
    id: randomUUID(),
    role: m.role as UnifiedMessage['role'],
    content: m.content,
    createdAt: new Date().toISOString(),
  };
}

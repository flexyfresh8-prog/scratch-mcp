#!/usr/bin/env node
/**
 * ScratchMCP server.
 * Usage:
 *   node dist/index.js --stdio            MCP over stdio (default project in-memory)
 *   node dist/index.js --stdio --project <dir>
 *   node dist/index.js --http --port 8787 --token <token> --project <dir> --editor <dir>
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createSession } from './session.js';
import { registerTools, buildTools, Session } from './tools.js';
import { xmlToBlocks, newBlockId, listOpcodes, getOpcode } from '@scratchmcp/core';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { out[key] = next; i++; }
      else out[key] = true;
    }
  }
  return out;
}

const args = parseArgs(process.argv);

async function main(): Promise<void> {
  if (args.http) {
    await startHttp(args);
    return;
  }
  await startStdio(args);
}

async function startStdio(args: Record<string, string | boolean>): Promise<void> {
  const session = createSession({ projectDir: (args.project as string) ?? null });
  const server = new McpServer({ name: 'scratchmcp', version: '0.1.0' });
  registerTools(server, session);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('[scratchmcp] MCP server on stdio\n');
}

async function startHttp(args: Record<string, string | boolean>): Promise<void> {
  const port = Number(args.port ?? 8787);
  const token = (args.token as string) ?? randomBytes(16).toString('hex');
  const projectDir = (args.project as string) ?? null;
  const editorDir = args.editor ? resolve(args.editor as string) : null;

  const session: Session = createSession({ projectDir });
  const app = express();
  app.use(express.json({ limit: '200mb' }));

  // --- auth ---
  const authed = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const h = req.headers.authorization;
    if (h === `Bearer ${token}`) return next();
    res.status(401).json({ error: 'unauthorized' });
  };

  // health (public)
  app.get('/health', (_req, res) => res.json({ ok: true, name: 'scratchmcp', revision: revision }));

  // editor data endpoints
  app.get('/api/state', authed, (_req, res) => {
    const p = session.project;
    res.json({ revision, summary: p.getProjectSummary(), sprites: p.listSprites() });
  });
  app.get('/api/project', authed, (_req, res) => {
    res.json({ revision, doc: session.project.getProjectState() });
  });
  app.get('/api/asset/:file', authed, (req, res) => {
    // serve project assets; fall back to Scratch CDN for builtin assets
    const dir = session.projectDir;
    const file = String(req.params.file);
    if (dir) {
      const p = join(dir, 'assets', file);
      if (existsSync(p)) return res.sendFile(p);
    }
    res.redirect(302, `https://cdn.assets.scratch.mit.edu/internalapi/asset/${file}/get/`);
  });
  app.get('/api/blocks_xml', authed, (req, res) => {
    const sprite = String(req.query.sprite ?? 'Sprite1');
    try { res.type('text/xml').send(session.project.blocksXml(sprite)); }
    catch (e) { res.status(404).json({ error: String(e) }); }
  });
  app.get('/api/opcodes', authed, (req, res) => {
    const cat = req.query.category ? String(req.query.category) : undefined;
    res.json({ opcodes: listOpcodes(cat).map(k => ({ opcode: k, info: getOpcode(k) })) });
  });
  app.post('/api/call', authed, async (req, res) => {
    const { tool, args } = req.body ?? {};
    try {
      const def = buildTools(session).find(d => d.name === tool);
      if (!def) return res.status(404).json({ error: `unknown tool ${tool}` });
      res.json(await def.handler(args ?? {}));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // MCP Streamable HTTP endpoint
  app.post('/mcp', authed, async (req, res) => {
    try {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const server = new McpServer({ name: 'scratchmcp', version: '0.1.0' });
      registerTools(server, session);
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: String(e) });
    }
  });
  app.get('/mcp', authed, (_req, res) => res.status(405).json({ error: 'use POST' }));
  app.delete('/mcp', authed, (_req, res) => res.status(405).json({ error: 'stateless' }));

  // --- editor static hosting ---
  if (editorDir && existsSync(editorDir)) {
    app.use(express.static(editorDir));
  }

  const httpServer = createServer(app);

  // --- WebSocket sync for the editor ---
  let revision = 0;
  const clients = new Set<WebSocket>();
  const wss = new WebSocketServer({
    server: httpServer, path: '/ws',
    verifyClient: (info: any, cb: (ok: boolean) => void) => {
      try {
        const url = new URL(info.req.url ?? '', 'http://x');
        cb(url.searchParams.get('token') === token);
      } catch { cb(false); }
    }
  });

  const broadcast = (msg: object) => {
    const data = JSON.stringify(msg);
    for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(data);
  };

  // project change notifications -> clients
  session.project.onChange(() => {
    revision++;
    broadcast({ type: 'project.changed', revision });
  });

  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.send(JSON.stringify({ type: 'hello', revision, tokenOk: true }));
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        handleWsMessage(msg, ws);
      } catch { /* ignore malformed */ }
    });
    ws.on('close', () => clients.delete(ws));
  });

  // editor-originated mutations: human edits in the UI flow back as ops
  async function handleWsMessage(msg: any, ws: WebSocket): Promise<void> {
    if (msg?.type === 'client.edit') {
      // apply human edit through same validated core path
      try {
        const { sprite, op, args } = msg;
        const p = session.project;
        const target = (p as any).findTarget?.(sprite ?? 'Sprite1');
        // generic dispatch for a small set of human edits
        switch (op) {
          case 'set_sprite_position': p.setSpritePosition(target.name, args.x, args.y); break;
          case 'set_sprite_visibility': p.setSpriteVisibility(target.name, args.visible); break;
          case 'switch_costume': p.switchCostume(target.name, args.costume); break;
          case 'set_variable': await p.setVariableValue(target.name, args.name, args.value); break;
          case 'run': await p.runProject(); break;
          case 'stop': await p.stopProject(); break;
          case 'apply_block_ops': {
            const r = p.batchEditBlocks(target.name, args.ops ?? []);
            ws.send(JSON.stringify({ type: 'ack', revision, result: r }));
            return;
          }
          case 'replace_blocks': {
            const { xmlToBlocks } = await import('@scratchmcp/core');
            const { newBlockId } = await import('@scratchmcp/core');
            const map = args.xml ? xmlToBlocks(String(args.xml), newBlockId) : (args.blocks ?? {});
            const r = p.replaceBlocks(target.name, map as never);
            ws.send(JSON.stringify({ type: r.ok ? 'ack' : 'error', revision, result: r }));
            return;
          }
          default: ws.send(JSON.stringify({ type: 'error', error: `unknown op ${op}` })); return;
        }
        ws.send(JSON.stringify({ type: 'ack', revision }));
      } catch (e) {
        ws.send(JSON.stringify({ type: 'error', error: String(e) }));
      }
    } else if (msg?.type === 'client.request_state') {
      ws.send(JSON.stringify({ type: 'state', data: session.project.getProjectState(), revision }));
    } else if (msg?.type === 'client.capture') {
      // relay stage screenshot from the editor's renderer
      // the editor responds with client.capture_result
    }
  }

  // stage screenshot: editor pushes PNG; MCP tool pulls it
  session.captureStage = async () => {
    return new Promise((resolvePromise) => {
      const reqId = `cap-${Date.now()}`;
      const timer = setTimeout(() => resolvePromise(null), 8000);
      const onMsg = (raw: any) => {
        try {
          const m = JSON.parse(String(raw));
          if (m?.type === 'client.capture_result' && m.id === reqId) {
            clearTimeout(timer);
            resolvePromise(m.image ?? null);
          }
        } catch { /* ignore */ }
      };
      for (const c of clients) {
        c.on('message', onMsg);
        c.send(JSON.stringify({ type: 'request.capture', id: reqId }));
      }
    });
  };

  httpServer.listen(port, () => {
    process.stderr.write(`[scratchmcp] HTTP MCP on http://0.0.0.0:${port}/mcp (Bearer ${token})\n`);
    if (editorDir) process.stderr.write(`[scratchmcp] editor at http://0.0.0.0:${port}/\n`);
    process.stderr.write(`[scratchmcp] WS sync at ws://0.0.0.0:${port}/ws\n`);
  });

  process.on('SIGINT', () => { httpServer.close(); process.exit(0); });
}

main().catch((e) => { console.error(e); process.exit(1); });

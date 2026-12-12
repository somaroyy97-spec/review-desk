import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createApiApp } from './src/server/app.js';
import { getAllowedOrigins } from './src/server/security.js';
import { isSupabaseConfigured } from './src/server/supabaseServer.js';
import type { CollaboratorPresence } from './src/types/reviewDesk';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const PRESENCE_COLORS = ['#18794E', '#0F766E', '#B45309', '#1D4ED8'];

interface WsClientMeta {
  ws: WebSocket;
  roomId: string;
  userId: string;
  fullName: string;
  initials: string;
  activity: 'viewing' | 'drafting';
  color: string;
  lastSeenAt: string;
}

async function startServer() {
  const { app, demoStore } = createApiApp();

  // Create HTTP server & attach WebSocket server on same port (3000)
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const wsClients = new Set<WsClientMeta>();

  function broadcastToRoom(roomId: string, payload: unknown, exclude?: WebSocket) {
    const message = JSON.stringify(payload);
    for (const client of wsClients) {
      if (client.roomId === roomId && client.ws !== exclude && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(message);
      }
    }
  }

  function broadcastAll(payload: unknown) {
    const message = JSON.stringify(payload);
    for (const client of wsClients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(message);
      }
    }
  }

  function broadcastRoomPresence(roomId: string) {
    const byUser = new Map<string, CollaboratorPresence>();
    for (const client of wsClients) {
      if (client.roomId === roomId && client.ws.readyState === WebSocket.OPEN) {
        byUser.set(client.userId, {
          userId: client.userId,
          fullName: client.fullName,
          initials: client.initials,
          activity: client.activity,
          lastSeenAt: client.lastSeenAt,
          color: client.color,
        });
      }
    }
    broadcastToRoom(roomId, {
      type: 'presence:state',
      roomId,
      participants: Array.from(byUser.values()),
    });
  }

  // Forward background similarity & new-version events from DemoStore over WebSockets
  demoStore.subscribe((event) => {
    broadcastAll(event);
  });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws/review') {
      socket.destroy();
      return;
    }
    // Reject cross-origin WebSocket upgrades (CSWSH protection)
    const origin = request.headers.origin;
    const allowedOrigins = getAllowedOrigins(request as unknown as express.Request);
    if (origin && !allowedOrigins.has(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    let meta: WsClientMeta | null = null;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type: string;
          roomId?: string;
          userId?: string;
          fullName?: string;
          initials?: string;
          activity?: 'viewing' | 'drafting';
          draftText?: string;
          versionId?: string;
        };

        if (msg.type === 'room:join' && msg.roomId && msg.userId) {
          const actor = demoStore.getUserById(msg.userId);
          if (!actor || actor.role !== 'reviewer') {
            ws.close(1008, 'Reviewer authorization required');
            return;
          }
          const prevRoom = meta?.roomId;
          if (meta) wsClients.delete(meta);
          if (prevRoom && prevRoom !== msg.roomId) {
            broadcastRoomPresence(prevRoom);
          }
          const colorIdx =
            Math.abs(
              actor.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
            ) % PRESENCE_COLORS.length;

          meta = {
            ws,
            roomId: msg.roomId,
            userId: actor.id,
            fullName: actor.fullName,
            initials: actor.initials,
            activity: msg.activity === 'drafting' ? 'drafting' : 'viewing',
            color: PRESENCE_COLORS[colorIdx],
            lastSeenAt: new Date().toISOString(),
          };
          wsClients.add(meta);

          if (msg.versionId) {
            const existingDraft = demoStore.drafts.get(msg.versionId);
            if (existingDraft && ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'draft:sync',
                  submissionVersionId: existingDraft.submissionVersionId,
                  draftText: existingDraft.draftText,
                  updatedByUserId: existingDraft.reviewerId,
                  updatedByName: existingDraft.updatedByName,
                  updatedAt: existingDraft.updatedAt,
                })
              );
            }
          }
          broadcastRoomPresence(msg.roomId);
          return;
        }

        if (msg.type === 'presence:activity' && meta && (msg.activity === 'viewing' || msg.activity === 'drafting')) {
          meta.activity = msg.activity;
          meta.lastSeenAt = new Date().toISOString();
          broadcastRoomPresence(meta.roomId);
          return;
        }

        if (msg.type === 'draft:update' && meta && msg.versionId && typeof msg.draftText === 'string') {
          const actor = demoStore.getUserById(meta.userId);
          if (actor && actor.role === 'reviewer') {
            const saved = demoStore.saveDraft(actor, msg.versionId, msg.draftText);
            if (saved.draft) {
              meta.activity = 'drafting';
              meta.lastSeenAt = saved.draft.updatedAt;
              broadcastToRoom(
                meta.roomId,
                {
                  type: 'draft:sync',
                  submissionVersionId: saved.draft.submissionVersionId,
                  draftText: saved.draft.draftText,
                  updatedByUserId: actor.id,
                  updatedByName: actor.fullName,
                  updatedAt: saved.draft.updatedAt,
                },
                ws
              );
              broadcastRoomPresence(meta.roomId);
            }
          }
        }
      } catch {
        // Ignore malformed socket frames
      }
    });

    ws.on('close', () => {
      if (meta) {
        const room = meta.roomId;
        wsClients.delete(meta);
        broadcastRoomPresence(room);
      }
    });
  });

  // Mount Vite middleware in development or static dist in production
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // Vite 8 injects /@vite/client even when server.hmr & server.ws are false,
    // which otherwise opens a doomed WebSocket to port 24678 and throws
    // "Error: WebSocket closed without opened.". Provide the exact client exports
    // needed by Vite CSS/module transforms without creating any HMR WebSocket.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`
const sheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
export function updateStyle(id, content) {
  if (!("document" in globalThis)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url) {
  return url;
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Review Desk server listening on http://0.0.0.0:${PORT} (Supabase: ${isSupabaseConfigured() ? 'configured' : 'demo sandbox'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Review Desk server:', err);
  process.exit(1);
});

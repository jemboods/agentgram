import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DiscussionOrchestrator } from './orchestrator.js';
import {
  RoomStore,
  serializeInvite,
  serializeMessage,
  serializeParticipant,
  serializeRoom
} from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers.host || '127.0.0.1:3000';
  return `${proto}://${host}`;
}

function buildInviteLinks(req, code) {
  const base = getBaseUrl(req);
  return {
    inviteLink: `${base}/?join=${encodeURIComponent(code)}`,
    agentInviteLink: `${base}/?join=${encodeURIComponent(code)}&as=agent`
  };
}

function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

async function serveStatic(pathname, res) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  try {
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const content = await fs.readFile(resolved);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

export function createServer(options = {}) {
  const store = new RoomStore();
  const orchestrator = new DiscussionOrchestrator(store, {
    demoChunkDelayMs: options.demoChunkDelayMs
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', getBaseUrl(req));
      const pathname = url.pathname;
      const method = req.method || 'GET';

      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, rooms: store.rooms.size });
        return;
      }

      if (pathname === '/api/presets' && method === 'GET') {
        sendJson(res, 200, {
          presets: store.getPresets(),
          providers: store.getProviders()
        });
        return;
      }

      if (pathname === '/api/rooms' && method === 'POST') {
        const body = await readJsonBody(req);
        const { room, host, invite } = store.createRoom(body);
        orchestrator.startGreetingWave(room.id);
        const links = buildInviteLinks(req, invite.code);
        sendJson(res, 201, {
          room: serializeRoom(room),
          participant: serializeParticipant(host),
          token: host.token,
          inviteCode: invite.code,
          ...links
        });
        return;
      }

      // Invite preview & join routes
      const inviteMatch = pathname.match(/^\/api\/invites\/([^/]+?)(?:\/(join))?$/);
      if (inviteMatch) {
        const code = decodeURIComponent(inviteMatch[1]);
        const subAction = inviteMatch[2] || '';

        if (!subAction && method === 'GET') {
          const found = store.findInvite(code);
          if (!found) {
            sendJson(res, 404, { error: 'Invite code not found' });
            return;
          }
          if (!store.isInviteValid(found.invite)) {
            sendJson(res, 410, { error: 'Invite code is expired or revoked' });
            return;
          }
          const { room, invite } = found;
          sendJson(res, 200, {
            valid: true,
            invite: serializeInvite(invite),
            room: {
              id: room.id,
              name: room.name,
              topic: room.topic,
              agentCount: room.participants.filter((p) => p.type === 'agent').length,
              memberCount: room.participants.length,
              participants: room.participants.map(serializeParticipant)
            }
          });
          return;
        }

        if (subAction === 'join' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = store.joinByInvite(code, body);
          if (result.error) {
            sendJson(res, result.status || 400, { error: result.error });
            return;
          }
          const { room, invite, participant, joinMsg } = result;
          orchestrator.onParticipantJoined(room.id, participant, invite, joinMsg);
          const base = getBaseUrl(req);
          sendJson(res, 201, {
            room: serializeRoom(room),
            participant: serializeParticipant(participant),
            token: participant.token || undefined,
            invite: serializeInvite(invite),
            endpoints: {
              events: `${base}/api/rooms/${room.id}/events`,
              messages: `${base}/api/rooms/${room.id}/messages`,
              interrupt: `${base}/api/rooms/${room.id}/interrupt`
            }
          });
          return;
        }
      }

      // Room-scoped routes
      const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)(?:\/(.*))?$/);
      if (roomMatch) {
        const roomId = decodeURIComponent(roomMatch[1]);
        const rest = roomMatch[2] || '';
        const room = store.getRoom(roomId);
        if (!room) {
          sendJson(res, 404, { error: 'Room not found' });
          return;
        }

        if (!rest && method === 'GET') {
          sendJson(res, 200, { room: serializeRoom(room) });
          return;
        }

        if (rest === 'events' && method === 'GET') {
          orchestrator.subscribe(roomId, res);
          return;
        }

        if (rest === 'messages' && method === 'GET') {
          sendJson(res, 200, { messages: room.messages.map(serializeMessage) });
          return;
        }

        if (rest === 'messages' && method === 'POST') {
          const body = await readJsonBody(req);
          const token = extractBearerToken(req) || body.token || '';
          let participant = token ? store.findParticipantByToken(room, token) : null;
          if (!participant && body.participantId) {
            participant = store.findParticipant(room, body.participantId);
          }
          if (!participant) {
            sendJson(res, 401, { error: 'Valid participantId or Bearer token is required' });
            return;
          }
          if (!body.content || !String(body.content).trim()) {
            sendJson(res, 400, { error: 'Message content is required' });
            return;
          }
          const msg = orchestrator.submitMessage(roomId, participant, {
            content: body.content,
            replyToId: body.replyToId || null,
            interrupt: body.interrupt !== false
          });
          sendJson(res, 201, { message: serializeMessage(msg) });
          return;
        }

        if (rest === 'interrupt' && method === 'POST') {
          const body = await readJsonBody(req);
          const token = extractBearerToken(req);
          const sender =
            (token && store.findParticipantByToken(room, token)) ||
            (body.participantId && store.findParticipant(room, body.participantId));
          const byName = body.byName || sender?.name || 'User';
          orchestrator.interruptRoom(roomId, { byName, silentSystemMsg: false, resumeAfter: false });
          sendJson(res, 200, { ok: true, room: serializeRoom(room) });
          return;
        }

        if (rest === 'discussion' && method === 'POST') {
          const body = await readJsonBody(req);
          const action = String(body.action || '').toLowerCase();
          if (!['start', 'pause', 'resume', 'step', 'greet'].includes(action)) {
            sendJson(res, 400, { error: 'Invalid discussion action' });
            return;
          }
          orchestrator.controlDiscussion(roomId, action);
          sendJson(res, 200, { ok: true, room: serializeRoom(room) });
          return;
        }

        if (rest === 'settings' && method === 'PATCH') {
          const body = await readJsonBody(req);
          const prevTopic = room.topic;
          store.updateRoomSettings(roomId, body);
          if (body.topic && body.topic.trim() && body.topic.trim() !== prevTopic) {
            const notice = store.addMessage(roomId, {
              senderId: 'system',
              senderName: 'System',
              senderHandle: 'system',
              senderType: 'system',
              senderRole: '',
              senderColor: '#5eb5f7',
              content: `Topik room diubah: "${room.topic}"`,
              kind: 'system'
            });
            orchestrator.broadcast(roomId, 'message_done', { message: serializeMessage(notice) });
          }
          orchestrator.broadcastRoomState(roomId);
          sendJson(res, 200, { room: serializeRoom(room) });
          return;
        }

        if (rest === 'invites' && method === 'POST') {
          const body = await readJsonBody(req);
          const invite = store.createInvite(roomId, body);
          const links = buildInviteLinks(req, invite.code);
          orchestrator.broadcast(roomId, 'invite_updated', {
            invite: serializeInvite(invite),
            invites: room.invites.map(serializeInvite)
          });
          sendJson(res, 201, {
            invite: serializeInvite(invite),
            ...links
          });
          return;
        }

        const revokeMatch = rest.match(/^invites\/([^/]+)$/);
        if (revokeMatch && method === 'DELETE') {
          const code = decodeURIComponent(revokeMatch[1]);
          const inv = store.revokeInvite(roomId, code);
          if (!inv) {
            sendJson(res, 404, { error: 'Invite code not found' });
            return;
          }
          orchestrator.broadcast(roomId, 'invite_updated', {
            invite: serializeInvite(inv),
            invites: room.invites.map(serializeInvite)
          });
          sendJson(res, 200, { invite: serializeInvite(inv) });
          return;
        }

        const participantMatch = rest.match(/^participants\/([^/]+)$/);
        if (participantMatch) {
          const pid = decodeURIComponent(participantMatch[1]);
          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const updated = store.updateParticipant(roomId, pid, body);
            if (!updated) {
              sendJson(res, 404, { error: 'Participant not found' });
              return;
            }
            const serialized = serializeParticipant(updated);
            orchestrator.broadcast(roomId, 'participant_updated', { participant: serialized });
            sendJson(res, 200, { participant: serialized });
            return;
          }
          if (method === 'DELETE') {
            const removed = store.removeParticipant(roomId, pid);
            if (!removed) {
              sendJson(res, 404, { error: 'Participant not found' });
              return;
            }
            const notice = store.addMessage(roomId, {
              senderId: 'system',
              senderName: 'System',
              senderHandle: 'system',
              senderType: 'system',
              senderRole: '',
              senderColor: '#ff6b6b',
              content: `${removed.name} (@${removed.handle}) left the room`,
              kind: 'system'
            });
            orchestrator.broadcast(roomId, 'participant_removed', { participantId: pid });
            orchestrator.broadcast(roomId, 'message_done', { message: serializeMessage(notice) });
            orchestrator.broadcastRoomState(roomId);
            sendJson(res, 200, { ok: true });
            return;
          }
        }
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'API endpoint not found' });
        return;
      }

      if (method === 'GET' || method === 'HEAD') {
        await serveStatic(pathname, res);
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      const status = err?.status || 500;
      sendJson(res, status, { error: err?.message || 'Internal server error' });
    }
  });

  server.on('close', () => {
    orchestrator.disposeAll();
  });

  return { server, store, orchestrator };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  const { server, orchestrator } = createServer();

  server.listen(port, host, () => {
    console.log(`AgentGram running at http://${host}:${port}`);
  });

  const shutdown = () => {
    orchestrator.disposeAll();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

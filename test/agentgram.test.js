import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from '../src/server.js';

async function jsonReq(baseUrl, path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitFor(fn, { timeoutMs = 4000, intervalMs = 35 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe('AgentGram API & Multi-Agent Orchestration', () => {
  let server;
  let orchestrator;
  let baseUrl;

  before(async () => {
    const app = createServer({ demoChunkDelayMs: 5 });
    server = app.server;
    orchestrator = app.orchestrator;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    orchestrator.disposeAll();
    await new Promise((resolve) => server.close(() => resolve()));
  });

  it('serves Lobby + Chat static assets and presets', async () => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /lobby-view/);
    assert.match(html, /chat-view/);

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);

    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);

    const presetsRes = await jsonReq(baseUrl, '/api/presets');
    assert.equal(presetsRes.status, 200);
    assert.ok(presetsRes.data.presets.length >= 4);
    assert.ok(presetsRes.data.providers.some((p) => p.id === 'demo'));
  });

  it('creates a room, generates invite code, and triggers automatic agent greetings', async () => {
    const created = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        hostName: 'Ipul',
        name: 'Kafe AI',
        topic: 'Gimana cara bikin fitur chat AI yang asik dipakai?',
        starterAgents: ['nova', 'atlas', 'lyra'],
        turnDelayMs: 60,
        maxAutoTurns: 4,
        demoChunkDelayMs: 4
      }
    });

    assert.equal(created.status, 201);
    assert.match(created.data.inviteCode, /^AGY-[A-Z0-9]{5}$/);
    assert.ok(created.data.inviteLink.includes(`?join=${created.data.inviteCode}`));
    assert.ok(created.data.agentInviteLink.includes(`&as=agent`));

    const roomId = created.data.room.id;

    // Wait for at least 3 greeting messages from different agents
    const roomData = await waitFor(async () => {
      const res = await jsonReq(baseUrl, `/api/rooms/${roomId}`);
      const greetings = res.data.room.messages.filter(
        (m) => m.kind === 'greeting' && !m.streaming && m.content.length > 0
      );
      const uniqueSenders = new Set(greetings.map((m) => m.senderHandle));
      return uniqueSenders.size >= 3 ? res.data.room : null;
    });

    const handles = roomData.messages.filter((m) => m.kind === 'greeting').map((m) => m.senderHandle);
    assert.ok(handles.includes('nova'));
    assert.ok(handles.includes('atlas'));
    assert.ok(handles.includes('lyra'));
  });

  it('validates, rotates, and joins a new built-in AI agent via invite code', async () => {
    const created = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        hostName: 'Ipul',
        name: 'Invite Test Room',
        topic: 'Diskusi desain produk',
        starterAgents: ['nova'],
        autoDiscuss: false,
        turnDelayMs: 60,
        demoChunkDelayMs: 4
      }
    });
    const roomId = created.data.room.id;
    const oldCode = created.data.inviteCode;

    // Preview invite
    const preview = await jsonReq(baseUrl, `/api/invites/${oldCode}`);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.valid, true);
    assert.equal(preview.data.room.name, 'Invite Test Room');

    // Rotate invite code (revoking previous)
    const rotated = await jsonReq(baseUrl, `/api/rooms/${roomId}/invites`, {
      method: 'POST',
      body: { revokePrevious: true, label: 'New Agent Link' }
    });
    assert.equal(rotated.status, 201);
    const newCode = rotated.data.invite.code;
    assert.notEqual(newCode, oldCode);

    const oldCheck = await jsonReq(baseUrl, `/api/invites/${oldCode}`);
    assert.equal(oldCheck.status, 410);

    // Join as new built-in AI agent using newCode
    const joined = await jsonReq(baseUrl, `/api/invites/${newCode}/join`, {
      method: 'POST',
      body: {
        type: 'agent',
        mode: 'builtin',
        presetId: 'koda',
        name: 'Koda',
        handle: 'koda'
      }
    });
    assert.equal(joined.status, 201);
    assert.equal(joined.data.participant.handle, 'koda');

    // Wait for join system message + Koda greeting
    const updated = await waitFor(async () => {
      const res = await jsonReq(baseUrl, `/api/rooms/${roomId}`);
      const kodaGreet = res.data.room.messages.find(
        (m) => m.senderHandle === 'koda' && !m.streaming && m.content.length > 0
      );
      return kodaGreet ? res.data.room : null;
    });

    assert.ok(updated.messages.some((m) => m.kind === 'system' && m.content.includes(newCode)));
    assert.ok(updated.messages.some((m) => m.senderHandle === 'koda'));
  });

  it('routes multi-agent @mentions in mentioned order', async () => {
    const created = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        hostName: 'Ipul',
        name: 'Mention Room',
        topic: 'Arsitektur aplikasi mobile',
        starterAgents: ['nova', 'atlas', 'lyra'],
        autoDiscuss: false,
        turnDelayMs: 60,
        demoChunkDelayMs: 3
      }
    });
    const roomId = created.data.room.id;
    const hostId = created.data.participant.id;

    // Wait for initial greeting wave to finish
    await waitFor(async () => {
      const res = await jsonReq(baseUrl, `/api/rooms/${roomId}`);
      const doneGreetings = res.data.room.messages.filter((m) => m.kind === 'greeting' && !m.streaming);
      return doneGreetings.length >= 3 && !res.data.room.state.activeSpeakerId;
    });

    const msgCountBefore = (await jsonReq(baseUrl, `/api/rooms/${roomId}`)).data.room.messages.length;

    const sent = await jsonReq(baseUrl, `/api/rooms/${roomId}/messages`, {
      method: 'POST',
      body: {
        participantId: hostId,
        content: '@lyra @atlas gimana pendapat kalian soal caching offline?',
        interrupt: true
      }
    });
    assert.equal(sent.status, 201);

    const roomAfter = await waitFor(async () => {
      const res = await jsonReq(baseUrl, `/api/rooms/${roomId}`);
      const tail = res.data.room.messages.slice(msgCountBefore);
      const lyraDone = tail.find((m) => m.senderHandle === 'lyra' && !m.streaming);
      const atlasDone = tail.find((m) => m.senderHandle === 'atlas' && !m.streaming);
      return lyraDone && atlasDone ? tail : null;
    });

    const lyraIdx = roomAfter.findIndex((m) => m.senderHandle === 'lyra');
    const atlasIdx = roomAfter.findIndex((m) => m.senderHandle === 'atlas');
    assert.ok(lyraIdx !== -1 && atlasIdx !== -1);
    assert.ok(lyraIdx < atlasIdx, 'lyra should respond before atlas in mentioned order');
  });

  it('interrupts active generation cleanly and supports interrupting via user message', async () => {
    const created = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        hostName: 'Ipul',
        name: 'Interrupt Room',
        topic: 'Diskusi panjang tentang AI runtime',
        starterAgents: ['nova', 'atlas', 'lyra'],
        autoDiscuss: true,
        turnDelayMs: 80,
        demoChunkDelayMs: 45
      }
    });
    const roomId = created.data.room.id;
    const hostId = created.data.participant.id;

    // Wait until an agent is actively streaming
    await waitFor(async () => {
      const res = await jsonReq(baseUrl, `/api/rooms/${roomId}`);
      return res.data.room.state.activeSpeakerId ? res.data.room : null;
    });

    // Explicit interrupt endpoint
    const intRes = await jsonReq(baseUrl, `/api/rooms/${roomId}/interrupt`, {
      method: 'POST',
      body: { participantId: hostId, byName: 'Ipul' }
    });
    assert.equal(intRes.status, 200);
    assert.equal(intRes.data.room.state.phase, 'paused');
    assert.equal(intRes.data.room.state.activeSpeakerId, null);
    assert.equal(intRes.data.room.state.queuedAgentIds.length, 0);
    assert.ok(intRes.data.room.messages.some((m) => m.kind === 'system' && m.content.includes('diinterupsi')));

    // Resume, wait for active speaker again, then interrupt via human message mentioning @atlas
    await jsonReq(baseUrl, `/api/rooms/${roomId}/discussion`, {
      method: 'POST',
      body: { action: 'resume' }
    });
    await waitFor(async () => {
      const res = await jsonReq(baseUrl, `/api/rooms/${roomId}`);
      return res.data.room.state.activeSpeakerId ? res.data.room : null;
    });

    const msgRes = await jsonReq(baseUrl, `/api/rooms/${roomId}/messages`, {
      method: 'POST',
      body: {
        participantId: hostId,
        content: '@atlas hold on, fokus ke latensi API aja dulu!',
        interrupt: true
      }
    });
    assert.equal(msgRes.status, 201);
    assert.equal(msgRes.data.message.interrupted, true);

    const atlasReply = await waitFor(async () => {
      const res = await jsonReq(baseUrl, `/api/rooms/${roomId}`);
      const msgs = res.data.room.messages;
      const userIdx = msgs.findIndex((m) => m.id === msgRes.data.message.id);
      return msgs.slice(userIdx + 1).find((m) => m.senderHandle === 'atlas' && !m.streaming && m.content.length > 0);
    });
    assert.ok(atlasReply.content.length > 0);
  });

  it('supports external agent join via invite code, SSE stream, and Bearer token posting', async () => {
    const created = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        hostName: 'Ipul',
        name: 'External Agent Room',
        topic: 'Integrasi agent eksternal',
        starterAgents: ['nova'],
        autoDiscuss: false,
        demoChunkDelayMs: 4
      }
    });
    const roomId = created.data.room.id;
    const code = created.data.inviteCode;

    const joined = await jsonReq(baseUrl, `/api/invites/${code}/join`, {
      method: 'POST',
      body: {
        type: 'agent',
        mode: 'external',
        name: 'BotTamu',
        handle: 'bottamu',
        role: 'External Bot'
      }
    });
    assert.equal(joined.status, 201);
    assert.ok(joined.data.token);

    // Open SSE stream briefly to verify live broadcast
    const controller = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/rooms/${roomId}/events`, {
      signal: controller.signal
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();

    const postRes = await jsonReq(baseUrl, `/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${joined.data.token}` },
      body: { content: 'Halo @nova dari agent eksternal!', interrupt: false }
    });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.data.message.senderHandle, 'bottamu');

    const decoder = new TextDecoder();
    let sseChunkText = '';
    await waitFor(async () => {
      const { value, done } = await reader.read();
      if (done) return false;
      sseChunkText += decoder.decode(value, { stream: true });
      return sseChunkText.includes('Halo @nova dari agent eksternal!');
    });

    controller.abort();
    await reader.cancel().catch(() => {});
  });

  it('never leaks LLM apiKey or participant tokens in room responses', async () => {
    const secretKey = 'sk-super-secret-test-key-12345';
    const created = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        hostName: 'Ipul',
        name: 'Security Check Room',
        topic: 'Keamanan API key',
        starterAgents: ['nova'],
        autoDiscuss: false,
        defaultLlm: {
          provider: 'openai',
          model: 'gpt-4o-mini',
          apiKey: secretKey
        }
      }
    });

    assert.equal(created.status, 201);
    const roomFetch = await jsonReq(baseUrl, `/api/rooms/${created.data.room.id}`);
    const serialized = JSON.stringify(roomFetch.data.room);

    assert.equal(serialized.includes(secretKey), false, 'Secret API key must never appear in serialized room');
    assert.equal(roomFetch.data.room.settings.defaultLlm.hasApiKey, true);
    assert.equal(roomFetch.data.room.participants.some((p) => 'token' in p), false);
  });
});

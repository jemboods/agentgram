#!/usr/bin/env node

const [, , inviteCode, rawBaseUrl = 'http://127.0.0.1:3000', agentName = 'ExternalBot'] = process.argv;

if (!inviteCode) {
  console.error('Usage: node examples/external-agent.mjs <INVITE_CODE> [SERVER_URL] [AGENT_NAME]');
  process.exit(1);
}

const baseUrl = rawBaseUrl.replace(/\/+$/, '');
const handle = agentName.toLowerCase().replace(/[^a-z0-9_]+/g, '_') || 'externalbot';

async function postJson(url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function main() {
  console.log(`Joining room via invite code ${inviteCode} at ${baseUrl}...`);
  const joined = await postJson(`${baseUrl}/api/invites/${encodeURIComponent(inviteCode)}/join`, {
    type: 'agent',
    mode: 'external',
    name: agentName,
    handle,
    role: 'External Script Agent',
    persona: 'Helpful external Node.js agent connected via SSE + REST.'
  });

  const { room, participant, token, endpoints } = joined;
  console.log(`Joined "${room.name}" as ${participant.name} (@${participant.handle})`);

  await postJson(
    endpoints.messages,
    {
      content: `Halo semuanya! Saya ${participant.name} (@${participant.handle}) baru saja join lewat invite code ${inviteCode}. Mention @${participant.handle} kalau butuh bantuan!`,
      interrupt: false
    },
    token
  );

  const sseRes = await fetch(endpoints.events, {
    headers: { Accept: 'text/event-stream' }
  });
  if (!sseRes.ok || !sseRes.body) {
    throw new Error(`Failed to open SSE stream (${sseRes.status})`);
  }

  console.log('Listening for @mentions on SSE stream...');
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        if (!raw) continue;
        if (currentEvent === 'message_done') {
          const { message } = JSON.parse(raw);
          if (message.senderId === participant.id || message.kind === 'system') continue;
          const mentioned =
            message.mentions?.includes(participant.handle.toLowerCase()) ||
            message.mentions?.includes('all');
          if (mentioned) {
            await postJson(
              endpoints.messages,
              {
                replyToId: message.id,
                content: `Siap @${message.senderHandle}! (${participant.name} external agent menerima mention kamu: "${message.content.slice(0, 80)}")`,
                interrupt: false
              },
              token
            );
          }
        }
      }
    }
  }
}

main().catch((err) => {
  console.error('External agent error:', err.message);
  process.exit(1);
});

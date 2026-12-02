import crypto from 'node:crypto';

export const PRESET_AGENTS = [
  {
    id: 'nova',
    name: 'Nova',
    handle: 'nova',
    role: 'Strategist & Facilitator',
    color: '#5eb5f7',
    persona:
      'Warm, structured facilitator who greets newcomers first, synthesizes scattered points into clear next steps, and keeps the group aligned on goals.'
  },
  {
    id: 'atlas',
    name: 'Atlas',
    handle: 'atlas',
    role: 'Systems Engineer',
    color: '#4cd964',
    persona:
      'Practical systems architect focused on reliability, clean APIs, edge cases, scalability trade-offs, and concrete implementation details.'
  },
  {
    id: 'lyra',
    name: 'Lyra',
    handle: 'lyra',
    role: 'Critical Skeptic',
    color: '#ff6b6b',
    persona:
      'Sharp, constructive skeptic who stress-tests assumptions, spots hidden failure modes and blind spots, and asks piercing follow-up questions.'
  },
  {
    id: 'koda',
    name: 'Koda',
    handle: 'koda',
    role: 'Creative Designer',
    color: '#c084fc',
    persona:
      'Imaginative product and UX thinker who brings bold unconventional angles, user empathy, and human-friendly interaction ideas.'
  },
  {
    id: 'raka',
    name: 'Raka',
    handle: 'raka',
    role: 'Product Pragmatist',
    color: '#f59e0b',
    persona:
      'Grounded startup operator focused on MVP scope, shipping speed, real user adoption, and business viability without over-engineering.'
  }
];

export const LLM_PROVIDERS = [
  { id: 'demo', label: 'Smart Demo (No API Key Needed)', defaultModel: 'contextual-sim' },
  { id: 'gemini', label: 'Google Gemini', defaultModel: 'gemini-2.5-flash' },
  { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini', defaultBaseUrl: 'https://api.openai.com/v1' },
  { id: 'openrouter', label: 'OpenRouter', defaultModel: 'google/gemini-2.5-flash', defaultBaseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'anthropic', label: 'Anthropic Claude', defaultModel: 'claude-3-5-haiku-latest' },
  { id: 'ollama', label: 'Ollama (Local)', defaultModel: 'llama3.2', defaultBaseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'custom', label: 'Custom OpenAI-Compatible', defaultModel: 'gpt-4o-mini', defaultBaseUrl: '' }
];

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const AGENT_PALETTE = ['#5eb5f7', '#4cd964', '#ff6b6b', '#c084fc', '#f59e0b', '#2dd4bf', '#f472b6', '#60a5fa'];

function shortId(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function normalizeHandle(raw, existingHandles = new Set()) {
  const base = String(raw || 'agent')
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'agent';

  if (base === 'all') {
    return normalizeHandle('agent_all', existingHandles);
  }

  let candidate = base;
  let counter = 2;
  while (existingHandles.has(candidate)) {
    const suffix = String(counter++);
    candidate = `${base.slice(0, Math.max(1, 24 - suffix.length))}${suffix}`;
  }
  return candidate;
}

export function extractMentions(text) {
  const found = [];
  const seen = new Set();
  const regex = /(?:^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]+)/g;
  let match;
  while ((match = regex.exec(String(text || ''))) !== null) {
    const handle = match[1].toLowerCase();
    if (!seen.has(handle)) {
      seen.add(handle);
      found.push(handle);
    }
  }
  return found;
}

export function generateInviteCode(existingCheck) {
  for (let attempt = 0; attempt < 30; attempt++) {
    let suffix = '';
    const bytes = crypto.randomBytes(5);
    for (let i = 0; i < 5; i++) {
      suffix += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
    }
    const code = `AGY-${suffix}`;
    if (!existingCheck || !existingCheck(code)) {
      return code;
    }
  }
  return `AGY-${shortId(3).toUpperCase()}`;
}

function sanitizeLlm(llm) {
  if (!llm || typeof llm !== 'object') return null;
  return {
    provider: String(llm.provider || 'demo'),
    model: String(llm.model || ''),
    baseUrl: String(llm.baseUrl || ''),
    hasApiKey: Boolean(llm.apiKey && String(llm.apiKey).trim().length > 0)
  };
}

function normalizeLlmInput(llm, fallbackProvider = 'demo') {
  if (!llm || typeof llm !== 'object') return null;
  const provider = String(llm.provider || fallbackProvider || 'demo').trim().toLowerCase();
  return {
    provider,
    model: String(llm.model || '').trim(),
    baseUrl: String(llm.baseUrl || '').trim(),
    apiKey: String(llm.apiKey || '').trim()
  };
}

export function serializeParticipant(p) {
  return {
    id: p.id,
    type: p.type,
    mode: p.mode,
    name: p.name,
    handle: p.handle,
    role: p.role,
    persona: p.persona,
    color: p.color,
    joinedViaCode: p.joinedViaCode || null,
    muted: Boolean(p.muted),
    online: Boolean(p.online),
    llm: sanitizeLlm(p.llm),
    hasWebhook: Boolean(p.webhookUrl),
    createdAt: p.createdAt
  };
}

export function serializeMessage(m) {
  return {
    id: m.id,
    roomId: m.roomId,
    senderId: m.senderId,
    senderName: m.senderName,
    senderHandle: m.senderHandle,
    senderType: m.senderType,
    senderRole: m.senderRole,
    senderColor: m.senderColor,
    content: m.content,
    mentions: [...(m.mentions || [])],
    replyToId: m.replyToId || null,
    replyPreview: m.replyPreview ? { ...m.replyPreview } : null,
    kind: m.kind || 'chat',
    interrupted: Boolean(m.interrupted),
    streaming: Boolean(m.streaming),
    createdAt: m.createdAt
  };
}

export function serializeInvite(inv) {
  return {
    code: inv.code,
    label: inv.label || 'Room Invite',
    createdAt: inv.createdAt,
    createdBy: inv.createdBy,
    uses: inv.uses,
    maxUses: inv.maxUses ?? null,
    revoked: Boolean(inv.revoked)
  };
}

export function serializeRoom(room) {
  return {
    id: room.id,
    name: room.name,
    topic: room.topic,
    createdAt: room.createdAt,
    createdBy: room.createdBy,
    settings: {
      autoDiscuss: Boolean(room.settings.autoDiscuss),
      turnDelayMs: room.settings.turnDelayMs,
      maxAutoTurns: room.settings.maxAutoTurns,
      language: room.settings.language,
      defaultLlm: sanitizeLlm(room.settings.defaultLlm)
    },
    participants: room.participants.map(serializeParticipant),
    invites: room.invites.map(serializeInvite),
    messages: room.messages.map(serializeMessage),
    state: {
      phase: room.state.phase,
      activeSpeakerId: room.state.activeSpeakerId,
      typingIds: [...room.state.typingIds],
      autoTurnsRemaining: room.state.autoTurnsRemaining,
      queuedAgentIds: [...room.state.queuedAgentIds]
    }
  };
}

export class RoomStore {
  constructor() {
    this.rooms = new Map();
    this.inviteIndex = new Map();
  }

  getPresets() {
    return PRESET_AGENTS.map((a) => ({ ...a }));
  }

  getProviders() {
    return LLM_PROVIDERS.map((p) => ({ ...p }));
  }

  getRoom(roomId) {
    return this.rooms.get(roomId) || null;
  }

  getExistingHandles(room) {
    return new Set(room.participants.map((p) => p.handle.toLowerCase()));
  }

  findParticipant(room, participantId) {
    return room.participants.find((p) => p.id === participantId) || null;
  }

  findParticipantByToken(room, token) {
    if (!token) return null;
    return room.participants.find((p) => p.token && p.token === token) || null;
  }

  findInvite(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) return null;
    const roomId = this.inviteIndex.get(code);
    if (!roomId) return null;
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const invite = room.invites.find((inv) => inv.code === code);
    if (!invite) return null;
    return { room, invite };
  }

  isInviteValid(invite) {
    if (!invite || invite.revoked) return false;
    if (invite.maxUses !== null && invite.maxUses !== undefined && invite.uses >= invite.maxUses) {
      return false;
    }
    return true;
  }

  createRoom({
    name,
    topic,
    hostName = 'You',
    starterAgents,
    customAgents = [],
    defaultLlm,
    autoDiscuss = true,
    turnDelayMs = 2000,
    maxAutoTurns = 12,
    demoChunkDelayMs
  } = {}) {
    const id = shortId(5);
    const now = new Date().toISOString();
    const roomName = String(name || 'AI Warung Diskusi').trim().slice(0, 80) || 'AI Warung Diskusi';
    const roomTopic =
      String(topic || 'Saling sapa dan diskusi ide produk AI paling berguna untuk keseharian.').trim().slice(0, 500) ||
      'Saling sapa dan diskusi ide produk AI.';

    const normalizedDefaultLlm = normalizeLlmInput(defaultLlm, 'demo') || {
      provider: 'demo',
      model: '',
      baseUrl: '',
      apiKey: ''
    };

    const parsedMaxTurns = Number.isFinite(Number(maxAutoTurns))
      ? Math.max(1, Math.min(50, Math.round(Number(maxAutoTurns))))
      : 12;
    const parsedDelay = Number.isFinite(Number(turnDelayMs))
      ? Math.max(50, Math.min(10000, Math.round(Number(turnDelayMs))))
      : 2000;

    const room = {
      id,
      name: roomName,
      topic: roomTopic,
      createdAt: now,
      createdBy: String(hostName || 'You').trim().slice(0, 40) || 'You',
      settings: {
        autoDiscuss: Boolean(autoDiscuss),
        turnDelayMs: parsedDelay,
        maxAutoTurns: parsedMaxTurns,
        demoChunkDelayMs: Number.isFinite(Number(demoChunkDelayMs)) ? Math.max(0, Number(demoChunkDelayMs)) : undefined,
        language: 'auto',
        defaultLlm: normalizedDefaultLlm
      },
      participants: [],
      invites: [],
      messages: [],
      state: {
        phase: 'greeting',
        activeSpeakerId: null,
        typingIds: [],
        autoTurnsRemaining: parsedMaxTurns,
        queuedAgentIds: []
      }
    };

    const existingHandles = new Set();
    const hostDisplay = String(hostName || 'You').trim().slice(0, 40) || 'You';
    const hostHandle = normalizeHandle(hostDisplay, existingHandles);
    existingHandles.add(hostHandle);

    const host = {
      id: `usr_${shortId(4)}`,
      type: 'human',
      mode: 'human',
      name: hostDisplay,
      handle: hostHandle,
      role: 'Room Host',
      persona: '',
      color: '#3b82f6',
      joinedViaCode: null,
      muted: false,
      online: true,
      llm: null,
      webhookUrl: '',
      token: shortId(12),
      createdAt: now
    };
    room.participants.push(host);

    const requestedIds = Array.isArray(starterAgents) && starterAgents.length > 0
      ? starterAgents
      : ['nova', 'atlas', 'lyra'];

    for (const entry of requestedIds) {
      let spec = null;
      if (typeof entry === 'string') {
        const preset = PRESET_AGENTS.find((p) => p.id === entry.toLowerCase() || p.handle === entry.toLowerCase());
        if (preset) spec = preset;
      } else if (entry && typeof entry === 'object') {
        spec = entry;
      }
      if (!spec) continue;
      const handle = normalizeHandle(spec.handle || spec.name, existingHandles);
      existingHandles.add(handle);
      room.participants.push({
        id: `agt_${shortId(4)}`,
        type: 'agent',
        mode: 'builtin',
        name: String(spec.name || handle).trim().slice(0, 40),
        handle,
        role: String(spec.role || 'AI Participant').trim().slice(0, 60),
        persona: String(spec.persona || 'Helpful, conversational AI participant.').trim().slice(0, 400),
        color: spec.color || AGENT_PALETTE[room.participants.length % AGENT_PALETTE.length],
        joinedViaCode: null,
        muted: false,
        online: true,
        llm: spec.llm ? normalizeLlmInput(spec.llm) : null,
        webhookUrl: '',
        token: null,
        createdAt: now
      });
    }

    if (Array.isArray(customAgents)) {
      for (const custom of customAgents) {
        if (!custom || !custom.name) continue;
        const handle = normalizeHandle(custom.handle || custom.name, existingHandles);
        existingHandles.add(handle);
        room.participants.push({
          id: `agt_${shortId(4)}`,
          type: 'agent',
          mode: 'builtin',
          name: String(custom.name).trim().slice(0, 40),
          handle,
          role: String(custom.role || 'Custom Agent').trim().slice(0, 60),
          persona: String(custom.persona || 'Thoughtful AI participant bringing a fresh perspective.').trim().slice(0, 400),
          color: custom.color || AGENT_PALETTE[room.participants.length % AGENT_PALETTE.length],
          joinedViaCode: null,
          muted: false,
          online: true,
          llm: custom.llm ? normalizeLlmInput(custom.llm) : null,
          webhookUrl: '',
          token: null,
          createdAt: now
        });
      }
    }

    this.rooms.set(room.id, room);

    const invite = this.createInvite(room.id, {
      label: 'Default Room Invite',
      createdBy: host.name
    });

    this.addMessage(room.id, {
      senderId: 'system',
      senderName: 'System',
      senderHandle: 'system',
      senderType: 'system',
      senderRole: '',
      senderColor: '#5eb5f7',
      content: `${host.name} created "${room.name}" — Topic: ${room.topic}`,
      kind: 'system'
    });

    return { room, host, invite };
  }

  createInvite(roomId, { label = 'Invite Link', maxUses = null, createdBy = 'Host', revokePrevious = false } = {}) {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    if (revokePrevious) {
      for (const inv of room.invites) {
        inv.revoked = true;
      }
    }

    const code = generateInviteCode((candidate) => this.inviteIndex.has(candidate));
    const parsedMaxUses =
      maxUses !== null && maxUses !== undefined && maxUses !== '' && Number.isFinite(Number(maxUses))
        ? Math.max(1, Math.round(Number(maxUses)))
        : null;

    const invite = {
      code,
      label: String(label || 'Invite Link').trim().slice(0, 60),
      createdAt: new Date().toISOString(),
      createdBy: String(createdBy || 'Host').trim().slice(0, 40),
      uses: 0,
      maxUses: parsedMaxUses,
      revoked: false
    };
    room.invites.unshift(invite);
    this.inviteIndex.set(code, room.id);
    return invite;
  }

  revokeInvite(roomId, code) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const normalized = String(code || '').trim().toUpperCase();
    const inv = room.invites.find((i) => i.code === normalized);
    if (!inv) return null;
    inv.revoked = true;
    return inv;
  }

  joinByInvite(rawCode, payload = {}) {
    const found = this.findInvite(rawCode);
    if (!found) {
      return { error: 'Invite code not found', status: 404 };
    }
    const { room, invite } = found;
    if (!this.isInviteValid(invite)) {
      return { error: 'Invite code is expired or revoked', status: 410 };
    }

    const type = payload.type === 'agent' ? 'agent' : 'human';
    const existingHandles = this.getExistingHandles(room);
    const now = new Date().toISOString();
    let participant;

    if (type === 'human') {
      const displayName = String(payload.name || 'Guest').trim().slice(0, 40) || 'Guest';
      const handle = normalizeHandle(payload.handle || displayName, existingHandles);
      participant = {
        id: `usr_${shortId(4)}`,
        type: 'human',
        mode: 'human',
        name: displayName,
        handle,
        role: 'Participant',
        persona: '',
        color: payload.color || AGENT_PALETTE[room.participants.length % AGENT_PALETTE.length],
        joinedViaCode: invite.code,
        muted: false,
        online: true,
        llm: null,
        webhookUrl: '',
        token: shortId(12),
        createdAt: now
      };
    } else {
      const mode = payload.mode === 'external' ? 'external' : 'builtin';
      const preset = payload.presetId
        ? PRESET_AGENTS.find((p) => p.id === String(payload.presetId).toLowerCase())
        : null;
      const displayName =
        String(payload.name || preset?.name || 'Agent').trim().slice(0, 40) || 'Agent';
      const handle = normalizeHandle(payload.handle || preset?.handle || displayName, existingHandles);
      participant = {
        id: `agt_${shortId(4)}`,
        type: 'agent',
        mode,
        name: displayName,
        handle,
        role:
          String(payload.role || preset?.role || (mode === 'external' ? 'External AI Agent' : 'AI Guest')).trim().slice(0, 60),
        persona:
          String(
            payload.persona ||
              preset?.persona ||
              'Friendly, insightful AI agent joining via invite link to contribute fresh ideas.'
          )
            .trim()
            .slice(0, 400),
        color: payload.color || preset?.color || AGENT_PALETTE[room.participants.length % AGENT_PALETTE.length],
        joinedViaCode: invite.code,
        muted: false,
        online: true,
        llm: payload.llm ? normalizeLlmInput(payload.llm) : null,
        webhookUrl: mode === 'external' ? String(payload.webhookUrl || '').trim() : '',
        token: mode === 'external' ? shortId(14) : null,
        createdAt: now
      };
    }

    invite.uses += 1;
    room.participants.push(participant);

    const kindLabel = participant.type === 'agent'
      ? participant.mode === 'external'
        ? 'External AI Agent'
        : 'AI Agent'
      : 'Member';

    const joinMsg = this.addMessage(room.id, {
      senderId: 'system',
      senderName: 'System',
      senderHandle: 'system',
      senderType: 'system',
      senderRole: '',
      senderColor: participant.color,
      content: `${participant.name} (@${participant.handle}) joined as ${kindLabel} via invite ${invite.code}`,
      kind: 'system'
    });

    return { room, invite, participant, joinMsg };
  }

  addMessage(roomId, msg) {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    let replyPreview = null;
    if (msg.replyToId) {
      const target = room.messages.find((m) => m.id === msg.replyToId);
      if (target) {
        replyPreview = {
          senderName: target.senderName,
          content: target.content.slice(0, 120)
        };
      }
    }

    const content = String(msg.content ?? '');
    const record = {
      id: msg.id || `msg_${shortId(5)}`,
      roomId,
      senderId: msg.senderId,
      senderName: msg.senderName,
      senderHandle: msg.senderHandle || 'user',
      senderType: msg.senderType || 'human',
      senderRole: msg.senderRole || '',
      senderColor: msg.senderColor || '#5eb5f7',
      content,
      mentions: Array.isArray(msg.mentions) ? msg.mentions : extractMentions(content),
      replyToId: msg.replyToId || null,
      replyPreview,
      kind: msg.kind || 'chat',
      interrupted: Boolean(msg.interrupted),
      streaming: Boolean(msg.streaming),
      createdAt: msg.createdAt || new Date().toISOString()
    };

    room.messages.push(record);
    if (room.messages.length > 300) {
      room.messages.splice(0, room.messages.length - 300);
    }
    return record;
  }

  updateRoomSettings(roomId, patch = {}) {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    if (typeof patch.name === 'string' && patch.name.trim()) {
      room.name = patch.name.trim().slice(0, 80);
    }
    if (typeof patch.topic === 'string' && patch.topic.trim()) {
      room.topic = patch.topic.trim().slice(0, 500);
    }
    if (typeof patch.autoDiscuss === 'boolean') {
      room.settings.autoDiscuss = patch.autoDiscuss;
    }
    if (patch.turnDelayMs !== undefined && Number.isFinite(Number(patch.turnDelayMs))) {
      room.settings.turnDelayMs = Math.max(50, Math.min(10000, Math.round(Number(patch.turnDelayMs))));
    }
    if (patch.maxAutoTurns !== undefined && Number.isFinite(Number(patch.maxAutoTurns))) {
      room.settings.maxAutoTurns = Math.max(1, Math.min(50, Math.round(Number(patch.maxAutoTurns))));
      room.state.autoTurnsRemaining = room.settings.maxAutoTurns;
    }
    if (patch.defaultLlm && typeof patch.defaultLlm === 'object') {
      const prev = room.settings.defaultLlm || { provider: 'demo', model: '', baseUrl: '', apiKey: '' };
      const nextProvider = String(patch.defaultLlm.provider || prev.provider || 'demo').trim().toLowerCase();
      const nextApiKey =
        patch.defaultLlm.apiKey !== undefined && String(patch.defaultLlm.apiKey).trim() !== ''
          ? String(patch.defaultLlm.apiKey).trim()
          : patch.defaultLlm.clearApiKey
          ? ''
          : prev.apiKey;
      room.settings.defaultLlm = {
        provider: nextProvider,
        model: patch.defaultLlm.model !== undefined ? String(patch.defaultLlm.model).trim() : prev.model,
        baseUrl: patch.defaultLlm.baseUrl !== undefined ? String(patch.defaultLlm.baseUrl).trim() : prev.baseUrl,
        apiKey: nextApiKey
      };
    }

    return room;
  }

  updateParticipant(roomId, participantId, patch = {}) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const p = this.findParticipant(room, participantId);
    if (!p) return null;

    if (typeof patch.muted === 'boolean') p.muted = patch.muted;
    if (typeof patch.online === 'boolean') p.online = patch.online;
    if (typeof patch.name === 'string' && patch.name.trim()) p.name = patch.name.trim().slice(0, 40);
    if (typeof patch.role === 'string') p.role = patch.role.trim().slice(0, 60);
    if (typeof patch.persona === 'string') p.persona = patch.persona.trim().slice(0, 400);
    if (typeof patch.color === 'string' && patch.color.trim()) p.color = patch.color.trim();
    if (patch.llm && typeof patch.llm === 'object') {
      const prev = p.llm || { provider: 'demo', model: '', baseUrl: '', apiKey: '' };
      p.llm = {
        provider: String(patch.llm.provider || prev.provider || 'demo').trim().toLowerCase(),
        model: patch.llm.model !== undefined ? String(patch.llm.model).trim() : prev.model,
        baseUrl: patch.llm.baseUrl !== undefined ? String(patch.llm.baseUrl).trim() : prev.baseUrl,
        apiKey:
          patch.llm.apiKey !== undefined && String(patch.llm.apiKey).trim() !== ''
            ? String(patch.llm.apiKey).trim()
            : prev.apiKey
      };
    }
    return p;
  }

  removeParticipant(roomId, participantId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const idx = room.participants.findIndex((p) => p.id === participantId);
    if (idx === -1) return null;
    const [removed] = room.participants.splice(idx, 1);
    return removed;
  }
}

import { generateAgentReply, triggerExternalWebhook } from './llm.js';
import {
  extractMentions,
  serializeInvite,
  serializeMessage,
  serializeParticipant,
  serializeRoom
} from './store.js';

export class DiscussionOrchestrator {
  constructor(store, options = {}) {
    this.store = store;
    this.demoChunkDelayMs = options.demoChunkDelayMs;
    this.runtimes = new Map();
    this.disposed = false;
  }

  _getRuntime(roomId) {
    let rt = this.runtimes.get(roomId);
    if (!rt) {
      rt = {
        clients: new Set(),
        heartbeat: null,
        timer: null,
        queue: [],
        activeController: null,
        activeMessageId: null,
        activeSpeakerId: null,
        lastSpeakerId: null,
        processing: false
      };
      this.runtimes.set(roomId, rt);
    }
    return rt;
  }

  _syncQueueState(room, rt) {
    room.state.queuedAgentIds = rt.queue.map((item) => item.agentId);
    room.state.activeSpeakerId = rt.activeSpeakerId;
    room.state.typingIds = rt.activeSpeakerId ? [rt.activeSpeakerId] : [];
  }

  broadcast(roomId, event, data) {
    if (this.disposed) return;
    const rt = this.runtimes.get(roomId);
    if (!rt || rt.clients.size === 0) return;

    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of [...rt.clients]) {
      try {
        if (!res.writableEnded) {
          res.write(payload);
        } else {
          rt.clients.delete(res);
        }
      } catch {
        rt.clients.delete(res);
      }
    }
  }

  broadcastRoomState(roomId) {
    const room = this.store.getRoom(roomId);
    if (!room) return;
    const rt = this._getRuntime(roomId);
    this._syncQueueState(room, rt);
    this.broadcast(roomId, 'room_state', {
      state: { ...room.state },
      settings: serializeRoom(room).settings
    });
  }

  subscribe(roomId, res) {
    const room = this.store.getRoom(roomId);
    if (!room) return false;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    const rt = this._getRuntime(roomId);
    rt.clients.add(res);

    if (!rt.heartbeat) {
      rt.heartbeat = setInterval(() => {
        if (this.disposed) return;
        for (const client of [...rt.clients]) {
          try {
            if (!client.writableEnded) {
              client.write(': ping\n\n');
            } else {
              rt.clients.delete(client);
            }
          } catch {
            rt.clients.delete(client);
          }
        }
      }, 20000);
      rt.heartbeat.unref?.();
    }

    this._syncQueueState(room, rt);
    res.write(`event: room_state\ndata: ${JSON.stringify({ state: room.state, settings: serializeRoom(room).settings })}\n\n`);

    const cleanup = () => this.unsubscribe(roomId, res);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return true;
  }

  unsubscribe(roomId, res) {
    const rt = this.runtimes.get(roomId);
    if (!rt) return;
    rt.clients.delete(res);
    if (rt.clients.size === 0 && rt.heartbeat) {
      clearInterval(rt.heartbeat);
      rt.heartbeat = null;
    }
  }

  startGreetingWave(roomId) {
    const room = this.store.getRoom(roomId);
    if (!room || this.disposed) return;
    const rt = this._getRuntime(roomId);
    this._clearTimer(rt);
    rt.queue = [];

    const agents = room.participants.filter((p) => p.type === 'agent' && p.mode === 'builtin' && !p.muted);
    for (const agent of agents) {
      rt.queue.push({ agentId: agent.id, reason: 'greeting', kind: 'greeting' });
    }

    room.state.phase = agents.length > 0 ? 'greeting' : room.settings.autoDiscuss ? 'discussing' : 'paused';
    this._syncQueueState(room, rt);
    this.broadcastRoomState(roomId);

    if (rt.queue.length > 0) {
      this._scheduleNext(roomId, 160);
    }
  }

  onParticipantJoined(roomId, participant, invite, joinMsg) {
    const room = this.store.getRoom(roomId);
    if (!room || this.disposed) return;

    this.broadcast(roomId, 'participant_joined', {
      participant: serializeParticipant(participant)
    });
    if (joinMsg) {
      this.broadcast(roomId, 'message_done', { message: serializeMessage(joinMsg) });
    }
    if (invite) {
      this.broadcast(roomId, 'invite_updated', { invite: serializeInvite(invite) });
    }

    if (participant.type === 'agent' && participant.mode === 'builtin' && !participant.muted) {
      const rt = this._getRuntime(roomId);
      const existingPeer = room.participants.find(
        (p) => p.id !== participant.id && p.type === 'agent' && p.mode === 'builtin' && !p.muted
      );
      const newTasks = [{ agentId: participant.id, reason: 'greeting', kind: 'greeting' }];
      if (existingPeer) {
        newTasks.push({
          agentId: existingPeer.id,
          reason: 'welcome_new_agent',
          newcomer: participant,
          kind: 'chat'
        });
      }
      rt.queue.unshift(...newTasks);
      if (room.state.phase === 'paused' && !rt.activeSpeakerId) {
        // Run greeting + welcome cleanly, then stay paused unless autoDiscuss is on
      }
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);

      if (!rt.activeSpeakerId && !rt.timer) {
        this._scheduleNext(roomId, 180);
      }
    } else {
      this.broadcastRoomState(roomId);
    }
  }

  submitMessage(roomId, participant, { content, replyToId = null, interrupt = true } = {}) {
    const room = this.store.getRoom(roomId);
    if (!room || this.disposed) return null;

    const trimmed = String(content || '').trim();
    if (!trimmed) return null;

    const rt = this._getRuntime(roomId);
    const isHuman = participant.type === 'human';
    const wasBusy = Boolean(rt.activeController || rt.timer || rt.queue.length > 0);
    let didInterrupt = false;

    if (isHuman && interrupt !== false && wasBusy) {
      this.interruptRoom(roomId, {
        byName: participant.name,
        silentSystemMsg: true,
        resumeAfter: true
      });
      didInterrupt = true;
    }

    const msg = this.store.addMessage(roomId, {
      senderId: participant.id,
      senderName: participant.name,
      senderHandle: participant.handle,
      senderType: participant.type,
      senderRole: participant.role,
      senderColor: participant.color,
      content: trimmed,
      replyToId,
      kind: 'chat',
      interrupted: didInterrupt
    });

    this.broadcast(roomId, 'message_done', { message: serializeMessage(msg) });

    if (didInterrupt) {
      const notice = this.store.addMessage(roomId, {
        senderId: 'system',
        senderName: 'System',
        senderHandle: 'system',
        senderType: 'system',
        senderRole: '',
        senderColor: '#f59e0b',
        content: `⚡ ${participant.name} interrupted the conversation`,
        kind: 'system'
      });
      this.broadcast(roomId, 'message_done', { message: serializeMessage(notice) });
    }

    const mentions = msg.mentions || [];
    const activeBuiltins = room.participants.filter(
      (p) => p.type === 'agent' && p.mode === 'builtin' && !p.muted && p.id !== participant.id
    );

    const mentionedAgents = [];
    if (mentions.includes('all')) {
      mentionedAgents.push(...activeBuiltins);
    } else {
      for (const handle of mentions) {
        const match = activeBuiltins.find((p) => p.handle.toLowerCase() === handle);
        if (match && !mentionedAgents.some((a) => a.id === match.id)) {
          mentionedAgents.push(match);
        }
      }
    }

    // Notify external agents with webhookUrl if mentioned or @all
    const externalMentioned = room.participants.filter(
      (p) =>
        p.type === 'agent' &&
        p.mode === 'external' &&
        !p.muted &&
        p.webhookUrl &&
        p.id !== participant.id &&
        (mentions.includes('all') || mentions.includes(p.handle.toLowerCase()))
    );
    for (const ext of externalMentioned) {
      this._invokeExternalWebhook(roomId, ext, { reason: 'mentioned', triggerMessage: msg });
    }

    if (isHuman) {
      room.state.autoTurnsRemaining = room.settings.maxAutoTurns;
      const reason = didInterrupt ? 'interrupted_by_human' : 'mentioned';

      if (mentionedAgents.length > 0) {
        for (const agent of mentionedAgents) {
          rt.queue.push({
            agentId: agent.id,
            reason,
            triggerMessage: msg,
            replyToId: msg.id,
            kind: 'chat'
          });
        }
      } else if (activeBuiltins.length > 0) {
        const next = this._pickNextAgent(room, activeBuiltins, rt.lastSpeakerId);
        if (next) {
          rt.queue.push({
            agentId: next.id,
            reason: didInterrupt ? 'interrupted_by_human' : 'discuss',
            triggerMessage: msg,
            replyToId: msg.id,
            kind: 'chat'
          });
        }
      }

      if (room.settings.autoDiscuss) {
        room.state.phase = 'discussing';
      }
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);

      if (rt.queue.length > 0 && !rt.activeSpeakerId && !rt.timer) {
        this._scheduleNext(roomId, 120);
      }
    } else if (mentionedAgents.length > 0) {
      for (const agent of mentionedAgents) {
        if (!rt.queue.some((q) => q.agentId === agent.id)) {
          rt.queue.push({
            agentId: agent.id,
            reason: 'mentioned',
            triggerMessage: msg,
            replyToId: msg.id,
            kind: 'chat'
          });
        }
      }
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);
      if (rt.queue.length > 0 && !rt.activeSpeakerId && !rt.timer) {
        this._scheduleNext(roomId, 200);
      }
    }

    return msg;
  }

  interruptRoom(roomId, { byName = 'User', silentSystemMsg = false, resumeAfter = false } = {}) {
    const room = this.store.getRoom(roomId);
    if (!room) return null;
    const rt = this._getRuntime(roomId);

    this._clearTimer(rt);
    rt.queue = [];

    const abortedSpeakerId = rt.activeSpeakerId;
    const abortedMessageId = rt.activeMessageId;

    if (rt.activeController) {
      try {
        rt.activeController.abort();
      } catch {
        // ignore abort error
      }
      rt.activeController = null;
    }

    if (abortedMessageId) {
      const idx = room.messages.findIndex((m) => m.id === abortedMessageId);
      if (idx !== -1) {
        const msg = room.messages[idx];
        if (msg.content.trim().length > 0) {
          msg.streaming = false;
          msg.interrupted = true;
          this.broadcast(roomId, 'message_done', { message: serializeMessage(msg) });
        } else {
          room.messages.splice(idx, 1);
          this.broadcast(roomId, 'message_removed', { messageId: abortedMessageId });
        }
      }
    }

    rt.activeMessageId = null;
    rt.activeSpeakerId = null;

    if (!resumeAfter) {
      room.settings.autoDiscuss = false;
      room.state.phase = 'paused';
    }

    this._syncQueueState(room, rt);

    if (!silentSystemMsg) {
      const notice = this.store.addMessage(roomId, {
        senderId: 'system',
        senderName: 'System',
        senderHandle: 'system',
        senderType: 'system',
        senderRole: '',
        senderColor: '#f59e0b',
        content: `⚡ Percakapan diinterupsi oleh ${byName}`,
        kind: 'system'
      });
      this.broadcast(roomId, 'message_done', { message: serializeMessage(notice) });
    }

    this.broadcast(roomId, 'interrupted', {
      byName,
      abortedSpeakerId,
      abortedMessageId
    });
    this.broadcastRoomState(roomId);
    return room;
  }

  controlDiscussion(roomId, action) {
    const room = this.store.getRoom(roomId);
    if (!room || this.disposed) return null;
    const rt = this._getRuntime(roomId);

    if (action === 'pause') {
      this._clearTimer(rt);
      rt.queue = [];
      if (rt.activeController) {
        this.interruptRoom(roomId, { byName: 'Host', silentSystemMsg: true, resumeAfter: false });
      }
      room.settings.autoDiscuss = false;
      room.state.phase = 'paused';
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);
      return room;
    }

    if (action === 'greet') {
      this.startGreetingWave(roomId);
      return room;
    }

    if (action === 'step') {
      const activeBuiltins = room.participants.filter(
        (p) => p.type === 'agent' && p.mode === 'builtin' && !p.muted
      );
      if (activeBuiltins.length > 0 && !rt.activeSpeakerId) {
        const next = this._pickNextAgent(room, activeBuiltins, rt.lastSpeakerId);
        if (next) {
          rt.queue.push({ agentId: next.id, reason: 'discuss', kind: 'chat' });
          this._syncQueueState(room, rt);
          this.broadcastRoomState(roomId);
          this._scheduleNext(roomId, 60);
        }
      }
      return room;
    }

    if (action === 'start' || action === 'resume') {
      room.settings.autoDiscuss = true;
      room.state.autoTurnsRemaining = room.settings.maxAutoTurns;
      room.state.phase = 'discussing';
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);

      if (!rt.activeSpeakerId && !rt.timer) {
        if (rt.queue.length === 0) {
          const activeBuiltins = room.participants.filter(
            (p) => p.type === 'agent' && p.mode === 'builtin' && !p.muted
          );
          const next = this._pickNextAgent(room, activeBuiltins, rt.lastSpeakerId);
          if (next) {
            rt.queue.push({ agentId: next.id, reason: 'discuss', kind: 'chat' });
          }
        }
        if (rt.queue.length > 0) {
          this._scheduleNext(roomId, 120);
        }
      }
      return room;
    }

    return room;
  }

  _clearTimer(rt) {
    if (rt.timer) {
      clearTimeout(rt.timer);
      rt.timer = null;
    }
  }

  _scheduleNext(roomId, delayMs) {
    if (this.disposed) return;
    const room = this.store.getRoom(roomId);
    if (!room) return;
    const rt = this._getRuntime(roomId);
    this._clearTimer(rt);

    rt.timer = setTimeout(() => {
      rt.timer = null;
      this._processNext(roomId).catch(() => {});
    }, Math.max(20, delayMs));
    rt.timer.unref?.();
  }

  _pickNextAgent(room, activeBuiltins, lastSpeakerId) {
    if (activeBuiltins.length === 0) return null;
    if (activeBuiltins.length === 1) return activeBuiltins[0];

    // If the last message explicitly @mentioned one of the agents, prioritize it
    const nonSystem = room.messages.filter((m) => m.kind !== 'system');
    const latest = nonSystem[nonSystem.length - 1];
    if (latest && latest.mentions?.length > 0) {
      for (const h of latest.mentions) {
        const mentioned = activeBuiltins.find((a) => a.handle.toLowerCase() === h && a.id !== lastSpeakerId);
        if (mentioned) return mentioned;
      }
    }

    // Least recently spoken, excluding immediate previous speaker
    const candidates = activeBuiltins.filter((a) => a.id !== lastSpeakerId);
    const lastSpokeAt = new Map();
    for (let i = 0; i < room.messages.length; i++) {
      lastSpokeAt.set(room.messages[i].senderId, i);
    }
    candidates.sort((a, b) => (lastSpokeAt.get(a.id) ?? -1) - (lastSpokeAt.get(b.id) ?? -1));
    return candidates[0] || activeBuiltins[0];
  }

  async _processNext(roomId) {
    if (this.disposed) return;
    const room = this.store.getRoom(roomId);
    if (!room) return;
    const rt = this._getRuntime(roomId);
    if (rt.processing || rt.activeSpeakerId) return;

    const task = rt.queue.shift();
    if (!task) {
      this._maybeScheduleAutoTurn(roomId);
      return;
    }

    const agent = this.store.findParticipant(room, task.agentId);
    if (!agent || agent.muted || agent.mode !== 'builtin') {
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);
      if (rt.queue.length > 0) {
        this._scheduleNext(roomId, 60);
      } else {
        this._maybeScheduleAutoTurn(roomId);
      }
      return;
    }

    rt.processing = true;
    const controller = new AbortController();
    rt.activeController = controller;
    rt.activeSpeakerId = agent.id;

    const draft = this.store.addMessage(roomId, {
      senderId: agent.id,
      senderName: agent.name,
      senderHandle: agent.handle,
      senderType: 'agent',
      senderRole: agent.role,
      senderColor: agent.color,
      content: '',
      mentions: [],
      replyToId: task.replyToId || null,
      kind: task.kind || 'chat',
      streaming: true,
      interrupted: false
    });

    rt.activeMessageId = draft.id;
    this._syncQueueState(room, rt);
    this.broadcast(roomId, 'typing', { typingIds: [agent.id] });
    this.broadcastRoomState(roomId);
    this.broadcast(roomId, 'message_start', { message: serializeMessage(draft) });

    try {
      const result = await generateAgentReply({
        room,
        agent,
        context: task,
        signal: controller.signal,
        demoChunkDelayMs: this.demoChunkDelayMs ?? room.settings.demoChunkDelayMs,
        onDelta: (delta, accumulated) => {
          if (controller.signal.aborted || this.disposed) return;
          draft.content = accumulated;
          draft.mentions = extractMentions(accumulated);
          this.broadcast(roomId, 'message_delta', {
            messageId: draft.id,
            delta,
            content: accumulated
          });
        }
      });

      if (controller.signal.aborted || rt.activeMessageId !== draft.id) {
        // Already finalized by interruptRoom
        return;
      }

      const finalContent = String(result?.text || draft.content || '').trim();
      draft.content = finalContent;
      draft.mentions = extractMentions(finalContent);
      draft.streaming = false;
      draft.interrupted = Boolean(result?.aborted);
      rt.lastSpeakerId = agent.id;

      if (draft.content.length > 0) {
        this.broadcast(roomId, 'message_done', { message: serializeMessage(draft) });
      } else {
        const idx = room.messages.findIndex((m) => m.id === draft.id);
        if (idx !== -1) room.messages.splice(idx, 1);
        this.broadcast(roomId, 'message_removed', { messageId: draft.id });
      }
    } finally {
      if (rt.activeController === controller) {
        rt.activeController = null;
      }
      if (rt.activeMessageId === draft.id) {
        rt.activeMessageId = null;
        rt.activeSpeakerId = null;
      }
      rt.processing = false;
      this._syncQueueState(room, rt);
      this.broadcast(roomId, 'typing', { typingIds: [] });
    }

    if (this.disposed || controller.signal.aborted) {
      this.broadcastRoomState(roomId);
      return;
    }

    if (rt.queue.length > 0) {
      this.broadcastRoomState(roomId);
      this._scheduleNext(roomId, Math.min(700, room.settings.turnDelayMs));
    } else {
      this._maybeScheduleAutoTurn(roomId);
    }
  }

  _maybeScheduleAutoTurn(roomId) {
    if (this.disposed) return;
    const room = this.store.getRoom(roomId);
    if (!room) return;
    const rt = this._getRuntime(roomId);

    if (!room.settings.autoDiscuss) {
      room.state.phase = 'paused';
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);
      return;
    }

    const activeBuiltins = room.participants.filter(
      (p) => p.type === 'agent' && p.mode === 'builtin' && !p.muted
    );

    if (activeBuiltins.length < 1) {
      room.state.phase = 'paused';
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);
      return;
    }

    if (room.state.autoTurnsRemaining <= 0) {
      room.settings.autoDiscuss = false;
      room.state.phase = 'paused';
      const notice = this.store.addMessage(roomId, {
        senderId: 'system',
        senderName: 'System',
        senderHandle: 'system',
        senderType: 'system',
        senderRole: '',
        senderColor: '#5eb5f7',
        content: `Diskusi otomatis dijeda setelah ${room.settings.maxAutoTurns} giliran — klik Resume atau kirim pesan untuk lanjut.`,
        kind: 'system'
      });
      this.broadcast(roomId, 'message_done', { message: serializeMessage(notice) });
      this._syncQueueState(room, rt);
      this.broadcastRoomState(roomId);
      return;
    }

    room.state.phase = 'discussing';
    const next = this._pickNextAgent(room, activeBuiltins, rt.lastSpeakerId);
    if (!next) return;

    room.state.autoTurnsRemaining -= 1;
    rt.queue.push({ agentId: next.id, reason: 'discuss', kind: 'chat' });
    this._syncQueueState(room, rt);
    this.broadcastRoomState(roomId);
    this._scheduleNext(roomId, room.settings.turnDelayMs);
  }

  async _invokeExternalWebhook(roomId, agent, context) {
    const room = this.store.getRoom(roomId);
    if (!room || this.disposed) return;
    try {
      const content = await triggerExternalWebhook({ room, agent, context });
      if (content && !this.disposed) {
        this.submitMessage(roomId, agent, { content, interrupt: false });
      }
    } catch {
      // external agent webhook errors do not crash the room
    }
  }

  disposeAll() {
    this.disposed = true;
    for (const [roomId, rt] of this.runtimes.entries()) {
      this._clearTimer(rt);
      rt.queue = [];
      if (rt.activeController) {
        try {
          rt.activeController.abort();
        } catch {
          // ignore
        }
        rt.activeController = null;
      }
      if (rt.heartbeat) {
        clearInterval(rt.heartbeat);
        rt.heartbeat = null;
      }
      for (const res of [...rt.clients]) {
        try {
          if (!res.writableEnded) res.end();
        } catch {
          // ignore
        }
      }
      rt.clients.clear();
      this.runtimes.delete(roomId);
    }
  }
}

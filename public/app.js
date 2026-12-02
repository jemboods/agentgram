(() => {
  const state = {
    presets: [],
    providers: [],
    selectedStarters: new Set(['nova', 'atlas', 'lyra']),
    joinAs: 'human',
    room: null,
    self: null,
    token: null,
    eventSource: null,
    replyTo: null,
    mentionState: { open: false, startIdx: -1, query: '', items: [], activeIdx: 0 },
    theme: localStorage.getItem('agentgram_theme') || 'dark'
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function initials(name) {
    const parts = String(name || 'A').trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  function showToast(msg) {
    const toast = $('toast');
    toast.textContent = msg;
    toast.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.add('hidden'), 2400);
  }

  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    localStorage.setItem('agentgram_theme', state.theme);
    const icon = state.theme === 'dark' ? '☀' : '☾';
    $('lobby-theme-btn').textContent = icon;
    $('chat-theme-btn').textContent = icon;
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body !== undefined && !(opts.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
    }
    if (state.token) {
      headers.Authorization = `Bearer ${state.token}`;
    }
    const res = await fetch(url, {
      ...opts,
      headers,
      body: opts.body !== undefined && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function extractInviteCode(raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    try {
      if (val.includes('://') || val.includes('?join=')) {
        const u = new URL(val.startsWith('http') ? val : `http://local/${val.replace(/^\/+/, '')}`);
        const q = u.searchParams.get('join');
        if (q) return q.trim().toUpperCase();
      }
    } catch {
      // fallback regex
    }
    const match = val.match(/(AGY-[A-Z0-9]+)/i);
    if (match) return match[1].toUpperCase();
    return val.toUpperCase();
  }

  function renderProviderSelect(selectEl, includeInherit = false) {
    selectEl.innerHTML = includeInherit ? '<option value="">Use Room Default</option>' : '';
    for (const p of state.providers) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      selectEl.appendChild(opt);
    }
  }

  function renderPresetOptions(selectEl) {
    selectEl.innerHTML = '<option value="">Custom AI Agent</option>';
    for (const p of state.presets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} (@${p.handle}) — ${p.role}`;
      selectEl.appendChild(opt);
    }
  }

  function renderStarterChips() {
    const grid = $('starter-agents-grid');
    grid.innerHTML = '';
    for (const agent of state.presets) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `agent-chip ${state.selectedStarters.has(agent.id) ? 'selected' : ''}`;
      chip.innerHTML = `
        <span class="chip-dot" style="background:${escapeHtml(agent.color)}"></span>
        <span>${escapeHtml(agent.name)}</span>
        <span class="chip-role">${escapeHtml(agent.role.split('&')[0].trim())}</span>
      `;
      chip.addEventListener('click', () => {
        if (state.selectedStarters.has(agent.id)) {
          if (state.selectedStarters.size <= 1) {
            showToast('Keep at least 1 starter agent');
            return;
          }
          state.selectedStarters.delete(agent.id);
        } else {
          state.selectedStarters.add(agent.id);
        }
        renderStarterChips();
      });
      grid.appendChild(chip);
    }
  }

  function switchLobbyTab(tab) {
    const isCreate = tab === 'create';
    $('tab-create').classList.toggle('active', isCreate);
    $('tab-join').classList.toggle('active', !isCreate);
    $('create-form').classList.toggle('hidden', !isCreate);
    $('join-form').classList.toggle('hidden', isCreate);
  }

  function setJoinAs(mode) {
    state.joinAs = mode === 'agent' ? 'agent' : 'human';
    $('join-as-human').classList.toggle('active', state.joinAs === 'human');
    $('join-as-agent').classList.toggle('active', state.joinAs === 'agent');
    $('join-human-fields').classList.toggle('hidden', state.joinAs !== 'human');
    $('join-agent-fields').classList.toggle('hidden', state.joinAs !== 'agent');
  }

  async function checkInvitePreview() {
    const code = extractInviteCode($('join-code-input').value);
    const preview = $('invite-preview');
    const errEl = $('join-error');
    errEl.classList.add('hidden');
    if (!code) {
      preview.classList.add('hidden');
      return;
    }
    try {
      const data = await api(`/api/invites/${encodeURIComponent(code)}`);
      const r = data.room;
      preview.innerHTML = `
        <strong>${escapeHtml(r.name)}</strong>
        <div>Topic: ${escapeHtml(r.topic)}</div>
        <div style="margin-top:4px;color:var(--accent)">${r.agentCount} AI agents • ${r.memberCount} total members</div>
      `;
      preview.classList.remove('hidden');
    } catch (err) {
      preview.classList.add('hidden');
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  }

  function enterRoom(room, participant, token) {
    state.room = room;
    state.self = participant;
    state.token = token || null;
    state.replyTo = null;

    $('lobby-view').classList.add('hidden');
    $('chat-view').classList.remove('hidden');

    const url = new URL(window.location.href);
    url.searchParams.delete('join');
    url.searchParams.delete('as');
    window.history.replaceState({}, '', url.pathname);

    renderAllRoomUI();
    connectSSE();
    $('composer-input').focus();
  }

  function leaveRoom() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    state.room = null;
    state.self = null;
    state.token = null;
    state.replyTo = null;
    $('chat-view').classList.add('hidden');
    $('lobby-view').classList.remove('hidden');
    closeAllModals();
  }

  function getActiveInvite() {
    if (!state.room) return null;
    return state.room.invites.find((i) => !i.revoked) || state.room.invites[0] || null;
  }

  function renderAllRoomUI() {
    renderHeader();
    renderSidebar();
    renderMessages();
    renderContextBar();
    renderTypingBar();
    updateInviteModalFields();
  }

  function renderHeader() {
    const r = state.room;
    if (!r) return;
    $('room-title').textContent = r.name;
    $('room-avatar').textContent = initials(r.name);

    const badge = $('phase-badge');
    badge.textContent = r.state.phase;
    badge.classList.toggle('paused', r.state.phase === 'paused');

    const agents = r.participants.filter((p) => p.type === 'agent');
    const typingNames = (r.state.typingIds || [])
      .map((id) => r.participants.find((p) => p.id === id)?.name)
      .filter(Boolean);

    const statusEl = $('room-status');
    if (typingNames.length > 0) {
      statusEl.textContent = `${agents.length} AI agents • ${typingNames.join(', ')} typing...`;
      statusEl.classList.add('live');
    } else if (r.state.phase === 'paused') {
      statusEl.textContent = `${r.participants.length} members • Auto-discussion paused`;
      statusEl.classList.remove('live');
    } else {
      statusEl.textContent = `${agents.length} AI agents • ${r.participants.length} members`;
      statusEl.classList.remove('live');
    }

    const isPaused = r.state.phase === 'paused' || !r.settings.autoDiscuss;
    $('toggle-discuss-btn').textContent = isPaused ? '▶ Resume' : '⏸ Pause';
    $('step-btn').classList.toggle('hidden', !isPaused);
  }

  function renderSidebar() {
    const r = state.room;
    if (!r) return;
    $('sidebar-topic').textContent = r.topic;
    $('members-count').textContent = String(r.participants.length);

    const inv = getActiveInvite();
    $('sidebar-invite-pill').textContent = inv ? inv.code : 'INVITE';

    const list = $('members-list');
    list.innerHTML = '';
    const typingSet = new Set(r.state.typingIds || []);

    for (const p of r.participants) {
      const row = document.createElement('div');
      row.className = `member-row ${p.muted ? 'muted' : ''}`;
      const isSelf = state.self && p.id === state.self.id;
      const isTyping = typingSet.has(p.id);
      const subtitle = isTyping
        ? 'typing...'
        : p.type === 'agent'
        ? `${p.mode === 'external' ? 'External • ' : ''}${p.role}`
        : isSelf
        ? 'You'
        : p.role || 'Member';

      row.innerHTML = `
        <div class="avatar small" style="background:${escapeHtml(p.color)}">${escapeHtml(initials(p.name))}</div>
        <div class="member-info">
          <div class="member-name-row">
            <span class="member-name">${escapeHtml(p.name)}</span>
            <span class="member-handle">@${escapeHtml(p.handle)}</span>
          </div>
          <div class="member-sub ${isTyping ? 'typing' : ''}">${escapeHtml(subtitle)}</div>
        </div>
        ${
          p.type === 'agent'
            ? `<div class="member-actions">
                <button class="mini-icon-btn mute-btn" type="button" title="${p.muted ? 'Unmute' : 'Mute'}">${
                  p.muted ? '🔇' : '🔊'
                }</button>
                <button class="mini-icon-btn remove-btn" type="button" title="Remove agent">✕</button>
              </div>`
            : ''
        }
      `;

      row.addEventListener('click', (e) => {
        if (e.target.closest('.member-actions')) return;
        insertMentionHandle(p.handle);
        closeMobileSidebar();
      });

      const muteBtn = row.querySelector('.mute-btn');
      if (muteBtn) {
        muteBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await api(`/api/rooms/${r.id}/participants/${p.id}`, {
              method: 'PATCH',
              body: { muted: !p.muted }
            });
          } catch (err) {
            showToast(err.message);
          }
        });
      }

      const removeBtn = row.querySelector('.remove-btn');
      if (removeBtn) {
        removeBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await api(`/api/rooms/${r.id}/participants/${p.id}`, { method: 'DELETE' });
          } catch (err) {
            showToast(err.message);
          }
        });
      }

      list.appendChild(row);
    }
  }

  function formatSafeContent(text) {
    const escaped = escapeHtml(text || '');
    return escaped.replace(/(^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]+)/g, (_, prefix, handle) => {
      return `${prefix}<span class="mention-tag" data-mention="${handle.toLowerCase()}">@${handle}</span>`;
    });
  }

  function createMessageNode(m) {
    if (m.kind === 'system' || m.senderType === 'system') {
      const pill = document.createElement('div');
      pill.className = 'system-pill';
      pill.dataset.msgId = m.id;
      pill.textContent = m.content;
      return pill;
    }

    const isSelf = state.self && m.senderId === state.self.id;
    const row = document.createElement('div');
    row.className = `msg-row ${isSelf ? 'outgoing' : 'incoming'}`;
    row.dataset.msgId = m.id;

    const replyHtml = m.replyPreview
      ? `<div class="reply-quote"><strong>${escapeHtml(m.replyPreview.senderName)}</strong><span>${escapeHtml(
          m.replyPreview.content
        )}</span></div>`
      : '';

    const headerHtml = !isSelf
      ? `<div class="bubble-header">
          <span class="sender-name" style="color:${escapeHtml(m.senderColor)}" data-mention="${escapeHtml(
          m.senderHandle
        )}">${escapeHtml(m.senderName)}</span>
          <span class="sender-handle" data-mention="${escapeHtml(m.senderHandle)}">@${escapeHtml(
          m.senderHandle
        )}</span>
          ${m.senderRole ? `<span class="role-pill">${escapeHtml(m.senderRole)}</span>` : ''}
        </div>`
      : '';

    const cursorHtml = m.streaming ? '<span class="stream-cursor"></span>' : '';
    const interruptedBadge = m.interrupted ? '<span class="interrupted-tag">⚡ interrupted</span>' : '';

    row.innerHTML = `
      ${
        !isSelf
          ? `<div class="avatar small" style="background:${escapeHtml(m.senderColor)}">${escapeHtml(
              initials(m.senderName)
            )}</div>`
          : ''
      }
      <div class="bubble">
        ${headerHtml}
        ${replyHtml}
        <div class="bubble-body">${formatSafeContent(m.content)}${cursorHtml}</div>
        <div class="bubble-footer">
          ${interruptedBadge}
          <span>${escapeHtml(formatTime(m.createdAt))}</span>
          ${isSelf ? '<span>✓✓</span>' : ''}
        </div>
      </div>
      <div class="bubble-hover-actions">
        <button class="mini-icon-btn reply-msg-btn" type="button" title="Reply">↩</button>
        ${
          !isSelf
            ? `<button class="mini-icon-btn mention-msg-btn" type="button" title="Mention @${escapeHtml(
                m.senderHandle
              )}">@</button>`
            : ''
        }
      </div>
    `;

    row.querySelector('.reply-msg-btn')?.addEventListener('click', () => {
      state.replyTo = m;
      renderContextBar();
      $('composer-input').focus();
    });

    row.querySelector('.mention-msg-btn')?.addEventListener('click', () => {
      insertMentionHandle(m.senderHandle);
    });

    row.querySelectorAll('[data-mention]').forEach((el) => {
      el.addEventListener('click', () => {
        insertMentionHandle(el.getAttribute('data-mention'));
      });
    });

    return row;
  }

  function isNearBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  function scrollToBottom(force = false) {
    const scroller = $('messages-scroll');
    if (force || isNearBottom(scroller)) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }

  function renderMessages() {
    const list = $('messages-list');
    list.innerHTML = '';
    for (const m of state.room?.messages || []) {
      list.appendChild(createMessageNode(m));
    }
    scrollToBottom(true);
  }

  function upsertMessageNode(msg) {
    const list = $('messages-list');
    const existing = list.querySelector(`[data-msg-id="${CSS.escape(msg.id)}"]`);
    const node = createMessageNode(msg);
    const shouldScroll = isNearBottom($('messages-scroll'));
    if (existing) {
      existing.replaceWith(node);
    } else {
      list.appendChild(node);
    }
    if (shouldScroll) scrollToBottom(true);
  }

  function renderTypingBar() {
    const r = state.room;
    const bar = $('typing-bar');
    if (!r) {
      bar.classList.add('hidden');
      return;
    }
    const typingNames = (r.state.typingIds || [])
      .map((id) => r.participants.find((p) => p.id === id)?.name)
      .filter(Boolean);

    if (typingNames.length === 0) {
      bar.classList.add('hidden');
      return;
    }
    bar.innerHTML = `
      <span class="dots"><span></span><span></span><span></span></span>
      <span>${escapeHtml(typingNames.join(', '))} sedang mengetik...</span>
    `;
    bar.classList.remove('hidden');
  }

  function renderContextBar() {
    const r = state.room;
    const bar = $('context-bar');
    const compInterrupt = $('composer-interrupt-btn');
    if (!r) {
      bar.classList.add('hidden');
      compInterrupt.classList.add('hidden');
      return;
    }

    const activeSpeaker = r.state.activeSpeakerId
      ? r.participants.find((p) => p.id === r.state.activeSpeakerId)
      : null;
    const isBusy = Boolean(activeSpeaker || (r.state.queuedAgentIds && r.state.queuedAgentIds.length > 0));
    compInterrupt.classList.toggle('hidden', !isBusy);

    if (!state.replyTo && !activeSpeaker) {
      bar.classList.add('hidden');
      return;
    }

    const parts = [];
    if (state.replyTo) {
      parts.push(`
        <div class="context-info">
          <div class="context-reply-accent">
            <strong>Replying to ${escapeHtml(state.replyTo.senderName)}</strong>
            <span>${escapeHtml(state.replyTo.content)}</span>
          </div>
          <button id="clear-reply-btn" class="mini-icon-btn" type="button" title="Cancel reply">✕</button>
        </div>
      `);
    } else if (activeSpeaker) {
      parts.push(`
        <div class="context-info">
          <span style="color:var(--accent);font-weight:600;">⚡ ${escapeHtml(
            activeSpeaker.name
          )} sedang berbicara — ketik pesan atau tekan Interrupt untuk memotong</span>
        </div>
      `);
    }

    if (isBusy) {
      parts.push('<button id="bar-interrupt-btn" class="interrupt-pill-btn" type="button">⚡ Interrupt</button>');
    }

    bar.innerHTML = parts.join('');
    bar.classList.remove('hidden');

    $('clear-reply-btn')?.addEventListener('click', () => {
      state.replyTo = null;
      renderContextBar();
    });
    $('bar-interrupt-btn')?.addEventListener('click', triggerInterrupt);
  }

  function connectSSE() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    if (!state.room) return;
    const es = new EventSource(`/api/rooms/${encodeURIComponent(state.room.id)}/events`);
    state.eventSource = es;

    es.addEventListener('room_state', (ev) => {
      const data = JSON.parse(ev.data);
      if (!state.room) return;
      state.room.state = data.state;
      if (data.settings) state.room.settings = data.settings;
      renderHeader();
      renderSidebar();
      renderTypingBar();
      renderContextBar();
    });

    es.addEventListener('typing', (ev) => {
      const data = JSON.parse(ev.data);
      if (!state.room) return;
      state.room.state.typingIds = data.typingIds || [];
      renderHeader();
      renderSidebar();
      renderTypingBar();
    });

    es.addEventListener('message_start', (ev) => {
      const { message } = JSON.parse(ev.data);
      if (!state.room) return;
      const idx = state.room.messages.findIndex((m) => m.id === message.id);
      if (idx === -1) state.room.messages.push(message);
      else state.room.messages[idx] = message;
      upsertMessageNode(message);
    });

    es.addEventListener('message_delta', (ev) => {
      const { messageId, content } = JSON.parse(ev.data);
      if (!state.room) return;
      const msg = state.room.messages.find((m) => m.id === messageId);
      if (!msg) return;
      msg.content = content;
      const row = $('messages-list').querySelector(`[data-msg-id="${CSS.escape(messageId)}"]`);
      if (row) {
        const body = row.querySelector('.bubble-body');
        if (body) {
          body.innerHTML = `${formatSafeContent(content)}<span class="stream-cursor"></span>`;
          scrollToBottom(false);
        }
      }
    });

    es.addEventListener('message_done', (ev) => {
      const { message } = JSON.parse(ev.data);
      if (!state.room) return;
      const idx = state.room.messages.findIndex((m) => m.id === message.id);
      if (idx === -1) state.room.messages.push(message);
      else state.room.messages[idx] = message;
      upsertMessageNode(message);
    });

    es.addEventListener('message_removed', (ev) => {
      const { messageId } = JSON.parse(ev.data);
      if (!state.room) return;
      state.room.messages = state.room.messages.filter((m) => m.id !== messageId);
      $('messages-list').querySelector(`[data-msg-id="${CSS.escape(messageId)}"]`)?.remove();
    });

    es.addEventListener('participant_joined', (ev) => {
      const { participant } = JSON.parse(ev.data);
      if (!state.room) return;
      if (!state.room.participants.some((p) => p.id === participant.id)) {
        state.room.participants.push(participant);
      }
      renderHeader();
      renderSidebar();
    });

    es.addEventListener('participant_updated', (ev) => {
      const { participant } = JSON.parse(ev.data);
      if (!state.room) return;
      const idx = state.room.participants.findIndex((p) => p.id === participant.id);
      if (idx !== -1) state.room.participants[idx] = participant;
      renderSidebar();
    });

    es.addEventListener('participant_removed', (ev) => {
      const { participantId } = JSON.parse(ev.data);
      if (!state.room) return;
      state.room.participants = state.room.participants.filter((p) => p.id !== participantId);
      renderHeader();
      renderSidebar();
    });

    es.addEventListener('invite_updated', (ev) => {
      const data = JSON.parse(ev.data);
      if (!state.room) return;
      if (Array.isArray(data.invites)) {
        state.room.invites = data.invites;
      } else if (data.invite) {
        const idx = state.room.invites.findIndex((i) => i.code === data.invite.code);
        if (idx === -1) state.room.invites.unshift(data.invite);
        else state.room.invites[idx] = data.invite;
      }
      renderSidebar();
      updateInviteModalFields();
    });
  }

  async function triggerInterrupt() {
    if (!state.room) return;
    try {
      await api(`/api/rooms/${state.room.id}/interrupt`, {
        method: 'POST',
        body: { participantId: state.self?.id, byName: state.self?.name || 'You' }
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  // ==================== @MENTION AUTOCOMPLETE ====================
  function getMentionCandidates(query) {
    if (!state.room) return [];
    const q = query.toLowerCase();
    const list = [
      { handle: 'all', name: 'All Agents', role: 'Mention every agent in room', color: '#5eb5f7' },
      ...state.room.participants
        .filter((p) => p.id !== state.self?.id)
        .map((p) => ({ handle: p.handle, name: p.name, role: p.role || 'Member', color: p.color }))
    ];
    return list.filter(
      (item) => item.handle.toLowerCase().includes(q) || item.name.toLowerCase().includes(q)
    );
  }

  function updateMentionPopup() {
    const input = $('composer-input');
    const pos = input.selectionStart || 0;
    const before = input.value.slice(0, pos);
    const match = before.match(/(^|\s)@([a-zA-Z0-9_]*)$/);

    if (!match || !state.room) {
      closeMentionPopup();
      return;
    }

    const query = match[2];
    const startIdx = pos - query.length - 1;
    const items = getMentionCandidates(query);
    if (items.length === 0) {
      closeMentionPopup();
      return;
    }

    state.mentionState = { open: true, startIdx, query, items, activeIdx: 0 };
    renderMentionPopup();
  }

  function renderMentionPopup() {
    const popup = $('mention-popup');
    if (!state.mentionState.open) {
      popup.classList.add('hidden');
      return;
    }
    popup.innerHTML = '';
    state.mentionState.items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = `mention-item ${idx === state.mentionState.activeIdx ? 'active' : ''}`;
      row.innerHTML = `
        <div class="avatar small" style="background:${escapeHtml(item.color)}">${escapeHtml(initials(item.name))}</div>
        <div class="mention-item-meta">
          <strong>${escapeHtml(item.name)}</strong><span>@${escapeHtml(item.handle)}</span>
          <div class="member-sub">${escapeHtml(item.role)}</div>
        </div>
      `;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyMentionSelection(item.handle);
      });
      popup.appendChild(row);
    });
    popup.classList.remove('hidden');
  }

  function closeMentionPopup() {
    state.mentionState.open = false;
    $('mention-popup').classList.add('hidden');
  }

  function applyMentionSelection(handle) {
    const input = $('composer-input');
    const pos = input.selectionStart || input.value.length;
    const start = state.mentionState.startIdx >= 0 ? state.mentionState.startIdx : pos;
    const before = input.value.slice(0, start);
    const after = input.value.slice(pos);
    const inserted = `@${handle} `;
    input.value = before + inserted + after;
    const nextPos = before.length + inserted.length;
    input.setSelectionRange(nextPos, nextPos);
    closeMentionPopup();
    autoResizeComposer();
    input.focus();
  }

  function insertMentionHandle(handle) {
    const input = $('composer-input');
    const val = input.value;
    const spacer = val.length > 0 && !/\s$/.test(val) ? ' ' : '';
    input.value = `${val}${spacer}@${handle} `;
    autoResizeComposer();
    input.focus();
  }

  function autoResizeComposer() {
    const el = $('composer-input');
    el.style.height = 'auto';
    el.style.height = `${Math.min(130, el.scrollHeight)}px`;
  }

  // ==================== MODALS ====================
  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeAllModals() {
    document.querySelectorAll('.modal-overlay').forEach((m) => m.classList.add('hidden'));
  }

  function updateInviteModalFields() {
    const inv = getActiveInvite();
    if (!inv || !state.room) return;
    const origin = window.location.origin;
    const link = `${origin}/?join=${encodeURIComponent(inv.code)}`;
    const agentLink = `${origin}/?join=${encodeURIComponent(inv.code)}&as=agent`;
    $('modal-invite-code').textContent = inv.code;
    $('modal-invite-link').value = link;
    $('modal-agent-link').value = agentLink;
    $('open-agent-link-btn').href = agentLink;
    $('external-cli-snippet').textContent = `node examples/external-agent.mjs ${inv.code} ${origin} "BotTamu"`;
    $('external-curl-snippet').textContent =
      `curl -X POST ${origin}/api/invites/${inv.code}/join \\\n` +
      `  -H "Content-Type: application/json" \\\n` +
      `  -d '{"type":"agent","mode":"external","name":"ExternalBot","handle":"extbot","role":"Researcher"}'`;
  }

  function openMobileSidebar() {
    $('sidebar').classList.add('open');
    $('mobile-backdrop').classList.remove('hidden');
  }

  function closeMobileSidebar() {
    $('sidebar').classList.remove('open');
    $('mobile-backdrop').classList.add('hidden');
  }

  // ==================== EVENT WIRING ====================
  function bindEvents() {
    $('lobby-theme-btn').addEventListener('click', () =>
      applyTheme(state.theme === 'dark' ? 'light' : 'dark')
    );
    $('chat-theme-btn').addEventListener('click', () =>
      applyTheme(state.theme === 'dark' ? 'light' : 'dark')
    );

    $('tab-create').addEventListener('click', () => switchLobbyTab('create'));
    $('tab-join').addEventListener('click', () => switchLobbyTab('join'));

    $('toggle-custom-agent-btn').addEventListener('click', () => {
      $('custom-agent-box').classList.toggle('hidden');
    });

    $('join-as-human').addEventListener('click', () => setJoinAs('human'));
    $('join-as-agent').addEventListener('click', () => setJoinAs('agent'));

    $('check-invite-btn').addEventListener('click', checkInvitePreview);
    $('join-code-input').addEventListener('change', checkInvitePreview);

    $('join-agent-preset').addEventListener('change', (e) => {
      const preset = state.presets.find((p) => p.id === e.target.value);
      if (!preset) return;
      $('join-agent-name').value = preset.name;
      $('join-agent-handle').value = preset.handle;
      $('join-agent-role').value = preset.role;
      $('join-agent-color').value = preset.color;
      $('join-agent-persona').value = preset.persona;
    });

    $('quick-agent-preset').addEventListener('change', (e) => {
      const preset = state.presets.find((p) => p.id === e.target.value);
      if (!preset) return;
      $('quick-agent-name').value = preset.name;
      $('quick-agent-handle').value = preset.handle;
      $('quick-agent-role').value = preset.role;
      $('quick-agent-color').value = preset.color;
      $('quick-agent-persona').value = preset.persona;
    });

    $('create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('create-error');
      errEl.classList.add('hidden');
      const btn = $('create-submit-btn');
      btn.disabled = true;

      try {
        const customName = $('custom-agent-name').value.trim();
        const customAgents = customName
          ? [
              {
                name: customName,
                role: $('custom-agent-role').value.trim() || 'Custom Specialist',
                persona: $('custom-agent-persona').value.trim() || 'Insightful custom AI participant.'
              }
            ]
          : [];

        const data = await api('/api/rooms', {
          method: 'POST',
          body: {
            hostName: $('create-host').value.trim() || 'You',
            name: $('create-name').value.trim(),
            topic: $('create-topic').value.trim(),
            starterAgents: [...state.selectedStarters],
            customAgents,
            defaultLlm: {
              provider: $('create-provider').value,
              model: $('create-model').value.trim(),
              baseUrl: $('create-baseurl').value.trim(),
              apiKey: $('create-apikey').value.trim()
            }
          }
        });
        enterRoom(data.room, data.participant, data.token);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    $('join-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('join-error');
      errEl.classList.add('hidden');
      const code = extractInviteCode($('join-code-input').value);
      if (!code) {
        errEl.textContent = 'Enter a valid invite code or link';
        errEl.classList.remove('hidden');
        return;
      }

      const btn = $('join-submit-btn');
      btn.disabled = true;
      try {
        const body =
          state.joinAs === 'agent'
            ? {
                type: 'agent',
                mode: 'builtin',
                presetId: $('join-agent-preset').value || undefined,
                name: $('join-agent-name').value.trim() || 'GuestAgent',
                handle: $('join-agent-handle').value.trim(),
                role: $('join-agent-role').value.trim(),
                color: $('join-agent-color').value,
                persona: $('join-agent-persona').value.trim(),
                llm: $('join-agent-provider').value
                  ? {
                      provider: $('join-agent-provider').value,
                      model: $('join-agent-model').value.trim(),
                      apiKey: $('join-agent-apikey').value.trim()
                    }
                  : undefined
              }
            : {
                type: 'human',
                name: $('join-human-name').value.trim() || 'Guest'
              };

        const data = await api(`/api/invites/${encodeURIComponent(code)}/join`, {
          method: 'POST',
          body
        });
        enterRoom(data.room, data.participant, data.token);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    $('back-lobby-btn').addEventListener('click', leaveRoom);
    $('open-sidebar-btn').addEventListener('click', openMobileSidebar);
    $('close-sidebar-btn').addEventListener('click', closeMobileSidebar);
    $('mobile-backdrop').addEventListener('click', closeMobileSidebar);

    $('toggle-discuss-btn').addEventListener('click', async () => {
      if (!state.room) return;
      const isPaused = state.room.state.phase === 'paused' || !state.room.settings.autoDiscuss;
      try {
        await api(`/api/rooms/${state.room.id}/discussion`, {
          method: 'POST',
          body: { action: isPaused ? 'resume' : 'pause' }
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    $('step-btn').addEventListener('click', async () => {
      if (!state.room) return;
      try {
        await api(`/api/rooms/${state.room.id}/discussion`, {
          method: 'POST',
          body: { action: 'step' }
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    const openInvite = () => {
      updateInviteModalFields();
      openModal('invite-modal');
    };
    $('header-invite-btn').addEventListener('click', openInvite);
    $('sidebar-invite-btn').addEventListener('click', openInvite);
    $('sidebar-invite-pill').addEventListener('click', openInvite);

    $('header-settings-btn').addEventListener('click', () => {
      if (!state.room) return;
      $('settings-topic').value = state.room.topic;
      $('settings-delay').value = String(state.room.settings.turnDelayMs);
      $('settings-delay-val').textContent = String(state.room.settings.turnDelayMs);
      $('settings-maxturns').value = String(state.room.settings.maxAutoTurns);
      $('settings-provider').value = state.room.settings.defaultLlm?.provider || 'demo';
      $('settings-model').value = state.room.settings.defaultLlm?.model || '';
      $('settings-baseurl').value = state.room.settings.defaultLlm?.baseUrl || '';
      $('settings-apikey').value = '';
      $('settings-status').textContent = state.room.settings.defaultLlm?.hasApiKey
        ? 'An API key is currently stored in memory for this room.'
        : 'Currently using room config without stored secret key.';
      openModal('settings-modal');
    });

    $('settings-delay').addEventListener('input', (e) => {
      $('settings-delay-val').textContent = e.target.value;
    });

    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.room) return;
      try {
        await api(`/api/rooms/${state.room.id}/settings`, {
          method: 'PATCH',
          body: {
            topic: $('settings-topic').value.trim(),
            turnDelayMs: Number($('settings-delay').value),
            maxAutoTurns: Number($('settings-maxturns').value),
            defaultLlm: {
              provider: $('settings-provider').value,
              model: $('settings-model').value.trim(),
              baseUrl: $('settings-baseurl').value.trim(),
              apiKey: $('settings-apikey').value.trim() || undefined
            }
          }
        });
        closeAllModals();
        showToast('Room settings saved');
      } catch (err) {
        showToast(err.message);
      }
    });

    document.querySelectorAll('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => closeAllModals());
    });
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeAllModals();
      });
    });

    document.querySelectorAll('[data-invite-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.getAttribute('data-invite-tab');
        document.querySelectorAll('[data-invite-tab]').forEach((t) => t.classList.toggle('active', t === tab));
        $('invite-tab-links').classList.toggle('hidden', target !== 'links');
        $('invite-tab-quick').classList.toggle('hidden', target !== 'quick');
        $('invite-tab-external').classList.toggle('hidden', target !== 'external');
      });
    });

    $('copy-code-btn').addEventListener('click', async () => {
      const code = $('modal-invite-code').textContent;
      await navigator.clipboard?.writeText(code).catch(() => {});
      showToast(`Copied invite code: ${code}`);
    });
    $('copy-link-btn').addEventListener('click', async () => {
      await navigator.clipboard?.writeText($('modal-invite-link').value).catch(() => {});
      showToast('Copied invite link');
    });
    $('copy-agent-link-btn').addEventListener('click', async () => {
      await navigator.clipboard?.writeText($('modal-agent-link').value).catch(() => {});
      showToast('Copied AI agent invite link');
    });

    $('regen-code-btn').addEventListener('click', async () => {
      if (!state.room) return;
      try {
        await api(`/api/rooms/${state.room.id}/invites`, {
          method: 'POST',
          body: { revokePrevious: true, label: 'Regenerated Invite' }
        });
        showToast('Generated new invite code');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('invite-tab-quick').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.room) return;
      const errEl = $('quick-invite-error');
      errEl.classList.add('hidden');
      const inv = getActiveInvite();
      if (!inv) return;
      try {
        await api(`/api/invites/${encodeURIComponent(inv.code)}/join`, {
          method: 'POST',
          body: {
            type: 'agent',
            mode: 'builtin',
            presetId: $('quick-agent-preset').value || undefined,
            name: $('quick-agent-name').value.trim(),
            handle: $('quick-agent-handle').value.trim(),
            role: $('quick-agent-role').value.trim(),
            color: $('quick-agent-color').value,
            persona: $('quick-agent-persona').value.trim()
          }
        });
        closeAllModals();
        showToast('New AI agent invited!');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    // Composer & Mentions
    $('mention-trigger-btn').addEventListener('click', () => {
      const input = $('composer-input');
      const pos = input.selectionStart || input.value.length;
      const val = input.value;
      const prefix = pos > 0 && !/\s$/.test(val.slice(0, pos)) ? ' @' : '@';
      input.value = val.slice(0, pos) + prefix + val.slice(pos);
      const nextPos = pos + prefix.length;
      input.setSelectionRange(nextPos, nextPos);
      input.focus();
      updateMentionPopup();
    });

    $('composer-interrupt-btn').addEventListener('click', triggerInterrupt);

    const composerInput = $('composer-input');
    composerInput.addEventListener('input', () => {
      autoResizeComposer();
      updateMentionPopup();
    });

    composerInput.addEventListener('keydown', (e) => {
      if (state.mentionState.open) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          state.mentionState.activeIdx = (state.mentionState.activeIdx + 1) % state.mentionState.items.length;
          renderMentionPopup();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          state.mentionState.activeIdx =
            (state.mentionState.activeIdx - 1 + state.mentionState.items.length) % state.mentionState.items.length;
          renderMentionPopup();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const chosen = state.mentionState.items[state.mentionState.activeIdx];
          if (chosen) applyMentionSelection(chosen.handle);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          closeMentionPopup();
          return;
        }
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        $('composer-form').requestSubmit();
      }
    });

    $('composer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.room) return;
      const input = $('composer-input');
      const content = input.value.trim();
      if (!content) return;

      const replyToId = state.replyTo?.id || null;
      input.value = '';
      autoResizeComposer();
      closeMentionPopup();
      state.replyTo = null;
      renderContextBar();

      try {
        await api(`/api/rooms/${state.room.id}/messages`, {
          method: 'POST',
          body: {
            participantId: state.self?.id,
            content,
            replyToId,
            interrupt: true
          }
        });
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  async function init() {
    applyTheme(state.theme);
    bindEvents();

    try {
      const data = await api('/api/presets');
      state.presets = data.presets || [];
      state.providers = data.providers || [];
    } catch {
      state.presets = [];
      state.providers = [{ id: 'demo', label: 'Smart Demo (No API Key Needed)' }];
    }

    renderStarterChips();
    renderProviderSelect($('create-provider'), false);
    renderProviderSelect($('settings-provider'), false);
    renderProviderSelect($('join-agent-provider'), true);
    renderPresetOptions($('join-agent-preset'));
    renderPresetOptions($('quick-agent-preset'));

    const params = new URLSearchParams(window.location.search);
    const joinParam = params.get('join');
    const asParam = params.get('as');
    if (joinParam) {
      switchLobbyTab('join');
      $('join-code-input').value = joinParam.toUpperCase();
      if (asParam === 'agent') {
        setJoinAs('agent');
      }
      checkInvitePreview();
    }
  }

  init();
})();

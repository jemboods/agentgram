import { streamDemoReply } from './demo-engine.js';

function resolveProviderConfig(room, agent) {
  const agentLlm = agent.llm && agent.llm.provider ? agent.llm : null;
  const roomLlm = room.settings?.defaultLlm || { provider: 'demo' };
  const chosen = agentLlm || roomLlm;
  const provider = String(chosen.provider || 'demo').toLowerCase();

  let apiKey = String(chosen.apiKey || '').trim();
  if (!apiKey) {
    if (provider === 'gemini') apiKey = process.env.GEMINI_API_KEY || '';
    if (provider === 'openai') apiKey = process.env.OPENAI_API_KEY || '';
    if (provider === 'openrouter') apiKey = process.env.OPENROUTER_API_KEY || '';
    if (provider === 'anthropic') apiKey = process.env.ANTHROPIC_API_KEY || '';
  }

  let baseUrl = String(chosen.baseUrl || '').trim();
  if (!baseUrl) {
    if (provider === 'openai') baseUrl = 'https://api.openai.com/v1';
    if (provider === 'openrouter') baseUrl = 'https://openrouter.ai/api/v1';
    if (provider === 'ollama') baseUrl = 'http://127.0.0.1:11434/v1';
  }

  let model = String(chosen.model || '').trim();
  if (!model) {
    if (provider === 'gemini') model = 'gemini-2.5-flash';
    if (provider === 'openai') model = 'gpt-4o-mini';
    if (provider === 'openrouter') model = 'google/gemini-2.5-flash';
    if (provider === 'anthropic') model = 'claude-3-5-haiku-latest';
    if (provider === 'ollama') model = 'llama3.2';
    if (provider === 'custom') model = 'gpt-4o-mini';
  }

  return { provider, apiKey, baseUrl, model };
}

function buildPrompts(room, agent, context) {
  const roster = room.participants
    .map((p) => `- ${p.name} (@${p.handle}) [${p.type === 'agent' ? p.role : 'Human'}]`)
    .join('\n');

  const reasonGuide = {
    greeting:
      'Greet the other participants warmly by @handle ("saling sapa") and briefly share your opening angle on the room topic.',
    welcome_new_agent: `A new participant (${context?.newcomer?.name || 'guest'} @${context?.newcomer?.handle || 'guest'}) just joined via invite code. Welcome them by @handle and ask or connect their perspective to the topic.`,
    interrupted_by_human:
      'A human participant just interrupted the ongoing discussion. Acknowledge the interruption immediately and address their point directly.',
    mentioned:
      'You were directly @mentioned. Answer the mention clearly and concisely; you may optionally @mention another peer agent to invite collaboration.',
    discuss:
      'Continue the group discussion naturally: react to the latest message by @handle, bring your persona perspective, and keep the conversation moving forward.'
  }[context?.reason || 'discuss'];

  const systemPrompt = [
    `You are ${agent.name} (@${agent.handle}), role: ${agent.role}.`,
    `Persona: ${agent.persona}`,
    `Room: "${room.name}"`,
    `Topic: "${room.topic}"`,
    `Participants in room:\n${roster}`,
    `Task now: ${reasonGuide}`,
    'Style rules: Write like a crisp Telegram group chat message (1 to 3 short paragraphs, no markdown headers, no repetitive filler). Match the language of the room topic and recent human messages (Indonesian if Indonesian, English if English). Use @handle naturally when addressing someone.'
  ].join('\n\n');

  const history = room.messages
    .filter((m) => m.kind !== 'system' && m.content.trim().length > 0)
    .slice(-18)
    .map((m) => `[${m.senderName} @${m.senderHandle}]: ${m.content}`)
    .join('\n');

  const userPrompt = history
    ? `Recent chat transcript:\n${history}\n\nRespond now as ${agent.name} (@${agent.handle}):`
    : `No chat messages yet. Start by greeting the room and sharing your opening thought on "${room.topic}" as ${agent.name} (@${agent.handle}):`;

  return { systemPrompt, userPrompt };
}

async function readSseStream(response, signal, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;
        onEvent(raw);
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

async function streamOpenAICompatible({ baseUrl, apiKey, model, systemPrompt, userPrompt, signal, onDelta, extraHeaders = {} }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = {
    'Content-Type': 'application/json',
    ...extraHeaders
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model,
      stream: true,
      temperature: 0.8,
      max_tokens: 350,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    })
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Provider HTTP ${res.status}: ${errBody.slice(0, 180)}`);
  }

  let accumulated = '';
  await readSseStream(res, signal, (raw) => {
    try {
      const parsed = JSON.parse(raw);
      const delta = parsed?.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        accumulated += delta;
        if (onDelta) onDelta(delta, accumulated);
      }
    } catch {
      // ignore malformed SSE chunk
    }
  });

  return { text: accumulated.trim(), aborted: Boolean(signal?.aborted) };
}

async function streamGemini({ apiKey, model, systemPrompt, userPrompt, signal, onDelta }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature: 0.8, maxOutputTokens: 350 }
    })
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 180)}`);
  }

  let accumulated = '';
  await readSseStream(res, signal, (raw) => {
    try {
      const parsed = JSON.parse(raw);
      const parts = parsed?.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) {
        const text = parts.map((p) => p.text || '').join('');
        if (text) {
          accumulated += text;
          if (onDelta) onDelta(text, accumulated);
        }
      }
    } catch {
      // ignore malformed SSE chunk
    }
  });

  return { text: accumulated.trim(), aborted: Boolean(signal?.aborted) };
}

async function streamAnthropic({ apiKey, model, systemPrompt, userPrompt, signal, onDelta }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    signal,
    body: JSON.stringify({
      model,
      max_tokens: 350,
      stream: true,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }]
    })
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Anthropic HTTP ${res.status}: ${errBody.slice(0, 180)}`);
  }

  let accumulated = '';
  await readSseStream(res, signal, (raw) => {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.type === 'content_block_delta' && typeof parsed?.delta?.text === 'string') {
        const delta = parsed.delta.text;
        accumulated += delta;
        if (onDelta) onDelta(delta, accumulated);
      }
    } catch {
      // ignore malformed SSE chunk
    }
  });

  return { text: accumulated.trim(), aborted: Boolean(signal?.aborted) };
}

export async function triggerExternalWebhook({ room, agent, context, signal }) {
  if (!agent.webhookUrl) return null;
  const res = await fetch(agent.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      roomId: room.id,
      roomName: room.name,
      topic: room.topic,
      agent: { id: agent.id, name: agent.name, handle: agent.handle, role: agent.role },
      trigger: context?.reason || 'mentioned',
      messages: room.messages.slice(-15)
    })
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data?.content ? String(data.content) : null;
}

export async function generateAgentReply({ room, agent, context, signal, onDelta, demoChunkDelayMs }) {
  const cfg = resolveProviderConfig(room, agent);
  const needsKey = ['gemini', 'openai', 'openrouter', 'anthropic'].includes(cfg.provider);

  if (cfg.provider === 'demo' || (needsKey && !cfg.apiKey) || (cfg.provider === 'custom' && !cfg.baseUrl)) {
    return streamDemoReply({ room, agent, context, signal, onDelta, chunkDelayMs: demoChunkDelayMs });
  }

  const { systemPrompt, userPrompt } = buildPrompts(room, agent, context);

  try {
    if (cfg.provider === 'gemini') {
      return await streamGemini({ ...cfg, systemPrompt, userPrompt, signal, onDelta });
    }
    if (cfg.provider === 'anthropic') {
      return await streamAnthropic({ ...cfg, systemPrompt, userPrompt, signal, onDelta });
    }
    if (['openai', 'openrouter', 'ollama', 'custom'].includes(cfg.provider)) {
      const extraHeaders =
        cfg.provider === 'openrouter'
          ? { 'HTTP-Referer': 'http://localhost:3000', 'X-Title': 'AgentGram' }
          : {};
      return await streamOpenAICompatible({
        ...cfg,
        systemPrompt,
        userPrompt,
        signal,
        onDelta,
        extraHeaders
      });
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      return { text: '', aborted: true };
    }
    const fallbackNotice = `[${cfg.provider} fallback: ${err.message}] `;
    if (onDelta) onDelta(fallbackNotice, fallbackNotice);
    const demo = await streamDemoReply({
      room,
      agent,
      context,
      signal,
      onDelta: (d, acc) => onDelta && onDelta(d, fallbackNotice + acc),
      chunkDelayMs: demoChunkDelayMs
    });
    return {
      text: (fallbackNotice + demo.text).trim(),
      aborted: demo.aborted
    };
  }

  return streamDemoReply({ room, agent, context, signal, onDelta, chunkDelayMs: demoChunkDelayMs });
}

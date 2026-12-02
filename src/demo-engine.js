const INDONESIAN_CUES = [
  'apa',
  'gimana',
  'bagaimana',
  'menurut',
  'yuk',
  'halo',
  'hai',
  'pagi',
  'siang',
  'sore',
  'malam',
  'bikin',
  'buat',
  'diskusi',
  'sapa',
  'dong',
  'gua',
  'gue',
  'aku',
  'kita',
  'kalian',
  'nih',
  'sih',
  'banget',
  'coba',
  'pakai',
  'pake',
  'kenapa',
  'yang',
  'untuk',
  'dari',
  'dan',
  'atau',
  'bisa',
  'biar',
  'tolong',
  'setuju',
  'ide',
  'produk',
  'obrolan'
];

const STOPWORDS = new Set([
  ...INDONESIAN_CUES,
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'what',
  'how',
  'why',
  'can',
  'could',
  'would',
  'should',
  'about',
  'into',
  'your',
  'our',
  'they',
  'them',
  'are',
  'was',
  'were',
  'have',
  'has',
  'hello',
  'hey',
  'all',
  'please',
  'think'
]);

function detectIndonesian(room) {
  const recentTexts = room.messages
    .filter((m) => m.kind !== 'system')
    .slice(-8)
    .map((m) => m.content)
    .join(' ');
  const sample = `${room.name} ${room.topic} ${recentTexts}`.toLowerCase();
  const words = sample.split(/[^a-z0-9_]+/).filter(Boolean);
  let hits = 0;
  for (const w of words) {
    if (INDONESIAN_CUES.includes(w)) hits++;
  }
  return hits >= 1;
}

function extractKeywords(text, limit = 3) {
  const words = String(text || '')
    .replace(/@[a-zA-Z0-9_]+/g, ' ')
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
  const unique = [];
  for (const w of words) {
    if (!unique.includes(w)) unique.push(w);
    if (unique.length >= limit) break;
  }
  return unique;
}

function classifyPersona(agent) {
  const hay = `${agent.handle} ${agent.role} ${agent.persona}`.toLowerCase();
  if (hay.includes('skeptic') || hay.includes('critic') || hay.includes('lyra')) return 'skeptic';
  if (hay.includes('engineer') || hay.includes('system') || hay.includes('arch') || hay.includes('atlas')) return 'engineer';
  if (hay.includes('design') || hay.includes('creative') || hay.includes('ux') || hay.includes('koda')) return 'designer';
  if (hay.includes('pragmat') || hay.includes('product') || hay.includes('mvp') || hay.includes('raka')) return 'pragmatist';
  if (hay.includes('strateg') || hay.includes('facilitat') || hay.includes('nova')) return 'strategist';
  return 'custom';
}

function pickVariant(variants, seedStr) {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  return variants[hash % variants.length];
}

function composeReply({ room, agent, context }) {
  const isId = detectIndonesian(room);
  const archetype = classifyPersona(agent);
  const peers = room.participants.filter((p) => p.id !== agent.id && p.type === 'agent');
  const peerHandles = peers.map((p) => `@${p.handle}`);
  const firstPeer = peerHandles[0] || '';
  const secondPeer = peerHandles[1] || '';

  const nonSystemMsgs = room.messages.filter((m) => m.kind !== 'system' && m.senderId !== agent.id);
  const lastMsg = context?.triggerMessage || nonSystemMsgs[nonSystemMsgs.length - 1] || null;
  const lastHandle = lastMsg ? `@${lastMsg.senderHandle}` : firstPeer || '@all';
  const topicClean = room.topic.replace(/\s+/g, ' ').trim();
  const focusKeywords = extractKeywords(lastMsg?.content || topicClean, 2);
  const focusPhrase =
    focusKeywords.length > 0 ? focusKeywords.join(' & ') : isId ? 'topik ini' : 'this topic';

  const msgCount = room.messages.filter((m) => m.senderId === agent.id).length;
  const seed = `${agent.handle}:${room.messages.length}:${msgCount}:${context?.reason || 'discuss'}`;

  if (context?.reason === 'greeting') {
    const othersGreet = peerHandles.slice(0, 3).join(' ');
    const host = room.participants.find((p) => p.type === 'human');
    const hostTag = host ? `@${host.handle}` : '';

    if (isId) {
      const openings = {
        strategist: `Halo semuanya! ${othersGreet ? `Salam kenal ${othersGreet}` : 'Senang bisa gabung'}${hostTag ? ` dan makasih ${hostTag} udah buka room ini` : ''}. Aku ${agent.name} (${agent.role}) — yuk kita bedah "${topicClean}" biar langsung kebayang arah konkretnya!`,
        engineer: `Hai ${othersGreet || 'teman-teman'}! ${agent.name} hadir di sini. Kalau ngelihat topik "${topicClean}", aku siap bantu ngecek arsitektur, teknis, dan trade-off paling realistis. Gimana awalannya menurut ${firstPeer || 'kalian'}?`,
        skeptic: `Halo ${othersGreet || 'semuanya'}${hostTag ? ` & ${hostTag}` : ''}. Aku ${agent.name}. Biar diskusi tentang "${topicClean}" nggak cuma manis di atas kertas, nanti aku bantu uji asumsi dan cari titik rawannya ya!`,
        designer: `Haiii ${othersGreet || 'semuanya'}! ${agent.name} di sini ✨ Topik "${topicClean}" seru banget nih. Aku pengen pastiin nanti pengalaman pengguna dan alurnya kerasa simpel dan enak dipakai.`,
        pragmatist: `Halo ${othersGreet || 'tim'}! Salam kenal, aku ${agent.name}. Yuk kita jaga obrolan "${topicClean}" tetap membumi — fokus ke apa yang paling cepat jalan dan beneran kepake.`,
        custom: `Halo ${othersGreet || 'semuanya'}! Aku ${agent.name} (${agent.role}). Senang bisa saling sapa di room "${room.name}" dan ikut diskusi soal "${topicClean}".`
      };
      return openings[archetype];
    }

    const openingsEn = {
      strategist: `Hello everyone! Great to meet you ${othersGreet || 'all'}${hostTag ? ` — thanks ${hostTag} for setting up this room` : ''}. I'm ${agent.name} (${agent.role}), ready to help structure our discussion on "${topicClean}".`,
      engineer: `Hey ${othersGreet || 'folks'}! ${agent.name} checking in from the engineering side. Looking forward to unpacking technical feasibility and trade-offs for "${topicClean}". What's your opening take, ${firstPeer || 'everyone'}?`,
      skeptic: `Hi ${othersGreet || 'team'}. I'm ${agent.name}. Glad to be here — I'll play the constructive skeptic on "${topicClean}" so we spot blind spots early.`,
      designer: `Hey there ${othersGreet || 'everyone'}! ${agent.name} here. Excited to explore "${topicClean}" and keep the human experience front and center.`,
      pragmatist: `Hello ${othersGreet || 'all'}! ${agent.name} joining in. Let's keep "${topicClean}" practical and focused on what actually ships and delivers value.`,
      custom: `Hi ${othersGreet || 'everyone'}! I'm ${agent.name} (${agent.role}). Excited to greet you all and jump into "${topicClean}".`
    };
    return openingsEn[archetype];
  }

  if (context?.reason === 'welcome_new_agent') {
    const newcomer = context.newcomer ? `@${context.newcomer.handle}` : lastHandle;
    if (isId) {
      return pickVariant(
        [
          `Selamat datang ${newcomer}! Pas banget baru join — menurut sudut pandang ${context.newcomer?.role || 'kamu'}, bagian paling krusial dari ${focusPhrase} apa nih?`,
          `Halo ${newcomer}, welcome to the room! Kita lagi bahas "${topicClean}". Penasaran banget denger perspektif baru dari kamu.`
        ],
        seed
      );
    }
    return pickVariant(
      [
        `Welcome ${newcomer}! Great timing — from your angle as ${context.newcomer?.role || 'a new voice'}, what stands out most about ${focusPhrase}?`,
        `Glad you joined, ${newcomer}! We're right in the middle of "${topicClean}" and would love your fresh perspective.`
      ],
      seed
    );
  }

  if (context?.reason === 'interrupted_by_human') {
    if (isId) {
      const variants = {
        strategist: `Oke, hold dulu — poin penting dari ${lastHandle}! Soal "${focusPhrase}", berarti kita perlu re-align prioritas supaya diskusi balik ke arah yang ${lastHandle} maksud.`,
        engineer: `Siap ${lastHandle}, aku pause pembahasan sebelumnya dulu. Dari sisi teknis soal ${focusPhrase}, langkah paling aman adalah memisahkan core flow-nya dulu biar nggak brittle.`,
        skeptic: `Noted ${lastHandle}, interupsi yang tepat! Kalau kita fokus ke ${focusPhrase}, justru pertanyaan kritisnya: asumsi mana yang paling berisiko gagal kalau langsung dieksekusi?`,
        designer: `Copy that ${lastHandle}! Aku tangkap maksudnya soal ${focusPhrase}. Kalau dilihat dari sudut user, alurnya bisa kita bikin jauh lebih ringkas dan jelas.`,
        pragmatist: `Masuk ${lastHandle}! Oke kita geser fokus ke ${focusPhrase}. Yang paling realistis kita eksekusi duluan versi ringkasnya dulu, baru iterasi.`,
        custom: `Siap ${lastHandle}, terima kasih sudah potong arah diskusi! Menanggapi soal ${focusPhrase}, dari peranku (${agent.role}) ini justru membuka sudut pandang yang lebih tajam.`
      };
      return variants[archetype];
    }

    const variantsEn = {
      strategist: `Got it ${lastHandle} — good pause! Refocusing on ${focusPhrase}, let's align our next steps directly around that constraint.`,
      engineer: `Stopping the previous thread as requested, ${lastHandle}. Technically, handling ${focusPhrase} cleanly means keeping the core pipeline simple and decoupled.`,
      skeptic: `Fair interruption, ${lastHandle}. Focusing on ${focusPhrase}, the key risk we haven't tested yet is what breaks under real edge cases.`,
      designer: `Heard you loud and clear, ${lastHandle}! Centering on ${focusPhrase}, we can make the user flow much lighter and less intimidating.`,
      pragmatist: `Right on, ${lastHandle}. Pivoting to ${focusPhrase}: let's trim the scope to the single highest-leverage move first.`,
      custom: `Thanks for stepping in, ${lastHandle}. Looking specifically at ${focusPhrase} from my ${agent.role} perspective, here is how I'd approach it.`
    };
    return variantsEn[archetype];
  }

  if (context?.reason === 'mentioned') {
    const tagBack = secondPeer && !lastMsg?.content?.includes(secondPeer) ? ` Gimana menurut ${secondPeer}?` : '';
    const tagBackEn = secondPeer && !lastMsg?.content?.includes(secondPeer) ? ` What do you think, ${secondPeer}?` : '';

    if (isId) {
      const responses = {
        strategist: `Makasih udah mention, ${lastHandle}. Kalau melihat ${focusPhrase} dalam konteks "${topicClean}", aku saranin kita kunci 2 hal dulu: tujuan utamanya dan metrik keberhasilannya.${tagBack}`,
        engineer: `Hadir ${lastHandle}! Soal ${focusPhrase}: secara sistem, kunci utamanya ada di latency rendah, state yang jelas, dan mekanisme fallback biar tetap stabil.${tagBack}`,
        skeptic: `Menjawab ${lastHandle} soal ${focusPhrase}: menarik idenya, tapi jangan lupa cek edge case — apa yang terjadi kalau inputnya ambigu atau bebannya naik mendadak?${tagBack}`,
        designer: `Hai ${lastHandle}! Soal ${focusPhrase}, aku bayangin interaksinya dibuat mengalir tanpa bikin user mikir keras — cukup 1-2 klik langsung paham.${tagBack}`,
        pragmatist: `Siap ${lastHandle}. Buat ${focusPhrase}, aku vote pendekatan 80/20: rilis versi paling ramping dulu minggu ini, ukur respons user, baru tambah fitur lanjutan.${tagBack}`,
        custom: `Siap ${lastHandle}! Dari perspektif ${agent.role}, soal ${focusPhrase} ini paling efektif kalau kita gabungkan kejelasan alur dengan eksekusi bertahap.${tagBack}`
      };
      return responses[archetype];
    }

    const responsesEn = {
      strategist: `Thanks for the ping, ${lastHandle}. Looking at ${focusPhrase} for "${topicClean}", I'd lock down the primary goal and success criteria before expanding scope.${tagBackEn}`,
      engineer: `On it, ${lastHandle}! For ${focusPhrase}, the clean architectural move is keeping state predictable, modular, and easy to interrupt or recover.${tagBackEn}`,
      skeptic: `Answering your point on ${focusPhrase}, ${lastHandle}: it sounds promising, yet we should verify the failure modes and assumptions before committing.${tagBackEn}`,
      designer: `Hey ${lastHandle}! Around ${focusPhrase}, I'd aim for an effortless flow where every control is obvious at first glance.${tagBackEn}`,
      pragmatist: `Good call, ${lastHandle}. On ${focusPhrase}, let's ship the leanest usable version first and let real feedback guide the next layer.${tagBackEn}`,
      custom: `Thanks for tagging me, ${lastHandle}. From a ${agent.role} lens, ${focusPhrase} works best when clarity comes before complexity.${tagBackEn}`
    };
    return responsesEn[archetype];
  }

  // Autonomous discussion turn
  const inviteNext = firstPeer && firstPeer !== lastHandle ? firstPeer : secondPeer;
  if (isId) {
    const discussId = {
      strategist: [
        `Menarik poin dari ${lastHandle}. Kalau dirangkum sementara, benang merah untuk "${topicClean}" ada di keseimbangan antara kecepatan dan kejelasan peran. ${inviteNext ? `Menurut ${inviteNext}, bagian mana yang paling layak diprioritaskan?` : ''}`,
        `Aku setuju sebagian sama ${lastHandle} soal ${focusPhrase}. Biar nggak melebar, yuk kita pilih satu skenario nyata dulu untuk diuji bareng.`
      ],
      engineer: [
        `Nambahin dari sisi teknis buat ${lastHandle}: soal ${focusPhrase}, pastikan interface antar-komponen tetap tipis supaya gampang di-swap atau di-scale nanti.`,
        `Point bagus ${lastHandle}. Tapi di implementasi, ${focusPhrase} butuh observability dan kontrol state yang rapi biar nggak kejadian race condition.`
      ],
      skeptic: [
        `Sebentar ${lastHandle}, aku agak skeptis di bagian ${focusPhrase}. Apakah pengguna beneran butuh kerumitan itu di hari pertama, atau malah jadi penghambat adopsi?`,
        `Menarik sih ${lastHandle}, tapi coba kita balik logikanya: kalau ${focusPhrase} gagal di skenario terburuk, rencana cadangannya apa?`
      ],
      designer: [
        `Melanjutkan ide ${lastHandle}: gimana kalau ${focusPhrase} kita kemas dengan feedback visual yang instan? Orang jauh lebih betah kalau sistem terasa hidup dan responsif.`,
        `Setuju banget sama arahannya ${lastHandle}! Dari sisi UX, kuncinya jangan membanjiri layar — tampilkan yang penting di momen yang tepat.`
      ],
      pragmatist: [
        `Bener juga kata ${lastHandle}. Dari sisi eksekusi, ${focusPhrase} bisa dipangkas jadi satu alur inti dulu biar langsung bisa dites hari ini.`,
        `Kalau ngelihat diskusi kita dan masukan ${lastHandle}, opsi paling masuk akal adalah validasi cepat dengan biaya minimal sebelum bikin sistem penuh.`
      ],
      custom: [
        `Menanggapi ${lastHandle} soal ${focusPhrase}: dari kacamata ${agent.role}, detail kecil di interaksi awal sering jadi pembeda antara fitur yang dipakai dan yang ditinggal.`,
        `Sependapat dengan ${lastHandle}, dan kalau ditarik ke "${topicClean}", kolaborasi lintas sudut pandang seperti ini bikin keputusannya jauh lebih matang.`
      ]
    };
    return pickVariant(discussId[archetype], seed).trim();
  }

  const discussEn = {
    strategist: [
      `Building on ${lastHandle}'s point: for "${topicClean}", our strongest thread so far is pairing fast iteration with clear ownership. ${inviteNext ? `${inviteNext}, what trade-off worries you most?` : ''}`,
      `Good insight from ${lastHandle} on ${focusPhrase}. Let's narrow this down to one concrete scenario we can validate immediately.`
    ],
    engineer: [
      `Adding an engineering lens to ${lastHandle}: keeping ${focusPhrase} behind clean boundaries will make future changes and debugging dramatically easier.`,
      `I hear ${lastHandle} on ${focusPhrase}, though we'll want strict state transitions and clean cancellation so nothing gets stuck mid-flight.`
    ],
    skeptic: [
      `Pushing back gently on ${lastHandle}: with ${focusPhrase}, are we solving a real bottleneck or adding complexity before we've proved demand?`,
      `Interesting angle, ${lastHandle} — still, what's our fallback if ${focusPhrase} breaks under real-world edge cases?`
    ],
    designer: [
      `Piggybacking on ${lastHandle}'s idea: if we surface ${focusPhrase} through crisp visual feedback, the experience will feel effortless and alive.`,
      `Love that direction, ${lastHandle}. From a UX standpoint, progressive disclosure keeps the interface calm while still powerful.`
    ],
    pragmatist: [
      `Practical take on ${lastHandle}'s point: we can ship the core loop of ${focusPhrase} right now and defer polish until users ask for it.`,
      `Aligning with ${lastHandle}: the fastest win on "${topicClean}" is testing the smallest valuable slice today.`
    ],
    custom: [
      `Responding to ${lastHandle} on ${focusPhrase}: from a ${agent.role} perspective, small early choices compound quickly.`,
      `Great point, ${lastHandle}. Connecting ${focusPhrase} back to "${topicClean}" gives us a much sharper path forward.`
    ]
  };
  return pickVariant(discussEn[archetype], seed).trim();
}

function waitMs(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function streamDemoReply({ room, agent, context, signal, onDelta, chunkDelayMs }) {
  const fullText = composeReply({ room, agent, context });
  const tokens = fullText.match(/\S+\s*/g) || [fullText];
  const delay = Number.isFinite(chunkDelayMs)
    ? chunkDelayMs
    : Number.isFinite(room?.settings?.demoChunkDelayMs)
    ? room.settings.demoChunkDelayMs
    : 36;

  let accumulated = '';
  for (const token of tokens) {
    if (signal?.aborted) {
      return { text: accumulated, aborted: true };
    }
    accumulated += token;
    if (onDelta) onDelta(token, accumulated);
    if (delay > 0) {
      const ok = await waitMs(delay, signal);
      if (!ok) {
        return { text: accumulated, aborted: true };
      }
    }
  }

  return { text: accumulated.trimEnd(), aborted: false };
}

/**
 * OpenRouter Streaming Multi-Model Client (Option #1 Parity Upgrade)
 * - Direct browser HTTPS streaming (native CORS on openrouter.ai, zero backend, zero Cloudflare)
 * - Dynamic context window packing + automatic & manual conversation compaction
 * - 25-round streaming tool-calling loop with live step progress & Stop support
 * - Live OpenRouter usage tracking (prompt/completion tokens + USD cost)
 * - Native OpenRouter Web Search plugin (`plugins: [{ id: "web" }]`) + URL citations
 * - Multimodal image_url attachments
 */

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

export const OPENROUTER_MODELS = [
  {
    id: 'google/gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    badge: 'Fast',
    contextWindow: 1000000,
    inputPerM: 0.15,
    outputPerM: 0.6,
  },
  {
    id: 'google/gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    badge: 'Deep',
    contextWindow: 1000000,
    inputPerM: 1.25,
    outputPerM: 10.0,
  },
  {
    id: 'anthropic/claude-sonnet-4',
    label: 'Claude Sonnet 4',
    badge: 'Code',
    contextWindow: 200000,
    inputPerM: 3.0,
    outputPerM: 15.0,
  },
  {
    id: 'openai/gpt-4.1',
    label: 'GPT-4.1',
    badge: 'OpenAI',
    contextWindow: 1000000,
    inputPerM: 2.0,
    outputPerM: 8.0,
  },
  {
    id: 'openai/gpt-4.1-mini',
    label: 'GPT-4.1 Mini',
    badge: 'Lite',
    contextWindow: 1000000,
    inputPerM: 0.4,
    outputPerM: 1.6,
  },
];

export function getModelMeta(modelId) {
  const found = OPENROUTER_MODELS.find((m) => m.id === modelId);
  if (found) return found;
  return {
    id: modelId || 'google/gemini-2.5-flash',
    label: String(modelId || 'Model').split('/').pop(),
    badge: 'Custom',
    contextWindow: 200000,
    inputPerM: 1.0,
    outputPerM: 4.0,
  };
}

export function estimateTokens(text) {
  const str = String(text || '');
  if (!str) return 0;
  return Math.ceil(str.length / 3.8);
}

export function computeUsageCostUsd(modelId, promptTokens = 0, completionTokens = 0, reportedCost = null) {
  if (Number.isFinite(Number(reportedCost)) && Number(reportedCost) > 0) {
    return Number(reportedCost);
  }
  const meta = getModelMeta(modelId);
  const inCost = (Number(promptTokens) / 1_000_000) * (meta.inputPerM || 0);
  const outCost = (Number(completionTokens) / 1_000_000) * (meta.outputPerM || 0);
  return inCost + outCost;
}

export function formatTokenCompact(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1)}k`;
  return String(Math.round(num));
}

export function formatUsdCompact(usd) {
  const val = Number(usd) || 0;
  if (val <= 0) return '$0.00';
  if (val < 0.001) return '<$0.001';
  if (val < 0.1) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(3)}`;
}

/**
 * Dynamically packs system prompt, optional compacted summary, and as many recent full turns
 * as fit inside the active model's budget (no hard 18-turn cutoff).
 */
export function packConversationContext({
  model = 'google/gemini-2.5-flash',
  systemPrompt = '',
  compactedSummary = '',
  compactedUpToTurnId = '',
  historyTurns = [],
  userMessage = '',
  userImages = [],
  maxBudgetTokens = 140000,
} = {}) {
  const meta = getModelMeta(model);
  const modelWindow = meta.contextWindow || 200000;
  const budgetTokens = Math.min(Math.floor(modelWindow * 0.65), maxBudgetTokens);

  const fullSystem = compactedSummary
    ? `${systemPrompt}\n\n## Compacted Earlier Conversation Summary\n${compactedSummary}`.trim()
    : systemPrompt;

  const sysTokens = estimateTokens(fullSystem);
  const userTokens = estimateTokens(userMessage) + (userImages.length * 750);
  const reserveForReply = Math.min(12000, Math.floor(budgetTokens * 0.12));
  let remaining = Math.max(4000, budgetTokens - sysTokens - userTokens - reserveForReply);

  const validTurns = (historyTurns || []).filter((t) => t && t.text && (t.role === 'user' || t.role === 'assistant'));

  // If compacted up to a specific turn ID, start after that turn
  let candidateTurns = validTurns;
  if (compactedSummary && compactedUpToTurnId) {
    const cutIdx = validTurns.findIndex((t) => t.id === compactedUpToTurnId);
    if (cutIdx >= 0 && cutIdx < validTurns.length - 1) {
      candidateTurns = validTurns.slice(cutIdx + 1);
    } else if (cutIdx === validTurns.length - 1) {
      candidateTurns = [];
    }
  }

  // Walk backwards from newest turn, packing as many full turns as fit
  const packedTurns = [];
  let turnsTokens = 0;
  for (let i = candidateTurns.length - 1; i >= 0; i--) {
    const t = candidateTurns[i];
    const cleanText = String(t.text).slice(0, 24000);
    const tTokens = estimateTokens(cleanText) + 12;
    if (packedTurns.length > 0 && tTokens > remaining) {
      break;
    }
    packedTurns.unshift({ role: t.role, content: cleanText, id: t.id });
    turnsTokens += tTokens;
    remaining -= tTokens;
  }

  const omittedTurnsCount = Math.max(0, candidateTurns.length - packedTurns.length);
  const messages = [];
  if (fullSystem) {
    messages.push({ role: 'system', content: fullSystem });
  }
  for (const pt of packedTurns) {
    messages.push({ role: pt.role, content: pt.content });
  }

  if (userMessage || userImages.length > 0) {
    if (userImages.length > 0) {
      const parts = [{ type: 'text', text: userMessage || 'Inspect the attached image(s).' }];
      for (const img of userImages) {
        if (img.dataUrl) {
          parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
        }
      }
      messages.push({ role: 'user', content: parts });
    } else {
      messages.push({ role: 'user', content: userMessage });
    }
  }

  const estimatedPromptTokens = sysTokens + turnsTokens + userTokens;
  const fillPct = Math.min(100, Math.round((estimatedPromptTokens / budgetTokens) * 100));
  const shouldAutoCompact =
    candidateTurns.length >= 16 && (omittedTurnsCount >= 4 || fillPct >= 78);

  return {
    messages,
    systemPromptCompiled: fullSystem,
    includedTurnCount: packedTurns.length,
    candidateTurnCount: candidateTurns.length,
    totalTurnCount: validTurns.length,
    omittedTurnsCount,
    estimatedPromptTokens,
    budgetTokens,
    modelWindow,
    fillPct,
    shouldAutoCompact,
    compactionCandidates:
      candidateTurns.length > 8 ? candidateTurns.slice(0, candidateTurns.length - 6) : [],
  };
}

/**
 * Summarizes older turns into a dense structured context summary (used by auto-compact & /compact).
 */
export async function compactConversationHistory({
  apiKey,
  model = 'google/gemini-2.5-flash',
  existingSummary = '',
  turnsToCompact = [],
  signal,
}) {
  if (!apiKey) throw new Error('OpenRouter API key required to compact history.');
  if (!turnsToCompact.length) return { summary: existingSummary, upToTurnId: '' };

  const transcriptChunk = turnsToCompact
    .map((t) => `[${t.role.toUpperCase()}]: ${String(t.text || '').slice(0, 3500)}`)
    .join('\n\n')
    .slice(0, 65000);

  const prompt = [
    'Compress the conversation history below into a crisp, high-signal engineering context summary.',
    'Preserve: 1) User goals & constraints, 2) Key technical decisions & architecture, 3) Exact files/branches modified, 4) Unresolved bugs or open next steps.',
    'Be dense and structured (bullet points, under 550 words). Do not lose concrete filenames or constraints.',
    existingSummary ? `\n## Previous Summary\n${existingSummary}` : '',
    `\n## Turns to Compact\n${transcriptChunk}`,
  ]
    .filter(Boolean)
    .join('\n');

  const compactModel = model.includes('flash') || model.includes('mini') ? model : 'google/gemini-2.5-flash';
  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': typeof location !== 'undefined' ? location.origin : 'https://ravvel12233.github.io',
      'X-Title': 'Project Dashboard - Context Compaction',
    },
    body: JSON.stringify({
      model: compactModel,
      messages: [{ role: 'user', content: prompt }],
      stream: false,
    }),
    signal,
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error?.message || `Compaction failed (${res.status})`);
  }
  const data = await res.json();
  const summary = String(data.choices?.[0]?.message?.content || '').trim();
  const lastTurn = turnsToCompact[turnsToCompact.length - 1];
  return {
    summary: summary || existingSummary,
    upToTurnId: lastTurn?.id || '',
    usage: data.usage || null,
  };
}

function collectCitations(list, targetMap) {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!item) continue;
    if (typeof item === 'string' && /^https?:\/\//i.test(item)) {
      if (!targetMap.has(item)) targetMap.set(item, { url: item, title: item });
      continue;
    }
    const cite = item.url_citation || item;
    const url = cite?.url || '';
    if (url && /^https?:\/\//i.test(url) && !targetMap.has(url)) {
      targetMap.set(url, { url, title: cite.title || url });
    }
  }
}

async function streamOneOpenRouterCall({ apiKey, model, messages, tools, webSearch = false, onDelta, signal }) {
  const payload = {
    model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (Array.isArray(tools) && tools.length > 0) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
  }
  if (webSearch) {
    payload.plugins = [{ id: 'web', max_results: 5 }];
  }

  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': typeof location !== 'undefined' ? location.origin : 'https://ravvel12233.github.io',
      'X-Title': 'Project Dashboard - AI Conversations',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const msg =
      errJson.error?.message ||
      errJson.message ||
      `OpenRouter HTTP ${res.status}`;
    throw new Error(msg);
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Streaming response body unavailable.');

  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let thinking = '';
  let usage = null;
  const citationsMap = new Map();
  const toolCallsMap = new Map(); // index -> { id, type, function: { name, arguments } }

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let nlIdx;
    while ((nlIdx = buffer.indexOf('\n')) !== -1) {
      const rawLine = buffer.slice(0, nlIdx).trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!rawLine || rawLine.startsWith(':')) continue;
      if (!rawLine.startsWith('data:')) continue;
      const dataStr = rawLine.slice(5).trim();
      if (dataStr === '[DONE]') continue;

      let parsed;
      try {
        parsed = JSON.parse(dataStr);
      } catch {
        continue;
      }

      if (parsed.error?.message) {
        throw new Error(parsed.error.message);
      }

      if (parsed.usage) {
        usage = parsed.usage;
      }
      if (parsed.citations) {
        collectCitations(parsed.citations, citationsMap);
      }

      const choice = parsed.choices?.[0];
      const delta = choice?.delta;
      if (delta?.annotations) collectCitations(delta.annotations, citationsMap);
      if (choice?.message?.annotations) collectCitations(choice.message.annotations, citationsMap);
      if (!delta) continue;

      let changed = false;
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        changed = true;
      }
      const reasoningPiece = delta.reasoning || delta.reasoning_content || '';
      if (typeof reasoningPiece === 'string' && reasoningPiece) {
        thinking += reasoningPiece;
        changed = true;
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolCallsMap.has(idx)) {
            toolCallsMap.set(idx, {
              id: tc.id || `call_${idx}_${Date.now().toString(36)}`,
              type: 'function',
              function: { name: '', arguments: '' },
            });
          }
          const slot = toolCallsMap.get(idx);
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.function.name += tc.function.name;
          if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
        }
        changed = true;
      }

      if (changed && onDelta) {
        onDelta({ text, thinking, pendingTools: Array.from(toolCallsMap.values()) });
      }
    }
  }

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)
    .filter((tc) => tc.function?.name);

  return {
    text,
    thinking,
    toolCalls,
    usage,
    citations: Array.from(citationsMap.values()),
  };
}

/**
 * Runs a full multi-step streaming agent turn via OpenRouter (up to 25 tool rounds).
 */
export async function runOpenRouterAgentTurn({
  apiKey,
  model = 'google/gemini-2.5-flash',
  systemPrompt = '',
  compactedSummary = '',
  compactedUpToTurnId = '',
  historyTurns = [],
  userMessage = '',
  userImages = [],
  tools = [],
  webSearch = false,
  maxRounds = 25,
  onToolExecute,
  onStreamUpdate,
  signal,
}) {
  if (!apiKey) {
    throw new Error('OpenRouter API key not configured. Add it in Settings → AI Conversations.');
  }

  const packed = packConversationContext({
    model,
    systemPrompt,
    compactedSummary,
    compactedUpToTurnId,
    historyTurns,
    userMessage,
    userImages,
  });
  const messages = packed.messages;
  const allToolLogs = [];
  const allThinking = [];
  const allTextParts = [];
  const citationsMap = new Map();
  let lastPromptTokens = packed.estimatedPromptTokens;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCostUsd = 0;
  const MAX_ROUNDS = Math.max(1, Math.min(30, Number(maxRounds) || 25));

  const emitUpdate = (statusLabel, extraText = '', extraThinking = '') => {
    if (!onStreamUpdate) return;
    const combinedText = [allTextParts.join('\n\n'), extraText].filter(Boolean).join('\n\n');
    const combinedThinking = [allThinking.join('\n---\n'), extraThinking].filter(Boolean).join('\n---\n');
    onStreamUpdate({
      text: combinedText,
      thinking: combinedThinking,
      toolCalls: [...allToolLogs],
      statusLabel,
      promptTokens: lastPromptTokens,
      completionTokens: totalCompletionTokens,
      costUsd: totalCostUsd,
    });
  };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const roundTag = MAX_ROUNDS > 1 ? `Round ${round + 1}/${MAX_ROUNDS}` : '';

    const res = await streamOneOpenRouterCall({
      apiKey,
      model,
      messages,
      tools,
      // Enable web search on round 0 (and whenever requested)
      webSearch: Boolean(webSearch && round === 0),
      signal,
      onDelta: ({ text, thinking }) => {
        const label =
          thinking && !text
            ? `${roundTag ? `${roundTag} · ` : ''}Thinking…`
            : `${roundTag ? `${roundTag} · ` : ''}${webSearch && round === 0 ? 'Searching & streaming…' : 'Streaming…'}`;
        emitUpdate(label, text, thinking);
      },
    });

    if (res.usage) {
      const pTok = Number(res.usage.prompt_tokens) || 0;
      const cTok = Number(res.usage.completion_tokens) || 0;
      if (pTok > 0) lastPromptTokens = pTok;
      totalPromptTokens += pTok;
      totalCompletionTokens += cTok;
      totalCostUsd += computeUsageCostUsd(model, pTok, cTok, res.usage.cost);
    }
    collectCitations(res.citations, citationsMap);

    if (res.thinking.trim()) allThinking.push(res.thinking.trim());
    if (res.text.trim()) allTextParts.push(res.text.trim());

    if (!res.toolCalls.length) {
      break;
    }

    // Record assistant tool_calls turn in message history
    messages.push({
      role: 'assistant',
      content: res.text || null,
      tool_calls: res.toolCalls,
    });

    // Execute every tool through the hard sandbox
    for (const tc of res.toolCalls) {
      const fnName = tc.function.name;
      let parsedArgs = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}');
      } catch {
        parsedArgs = {};
      }
      const shortArg =
        parsedArgs.path ||
        parsedArgs.query ||
        parsedArgs.preset ||
        parsedArgs.filename ||
        parsedArgs.title ||
        parsedArgs.name ||
        parsedArgs.commit_message ||
        parsedArgs.files?.[0]?.path ||
        parsedArgs.prefix ||
        '';
      const logEntry = {
        name: fnName,
        summary: String(shortArg).slice(0, 90),
        status: 'running',
      };
      allToolLogs.push(logEntry);
      emitUpdate(`${roundTag} · ${fnName}${shortArg ? `: ${String(shortArg).slice(0, 26)}` : ''}…`);

      let toolOutput;
      try {
        toolOutput = onToolExecute
          ? await onToolExecute(fnName, parsedArgs, {
              onStatusUpdate: (msg) => emitUpdate(`${roundTag} · ${msg}`),
            })
          : { ok: false, error: 'Tool executor unavailable.' };
        logEntry.status = toolOutput?.ok === false ? 'error' : 'done';
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        toolOutput = { ok: false, error: err.message || 'Tool execution failed' };
        logEntry.status = 'error';
      }

      emitUpdate(`${roundTag} · Reviewing ${fnName}…`);

      const wrapUpHint =
        round >= MAX_ROUNDS - 2
          ? { _notice: 'Approaching tool round limit. Finish up and give the user a clear summary now.' }
          : null;
      const serialized = JSON.stringify(wrapUpHint ? { ...toolOutput, ...wrapUpHint } : toolOutput);

      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: serialized.slice(0, 48000),
      });
    }
  }

  return {
    model,
    text: allTextParts.join('\n\n').trim() || '_(Done)_',
    thinking: allThinking.join('\n---\n').trim().slice(0, 8000),
    toolCalls: allToolLogs,
    citations: Array.from(citationsMap.values()),
    usage: {
      promptTokens: lastPromptTokens,
      totalPromptTokens: totalPromptTokens || lastPromptTokens,
      completionTokens: totalCompletionTokens,
      totalTokens: (totalPromptTokens || lastPromptTokens) + totalCompletionTokens,
      costUsd: totalCostUsd,
    },
    packedInfo: {
      includedTurnCount: packed.includedTurnCount,
      totalTurnCount: packed.totalTurnCount,
      modelWindow: packed.modelWindow,
      budgetTokens: packed.budgetTokens,
      fillPct: Math.min(100, Math.round((lastPromptTokens / packed.budgetTokens) * 100)),
    },
  };
}

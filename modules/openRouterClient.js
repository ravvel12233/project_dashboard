/**
 * OpenRouter Streaming Multi-Model Client (Gemini + Claude + GPT from one key)
 * - Direct browser HTTPS streaming (native CORS on openrouter.ai, zero backend, zero Cloudflare)
 * - Streams live text tokens, reasoning/thinking deltas, and multi-round tool calls
 * - Supports multimodal image_url attachments
 */

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

export const OPENROUTER_MODELS = [
  { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash', badge: 'Fast' },
  { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', badge: 'Deep' },
  { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', badge: 'Code' },
  { id: 'openai/gpt-4.1', label: 'GPT-4.1', badge: 'OpenAI' },
  { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 Mini', badge: 'Lite' },
];

function buildInitialMessages({ systemPrompt, historyTurns = [], userMessage, userImages = [] }) {
  const messages = [];
  if (systemPrompt) {
    messages.push({ role: 'system', content: systemPrompt });
  }

  // Include the most recent 18 turns to keep context rich yet fast & affordable
  const recent = historyTurns.slice(-18);
  for (const t of recent) {
    if (!t || !t.text) continue;
    if (t.role === 'user') {
      messages.push({ role: 'user', content: String(t.text).slice(0, 12000) });
    } else if (t.role === 'assistant') {
      messages.push({ role: 'assistant', content: String(t.text).slice(0, 12000) });
    }
  }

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

  return messages;
}

async function streamOneOpenRouterCall({ apiKey, model, messages, tools, onDelta, signal }) {
  const payload = {
    model,
    messages,
    stream: true,
  };
  if (Array.isArray(tools) && tools.length > 0) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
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

      const delta = parsed.choices?.[0]?.delta;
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

  return { text, thinking, toolCalls };
}

/**
 * Runs a full multi-step streaming agent turn via OpenRouter (up to 6 tool rounds).
 */
export async function runOpenRouterAgentTurn({
  apiKey,
  model = 'google/gemini-2.5-flash',
  systemPrompt = '',
  historyTurns = [],
  userMessage = '',
  userImages = [],
  tools = [],
  onToolExecute,
  onStreamUpdate,
  signal,
}) {
  if (!apiKey) {
    throw new Error('OpenRouter API key not configured. Add it in Settings → AI Conversations.');
  }

  const messages = buildInitialMessages({ systemPrompt, historyTurns, userMessage, userImages });
  const allToolLogs = [];
  const allThinking = [];
  const allTextParts = [];
  const MAX_ROUNDS = 6;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const prefixText = allTextParts.join('\n\n');
    const prefixThinking = allThinking.join('\n---\n');

    const res = await streamOneOpenRouterCall({
      apiKey,
      model,
      messages,
      tools,
      signal,
      onDelta: ({ text, thinking }) => {
        if (onStreamUpdate) {
          const combinedText = [prefixText, text].filter(Boolean).join('\n\n');
          const combinedThinking = [prefixThinking, thinking].filter(Boolean).join('\n---\n');
          onStreamUpdate({
            text: combinedText,
            thinking: combinedThinking,
            toolCalls: [...allToolLogs],
            statusLabel: thinking && !text ? 'Thinking…' : 'Streaming…',
          });
        }
      },
    });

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
        parsedArgs.filename ||
        parsedArgs.title ||
        parsedArgs.name ||
        parsedArgs.commit_message ||
        parsedArgs.prefix ||
        '';
      const logEntry = {
        name: fnName,
        summary: String(shortArg).slice(0, 90),
        status: 'running',
      };
      allToolLogs.push(logEntry);

      if (onStreamUpdate) {
        onStreamUpdate({
          text: allTextParts.join('\n\n'),
          thinking: allThinking.join('\n---\n'),
          toolCalls: [...allToolLogs],
          statusLabel: `Running ${fnName}…`,
        });
      }

      let toolOutput;
      try {
        toolOutput = onToolExecute
          ? await onToolExecute(fnName, parsedArgs)
          : { ok: false, error: 'Tool executor unavailable.' };
        logEntry.status = toolOutput?.ok === false ? 'error' : 'done';
      } catch (err) {
        toolOutput = { ok: false, error: err.message || 'Tool execution failed' };
        logEntry.status = 'error';
      }

      if (onStreamUpdate) {
        onStreamUpdate({
          text: allTextParts.join('\n\n'),
          thinking: allThinking.join('\n---\n'),
          toolCalls: [...allToolLogs],
          statusLabel: 'Reviewing tool output…',
        });
      }

      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolOutput).slice(0, 36000),
      });
    }
  }

  return {
    model,
    text: allTextParts.join('\n\n').trim() || '_(Done)_',
    thinking: allThinking.join('\n---\n').trim().slice(0, 5000),
    toolCalls: allToolLogs,
  };
}

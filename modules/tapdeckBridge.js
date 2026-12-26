/**
 * Zero-Code TapDeck ↔ Project Dashboard Bridge (Supabase REST + RPC)
 * - ZERO modifications to TapDeck mobile or web code!
 * - Connects directly to TapDeck's existing Supabase Postgres (sync_records + tapdeck_sync_push)
 *   using the user's own authenticated session under Row-Level Security (RLS).
 * - Pulls Notes, Reminders & Voice Inbox items scoped to the user's chosen TapDeck Space
 *   (default: "Project Dashboard") so you can checkbox-select and push them into GitHub.
 * - Pushes selected items from Project Dashboard -> TapDeck via tapdeck_sync_push RPC
 *   or 1-click native `tapdeck-actions` JSON copy (works even without Supabase login).
 */

const DEVICE_ID_KEY = 'pd_tapdeck_bridge_device_id';

function getBridgeDeviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = `pd_web_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

function cleanUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function authHeaders(anonKey, accessToken) {
  const h = {
    apikey: anonKey,
    'Content-Type': 'application/json',
  };
  if (accessToken) h.Authorization = `Bearer ${accessToken}`;
  return h;
}

export async function sendTapDeckEmailOtp({ url, anonKey, email }) {
  const base = cleanUrl(url);
  if (!base || !anonKey || !email) throw new Error('Supabase URL, Anon Key, and Email are required.');
  const res = await fetch(`${base}/auth/v1/otp`, {
    method: 'POST',
    headers: authHeaders(anonKey),
    body: JSON.stringify({ email: email.trim(), create_user: false }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.msg || err.error_description || `OTP send failed (${res.status})`);
  }
  return { ok: true };
}

export async function verifyTapDeckEmailOtp({ url, anonKey, email, otpCode }) {
  const base = cleanUrl(url);
  const res = await fetch(`${base}/auth/v1/verify`, {
    method: 'POST',
    headers: authHeaders(anonKey),
    body: JSON.stringify({
      email: email.trim(),
      token: String(otpCode).trim(),
      type: 'email',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.msg || data.error_description || `OTP verify failed (${res.status})`);
  }
  return normalizeSession(data);
}

export async function signInTapDeckPassword({ url, anonKey, email, password }) {
  const base = cleanUrl(url);
  const res = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: authHeaders(anonKey),
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.msg || data.error_description || `Sign-in failed (${res.status})`);
  }
  return normalizeSession(data);
}

export async function refreshTapDeckSession({ url, anonKey, refreshToken }) {
  const base = cleanUrl(url);
  if (!base || !anonKey || !refreshToken) throw new Error('Missing refresh token.');
  const res = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: authHeaders(anonKey),
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.msg || data.error_description || `Session refresh failed (${res.status})`);
  }
  return normalizeSession(data);
}

function normalizeSession(data) {
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    expiresAt: data.expires_at ? data.expires_at * 1000 : Date.now() + (data.expires_in || 3600) * 1000,
    email: data.user?.email || '',
    userId: data.user?.id || '',
  };
}

function flattenNoteLines(lines = []) {
  if (!Array.isArray(lines)) return '';
  return lines
    .map((ln) => {
      const indent = '  '.repeat(Math.max(0, Number(ln.lvl) || 0));
      const text = String(ln.text || '').trim();
      if (!text) return '';
      if (ln.kind === 'heading') return `## ${text}`;
      if (ln.kind === 'h2') return `### ${text}`;
      if (ln.kind === 'check') return `${indent}- [${ln.done ? 'x' : ' '}] ${text}`;
      if (ln.kind === 'bullet') return `${indent}- ${text}`;
      return `${indent}${text}`;
    })
    .filter(Boolean)
    .join('\n');
}

export async function fetchTapDeckRecords({ url, anonKey, accessToken, spaceName = 'Project Dashboard' }) {
  const base = cleanUrl(url);
  if (!base || !anonKey || !accessToken) {
    throw new Error('Sign in to TapDeck Supabase in Settings first.');
  }

  const query =
    'deleted_at=is.null&entity_type=in.(space,note,reminder,reminder_list,inbox_item)&select=entity_type,entity_id,payload,client_updated_at&order=client_updated_at.desc';
  const res = await fetch(`${base}/rest/v1/sync_records?${query}`, {
    headers: authHeaders(anonKey, accessToken),
    cache: 'no-store',
  });
  if (res.status === 401) {
    throw new Error('SESSION_EXPIRED');
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`TapDeck query failed (${res.status}): ${errText.slice(0, 120)}`);
  }

  const rows = await res.json();
  const spaces = [];
  const notes = [];
  const reminders = [];
  const reminderLists = [];
  const inboxItems = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    const p = row.payload || {};
    if (row.entity_type === 'space') {
      spaces.push({ ...p, id: p.id || row.entity_id, updatedAt: row.client_updated_at });
    } else if (row.entity_type === 'note') {
      notes.push({
        id: p.id || row.entity_id,
        title: p.title || 'Untitled Note',
        spaceId: p.spaceId || null,
        summary: p.summary || '',
        body: flattenNoteLines(p.lines),
        tags: Array.isArray(p.tags) ? p.tags : [],
        updatedAt: row.client_updated_at || p.updatedAt || 0,
      });
    } else if (row.entity_type === 'reminder') {
      reminders.push({
        id: p.id || row.entity_id,
        listId: p.listId || '',
        title: p.title || 'Untitled Reminder',
        notes: p.notes || '',
        dateKey: p.dateKey || null,
        dueHour: p.dueHour ?? null,
        priority: p.priority || 'none',
        done: Boolean(p.done),
        url: p.url || '',
        updatedAt: row.client_updated_at || p.updatedAt || 0,
      });
    } else if (row.entity_type === 'reminder_list') {
      reminderLists.push({ ...p, id: p.id || row.entity_id });
    } else if (row.entity_type === 'inbox_item' && !p.cleared) {
      inboxItems.push({
        id: p.id || row.entity_id,
        title: p.title || (p.raw || '').slice(0, 80) || 'Voice / Inbox Capture',
        raw: p.raw || '',
        source: p.source || 'inbox',
        suggestedSpace: p.suggestedSpace || '',
        createdAt: p.createdAt || row.client_updated_at || 0,
      });
    }
  }

  const needle = String(spaceName || 'Project Dashboard').trim().toLowerCase();
  const matchedSpace =
    spaces.find((s) => String(s.name || '').trim().toLowerCase() === needle) ||
    spaces.find((s) => String(s.name || '').trim().toLowerCase().includes(needle)) ||
    null;

  const defaultList = reminderLists.find((l) => l.isDefault) || reminderLists[0] || { id: 'list_general' };

  return {
    spaces,
    matchedSpace,
    notes,
    reminders,
    reminderLists,
    inboxItems,
    defaultReminderListId: defaultList.id,
  };
}

export function filterItemsForTapDeckSpace(snapshot, selectedSpaceId, includeAllInbox = false) {
  const space = snapshot.spaces.find((s) => s.id === selectedSpaceId) || null;
  const linkedListIds = new Set(space?.linkedReminderListIds || []);
  const spaceNameLower = String(space?.name || '').trim().toLowerCase();

  const items = [];

  for (const n of snapshot.notes) {
    if (!selectedSpaceId || n.spaceId === selectedSpaceId) {
      items.push({
        key: `note:${n.id}`,
        sourceType: 'note',
        sourceId: n.id,
        title: n.title,
        body: n.body || n.summary || '',
        tags: n.tags || [],
        dateKey: null,
        dueHour: null,
        priority: 'medium',
        updatedAt: n.updatedAt,
      });
    }
  }

  for (const r of snapshot.reminders) {
    if (r.done) continue;
    if (!selectedSpaceId || linkedListIds.has(r.listId)) {
      items.push({
        key: `rem:${r.id}`,
        sourceType: 'reminder',
        sourceId: r.id,
        title: r.title,
        body: r.notes || '',
        tags: ['from-tapdeck'],
        dateKey: r.dateKey,
        dueHour: r.dueHour,
        priority: r.priority || 'medium',
        url: r.url || '',
        updatedAt: r.updatedAt,
      });
    }
  }

  for (const inb of snapshot.inboxItems) {
    const sug = String(inb.suggestedSpace || '').trim().toLowerCase();
    const matchesSpace = spaceNameLower && sug && (sug === spaceNameLower || sug.includes(spaceNameLower));
    if (includeAllInbox || matchesSpace) {
      items.push({
        key: `inb:${inb.id}`,
        sourceType: 'inbox',
        sourceId: inb.id,
        title: inb.title,
        body: inb.raw || '',
        tags: ['voice-inbox'],
        dateKey: null,
        dueHour: null,
        priority: 'medium',
        updatedAt: inb.createdAt,
      });
    }
  }

  items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return items;
}

/**
 * Push a task/reminder/note FROM Project Dashboard -> TapDeck via TapDeck's existing tapdeck_sync_push RPC
 * Zero TapDeck code modifications!
 */
export async function pushItemToTapDeck({
  url,
  anonKey,
  accessToken,
  targetKind = 'reminder', // 'reminder' | 'note'
  item,
  reminderListId = 'list_general',
  spaceId = null,
}) {
  const base = cleanUrl(url);
  if (!base || !anonKey || !accessToken) {
    throw new Error('Sign in to TapDeck Supabase in Settings to push directly.');
  }

  const now = Date.now();
  const tz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  let mutation;
  if (targetKind === 'note') {
    const entityId = `note_pd_${now.toString(36)}`;
    const textLines = String(item.notes || item.body || '')
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text, idx) => ({ id: `ln_${idx}`, lvl: 0, done: false, text, kind: 'text' }));
    mutation = {
      entityType: 'note',
      entityId,
      updatedAt: now,
      deleted: false,
      payload: {
        id: entityId,
        title: item.title,
        groupId: null,
        spaceId: spaceId || null,
        localOnly: false,
        rtl: /[\u0590-\u05FF]/.test(item.title || ''),
        links: item.url ? [item.url] : [],
        lines: textLines.length ? textLines : [{ id: 'ln_0', lvl: 0, done: false, text: `From Project Dashboard (${item.projectId || 'general'})`, kind: 'text' }],
        noteKind: 'capture',
        summary: item.projectId ? `Project: ${item.projectId}` : '',
        tags: Array.from(new Set([...(item.tags || []), 'project-dashboard'])),
        updatedAt: now,
      },
    };
  } else {
    const entityId = `rem_pd_${now.toString(36)}`;
    const hasDate = Boolean(item.dateKey);
    mutation = {
      entityType: 'reminder',
      entityId,
      updatedAt: now,
      deleted: false,
      payload: {
        id: entityId,
        externalReminderId: `gh:${item.id || entityId}`,
        listId: reminderListId || 'list_general',
        title: item.title,
        notes: [item.projectId ? `[Project: ${item.projectId}]` : '', item.notes || ''].filter(Boolean).join('\n'),
        scheduled: hasDate,
        dateKey: hasDate ? item.dateKey : null,
        dueHour: hasDate && item.dueHour !== null && item.dueHour !== undefined ? Number(item.dueHour) : null,
        earlyAlert: null,
        earlyAlertCustom: false,
        repeat: 'Never',
        alertMode: 'standard',
        urgentPin: false,
        nag: 'Off',
        done: false,
        flagged: item.priority === 'high',
        priority: item.priority || 'medium',
        location: { mode: 'off', place: '' },
        url: item.url || '',
        goalId: null,
        ageDays: 0,
        deferCount: 0,
        onHold: false,
        createdAt: now,
        completedAt: null,
        updatedAt: now,
      },
    };
  }

  const res = await fetch(`${base}/rest/v1/rpc/tapdeck_sync_push`, {
    method: 'POST',
    headers: authHeaders(anonKey, accessToken),
    body: JSON.stringify({
      p_device_id: getBridgeDeviceId(),
      p_platform: 'web',
      p_timezone: tz,
      p_since_seq: 0,
      p_settings: null,
      p_settings_updated_at: 0,
      p_mutations: [mutation],
    }),
  });

  if (res.status === 401) throw new Error('SESSION_EXPIRED');
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `TapDeck push failed (${res.status})`);
  }
  return { ok: true, appliedCount: data.appliedCount ?? 1, entityId: mutation.entityId };
}

/**
 * Zero-auth fallback: builds TapDeck's native ```tapdeck-actions``` JSON snippet
 * that TapDeck's Brain tab can apply in 1 tap.
 */
export function buildTapDeckActionsSnippet(item, kind = 'create_task') {
  const payload = [
    {
      type: kind,
      title: item.title,
      detail: [item.projectId ? `Project: ${item.projectId}` : '', item.dateKey ? `Due: ${item.dateKey}` : '', item.notes || '']
        .filter(Boolean)
        .join(' · '),
      category: 'work',
    },
  ];
  return '```tapdeck-actions\n' + JSON.stringify(payload, null, 2) + '\n```';
}

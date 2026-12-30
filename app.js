import {
  commitMultipleFiles,
  compareBranches,
  createGitHubRepo,
  deleteRepoFile,
  dispatchGitHubWorkflow,
  fetchBranchVerifyRun,
  fetchGitHubRepos,
  fetchRepoDeployStatus,
  listRepoTreeRecursive,
  mergeBranchIntoBase,
  readExternalRepoDataUrl,
  readExternalRepoFile,
  readRepoFile,
  verifyGitHubConnection,
  writeBinaryRepoFile,
  writeRepoFile,
} from './modules/githubApi.js';
import { seedNewRepoGlobalRules, syncGlobalRulesToActiveRepos } from './modules/globalRulesSync.js';
import { executeAiTool, getAiToolDefinitions } from './modules/aiTools.js';
import {
  OPENROUTER_MODELS,
  compactConversationHistory,
  formatTokenCompact,
  formatUsdCompact,
  getModelMeta,
  packConversationContext,
  runOpenRouterAgentTurn,
} from './modules/openRouterClient.js';
import {
  buildFrontmatter,
  escapeHtml,
  isRtlText,
  parseFrontmatter,
  renderMarkdown,
} from './modules/markdown.js';
import {
  buildTapDeckActionsSnippet,
  fetchTapDeckRecords,
  filterItemsForTapDeckSpace,
  pushItemToTapDeck,
  refreshTapDeckSession,
  sendTapDeckEmailOtp,
  signInTapDeckPassword,
  verifyTapDeckEmailOtp,
} from './modules/tapdeckBridge.js';

const STORAGE = {
  SETTINGS: 'pd_settings_v1',
  SESSION_PAT: 'pd_session_pat_v1',
  SESSION_OR_KEY: 'pd_session_or_key_v1',
  LOCAL_DATA: 'pd_local_drafts_v1',
  UI_PREFS: 'pd_ui_prefs_v1',
  TD_SESSION: 'pd_tapdeck_session_v1',
};

const LANG_COLORS = {
  TypeScript: '#3178c6',
  JavaScript: '#f1e05a',
  Python: '#3572a5',
  HTML: '#e34c26',
  CSS: '#563d7c',
  Swift: '#f05138',
  Kotlin: '#a97bff',
  Shell: '#89e051',
  PowerShell: '#012456',
  Rust: '#dea584',
  Go: '#00add8',
};

const PROJECT_STATUS_META = {
  active: { key: 'active', label: 'Active', color: '#34d399', badgeClass: 'badge-active' },
  in_progress: { key: 'in_progress', label: 'In Progress', color: '#38bdf8', badgeClass: 'badge-in_progress' },
  planning: { key: 'planning', label: 'Planning', color: '#a78bfa', badgeClass: 'badge-planning' },
  hold: { key: 'hold', label: 'Hold', color: '#fbbf24', badgeClass: 'badge-hold' },
  closed: { key: 'closed', label: 'Closed', color: '#64748b', badgeClass: 'badge-closed' },
};

function normalizeProjectStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'paused' || s === 'on_hold' || s === 'hold') return 'hold';
  if (s === 'archived' || s === 'closed' || s === 'done') return 'closed';
  if (s === 'in_progress' || s === 'in-progress') return 'in_progress';
  if (s === 'planning' || s === 'ideas' || s === 'idea') return 'planning';
  if (s === 'active' || s === 'todo' || s === 'open') return 'active';
  return '';
}

const HARD_PROTECTED_REPOS = new Set(['tapdeck', 'tapdeck-mobile', 'life_dashboard']);

const DEFAULT_SETTINGS = {
  owner: 'ravvel12233',
  repo: 'project_dashboard',
  branch: 'main',
  githubUsername: 'ravvel12233',
  tokenStorage: 'local', // 'local' | 'session'
  token: '',
  aiRepoOwner: 'ravvel12233',
  aiRepoName: 'ai-conversations-UI',
  aiRepoBranch: 'main',
  openRouterKey: '',
  defaultAiModel: 'google/gemini-2.5-flash',
  protectedRepos: 'tapdeck, tapdeck-mobile, Life_DashBoard',
  tapdeckSupabaseUrl: '',
  tapdeckAnonKey: '',
  tapdeckSpaceName: 'Project Dashboard',
  runnerWebhookUrl: '',
  defaultWorkflowFile: 'rebuild-index.yml',
};

const state = {
  settings: loadSettings(),
  ui: loadUiPrefs(),
  view: 'home', // 'home' | 'projects' | 'tasks' | 'chats'
  scopeProjectId: '',
  projectsDoc: { schemaVersion: 1, projects: [] },
  liveRepos: [],
  repoSyncSource: 'static',
  rateRemaining: null,
  tasksDoc: { schemaVersion: 1, items: [] },
  chatsIndexDoc: { schemaVersion: 1, chats: [] },
  chatBodies: {}, // path -> { raw, meta, body }
  selectedChatId: null,
  rightPanelSearch: '',
  projectFilter: { query: '', status: 'all', layout: 'grid' },
  taskFilter: {
    query: '',
    status: 'active', // 'active' | 'overdue' | 'done' | 'all'
    type: 'all', // 'all' | 'task' | 'idea'
    groupBy: loadUiPrefs().taskGroupBy || 'none', // 'none' | 'tag' | 'project'
    projectMode: loadUiPrefs().taskProjectMode || 'inline', // 'inline' | 'folders'
    activeFolderProject: null, // project label when drilled into Folders mode
    layout: loadUiPrefs().taskLayout || 'list', // 'list' | 'cards' | 'table' | 'board'
    tableSortStack: [], // [{ col, dir: 'asc'|'desc' }] — index 0 is last double-clicked column (primary)
    folderTableSortStack: [], // same multi-column stack for outer Folders table
    tableFilters: {}, // { [col]: { op, val } } for Task table column filters
    folderTableFilters: {}, // { [col]: { op, val } } for Project Folders table column filters
    collapsedGroups: new Set(),
    openMenu: null, // 'status' | 'type' | 'project' | 'group' | 'view' | null
    projectSearch: '',
  },
  chatFilter: { query: '', status: 'all' },
  aiRepo: {
    connected: false,
    source: 'none', // 'github' | 'needs-pat' | 'missing' | 'error' | 'none'
    errorMsg: '',
    global: { rules: [], skills: [] },
    projects: [],
    conversations: [],
    loadedTranscripts: {}, // convId -> { turns: [], markdown: '', meta: {} }
    loadedFiles: {}, // repoPath -> content string
    loadedImages: {}, // repoPath -> dataUrl
    activeProjectFilter: '',
    otherProjectsExpanded: false,
    collapsedProjectGroups: new Set(),
    activeDetailTab: 'transcript',
    mobilePane: 'list', // 'list' | 'chat' | 'aux' (used on <= 820px phones)
    scrollToBottomChatId: '',
    auxOpen: typeof window !== 'undefined' ? window.innerWidth >= 1240 : true,
    auxTab: 'artifacts', // 'artifacts' | 'materials'
    activeFilePath: '',
    repoFileCache: {}, // repoSlugLower -> [paths]
    branchVerify: {}, // convId -> { status, htmlUrl, headSha, desktopImg, mobileImg, report, loading }
    pendingProjectProposals: {}, // convId -> [{ name, description, isPrivate, status }]
    composer: {
      text: '',
      model: '',
      mode: 'agent', // 'agent' | 'plan'
      webSearch: false,
      activeSkills: [],
      mentions: [], // [{ kind, label, path, id }]
      pendingImages: [], // [{ name, dataUrl, base64, mimeType }]
      streaming: false,
      streamText: '',
      streamThinking: '',
      streamToolCalls: [],
      streamStatus: '',
      streamPromptTokens: 0,
      streamCostUsd: 0,
      abortController: null,
      popup: null, // { type: 'slash'|'mention', query: '' }
    },
  },
  tapdeckSession: loadTapDeckSession(),
  tapdeckSnapshot: null,
  syncStatus: 'readonly', // 'connected' | 'readonly' | 'saving' | 'error'
  syncMessage: 'Read-Only',
  hasUnsyncedLocalDrafts: false,
  deploy: {
    byRepo: {}, // repoKey (owner/repo lower) -> normalized deploy status
    lastCheckedAt: 0,
    checking: false,
    rateLimited: false,
    watchBoostUntil: 0,
    selfBaselineVersionId: null,
    selfUpdateReady: false,
    justWentLive: new Set(),
    titleFlashText: '',
    titleFlashUntil: 0,
    swRegistration: null,
    popoverOpen: false,
  },
};

// ============================================================================
// Persistence helpers
// ============================================================================
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE.SETTINGS) || '{}');
    const sessionPat = sessionStorage.getItem(STORAGE.SESSION_PAT) || '';
    const sessionOrKey = sessionStorage.getItem(STORAGE.SESSION_OR_KEY) || '';
    const merged = { ...DEFAULT_SETTINGS, ...saved };
    if (merged.tokenStorage === 'session') {
      if (sessionPat) merged.token = sessionPat;
      if (sessionOrKey) merged.openRouterKey = sessionOrKey;
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(next) {
  state.settings = { ...state.settings, ...next };
  const toPersist = { ...state.settings };
  if (state.settings.tokenStorage === 'session') {
    sessionStorage.setItem(STORAGE.SESSION_PAT, state.settings.token || '');
    sessionStorage.setItem(STORAGE.SESSION_OR_KEY, state.settings.openRouterKey || '');
    toPersist.token = '';
    toPersist.openRouterKey = '';
  } else {
    sessionStorage.removeItem(STORAGE.SESSION_PAT);
    sessionStorage.removeItem(STORAGE.SESSION_OR_KEY);
  }
  localStorage.setItem(STORAGE.SETTINGS, JSON.stringify(toPersist));
}

function loadUiPrefs() {
  try {
    return {
      theme: 'dark',
      sidebarCollapsed: false,
      rightPanelOpen: window.innerWidth >= 1280,
      ...JSON.parse(localStorage.getItem(STORAGE.UI_PREFS) || '{}'),
    };
  } catch {
    return { theme: 'dark', sidebarCollapsed: false, rightPanelOpen: window.innerWidth >= 1280 };
  }
}

function saveUiPrefs(patch) {
  state.ui = { ...state.ui, ...patch };
  localStorage.setItem(STORAGE.UI_PREFS, JSON.stringify(state.ui));
}

function loadTapDeckSession() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE.TD_SESSION) || 'null');
  } catch {
    return null;
  }
}

function saveTapDeckSession(sess) {
  state.tapdeckSession = sess;
  if (sess) localStorage.setItem(STORAGE.TD_SESSION, JSON.stringify(sess));
  else localStorage.removeItem(STORAGE.TD_SESSION);
}

function loadLocalDrafts() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE.LOCAL_DATA) || 'null');
  } catch {
    return null;
  }
}

function saveLocalDrafts() {
  localStorage.setItem(
    STORAGE.LOCAL_DATA,
    JSON.stringify({
      updatedAt: Date.now(),
      projectsDoc: state.projectsDoc,
      tasksDoc: state.tasksDoc,
      chatsIndexDoc: state.chatsIndexDoc,
      chatBodies: state.chatBodies,
      aiRepoProjects: state.aiRepo.projects,
      aiRepoConversations: state.aiRepo.conversations,
      aiRepoTranscripts: state.aiRepo.loadedTranscripts,
    })
  );
}

// ============================================================================
// Utilities & Data Merging
// ============================================================================
function todayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDue(item) {
  if (!item.dateKey) return '';
  const hourStr =
    item.dueHour !== null && item.dueHour !== undefined && item.dueHour !== ''
      ? ` ${String(Math.floor(Number(item.dueHour))).padStart(2, '0')}:${String(
          Math.round((Number(item.dueHour) % 1) * 60)
        ).padStart(2, '0')}`
      : '';
  return `${item.dateKey}${hourStr}`;
}

function isOverdue(item) {
  if (item.done || !item.dateKey) return false;
  return item.dateKey < todayKey();
}

function relativeTime(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toISOString().slice(0, 10);
}

function slugify(str) {
  return (
    String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\u0590-\u05ff]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || `chat-${Date.now().toString(36)}`
  );
}

function toast(msg, kind = 'ok', opts = {}) {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const msgEl = document.createElement('span');
  msgEl.className = 'toast-msg';
  msgEl.textContent = msg;
  el.appendChild(msgEl);

  const hasAction = Boolean(opts && opts.actionLabel && (opts.onAction || opts.href));
  const showClose = Boolean(opts && (opts.dismissible || opts.duration === 0));
  if (hasAction || showClose) {
    const actions = document.createElement('span');
    actions.className = 'toast-actions';
    if (hasAction) {
      if (opts.href && !opts.onAction) {
        const a = document.createElement('a');
        a.className = 'toast-action-btn';
        a.href = opts.href;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = opts.actionLabel;
        a.addEventListener('click', () => el.remove());
        actions.appendChild(a);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'toast-action-btn';
        btn.textContent = opts.actionLabel;
        btn.addEventListener('click', () => {
          el.remove();
          if (opts.onAction) opts.onAction();
        });
        actions.appendChild(btn);
      }
    }
    if (showClose) {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'toast-close-btn';
      closeBtn.setAttribute('aria-label', 'Dismiss notification');
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', () => el.remove());
      actions.appendChild(closeBtn);
    }
    el.appendChild(actions);
  }

  stack.appendChild(el);
  const duration = opts && typeof opts.duration === 'number' ? opts.duration : 3600;
  if (duration > 0) {
    setTimeout(() => el.remove(), duration);
  }
}

// ============================================================================
// Live Git Push Deployment Pipeline Tracker (Actions Runs + Deployments API)
// ============================================================================
const BASE_DOC_TITLE = 'Project Dashboard — Work Hub';
let deployPollTimer = null;
let deployTickTimer = null;

function getSelfRepoKey() {
  const owner = (state.settings.owner || 'ravvel12233').trim();
  const repo = (state.settings.repo || 'project_dashboard').trim();
  return `${owner}/${repo}`.toLowerCase();
}

function formatElapsedSeconds(isoStart) {
  if (!isoStart) return '0s';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(isoStart)) / 1000));
  if (!Number.isFinite(diffSec)) return '0s';
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function getTrackedDeployRepos(includeAll = false) {
  const selfOwner = (state.settings.owner || 'ravvel12233').trim();
  const selfRepo = (state.settings.repo || 'project_dashboard').trim();
  const selfKey = `${selfOwner}/${selfRepo}`.toLowerCase();
  const merged = getMergedProjects();
  const selfProject = merged.find((p) => String(p.repo || '').toLowerCase() === selfKey);

  const list = [
    {
      key: selfKey,
      owner: selfOwner,
      repo: selfRepo,
      fullName: `${selfOwner}/${selfRepo}`,
      name: selfProject?.title || selfRepo,
      liveUrl:
        selfProject?.liveUrl ||
        (location.protocol.startsWith('http') && !location.hostname.includes('127.0.0.1') && !location.hostname.includes('localhost')
          ? location.origin + location.pathname
          : `https://${selfOwner}.github.io/${selfRepo}/`),
      htmlUrl: selfProject?.htmlUrl || `https://github.com/${selfOwner}/${selfRepo}`,
      isSelf: true,
    },
  ];

  const hasPat = Boolean(state.settings.token);
  const maxExtras = hasPat ? 8 : includeAll ? 3 : 0;
  const seen = new Set([selfKey]);

  for (const p of merged) {
    if (list.length >= 1 + maxExtras) break;
    // Without a PAT, never poll private repos (guaranteed 404/403 that wastes unauthenticated quota)
    if (!hasPat && p.private) continue;
    const slug = String(p.repo || '').trim();
    if (!slug.includes('/')) continue;
    const key = slug.toLowerCase();
    if (seen.has(key)) continue;
    const [owner, repo] = slug.split('/');
    if (!owner || !repo) continue;
    seen.add(key);
    list.push({
      key,
      owner,
      repo,
      fullName: `${owner}/${repo}`,
      name: p.title || repo,
      liveUrl: p.liveUrl || '',
      htmlUrl: p.htmlUrl || `https://github.com/${owner}/${repo}`,
      isSelf: false,
    });
  }

  return list;
}

async function pingServiceWorkerUpdate() {
  try {
    const reg =
      state.deploy.swRegistration ||
      (navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : null);
    if (reg) {
      await reg.update().catch(() => {});
      if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
  } catch {
    // ignore SW errors in non-SW environments
  }
}

async function forceReloadFreshBuild() {
  try {
    const reg =
      state.deploy.swRegistration ||
      (navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : null);
    if (reg) {
      await reg.update().catch(() => {});
      if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      if (reg.active) reg.active.postMessage({ type: 'PURGE_CACHE' });
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {
    // fall through to reload
  }
  window.location.reload();
}

function getActiveDeployingEntries() {
  return Object.values(state.deploy.byRepo).filter((d) => d && d.state === 'deploying');
}

function updateDocumentTitleForDeploy() {
  const active = getActiveDeployingEntries();
  if (active.length > 0) {
    const lead = active[0];
    const elapsed = formatElapsedSeconds(lead.startedAt || lead.updatedAt);
    const stageTxt = lead.stage ? `${lead.stage} ` : '';
    document.title = `⟳ Deploying ${lead.repo} (${stageTxt}${elapsed}) · Work Hub`;
    return;
  }
  if (state.deploy.titleFlashText && Date.now() < state.deploy.titleFlashUntil) {
    document.title = state.deploy.titleFlashText;
    return;
  }
  if (state.deploy.titleFlashText && Date.now() >= state.deploy.titleFlashUntil) {
    state.deploy.titleFlashText = '';
    state.deploy.titleFlashUntil = 0;
  }
  if (document.title !== BASE_DOC_TITLE) {
    document.title = BASE_DOC_TITLE;
  }
}

function ensureDeployTicker() {
  const needsTick =
    getActiveDeployingEntries().length > 0 ||
    (state.deploy.titleFlashUntil > 0 && Date.now() < state.deploy.titleFlashUntil);

  if (needsTick && !deployTickTimer) {
    deployTickTimer = setInterval(() => {
      updateDeployTimersInDom();
      updateDocumentTitleForDeploy();
      if (
        getActiveDeployingEntries().length === 0 &&
        (!state.deploy.titleFlashUntil || Date.now() >= state.deploy.titleFlashUntil)
      ) {
        clearInterval(deployTickTimer);
        deployTickTimer = null;
        updateDocumentTitleForDeploy();
      }
    }, 1000);
  } else if (!needsTick && deployTickTimer) {
    clearInterval(deployTickTimer);
    deployTickTimer = null;
  }
}

function updateDeployTimersInDom() {
  document.querySelectorAll('[data-deploy-timer]').forEach((el) => {
    const iso = el.dataset.deployTimer;
    if (iso) el.textContent = formatElapsedSeconds(iso);
  });
  updateTopbarDeployPill();
}

function updateTopbarDeployPill() {
  const pill = document.getElementById('deployWatchPill');
  const iconEl = document.getElementById('deployPillIcon');
  const textEl = document.getElementById('deployPillText');
  if (!pill || !iconEl || !textEl) return;

  const selfKey = getSelfRepoKey();
  const selfInfo = state.deploy.byRepo[selfKey] || null;
  const active = getActiveDeployingEntries();
  const failed = Object.values(state.deploy.byRepo).filter((d) => d && d.state === 'failed');
  const isMobile = window.innerWidth <= 820;

  pill.classList.remove('is-deploying', 'is-live', 'is-fresh', 'is-failed');
  iconEl.innerHTML = '';

  if (active.length > 0) {
    const lead = active.find((d) => d.repoKey === selfKey) || active[0];
    const elapsed = formatElapsedSeconds(lead.startedAt || lead.updatedAt);
    pill.classList.add('is-deploying');
    iconEl.innerHTML = '<span class="deploy-spinner">⟳</span>';
    textEl.textContent = isMobile
      ? elapsed
      : `${lead.stage || 'Deploying'} · ${elapsed}`;
    pill.title = `Deploying ${lead.owner}/${lead.repo} (${lead.stage || 'Building'} · ${elapsed})`;
    return;
  }

  if (state.deploy.selfUpdateReady) {
    pill.classList.add('is-live', 'is-fresh');
    textEl.textContent = isMobile ? 'Update' : '✓ Live · Reload';
    pill.title = 'New dashboard build is live — click to reload';
    return;
  }

  if (selfInfo?.state === 'failed' || failed.length > 0) {
    const f = selfInfo?.state === 'failed' ? selfInfo : failed[0];
    pill.classList.add('is-failed');
    textEl.textContent = isMobile ? 'Failed' : `✕ ${f.repo} failed`;
    pill.title = `Deployment failed for ${f.owner}/${f.repo}`;
    return;
  }

  if (selfInfo?.state === 'live') {
    const isFresh = state.deploy.justWentLive.has(selfKey);
    pill.classList.add('is-live');
    if (isFresh) pill.classList.add('is-fresh');
    const age = selfInfo.finishedAt ? relativeTime(selfInfo.finishedAt) : '';
    textEl.textContent = isMobile
      ? 'Live'
      : isFresh
      ? '✓ Live · just now'
      : age
      ? `✓ Live · ${age}`
      : '✓ Live';
    pill.title = `${selfInfo.owner}/${selfInfo.repo} live (${selfInfo.headSha || 'latest'})`;
    return;
  }

  if (state.deploy.checking) {
    iconEl.innerHTML = '<span class="deploy-spinner">⟳</span>';
    pill.classList.add('is-deploying');
    textEl.textContent = isMobile ? '…' : 'Checking…';
    return;
  }

  textEl.textContent = 'Deploy';
  pill.title = 'Watch live GitHub deployments';
}

function renderProjectDeployBadgeHtml(repoSlug, fallbackLiveUrl = '') {
  const key = String(repoSlug || '').trim().toLowerCase();
  if (!key) return '';
  const info = state.deploy.byRepo[key];
  if (!info || info.state === 'idle') return '';

  const isSelf = key === getSelfRepoKey();
  const liveHref = info.environmentUrl || fallbackLiveUrl || '';
  const isFresh = state.deploy.justWentLive.has(key);

  if (info.state === 'deploying') {
    const elapsed = formatElapsedSeconds(info.startedAt || info.updatedAt);
    const stageStr = info.stage ? ` · ${escapeHtml(info.stage)}` : '';
    const inner = `<span class="deploy-spinner" aria-hidden="true">⟳</span><span>Deploying${stageStr}</span><span data-deploy-timer="${escapeHtml(info.startedAt || info.updatedAt)}">${escapeHtml(elapsed)}</span>`;
    return `
      <div class="project-deploy-strip">
        ${
          info.logUrl
            ? `<a class="deploy-badge is-deploying" href="${escapeHtml(info.logUrl)}" target="_blank" rel="noopener" title="Open live Actions pipeline log">${inner}</a>`
            : `<span class="deploy-badge is-deploying">${inner}</span>`
        }
      </div>`;
  }

  if (info.state === 'failed') {
    const age = info.finishedAt ? ` · ${relativeTime(info.finishedAt)}` : '';
    return `
      <div class="project-deploy-strip">
        <span class="deploy-badge is-failed">✕ Failed${escapeHtml(age)}</span>
        ${
          info.logUrl
            ? `<a class="deploy-card-cta is-failed" href="${escapeHtml(info.logUrl)}" target="_blank" rel="noopener" title="Inspect failed Actions log">View Log&nbsp;↗</a>`
            : ''
        }
      </div>`;
  }

  if (info.state === 'live') {
    const ageLabel = isFresh ? 'just now' : info.finishedAt ? relativeTime(info.finishedAt) : '';
    const badgeInner = `✓ Live${ageLabel ? ` · ${escapeHtml(ageLabel)}` : ''}`;
    let ctaHtml = '';
    if (isSelf && state.deploy.selfUpdateReady) {
      ctaHtml = `<button type="button" class="deploy-card-cta" data-deploy-reload-self="1" title="Clear cache and reload new build">Reload now</button>`;
    } else if (isFresh && liveHref) {
      ctaHtml = `<a class="deploy-card-cta" href="${escapeHtml(liveHref)}" target="_blank" rel="noopener" title="Open freshly deployed live site">Open Live&nbsp;↗</a>`;
    }
    return `
      <div class="project-deploy-strip">
        ${
          info.logUrl
            ? `<a class="deploy-badge is-live ${isFresh ? 'is-fresh' : ''}" href="${escapeHtml(info.logUrl)}" target="_blank" rel="noopener" title="Last successful deployment${info.headSha ? ` (${info.headSha})` : ''}">${badgeInner}</a>`
            : `<span class="deploy-badge is-live ${isFresh ? 'is-fresh' : ''}">${badgeInner}</span>`
        }
        ${ctaHtml}
      </div>`;
  }

  return '';
}

function refreshDeployBadgesInDom() {
  document.querySelectorAll('.project-deploy-slot[data-deploy-repo]').forEach((slot) => {
    const slug = slot.dataset.deployRepo || '';
    const liveUrl = slot.dataset.deployLive || '';
    slot.innerHTML = renderProjectDeployBadgeHtml(slug, liveUrl);
    slot.querySelectorAll('[data-deploy-reload-self]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        forceReloadFreshBuild();
      });
    });
  });
}

function updateDeployChrome() {
  updateTopbarDeployPill();
  updateDocumentTitleForDeploy();
  ensureDeployTicker();
  if (state.deploy.popoverOpen && activePopoverAnchor?.id === 'deployWatchPill') {
    renderDeployPopoverContent();
  }
}

function scheduleNextDeployPoll() {
  if (deployPollTimer) {
    clearTimeout(deployPollTimer);
    deployPollTimer = null;
  }
  if (document.hidden) return;

  const hasPat = Boolean(state.settings.token);
  const anyDeploying = getActiveDeployingEntries().length > 0;
  const boosted = Date.now() < state.deploy.watchBoostUntil;

  let delayMs;
  if (state.deploy.rateLimited) {
    delayMs = 5 * 60 * 1000;
  } else if (anyDeploying) {
    delayMs = hasPat ? 5000 : 12000;
  } else if (boosted) {
    delayMs = hasPat ? 6000 : 15000;
  } else {
    delayMs = hasPat ? 30000 : 60000;
  }

  deployPollTimer = setTimeout(() => {
    pollDeployStatuses({ includeAll: hasPat || anyDeploying || boosted, silent: true });
  }, delayMs);
}

function boostDeployWatch(durationMs = 120000, immediateDelayMs = 1200) {
  state.deploy.watchBoostUntil = Math.max(state.deploy.watchBoostUntil, Date.now() + durationMs);
  state.deploy.rateLimited = false;
  if (deployPollTimer) {
    clearTimeout(deployPollTimer);
    deployPollTimer = null;
  }
  deployPollTimer = setTimeout(() => {
    pollDeployStatuses({ includeAll: true, silent: true });
  }, immediateDelayMs);
}

async function pollDeployStatuses({ includeAll = false, silent = true } = {}) {
  if (state.deploy.checking) return;
  const targets = getTrackedDeployRepos(includeAll);
  if (!targets.length) return;

  state.deploy.checking = true;
  if (!silent) updateTopbarDeployPill();

  const token = state.settings.token || '';
  const selfKey = getSelfRepoKey();

  try {
    const results = await Promise.all(
      targets.map(async (target) => {
        const res = await fetchRepoDeployStatus({
          owner: target.owner,
          repo: target.repo,
          token,
        });
        return { target, res };
      })
    );

    let hitRateLimit = false;
    for (const { target, res } of results) {
      if (!res) continue;
      if (res.rateLimited) {
        hitRateLimit = true;
        break;
      }
      if (res.rateRemaining !== null && res.rateRemaining !== undefined) {
        state.rateRemaining = res.rateRemaining;
      }

      const prev = state.deploy.byRepo[target.key] || null;
      state.deploy.byRepo[target.key] = res;

      // Initialize baseline version for self repo on first settled load
      if (target.isSelf && state.deploy.selfBaselineVersionId === null && res.state === 'live' && res.versionId) {
        state.deploy.selfBaselineVersionId = res.versionId;
      }

      const selfFinishedNewDeploy =
        target.isSelf &&
        res.state === 'live' &&
        ((prev && prev.state === 'deploying') ||
          (state.deploy.selfBaselineVersionId &&
            res.versionId &&
            res.versionId !== state.deploy.selfBaselineVersionId));

      const otherWentLive = !target.isSelf && prev && prev.state === 'deploying' && res.state === 'live';
      const wentFailed = prev && prev.state === 'deploying' && res.state === 'failed';

      if (selfFinishedNewDeploy) {
        state.deploy.selfBaselineVersionId = res.versionId || state.deploy.selfBaselineVersionId;
        state.deploy.selfUpdateReady = true;
        state.deploy.justWentLive.add(target.key);
        state.deploy.titleFlashText = '✓ Live · Work Hub';
        state.deploy.titleFlashUntil = Date.now() + 14000;
        pingServiceWorkerUpdate();
        toast(`✓ ${target.repo} is Live — ready to check`, 'ok', {
          actionLabel: 'Reload now',
          onAction: () => forceReloadFreshBuild(),
          duration: 0,
          dismissible: true,
        });
      } else if (otherWentLive) {
        state.deploy.justWentLive.add(target.key);
        state.deploy.titleFlashText = `✓ ${target.repo} Live · Work Hub`;
        state.deploy.titleFlashUntil = Date.now() + 10000;
        const liveHref = res.environmentUrl || target.liveUrl || target.htmlUrl;
        toast(`✓ ${target.repo} is Live · just now`, 'ok', {
          actionLabel: liveHref ? 'Open Live ↗' : '',
          href: liveHref,
          duration: 12000,
          dismissible: true,
        });
      } else if (wentFailed) {
        state.deploy.titleFlashText = `✕ ${target.repo} failed · Work Hub`;
        state.deploy.titleFlashUntil = Date.now() + 10000;
        toast(`✕ ${target.repo} deployment failed`, 'err', {
          actionLabel: res.logUrl ? 'View Log ↗' : '',
          href: res.logUrl,
          duration: 14000,
          dismissible: true,
        });
      }
    }

    state.deploy.rateLimited = hitRateLimit;
    state.deploy.lastCheckedAt = Date.now();
  } finally {
    state.deploy.checking = false;
    updateDeployChrome();
    refreshDeployBadgesInDom();
    scheduleNextDeployPoll();
  }
}

function renderDeployPopoverContent() {
  const pop = document.getElementById('globalPopoverMenu');
  if (!pop || pop.classList.contains('hidden')) return;

  const targets = getTrackedDeployRepos(true);
  const boostActive = Date.now() < state.deploy.watchBoostUntil;
  const checkedLabel = state.deploy.lastCheckedAt
    ? `Checked ${relativeTime(new Date(state.deploy.lastCheckedAt).toISOString()) || 'just now'}`
    : 'Not checked yet';

  const rowsHtml = targets
    .map((t) => {
      const info = state.deploy.byRepo[t.key];
      const isFresh = state.deploy.justWentLive.has(t.key);
      const liveHref = info?.environmentUrl || t.liveUrl || '';
      const rowStateClass =
        info?.state === 'deploying'
          ? 'is-deploying'
          : info?.state === 'failed'
          ? 'is-failed'
          : '';

      let statusChip = '<span class="muted-chip">No pipeline</span>';
      if (info?.state === 'deploying') {
        const elapsed = formatElapsedSeconds(info.startedAt || info.updatedAt);
        statusChip = `<span class="deploy-badge is-deploying"><span class="deploy-spinner">⟳</span><span>${escapeHtml(info.stage || 'Deploying')}</span><span data-deploy-timer="${escapeHtml(info.startedAt || info.updatedAt)}">${escapeHtml(elapsed)}</span></span>`;
      } else if (info?.state === 'live') {
        const age = isFresh ? 'just now' : info.finishedAt ? relativeTime(info.finishedAt) : '';
        statusChip = `<span class="deploy-badge is-live ${isFresh ? 'is-fresh' : ''}">✓ Live${age ? ` · ${escapeHtml(age)}` : ''}</span>`;
      } else if (info?.state === 'failed') {
        statusChip = `<span class="deploy-badge is-failed">✕ Failed</span>`;
      }

      const stagesHtml =
        info?.stages && info.stages.length > 0
          ? `<div class="deploy-stages-strip">${info.stages
              .map((st) => {
                const cls =
                  st.status === 'completed'
                    ? st.conclusion === 'success'
                      ? 'done'
                      : 'failed'
                    : st.status === 'in_progress'
                    ? 'active'
                    : '';
                const sym =
                  cls === 'done'
                    ? '✓'
                    : cls === 'failed'
                    ? '✕'
                    : cls === 'active'
                    ? '<span class="deploy-spinner">⟳</span>'
                    : '○';
                return `<span class="deploy-stage-chip ${cls}">${sym} ${escapeHtml(st.name)}</span>`;
              })
              .join('<span style="color:var(--text-muted);">→</span>')}</div>`
          : '';

      const wfLabel = info?.workflowName || info?.environment || (t.isSelf ? 'GitHub Pages' : 'GitHub');
      const commitMatchesWf =
        info?.commitTitle &&
        info?.workflowName &&
        info.commitTitle.trim().toLowerCase() === info.workflowName.trim().toLowerCase();
      const footLabel = commitMatchesWf ? info?.environment || (t.isSelf ? 'GitHub Pages' : 'GitHub Actions') : wfLabel;
      const commitHtml =
        info && (info.headSha || info.commitTitle)
          ? `<div class="deploy-pop-commit">${info.headSha ? `<code>${escapeHtml(info.headSha)}</code>` : ''}${escapeHtml(info.commitTitle || info.workflowName || '')}</div>`
          : '';

      const actions = [];
      if (t.isSelf && state.deploy.selfUpdateReady) {
        actions.push(`<button type="button" class="deploy-card-cta" data-pop-reload-self="1">Reload now</button>`);
      }
      if (liveHref && info?.state === 'live') {
        actions.push(
          `<a class="${isFresh ? 'deploy-card-cta' : 'btn btn-ghost btn-xs'}" href="${escapeHtml(liveHref)}" target="_blank" rel="noopener">Open Live&nbsp;↗</a>`
        );
      }
      if (info?.logUrl) {
        actions.push(
          `<a class="btn btn-ghost btn-xs" href="${escapeHtml(info.logUrl)}" target="_blank" rel="noopener">Log&nbsp;↗</a>`
        );
      }

      return `
        <div class="deploy-pop-row ${rowStateClass}">
          <div class="deploy-pop-row-top">
            <span class="deploy-pop-repo">${escapeHtml(t.repo)}${t.isSelf ? ' <span class="muted-chip" style="font-size:10px;padding:0 5px;">this app</span>' : ''}</span>
            ${statusChip}
          </div>
          ${stagesHtml}
          ${commitHtml}
          <div class="deploy-pop-row-foot">
            <span>${escapeHtml(footLabel)}</span>
            <span class="deploy-pop-row-actions">${actions.join('')}</span>
          </div>
        </div>`;
    })
    .join('');

  pop.innerHTML = `
    <div class="deploy-pop">
      <div class="deploy-pop-head">
        <span class="deploy-pop-title">Live Deployments</span>
        <div class="deploy-pop-head-actions">
          <button type="button" class="btn btn-xs ${boostActive ? 'btn-primary' : ''}" id="deployPopWatchPushBtn" title="Poll every few seconds for 2 minutes after git push">
            ${boostActive ? 'Watching…' : 'Watch Push'}
          </button>
          <button type="button" class="btn btn-ghost btn-xs" id="deployPopCheckBtn" ${state.deploy.checking ? 'disabled' : ''}>
            ${state.deploy.checking ? 'Checking…' : 'Check'}
          </button>
        </div>
      </div>
      ${
        state.deploy.selfUpdateReady
          ? `<div class="deploy-self-banner">
              <span>✓ New ${escapeHtml(state.settings.repo || 'dashboard')} build is live</span>
              <button type="button" class="btn btn-primary btn-xs" data-pop-reload-self="1">Reload now</button>
            </div>`
          : ''
      }
      <div class="deploy-pop-list">${rowsHtml || '<div class="empty-state" style="padding:14px;">No repositories tracked yet.</div>'}</div>
      <div class="deploy-pop-foot">
        <span>${escapeHtml(state.deploy.rateLimited ? 'GitHub rate limit reached — add PAT in Settings' : checkedLabel)}</span>
        <span>${state.settings.token ? '5s live / 30s idle' : 'Add PAT for faster watch'}</span>
      </div>
    </div>
  `;

  pop.querySelectorAll('[data-pop-reload-self]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      forceReloadFreshBuild();
    });
  });

  pop.querySelector('#deployPopCheckBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    pollDeployStatuses({ includeAll: true, silent: false });
  });

  pop.querySelector('#deployPopWatchPushBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    boostDeployWatch(120000, 100);
    toast('Watching GitHub pipelines at fast cadence for 2 min');
    renderDeployPopoverContent();
  });
}

function openDeployWatchPopover(anchorEl) {
  const pop = document.getElementById('globalPopoverMenu');
  if (!pop || !anchorEl) return;

  if (!pop.classList.contains('hidden') && activePopoverAnchor === anchorEl) {
    closeGlobalPopover();
    return;
  }

  closeGlobalPopover();
  activePopoverAnchor = anchorEl;
  state.deploy.popoverOpen = true;
  anchorEl.classList.add('is-open');
  anchorEl.setAttribute('aria-expanded', 'true');

  pop.classList.remove('hidden');
  renderDeployPopoverContent();
  positionGlobalPopover(pop, anchorEl, 330);

  // Trigger a fresh check when opening if stale (> 10s)
  if (!state.deploy.checking && Date.now() - state.deploy.lastCheckedAt > 10000) {
    pollDeployStatuses({ includeAll: true, silent: true });
  }
}

function startDeployWatcher() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (deployPollTimer) {
        clearTimeout(deployPollTimer);
        deployPollTimer = null;
      }
    } else {
      syncIosStandaloneViewportHeight();
      pollDeployStatuses({ includeAll: Boolean(state.settings.token), silent: true });
    }
  });
  pollDeployStatuses({ includeAll: true, silent: true });
}

// ============================================================================
// Unified Global Popover Menu, Custom Select Enhancer & Date Picker Popover
// ============================================================================
let activePopoverAnchor = null;

function closeGlobalPopover() {
  const pop = document.getElementById('globalPopoverMenu');
  if (pop) {
    pop.classList.add('hidden');
    pop.innerHTML = '';
    pop.style.top = '';
    pop.style.left = '';
    pop.style.minWidth = '';
  }
  document.getElementById('popoverScrim')?.classList.add('hidden');
  state.deploy.popoverOpen = false;
  if (activePopoverAnchor) {
    activePopoverAnchor.classList.remove('is-open');
    activePopoverAnchor.setAttribute('aria-expanded', 'false');
    activePopoverAnchor = null;
  }
}

function positionGlobalPopover(pop, anchorEl, preferredWidth = 200) {
  if (window.innerWidth <= 820) {
    pop.style.top = '';
    pop.style.left = '';
    pop.style.minWidth = '';
    document.getElementById('popoverScrim')?.classList.remove('hidden');
    return;
  }
  document.getElementById('popoverScrim')?.classList.add('hidden');
  const rect = anchorEl.getBoundingClientRect();
  const minW = Math.max(preferredWidth, Math.min(rect.width, 300));
  pop.style.minWidth = `${minW}px`;
  pop.style.top = '0px';
  pop.style.left = '0px';

  const popW = pop.offsetWidth || minW;
  const popH = pop.offsetHeight || 220;
  const margin = 10;
  let left = rect.left;
  if (left + popW > window.innerWidth - margin) {
    left = Math.max(margin, rect.right - popW);
  }
  if (left < margin) left = margin;

  let top = rect.bottom + 6;
  if (top + popH > window.innerHeight - margin) {
    const above = rect.top - popH - 6;
    top = above >= margin ? above : Math.max(margin, window.innerHeight - popH - margin);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

const portaledFilterParents = new Map();
function restorePortaledFilterMenus() {
  document.querySelectorAll('body > .filter-dropdown-menu').forEach((menu) => {
    menu.classList.add('hidden');
    const orig = portaledFilterParents.get(menu);
    if (orig && document.contains(orig)) orig.appendChild(menu);
    else menu.remove();
    portaledFilterParents.delete(menu);
  });
}

function closePopoverAndTaskMenus() {
  restorePortaledFilterMenus();
  if (state.taskFilter.openMenu) {
    state.taskFilter.openMenu = null;
    document.querySelectorAll('.filter-dropdown-menu').forEach((m) => m.classList.add('hidden'));
    document.querySelectorAll('[aria-haspopup="menu"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    document.getElementById('mobileSheetScrim')?.classList.add('hidden');
  }
}

function openPopoverMenu({
  anchorEl,
  title = '',
  items = [],
  currentValue = '',
  searchable = false,
  searchPlaceholder = 'Search…',
  width = 204,
  onSelect,
}) {
  const pop = document.getElementById('globalPopoverMenu');
  if (!pop || !anchorEl) return;

  // Toggle closed if clicking the same anchor again
  if (!pop.classList.contains('hidden') && activePopoverAnchor === anchorEl) {
    closeGlobalPopover();
    return;
  }

  closeGlobalPopover();
  closePopoverAndTaskMenus();

  activePopoverAnchor = anchorEl;
  anchorEl.classList.add('is-open');
  anchorEl.setAttribute('aria-expanded', 'true');

  const renderItems = (query = '') => {
    const q = String(query || '').trim().toLowerCase();
    const visible = items.filter((it) => {
      if (!q) return true;
      const hay = `${it.label || ''} ${it.searchText || ''} ${it.subtitle || ''}`.toLowerCase();
      return hay.includes(q);
    });
    if (!visible.length) {
      return '<div style="padding:10px;font-size:12px;color:var(--text-muted);text-align:center;">No matching options</div>';
    }
    return visible
      .map((it) => {
        const isSelected = String(it.value) === String(currentValue);
        const tooltip = it.tooltip || it.label || '';
        return `
          <button type="button" role="menuitemradio" aria-checked="${isSelected}" class="filter-dropdown-item ${isSelected ? 'active' : ''}" data-pop-val="${escapeHtml(it.value)}" title="${escapeHtml(tooltip)}">
            <span class="pop-item-left">
              ${it.icon ? `<span class="pop-item-icon" aria-hidden="true">${escapeHtml(it.icon)}</span>` : ''}
              ${it.dotColor ? `<span class="lang-dot" style="background:${it.dotColor};width:7px;height:7px;" aria-hidden="true"></span>` : ''}
              <span class="pop-item-label">${escapeHtml(it.label)}</span>
            </span>
            <span class="pop-item-right">
              ${it.meta !== undefined && it.meta !== '' ? `<span class="muted-chip">${escapeHtml(String(it.meta))}</span>` : ''}
              ${isSelected ? '<span class="pop-check" aria-hidden="true">✓</span>' : ''}
            </span>
          </button>`;
      })
      .join('');
  };

  pop.innerHTML = `
    ${title ? `<div class="global-popover-title">${escapeHtml(title)}</div>` : ''}
    ${
      searchable
        ? `<input type="search" class="glass-input" id="globalPopoverSearch" placeholder="${escapeHtml(searchPlaceholder)}" aria-label="${escapeHtml(searchPlaceholder)}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" />`
        : ''
    }
    <div class="global-popover-list" id="globalPopoverList">
      ${renderItems('')}
    </div>
  `;
  pop.classList.remove('hidden');
  positionGlobalPopover(pop, anchorEl, width);

  const bindButtons = () => {
    pop.querySelectorAll('[data-pop-val]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const val = btn.dataset.popVal;
        closeGlobalPopover();
        if (onSelect) onSelect(val);
      });
    });
  };
  bindButtons();

  const searchInp = pop.querySelector('#globalPopoverSearch');
  if (searchInp) {
    searchInp.addEventListener('click', (e) => e.stopPropagation());
    searchInp.addEventListener('input', () => {
      const listEl = pop.querySelector('#globalPopoverList');
      if (listEl) {
        listEl.innerHTML = renderItems(searchInp.value);
        bindButtons();
      }
    });
    if (window.innerWidth > 820) {
      setTimeout(() => searchInp.focus(), 10);
    }
  }
}

function openDatePickerPopover({ anchorEl, dateKey = '', dueHour = null, onSave }) {
  const pop = document.getElementById('globalPopoverMenu');
  if (!pop || !anchorEl) return;

  if (!pop.classList.contains('hidden') && activePopoverAnchor === anchorEl) {
    closeGlobalPopover();
    return;
  }

  closeGlobalPopover();
  activePopoverAnchor = anchorEl;
  anchorEl.classList.add('is-open');
  anchorEl.setAttribute('aria-expanded', 'true');

  const timeVal =
    dueHour !== null && dueHour !== undefined && dueHour !== ''
      ? `${String(Math.floor(Number(dueHour))).padStart(2, '0')}:${String(Math.round((Number(dueHour) % 1) * 60)).padStart(2, '0')}`
      : '';

  const offsetDate = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  pop.innerHTML = `
    <div class="date-popover-body">
      <div class="global-popover-title" style="padding:0;">Due Date &amp; Time</div>
      <div class="date-popover-shortcuts">
        <button type="button" class="pill-tab" style="min-height:26px;padding:3px 9px;font-size:11.5px;" data-quick-date="${offsetDate(0)}">Today</button>
        <button type="button" class="pill-tab" style="min-height:26px;padding:3px 9px;font-size:11.5px;" data-quick-date="${offsetDate(1)}">Tomorrow</button>
        <button type="button" class="pill-tab" style="min-height:26px;padding:3px 9px;font-size:11.5px;" data-quick-date="${offsetDate(7)}">+1 Week</button>
      </div>
      <div class="date-popover-fields">
        <div class="date-popover-field">
          <label for="inlineDueDateInput">Date</label>
          <input type="date" id="inlineDueDateInput" class="glass-input" value="${escapeHtml(dateKey || '')}" />
        </div>
        <div class="date-popover-field">
          <label for="inlineDueTimeInput">Time (optional)</label>
          <input type="time" id="inlineDueTimeInput" class="glass-input" value="${escapeHtml(timeVal)}" />
        </div>
      </div>
      <div class="date-popover-footer">
        <button type="button" class="btn btn-ghost btn-xs" id="inlineDueClearBtn">Clear</button>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-ghost btn-xs" id="inlineDueCancelBtn">Cancel</button>
          <button type="button" class="btn btn-primary btn-xs" id="inlineDueSaveBtn">Save</button>
        </div>
      </div>
    </div>
  `;
  pop.classList.remove('hidden');
  positionGlobalPopover(pop, anchorEl, 268);

  const dateInp = pop.querySelector('#inlineDueDateInput');
  const timeInp = pop.querySelector('#inlineDueTimeInput');

  const commitDate = (dk, tv) => {
    let hourNum = null;
    if (dk && tv && tv.includes(':')) {
      const [h, m] = tv.split(':').map(Number);
      if (Number.isFinite(h) && Number.isFinite(m)) {
        hourNum = Number((h + m / 60).toFixed(2));
      }
    }
    closeGlobalPopover();
    if (onSave) onSave(dk || null, hourNum);
  };

  pop.querySelectorAll('[data-quick-date]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      dateInp.value = btn.dataset.quickDate;
      commitDate(dateInp.value, timeInp.value);
    });
  });

  pop.querySelector('#inlineDueClearBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    commitDate(null, '');
  });
  pop.querySelector('#inlineDueCancelBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeGlobalPopover();
  });
  pop.querySelector('#inlineDueSaveBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    commitDate(dateInp.value, timeInp.value);
  });
  dateInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitDate(dateInp.value, timeInp.value);
    }
  });
  setTimeout(() => dateInp?.focus(), 10);
}

function upgradeCustomSelects(root) {
  if (!root) return;
  root.querySelectorAll('select.glass-select').forEach((sel) => {
    if (sel.dataset.customUpgraded === '1') return;
    sel.dataset.customUpgraded = '1';

    const wrap = document.createElement('div');
    wrap.className = 'custom-select-wrap';
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    sel.classList.add('custom-select-native');
    sel.tabIndex = -1;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'custom-select-trigger';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    if (sel.getAttribute('aria-label')) btn.setAttribute('aria-label', sel.getAttribute('aria-label'));

    const syncLabel = () => {
      const opt = sel.options[sel.selectedIndex] || sel.options[0];
      const txt = opt ? opt.textContent : 'Select...';
      btn.innerHTML = `<span class="custom-select-val">${escapeHtml(txt)}</span><span class="custom-select-caret" aria-hidden="true">▾</span>`;
    };
    syncLabel();
    wrap.appendChild(btn);

    sel.addEventListener('change', syncLabel);

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const opts = Array.from(sel.options).map((o) => ({
        value: o.value,
        label: o.textContent,
      }));
      openPopoverMenu({
        anchorEl: btn,
        items: opts,
        currentValue: sel.value,
        searchable: opts.length > 8,
        width: Math.max(186, Math.round(btn.getBoundingClientRect().width)),
        onSelect: (val) => {
          sel.value = val;
          syncLabel();
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        },
      });
    });
  });
}

async function quickSetProjectStatus(projectId, newStatus) {
  const key = String(projectId || '').trim();
  if (!key || key.toLowerCase() === 'unassigned') return;
  const merged = getMergedProjects().find((x) => x.id.toLowerCase() === key.toLowerCase());
  const existingOv = (state.projectsDoc.projects || []).find(
    (p) => (p.id || p.name || '').toLowerCase() === key.toLowerCase()
  );
  const base = merged || existingOv || { id: key, name: key, title: key };
  upsertProjectEntry({
    ...base,
    id: base.id || key,
    name: base.name || key,
    title: base.title || base.name || key,
    status: newStatus,
  });
  renderAll();
  const label = newStatus === 'auto' ? 'Auto' : (PROJECT_STATUS_META[newStatus]?.label || newStatus);
  await saveProjects(`Set project ${base.name || key} status to ${label}`);
}

function openProjectStatusMenu(anchorEl, projectId) {
  const key = String(projectId || '').trim();
  const existingOv = (state.projectsDoc.projects || []).find(
    (p) => (p.id || p.name || '').toLowerCase() === key.toLowerCase()
  );
  const currentRaw = existingOv?.status || 'auto';
  const items = [
    { value: 'auto', label: 'Auto (from tasks)', dotColor: '#94a3b8' },
    { value: 'active', label: 'Active', dotColor: PROJECT_STATUS_META.active.color },
    { value: 'in_progress', label: 'In Progress', dotColor: PROJECT_STATUS_META.in_progress.color },
    { value: 'planning', label: 'Planning', dotColor: PROJECT_STATUS_META.planning.color },
    { value: 'hold', label: 'Hold', dotColor: PROJECT_STATUS_META.hold.color },
    { value: 'closed', label: 'Closed', dotColor: PROJECT_STATUS_META.closed.color },
  ];
  openPopoverMenu({
    anchorEl,
    title: `Project Status · ${key}`,
    items,
    currentValue: currentRaw,
    width: 210,
    onSelect: (val) => quickSetProjectStatus(key, val),
  });
}

function deriveTaskBasedProjectStatus(projectId) {
  const tasks = (state.tasksDoc.items || []).filter((t) =>
    doesProjectMatch(t.projectId, projectId)
  );
  if (!tasks.length) return '';
  const openTasks = tasks.filter((t) => !t.done);
  if (openTasks.length === 0) return 'closed';
  if (openTasks.some((t) => t.status === 'in_progress')) return 'in_progress';
  if (openTasks.every((t) => t.onHold || t.status === 'hold')) return 'hold';
  if (openTasks.every((t) => t.kind === 'idea' || t.status === 'idea')) return 'planning';
  return 'active';
}

function normalizeAiProjectId(raw) {
  const v = String(raw || '').trim();
  if (!v || v === '_general' || v.toLowerCase() === 'general') return 'other';
  return v;
}

function resolveProjectRepoKey(idOrRepo, explicitRepo = '') {
  const cleanExp = String(explicitRepo || '').trim().toLowerCase();
  if (cleanExp && cleanExp.includes('/')) return cleanExp;
  const rawKey = String(idOrRepo || '').trim().toLowerCase();
  const key = rawKey === '_general' || rawKey === 'general' ? 'other' : rawKey;
  if (!key || key === 'unassigned') return key;
  if (key.includes('/')) return key;
  const aiP = (state.aiRepo?.projects || []).find(
    (p) => String(p.id || '').toLowerCase() === key || String(p.repo || '').toLowerCase().endsWith('/' + key)
  );
  if (aiP?.repo) return String(aiP.repo).trim().toLowerCase();
  const docP = (state.projectsDoc?.projects || []).find(
    (p) =>
      String(p.id || p.name || '').toLowerCase() === key ||
      String(p.repo || '').toLowerCase().endsWith('/' + key)
  );
  if (docP?.repo) return String(docP.repo).trim().toLowerCase();
  const liveR = (state.liveRepos || []).find(
    (r) => String(r.name || '').toLowerCase() === key || String(r.fullName || '').toLowerCase() === key
  );
  if (liveR?.fullName) return String(liveR.fullName).trim().toLowerCase();
  return key;
}

function doesProjectMatch(projA, projB, repoA = '', repoB = '') {
  const a = String(projA || '').trim().toLowerCase();
  const b = String(projB || '').trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  const ka = resolveProjectRepoKey(a, repoA);
  const kb = resolveProjectRepoKey(b, repoB);
  if (ka && kb && ka === kb) return true;
  const shortA = ka.includes('/') ? ka.split('/').pop() : ka;
  const shortB = kb.includes('/') ? kb.split('/').pop() : kb;
  return Boolean(shortA && shortB && shortA === shortB);
}

function resolveCanonicalProjectId(projectId, repoHint = '') {
  const raw = String(projectId || '').trim();
  if (!raw) return '';
  const clean = raw === '_general' || raw.toLowerCase() === 'general' ? 'other' : raw;
  const merged = getMergedProjects();
  const liveHit = merged.find((p) => doesProjectMatch(p.id, clean, p.repo, repoHint));
  if (liveHit?.id) return liveHit.id;
  const docHit = (state.projectsDoc?.projects || []).find((p) =>
    doesProjectMatch(p.id || p.name, clean, p.repo, repoHint)
  );
  if (docHit?.id) return docHit.id;
  return clean;
}

function getProjectStatusMeta(projectId) {
  const key = String(projectId || '').trim().toLowerCase();
  if (!key || key === 'general' || key === 'unassigned') {
    return PROJECT_STATUS_META.active;
  }
  const ov = (state.projectsDoc.projects || []).find((p) =>
    doesProjectMatch(p.id || p.name, key, p.repo)
  );
  const repo = (state.liveRepos || []).find((r) =>
    doesProjectMatch(r.name, key, r.fullName)
  );

  // Explicit manual override wins unless set to 'auto' or empty
  const manual = ov?.status && ov.status !== 'auto' ? normalizeProjectStatus(ov.status) : '';
  const derived = deriveTaskBasedProjectStatus(projectId);
  const fallback = repo?.archived ? 'closed' : 'active';
  const resolvedKey = manual || derived || fallback;
  return PROJECT_STATUS_META[resolvedKey] || PROJECT_STATUS_META.active;
}

function getMergedProjects() {
  // Projects tab pulls strictly from live GitHub repositories.
  // data/projects.json acts purely as optional metadata overrides (pinned, status, notes, liveUrl) for matching repos.
  const overrides = new Map();
  for (const p of state.projectsDoc.projects || []) {
    const k1 = (p.id || p.name || '').toLowerCase();
    const k2 = (p.repo || '').toLowerCase();
    if (k1) overrides.set(k1, p);
    if (k2) overrides.set(k2, p);
  }

  let list = (state.liveRepos || [])
    .filter((r) => !r.archived)
    .map((r) => {
    const ov = overrides.get(r.name.toLowerCase()) || overrides.get(String(r.fullName || '').toLowerCase()) || null;
    const manualStatus = ov?.status && ov.status !== 'auto' ? normalizeProjectStatus(ov.status) : '';
    const autoStatus = deriveTaskBasedProjectStatus(r.name) || (r.archived ? 'closed' : 'active');
    const resolvedStatus = manualStatus || autoStatus;
    return {
      id: r.name,
      name: r.name,
      title: ov?.title || r.name,
      repo: r.fullName,
      parentProject: ov?.parentProject || '',
      subProjects: [],
      htmlUrl: r.htmlUrl,
      liveUrl: ov?.liveUrl || r.homepage || '',
      language: r.language || ov?.language || '',
      stars: r.stars || 0,
      openIssues: r.openIssues || 0,
      private: r.private,
      defaultBranch: r.defaultBranch || 'main',
      pushedAt: r.pushedAt || '',
      status: resolvedStatus,
      rawStatus: ov?.status || 'auto',
      pinned: Boolean(ov?.pinned),
      notes: ov?.notes || r.description || '',
      tags: Array.from(new Set([...(ov?.tags || []), ...(r.topics || [])])),
      isLiveGitHub: true,
    };
  });

  // When unauthenticated or rate-limited, merge curated entries from data/projects.json
  // that are absent from public liveRepos so private projects still appear cleanly (marked isLiveGitHub: false)
  if (!state.settings.token || (list.length === 0 && state.repoSyncSource === 'curated-only')) {
    const presentIds = new Set(list.map((x) => x.id.toLowerCase()));
    const presentRepos = new Set(list.map((x) => String(x.repo || '').toLowerCase()));
    for (const ov of state.projectsDoc.projects || []) {
      const id = ov.id || ov.name;
      if (!id) continue;
      const repoSlug = ov.repo || `${state.settings.owner || 'ravvel12233'}/${id}`;
      if (presentIds.has(id.toLowerCase()) || presentRepos.has(repoSlug.toLowerCase())) continue;
      const manualStatus = ov.status && ov.status !== 'auto' ? normalizeProjectStatus(ov.status) : '';
      const resolvedStatus = manualStatus || deriveTaskBasedProjectStatus(id) || 'active';
      list.push({
        id,
        name: ov.name || id,
        title: ov.title || ov.name || id,
        repo: repoSlug,
        parentProject: ov.parentProject || '',
        subProjects: [],
        htmlUrl: `https://github.com/${repoSlug}`,
        liveUrl: ov.liveUrl || '',
        language: ov.language || '',
        stars: 0,
        openIssues: 0,
        private: id !== 'project_dashboard',
        defaultBranch: 'main',
        pushedAt: '',
        status: resolvedStatus,
        rawStatus: ov.status || 'auto',
        pinned: Boolean(ov.pinned),
        notes: ov.notes || '',
        tags: Array.isArray(ov.tags) ? ov.tags : [],
        isLiveGitHub: false,
      });
    }
  }

  // Group child sub-repos (e.g. ai-conversations-UI -> project_dashboard) under their parent project card
  const byParentKey = new Map();
  for (const item of list) {
    byParentKey.set(String(item.id || '').toLowerCase(), item);
    if (item.name) byParentKey.set(String(item.name).toLowerCase(), item);
    if (item.repo) byParentKey.set(String(item.repo).toLowerCase(), item);
  }
  const nestedChildren = new Set();
  for (const item of list) {
    const parentKey = String(item.parentProject || '').trim().toLowerCase();
    if (!parentKey) continue;
    const parent = byParentKey.get(parentKey);
    if (parent && parent !== item) {
      parent.subProjects.push(item);
      nestedChildren.add(item);
    }
  }
  if (nestedChildren.size > 0) {
    list = list.filter((item) => !nestedChildren.has(item));
  }

  list.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const ta = a.pushedAt ? new Date(a.pushedAt).getTime() : 0;
    const tb = b.pushedAt ? new Date(b.pushedAt).getTime() : 0;
    if (ta !== tb) return tb - ta;
    return a.title.localeCompare(b.title);
  });
  return list;
}

function getTaskProjectOptions() {
  const seen = new Map();
  for (const p of getMergedProjects()) {
    seen.set(p.id.toLowerCase(), { id: p.id, name: p.name });
  }
  for (const t of state.tasksDoc.items || []) {
    const pid = String(t.projectId || '').trim();
    if (pid && !seen.has(pid.toLowerCase())) {
      seen.set(pid.toLowerCase(), { id: pid, name: pid });
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function getOpenTaskCountForProject(projectId) {
  return (state.tasksDoc.items || []).filter(
    (t) => !t.done && doesProjectMatch(t.projectId, projectId)
  ).length;
}

// ============================================================================
// Data Loading & Committing (100% GitHub-Powered + Local Preview Fallback)
// ============================================================================
async function loadAllData(forceRefreshRepos = false) {
  const { owner, repo, branch, token, githubUsername } = state.settings;
  const preferStatic = !token;

  try {
    const [projRes, taskRes, chatIdxRes] = await Promise.all([
      readRepoFile({ owner, repo, branch, path: 'data/projects.json', token, preferStatic }),
      readRepoFile({ owner, repo, branch, path: 'data/tasks.json', token, preferStatic }),
      readRepoFile({ owner, repo, branch, path: 'data/chats/index.json', token, preferStatic }),
    ]);

    state.projectsDoc = JSON.parse(projRes.content);
    state.tasksDoc = JSON.parse(taskRes.content);
    state.chatsIndexDoc = JSON.parse(chatIdxRes.content);
    state.tasksLoadedAt = Date.now();
    state.fileShas = {
      ...(state.fileShas || {}),
      'data/projects.json': projRes.sha || null,
      'data/tasks.json': taskRes.sha || null,
      'data/chats/index.json': chatIdxRes.sha || null,
    };

    // If working locally without a token and local drafts exist, overlay them cleanly
    const drafts = loadLocalDrafts();
    if (!token && drafts) {
      if (drafts.projectsDoc) state.projectsDoc = drafts.projectsDoc;
      if (drafts.tasksDoc) state.tasksDoc = drafts.tasksDoc;
      if (drafts.chatsIndexDoc) state.chatsIndexDoc = drafts.chatsIndexDoc;
      if (drafts.chatBodies) state.chatBodies = { ...state.chatBodies, ...drafts.chatBodies };
      if (Array.isArray(drafts.aiRepoProjects)) state.aiRepo.projects = drafts.aiRepoProjects;
      if (Array.isArray(drafts.aiRepoConversations)) {
        state.aiRepo.conversations = drafts.aiRepoConversations.map(normalizeAiConvEntry);
      }
      if (drafts.aiRepoTranscripts) {
        state.aiRepo.loadedTranscripts = { ...state.aiRepo.loadedTranscripts, ...drafts.aiRepoTranscripts };
      }
      state.hasUnsyncedLocalDrafts = true;
    } else {
      state.hasUnsyncedLocalDrafts = false;
    }

    if (!state.selectedChatId && (state.chatsIndexDoc.chats || []).length > 0) {
      state.selectedChatId = state.chatsIndexDoc.chats[0].id;
    }

    if (token) {
      state.syncStatus = 'connected';
      state.syncMessage = `${owner}/${repo}`;
    } else {
      state.syncStatus = 'readonly';
      state.syncMessage = state.hasUnsyncedLocalDrafts ? 'Local Drafts' : 'GitHub Static';
    }
  } catch (err) {
    state.syncStatus = 'error';
    state.syncMessage = 'Load Error';
    toast(`Data load issue: ${err.message}`, 'err');
  }

  // Fetch live GitHub repos (non-blocking failure)
  try {
    const uname = githubUsername || state.projectsDoc.githubUsername || owner;
    const { repos, source, rateRemaining } = await fetchGitHubRepos({
      username: uname,
      token,
      forceRefresh: forceRefreshRepos,
    });
    state.liveRepos = repos;
    state.repoSyncSource = source;
    state.rateRemaining = rateRemaining;
  } catch (err) {
    state.repoSyncSource = 'curated-only';
    console.warn('GitHub repo refresh skipped:', err.message);
  }

  // Pull AI Conversations from dedicated ravvel12233/ai-conversations-UI repo (non-blocking)
  await loadAiConversationsRepo();

  if (state.selectedChatId) {
    await ensureChatLoaded(state.selectedChatId);
  }

  renderAll();
}

// ============================================================================
// AI Conversations Dedicated GitHub Repo (ravvel12233/ai-conversations-UI)
// ============================================================================
function getAiRepoConfig() {
  return {
    owner: (state.settings.aiRepoOwner || state.settings.owner || 'ravvel12233').trim(),
    repo: (state.settings.aiRepoName || 'ai-conversations-UI').trim(),
    branch: (state.settings.aiRepoBranch || 'main').trim(),
    token: state.settings.token || '',
  };
}

function isRepoProtected(repoNameOrSlug) {
  const clean = String(repoNameOrSlug || '').trim().toLowerCase();
  if (!clean) return false;
  const shortName = clean.includes('/') ? clean.split('/').pop() : clean;
  if (HARD_PROTECTED_REPOS.has(clean) || HARD_PROTECTED_REPOS.has(shortName)) return true;
  const protectedList = String(state.settings.protectedRepos || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (protectedList.includes(clean) || protectedList.includes(shortName)) return true;
  const pMeta = (state.aiRepo.projects || []).find(
    (p) =>
      String(p.id || '').toLowerCase() === shortName ||
      String(p.repo || '').toLowerCase() === clean
  );
  return Boolean(pMeta?.protected);
}

function normalizeAiConvEntry(conv) {
  const normProj = normalizeAiProjectId(conv.project);
  return {
    id: conv.id,
    slug: conv.slug || slugify(conv.title || conv.id),
    title: conv.title || conv.slug || 'Untitled Conversation',
    project: normProj,
    repo: conv.repo || '',
    status: conv.status || 'active',
    model: conv.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash',
    tags: Array.isArray(conv.tags) ? conv.tags : [],
    pinned: Boolean(conv.pinned),
    archived: Boolean(conv.archived),
    antigravityId: conv.antigravityId || '',
    branch: conv.branch || '',
    prUrl: conv.prUrl || '',
    compactedSummary: conv.compactedSummary || '',
    compactedUpToTurnId: conv.compactedUpToTurnId || '',
    totalCostUsd: Number(conv.totalCostUsd) || 0,
    lastPromptTokens: Number(conv.lastPromptTokens) || 0,
    sourceLogFile: conv.sourceLogFile || '',
    sourceLogMtimeMs: Number.isFinite(Number(conv.sourceLogMtimeMs)) ? Number(conv.sourceLogMtimeMs) : undefined,
    sourceLogSize: Number.isFinite(Number(conv.sourceLogSize)) ? Number(conv.sourceLogSize) : undefined,
    turnCount: Number(conv.turnCount || 0),
    summary: conv.summary || '',
    created: conv.created || conv.updated || new Date().toISOString(),
    updated: conv.updated || conv.created || todayKey(),
    folderPath: conv.folderPath || `projects/${normProj}/conversations/${conv.slug || conv.id}`,
    metaPath: conv.metaPath || '',
    transcriptPath: conv.transcriptPath || '',
    markdownPath: conv.markdownPath || '',
    path: conv.markdownPath || conv.transcriptPath || conv.folderPath || conv.id,
    artifacts: Array.isArray(conv.artifacts) ? conv.artifacts : [],
    attachments: Array.isArray(conv.attachments) ? conv.attachments : [],
    scratch: Array.isArray(conv.scratch) ? conv.scratch : [],
    repoSource: 'ai-repo',
  };
}

function buildAiMetaPayload(conv, turnCount, updatedIso) {
  const payload = {
    id: conv.id,
    title: conv.title,
    project: conv.project,
    repo: conv.repo || '',
    status: conv.status || 'active',
    model: conv.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash',
    tags: Array.isArray(conv.tags) ? conv.tags : [],
    pinned: Boolean(conv.pinned),
    archived: Boolean(conv.archived),
    antigravityId: conv.antigravityId || '',
    branch: conv.branch || '',
    prUrl: conv.prUrl || '',
    compactedSummary: conv.compactedSummary || '',
    compactedUpToTurnId: conv.compactedUpToTurnId || '',
    totalCostUsd: Number(conv.totalCostUsd) || 0,
    lastPromptTokens: Number(conv.lastPromptTokens) || 0,
    turnCount: Number(turnCount ?? conv.turnCount ?? 0),
    summary: conv.summary || '',
    created: conv.created || updatedIso,
    updated: updatedIso,
  };
  if (conv.sourceLogFile) payload.sourceLogFile = String(conv.sourceLogFile);
  if (Number.isFinite(Number(conv.sourceLogMtimeMs))) payload.sourceLogMtimeMs = Number(conv.sourceLogMtimeMs);
  if (Number.isFinite(Number(conv.sourceLogSize))) payload.sourceLogSize = Number(conv.sourceLogSize);
  return payload;
}

function buildAiRepoIndexPayload() {
  const projects = (state.aiRepo.projects || []).map((p) => {
    const convs = (state.aiRepo.conversations || []).filter((c) =>
      doesProjectMatch(c.project, p.id, c.repo, p.repo)
    );
    const latest = convs
      .map((c) => c.updated || '')
      .filter(Boolean)
      .sort()
      .reverse()[0] || '';
    return {
      ...p,
      conversationCount: convs.length,
      lastUpdated: latest,
    };
  });

  const conversations = (state.aiRepo.conversations || []).map((c) => ({
    id: c.id,
    slug: c.slug,
    title: c.title,
    project: c.project,
    repo: c.repo,
    status: c.status,
    model: c.model,
    tags: c.tags || [],
    pinned: Boolean(c.pinned),
    archived: Boolean(c.archived),
    antigravityId: c.antigravityId || '',
    branch: c.branch || '',
    prUrl: c.prUrl || '',
    turnCount: Number(c.turnCount || 0),
    summary: c.summary || '',
    created: c.created || c.updated,
    updated: c.updated,
    folderPath: c.folderPath,
    metaPath: c.metaPath,
    transcriptPath: c.transcriptPath,
    markdownPath: c.markdownPath,
    artifacts: c.artifacts || [],
    attachments: c.attachments || [],
    scratch: c.scratch || [],
  }));

  return {
    schemaVersion: 2,
    repo: `${getAiRepoConfig().owner}/${getAiRepoConfig().repo}`,
    updatedAt: Date.now(),
    global: state.aiRepo.global || { rules: [], skills: [] },
    projects,
    conversations,
  };
}

function syncChatsIndexFromAiRepo() {
  const normalized = (state.aiRepo.conversations || []).map(normalizeAiConvEntry);
  state.chatsIndexDoc = {
    schemaVersion: 2,
    updatedAt: Date.now(),
    chats: normalized,
  };
  if (
    (!state.selectedChatId || !normalized.some((c) => c.id === state.selectedChatId)) &&
    normalized.length > 0
  ) {
    state.selectedChatId = normalized[0].id;
  }
}

async function loadAiConversationsRepo() {
  const cfg = getAiRepoConfig();
  if (!cfg.owner || !cfg.repo) {
    state.aiRepo.connected = false;
    state.aiRepo.source = 'none';
    return;
  }
  if (!cfg.token) {
    state.aiRepo.connected = false;
    state.aiRepo.source = 'needs-pat';
    state.aiRepo.errorMsg = `Add your GitHub PAT in Settings to connect private repo ${cfg.owner}/${cfg.repo}.`;
    return;
  }

  try {
    const res = await readExternalRepoFile({
      owner: cfg.owner,
      repo: cfg.repo,
      branch: cfg.branch,
      path: 'index.json',
      token: cfg.token,
    });
    const doc = JSON.parse(res.content);
    state.aiRepo.connected = true;
    state.aiRepo.source = 'github';
    state.aiRepo.errorMsg = '';
    state.aiRepo.global = doc.global || { rules: [], skills: [] };
    state.aiRepo.projects = Array.isArray(doc.projects) ? doc.projects : [];
    state.aiRepo.conversations = (Array.isArray(doc.conversations) ? doc.conversations : []).map(
      normalizeAiConvEntry
    );
    syncChatsIndexFromAiRepo();
  } catch (err) {
    state.aiRepo.connected = false;
    if (!cfg.token) {
      state.aiRepo.source = 'needs-pat';
      state.aiRepo.errorMsg = `Add your GitHub PAT in Settings to connect private repo ${cfg.owner}/${cfg.repo}.`;
    } else if (err.status === 404) {
      state.aiRepo.source = 'missing';
      state.aiRepo.errorMsg = `Repository ${cfg.owner}/${cfg.repo} (or index.json) not found on GitHub yet.`;
    } else {
      state.aiRepo.source = 'error';
      state.aiRepo.errorMsg = err.message || 'Unable to load AI Conversations repository.';
    }
  }
}

function parseTranscriptJsonl(raw) {
  const turns = [];
  for (const line of String(raw || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') turns.push(obj);
    } catch {
      // skip malformed line
    }
  }
  return turns;
}

function renderTurnsToMarkdownMirror(conv, turns) {
  const lines = [
    `# ${conv.title}`,
    '',
    `- **Project:** \`${conv.project}\`${conv.repo ? ` (${conv.repo})` : ''}`,
    `- **Model:** \`${conv.model || 'google/gemini-2.5-flash'}\` · **Status:** \`${conv.status || 'active'}\``,
    `- **Turns:** ${turns.length} · **Updated:** ${String(conv.updated || todayKey()).slice(0, 10)}`,
    '',
    '---',
    '',
  ];
  for (const t of turns) {
    const who = t.role === 'user' ? 'User' : `Assistant (${t.model || conv.model || 'model'})`;
    const ts = String(t.timestamp || '').replace('T', ' ').slice(0, 16);
    lines.push(`## ${who}${ts ? ` · ${ts} UTC` : ''}`, '');
    if (Array.isArray(t.attachments) && t.attachments.length) {
      lines.push(t.attachments.map((a) => `![${a}](./attachments/${a})`).join(' '), '');
    }
    if (Array.isArray(t.toolCalls) && t.toolCalls.length) {
      lines.push(
        `<details><summary>Tool calls (${t.toolCalls.length})</summary>\n\n${t.toolCalls
          .map((c) => `- \`${c.name}\`${c.summary ? ` — ${c.summary}` : ''}`)
          .join('\n')}\n\n</details>`,
        ''
      );
    }
    lines.push(t.text || '', '', '---', '');
  }
  return lines.join('\n');
}

function matchesAiChatProject(chat, projId, projRepo = '') {
  const raw = normalizeAiProjectId(chat?.project);
  const target = normalizeAiProjectId(projId);
  return doesProjectMatch(raw, target, chat?.repo || '', projRepo || '');
}

function getAiProjectDisplayLabel(proj) {
  if (!proj) return 'All Projects';
  if (proj.id === 'other' || proj.id === '_general') return proj.title || 'Other / General';
  return proj.title || proj.name || proj.id;
}

function getAiProjectsGrouped() {
  const aiProjMap = new Map();
  const matchedKeys = new Set();
  const mergedProjects = getMergedProjects();
  const allChats = state.chatsIndexDoc.chats || state.aiRepo.conversations || [];

  const getChatStats = (projId, projRepo = '') => {
    let count = 0;
    let latest = '';
    for (const c of allChats) {
      if (matchesAiChatProject(c, projId, projRepo)) {
        count += 1;
        const upd = String(c.updated || c.created || '');
        if (upd && upd > latest) latest = upd;
      }
    }
    return { count, latest };
  };

  for (const p of state.aiRepo.projects || []) {
    const pKey = String(p.id || '').toLowerCase();
    if (!pKey) continue;
    const repoKey = resolveProjectRepoKey(p.id, p.repo);
    const liveMatch = mergedProjects.find((r) => doesProjectMatch(r.id, p.id, r.repo, p.repo));
    const resolvedRepo = p.repo || liveMatch?.repo || '';
    const stats = getChatStats(p.id, resolvedRepo);
    aiProjMap.set(pKey, {
      ...p,
      name: p.name || liveMatch?.name || p.id,
      title: liveMatch?.title || p.title || p.name || p.id,
      repo: resolvedRepo,
      conversationCount: stats.count,
      lastUpdated: stats.latest || p.lastUpdated || '',
      protected: isRepoProtected(p.id) || isRepoProtected(resolvedRepo) || Boolean(p.protected),
    });
    matchedKeys.add(pKey);
    if (repoKey) matchedKeys.add(repoKey);
    if (liveMatch?.id) matchedKeys.add(String(liveMatch.id).toLowerCase());
    if (liveMatch?.repo) matchedKeys.add(String(liveMatch.repo).toLowerCase());
  }

  // Merge all live GitHub repos from Projects tab so every repo is selectable right away (deduped by repo slug)
  for (const r of mergedProjects) {
    const key = String(r.id || '').toLowerCase();
    if (!key) continue;
    const repoKey = resolveProjectRepoKey(r.id, r.repo);
    const alreadyExists =
      aiProjMap.has(key) ||
      matchedKeys.has(key) ||
      (repoKey && matchedKeys.has(repoKey)) ||
      Array.from(aiProjMap.values()).some((ex) => doesProjectMatch(ex.id, r.id, ex.repo, r.repo));
    if (!alreadyExists) {
      const resolvedRepo = r.repo || `${state.settings.owner}/${r.id}`;
      const stats = getChatStats(r.id, resolvedRepo);
      aiProjMap.set(key, {
        id: r.id,
        name: r.name || r.id,
        title: r.title || r.name || r.id,
        repo: resolvedRepo,
        protected: isRepoProtected(r.id) || isRepoProtected(resolvedRepo),
        defaultModel: state.settings.defaultAiModel || 'google/gemini-2.5-flash',
        notes: r.notes || '',
        folderPath: `projects/${r.id}`,
        materials: [],
        conversationCount: stats.count,
        lastUpdated: stats.latest,
        isLiveOnly: true,
      });
      matchedKeys.add(key);
      if (repoKey) matchedKeys.add(repoKey);
    }
  }

  // Guarantee every project referenced by any existing conversation (e.g. tapdeck, other, custom slugs) appears in the filter
  for (const c of allChats) {
    const canonId = normalizeAiProjectId(c.project);
    const isOther = canonId.toLowerCase() === 'other';
    const key = canonId.toLowerCase();
    const existing = Array.from(aiProjMap.values()).find((ex) => matchesAiChatProject(c, ex.id, ex.repo));
    if (!existing && !aiProjMap.has(key)) {
      const stats = getChatStats(canonId, c.repo || '');
      aiProjMap.set(key, {
        id: canonId,
        name: isOther ? 'other' : canonId,
        title: isOther ? 'Other / General' : canonId,
        repo: c.repo || (isOther ? `${state.settings.owner || 'ravvel12233'}/other` : ''),
        protected: isRepoProtected(canonId) || isRepoProtected(c.repo),
        defaultModel: state.settings.defaultAiModel || 'google/gemini-2.5-flash',
        notes: '',
        folderPath: `projects/${canonId}`,
        materials: [],
        conversationCount: stats.count,
        lastUpdated: stats.latest,
        isFromConversation: true,
      });
      matchedKeys.add(key);
    }
  }

  const allRaw = Array.from(aiProjMap.values());
  const active = allRaw
    .filter((p) => p.conversationCount > 0 || (p.materials && p.materials.length > 0))
    .sort((a, b) => {
      if (a.id === 'other') return 1;
      if (b.id === 'other') return -1;
      return (
        String(b.lastUpdated || '').localeCompare(String(a.lastUpdated || '')) ||
        b.conversationCount - a.conversationCount ||
        getAiProjectDisplayLabel(a).localeCompare(getAiProjectDisplayLabel(b))
      );
    });

  const activeSet = new Set(active.map((p) => p.id.toLowerCase()));
  const other = allRaw
    .filter((p) => !activeSet.has(p.id.toLowerCase()))
    .sort((a, b) => {
      if (a.id === 'other') return 1;
      if (b.id === 'other') return -1;
      return getAiProjectDisplayLabel(a).localeCompare(getAiProjectDisplayLabel(b));
    });

  const all = [...active, ...other];
  return { active, other, all };
}

const AI_LOAD_ERR_PREFIX = '__AI_LOAD_ERROR__:';
const aiFileLoadsInFlight = new Map();

async function loadAiRepoTextFile(repoPath, { retryError = false } = {}) {
  if (!repoPath) return '';
  const cached = state.aiRepo.loadedFiles[repoPath];
  if (cached !== undefined && !(retryError && typeof cached === 'string' && cached.startsWith(AI_LOAD_ERR_PREFIX))) {
    return cached;
  }
  const inflightKey = `text:${repoPath}`;
  if (aiFileLoadsInFlight.has(inflightKey)) return aiFileLoadsInFlight.get(inflightKey);
  const cfg = getAiRepoConfig();
  const promise = (async () => {
    try {
      const res = await readExternalRepoFile({
        owner: cfg.owner,
        repo: cfg.repo,
        branch: cfg.branch,
        path: repoPath,
        token: cfg.token,
      });
      state.aiRepo.loadedFiles[repoPath] = res.content;
      return res.content;
    } catch (err) {
      const sentinel = `${AI_LOAD_ERR_PREFIX}${err?.message || 'Unable to load file'}`;
      state.aiRepo.loadedFiles[repoPath] = sentinel;
      return sentinel;
    } finally {
      aiFileLoadsInFlight.delete(inflightKey);
    }
  })();
  aiFileLoadsInFlight.set(inflightKey, promise);
  return promise;
}

async function loadAiRepoAttachmentImage(repoPath) {
  if (!repoPath) return '';
  if (state.aiRepo.loadedImages[repoPath] !== undefined) return state.aiRepo.loadedImages[repoPath];
  const inflightKey = `img:${repoPath}`;
  if (aiFileLoadsInFlight.has(inflightKey)) return aiFileLoadsInFlight.get(inflightKey);
  const cfg = getAiRepoConfig();
  const promise = (async () => {
    try {
      const dataUrl = await readExternalRepoDataUrl({
        owner: cfg.owner,
        repo: cfg.repo,
        branch: cfg.branch,
        path: repoPath,
        token: cfg.token,
      });
      state.aiRepo.loadedImages[repoPath] = dataUrl;
      return dataUrl;
    } catch (err) {
      const sentinel = `${AI_LOAD_ERR_PREFIX}${err?.message || 'Unable to load image'}`;
      state.aiRepo.loadedImages[repoPath] = sentinel;
      return sentinel;
    } finally {
      aiFileLoadsInFlight.delete(inflightKey);
    }
  })();
  aiFileLoadsInFlight.set(inflightKey, promise);
  return promise;
}

function mergeHydratedAiMeta(target, meta) {
  if (!target || !meta) return;
  if (meta.compactedSummary) target.compactedSummary = meta.compactedSummary;
  if (meta.compactedUpToTurnId) target.compactedUpToTurnId = meta.compactedUpToTurnId;
  if (Number.isFinite(Number(meta.totalCostUsd))) target.totalCostUsd = Number(meta.totalCostUsd);
  if (Number.isFinite(Number(meta.lastPromptTokens))) target.lastPromptTokens = Number(meta.lastPromptTokens);
  if (meta.branch && !target.branch) target.branch = meta.branch;
  if (meta.prUrl && !target.prUrl) target.prUrl = meta.prUrl;
  if (meta.sourceLogFile) target.sourceLogFile = meta.sourceLogFile;
  if (Number.isFinite(Number(meta.sourceLogMtimeMs))) target.sourceLogMtimeMs = Number(meta.sourceLogMtimeMs);
  if (Number.isFinite(Number(meta.sourceLogSize))) target.sourceLogSize = Number(meta.sourceLogSize);
}

async function ensureChatLoaded(chatId) {
  const entry = (state.chatsIndexDoc.chats || []).find((c) => c.id === chatId);
  if (!entry) return;
  const aiRepoEntry = (state.aiRepo.conversations || []).find((c) => c.id === chatId) || null;

  if (entry.repoSource === 'ai-repo') {
    const cachedTranscript = state.aiRepo.loadedTranscripts[entry.id];
    if (cachedTranscript && !cachedTranscript.loadFailed) {
      mergeHydratedAiMeta(entry, cachedTranscript.meta);
      if (aiRepoEntry) mergeHydratedAiMeta(aiRepoEntry, cachedTranscript.meta);
      return;
    }
    const cfg = getAiRepoConfig();
    let turns = [];
    let markdown = '';
    let loadFailed = false;
    try {
      const [trRes, metaRes] = await Promise.all([
        entry.transcriptPath
          ? readExternalRepoFile({
              owner: cfg.owner,
              repo: cfg.repo,
              branch: cfg.branch,
              path: entry.transcriptPath,
              token: cfg.token,
            }).catch((err) => ({ __err: err }))
          : Promise.resolve(null),
        entry.metaPath
          ? readExternalRepoFile({
              owner: cfg.owner,
              repo: cfg.repo,
              branch: cfg.branch,
              path: entry.metaPath,
              token: cfg.token,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (trRes && !trRes.__err && trRes.content) {
        turns = parseTranscriptJsonl(trRes.content);
      } else if (trRes?.__err && Number(entry.turnCount) > 0) {
        loadFailed = true;
      }
      if (metaRes?.content) {
        try {
          const parsedMeta = JSON.parse(metaRes.content);
          mergeHydratedAiMeta(entry, parsedMeta);
          if (aiRepoEntry) mergeHydratedAiMeta(aiRepoEntry, parsedMeta);
        } catch {
          // ignore malformed meta
        }
      }
      if (!turns.length && entry.markdownPath && !loadFailed) {
        const mdRes = await readExternalRepoFile({
          owner: cfg.owner,
          repo: cfg.repo,
          branch: cfg.branch,
          path: entry.markdownPath,
          token: cfg.token,
        });
        markdown = mdRes.content;
      } else if (loadFailed) {
        markdown = `_Unable to load transcript from ${cfg.owner}/${cfg.repo}: ${trRes?.__err?.message || 'network error'}_`;
      }
    } catch (err) {
      loadFailed = Number(entry.turnCount) > 0;
      markdown = `_Unable to load conversation from ${cfg.owner}/${cfg.repo}: ${err.message}_`;
    }

    const previewBody =
      markdown ||
      turns
        .slice(-4)
        .map((t) => `**${t.role === 'user' ? 'You' : 'Assistant'}:** ${t.text || ''}`)
        .join('\n\n---\n\n');

    state.aiRepo.loadedTranscripts[entry.id] = { turns, markdown, meta: entry, loadFailed };
    state.chatBodies[entry.path] = { raw: previewBody, meta: entry, body: previewBody };
    return;
  }

  if (state.chatBodies[entry.path]) return;
  try {
    const { owner, repo, branch, token } = state.settings;
    const res = await readRepoFile({
      owner,
      repo,
      branch,
      path: entry.path,
      token,
      preferStatic: !token,
    });
    const parsed = parseFrontmatter(res.content);
    state.chatBodies[entry.path] = { raw: res.content, ...parsed };
  } catch (err) {
    state.chatBodies[entry.path] = {
      raw: '',
      meta: {},
      body: `_Unable to load ${entry.path}: ${err.message}_`,
    };
  }
}

async function persistDataFile(path, contentString, commitMessage, mergeOnConflict = null) {
  const { owner, repo, branch, token } = state.settings;
  if (token) {
    state.syncStatus = 'saving';
    state.syncMessage = 'Syncing...';
    updateSyncIndicators();
    state.fileShas = state.fileShas || {};
    try {
      let res;
      try {
        res = await writeRepoFile({
          owner,
          repo,
          branch,
          path,
          content: contentString,
          message: commitMessage,
          token,
          sha: state.fileShas[path] || null,
        });
      } catch (firstErr) {
        if (firstErr?.status === 409 && typeof mergeOnConflict === 'function') {
          const remote = await readRepoFile({ owner, repo, branch, path, token, preferStatic: false });
          const mergedContent = mergeOnConflict(JSON.parse(remote.content));
          res = await writeRepoFile({
            owner,
            repo,
            branch,
            path,
            content: mergedContent,
            message: commitMessage,
            token,
            sha: remote.sha || null,
          });
          toast(`Merged newer remote changes & committed ${path}`, 'ok');
        } else {
          throw firstErr;
        }
      }
      if (res?.sha) state.fileShas[path] = res.sha;
      state.syncStatus = 'connected';
      state.syncMessage = `${owner}/${repo}`;
      state.hasUnsyncedLocalDrafts = false;
      localStorage.removeItem(STORAGE.LOCAL_DATA);
      updateSyncIndicators();
      toast(`Committed ${path} to GitHub`, 'ok');
      boostDeployWatch(90000, 3000);
      return true;
    } catch (err) {
      state.syncStatus = 'error';
      state.syncMessage = 'Sync Failed';
      updateSyncIndicators();
      toast(`GitHub save failed: ${err.message}`, 'err');
      return false;
    }
  } else {
    saveLocalDrafts();
    state.hasUnsyncedLocalDrafts = true;
    state.syncStatus = 'readonly';
    state.syncMessage = 'Local Drafts';
    updateSyncIndicators();
    toast('Saved locally (add GitHub PAT in Settings to commit live)', 'ok');
    return true;
  }
}

async function saveTasks(commitMessage = 'Update work tasks via Project Dashboard') {
  state.tasksDoc.updatedAt = Date.now();
  return persistDataFile(
    'data/tasks.json',
    JSON.stringify(state.tasksDoc, null, 2) + '\n',
    commitMessage,
    (remoteDoc) => {
      const localMap = new Map((state.tasksDoc.items || []).map((it) => [it.id, it]));
      const merged = [...(state.tasksDoc.items || [])];
      for (const rItem of remoteDoc?.items || []) {
        const lItem = localMap.get(rItem.id);
        if (!lItem) {
          // Preserve tasks newly created on another device
          if ((rItem.createdAt || 0) > (state.tasksLoadedAt || 0)) merged.push(rItem);
        } else if ((rItem.updatedAt || 0) > (lItem.updatedAt || 0)) {
          const idx = merged.findIndex((x) => x.id === rItem.id);
          if (idx >= 0) merged[idx] = rItem;
        }
      }
      state.tasksDoc.items = merged;
      state.tasksDoc.updatedAt = Date.now();
      return JSON.stringify(state.tasksDoc, null, 2) + '\n';
    }
  );
}

async function saveProjects(commitMessage = 'Update projects metadata via Project Dashboard') {
  state.projectsDoc.updatedAt = Date.now();
  return persistDataFile(
    'data/projects.json',
    JSON.stringify(state.projectsDoc, null, 2) + '\n',
    commitMessage,
    (remoteDoc) => {
      const localById = new Map((state.projectsDoc.projects || []).map((p) => [String(p.id || p.name).toLowerCase(), p]));
      const merged = [...(state.projectsDoc.projects || [])];
      for (const rp of remoteDoc?.projects || []) {
        const k = String(rp.id || rp.name || '').toLowerCase();
        if (k && !localById.has(k)) merged.push(rp);
      }
      state.projectsDoc.projects = merged;
      state.projectsDoc.updatedAt = Date.now();
      return JSON.stringify(state.projectsDoc, null, 2) + '\n';
    }
  );
}

async function saveChatFile(entry, markdownBody, isNew = false) {
  // Always use the unified ai-conversations-UI turn-based schema for new & ai-repo conversations
  const cfg = getAiRepoConfig();
  const useAiRepo = isNew || state.aiRepo.connected || entry.repoSource === 'ai-repo';

  if (useAiRepo) {
    const nowIso = new Date().toISOString();
    const rawProjId = normalizeAiProjectId(entry.project);
    const existingAiProj = (state.aiRepo.projects || []).find((p) =>
      doesProjectMatch(p.id, rawProjId, p.repo, entry.repo)
    );
    const projId = existingAiProj?.id || rawProjId;
    const linkedProj = getMergedProjects().find((p) => doesProjectMatch(p.id, projId, p.repo, entry.repo));
    const slug = entry.slug || `${todayKey()}-${slugify(entry.title)}`;
    const folderPath = entry.folderPath || `projects/${projId}/conversations/${slug}`;
    const metaPath = `${folderPath}/meta.json`;
    const transcriptPath = `${folderPath}/transcript.jsonl`;
    const markdownPath = `${folderPath}/conversation.md`;

    const existingLoaded = state.aiRepo.loadedTranscripts[entry.id];
    const hasLoadedTurns = Boolean(existingLoaded && Array.isArray(existingLoaded.turns));
    let turns = hasLoadedTurns ? [...existingLoaded.turns] : [];
    const preserveRemoteTranscript =
      !isNew && (!hasLoadedTurns || (Number(entry.turnCount) > 0 && turns.length === 0));
    if (isNew || (!preserveRemoteTranscript && turns.length === 0)) {
      if (String(markdownBody || '').trim()) {
        turns = [
          {
            id: 'turn_1',
            role: 'user',
            source: 'web',
            timestamp: nowIso,
            text: String(markdownBody).trim(),
            attachments: [],
          },
        ];
      }
    }

    const resolvedRepo =
      existingAiProj?.repo || linkedProj?.repo || `${cfg.owner}/${projId}`;
    const updatedConv = normalizeAiConvEntry({
      ...(existingLoaded?.meta || {}),
      ...entry,
      slug,
      project: projId,
      repo: resolvedRepo,
      model: entry.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash',
      turnCount: preserveRemoteTranscript ? Number(entry.turnCount) || turns.length : turns.length,
      created: entry.created || nowIso,
      updated: nowIso,
      folderPath,
      metaPath,
      transcriptPath,
      markdownPath,
    });
    if (existingLoaded?.meta) mergeHydratedAiMeta(updatedConv, existingLoaded.meta);

    // Ensure project entry exists in state.aiRepo.projects
    const filesToCommit = [];
    const projExists = (state.aiRepo.projects || []).some((p) =>
      doesProjectMatch(p.id, projId, p.repo, updatedConv.repo)
    );
    if (!projExists) {
      const newProjObj = {
        id: projId,
        name: linkedProj?.name || projId,
        repo: updatedConv.repo,
        protected: isRepoProtected(projId) || isRepoProtected(updatedConv.repo),
        defaultModel: state.settings.defaultAiModel || 'google/gemini-2.5-flash',
        notes: linkedProj?.notes || '',
        folderPath: `projects/${projId}`,
        materials: [
          {
            name: 'README.md',
            path: `projects/${projId}/_materials/README.md`,
            size: 0,
          },
        ],
        conversationCount: 1,
        lastUpdated: nowIso,
      };
      state.aiRepo.projects = [newProjObj, ...(state.aiRepo.projects || [])];
      filesToCommit.push(
        {
          path: `projects/${projId}/_project.json`,
          content:
            JSON.stringify(
              {
                id: newProjObj.id,
                name: newProjObj.name,
                repo: newProjObj.repo,
                protected: newProjObj.protected,
                defaultModel: newProjObj.defaultModel,
                notes: newProjObj.notes,
              },
              null,
              2
            ) + '\n',
        },
        {
          path: `projects/${projId}/_materials/README.md`,
          content: `# ${newProjObj.name} — Project Materials\n\nShared context, architecture notes, and references for all conversations in \`${newProjObj.name}\`.\n`,
        }
      );
    }

    const existingIdx = (state.aiRepo.conversations || []).findIndex((c) => c.id === updatedConv.id);
    if (existingIdx >= 0) state.aiRepo.conversations[existingIdx] = updatedConv;
    else state.aiRepo.conversations = [updatedConv, ...(state.aiRepo.conversations || [])];
    syncChatsIndexFromAiRepo();

    const effectiveTurnCount = preserveRemoteTranscript ? Number(updatedConv.turnCount) || turns.length : turns.length;
    const metaPayload = buildAiMetaPayload(updatedConv, effectiveTurnCount, updatedConv.updated);

    if (!preserveRemoteTranscript) {
      const jsonlStr = turns.map((t) => JSON.stringify(t)).join('\n') + (turns.length ? '\n' : '');
      const mdStr =
        turns.length > 0 ? renderTurnsToMarkdownMirror(updatedConv, turns) : `# ${updatedConv.title}\n\n${markdownBody || ''}\n`;
      state.aiRepo.loadedTranscripts[updatedConv.id] = { turns, markdown: mdStr, meta: updatedConv };
      state.chatBodies[updatedConv.path] = { raw: mdStr, meta: updatedConv, body: mdStr };
      filesToCommit.push(
        { path: transcriptPath, content: jsonlStr },
        { path: markdownPath, content: mdStr }
      );
    } else if (existingLoaded) {
      existingLoaded.meta = updatedConv;
    }

    const indexJsonStr = JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n';
    filesToCommit.push(
      { path: metaPath, content: JSON.stringify(metaPayload, null, 2) + '\n' },
      { path: 'index.json', content: indexJsonStr }
    );
    if (isNew) {
      filesToCommit.push(
        { path: `${folderPath}/artifacts/.gitkeep`, content: '' },
        { path: `${folderPath}/attachments/.gitkeep`, content: '' },
        { path: `${folderPath}/scratch/.gitkeep`, content: '' }
      );
    }

    if (cfg.token) {
      try {
        await commitMultipleFiles({
          owner: cfg.owner,
          repo: cfg.repo,
          branch: cfg.branch,
          files: filesToCommit,
          message: `${isNew ? 'Create' : 'Update'} AI conversation: ${updatedConv.title}`,
          token: cfg.token,
        });
        toast(`Committed conversation to ${cfg.owner}/${cfg.repo}`, 'ok');
      } catch (err) {
        toast(`AI repo commit failed: ${err.message}`, 'err');
      }
    } else {
      saveLocalDrafts();
      toast('Saved locally (add GitHub PAT in Settings to commit to ai-conversations-UI)', 'ok');
    }
    return;
  }

  const fullContent =
    buildFrontmatter({
      id: entry.id,
      type: 'ai_chat',
      title: entry.title,
      project: entry.project,
      status: entry.status || 'active',
      tags: entry.tags || [],
      updated: entry.updated || todayKey(),
      summary: entry.summary || '',
    }) +
    '\n' +
    markdownBody.trim() +
    '\n';

  state.chatBodies[entry.path] = {
    raw: fullContent,
    meta: entry,
    body: markdownBody.trim(),
  };

  const existingIdx = (state.chatsIndexDoc.chats || []).findIndex((c) => c.id === entry.id);
  if (existingIdx >= 0) {
    state.chatsIndexDoc.chats[existingIdx] = entry;
  } else {
    state.chatsIndexDoc.chats = [entry, ...(state.chatsIndexDoc.chats || [])];
  }
  state.chatsIndexDoc.updatedAt = Date.now();

  const okMd = await persistDataFile(
    entry.path,
    fullContent,
    `${isNew ? 'Add' : 'Update'} AI chat: ${entry.title}`
  );
  if (okMd) {
    await persistDataFile(
      'data/chats/index.json',
      JSON.stringify(state.chatsIndexDoc, null, 2) + '\n',
      `Index AI chat: ${entry.title}`
    );
  }
}

async function appendAiConversationTurn(conv, text, role = 'user') {
  const clean = String(text || '').trim();
  if (!conv || !clean) return;
  await ensureChatLoaded(conv.id);
  const loaded = state.aiRepo.loadedTranscripts[conv.id];
  if (
    !loaded ||
    loaded.loadFailed ||
    (Number(conv.turnCount) > 0 && (!Array.isArray(loaded.turns) || loaded.turns.length === 0))
  ) {
    toast('Could not load existing transcript from GitHub — tap Refresh before appending.', 'err');
    return;
  }
  const nowIso = new Date().toISOString();
  const nextTurn = {
    id: `turn_${loaded.turns.length + 1}`,
    role,
    source: 'web',
    timestamp: nowIso,
    text: clean,
    attachments: [],
  };
  const nextTurns = [...loaded.turns, nextTurn];
  conv.turnCount = nextTurns.length;
  conv.updated = nowIso;
  if (!conv.summary) conv.summary = clean.slice(0, 140);

  const mdStr = renderTurnsToMarkdownMirror(conv, nextTurns);
  const jsonlStr = nextTurns.map((t) => JSON.stringify(t)).join('\n') + '\n';
  state.aiRepo.loadedTranscripts[conv.id] = { turns: nextTurns, markdown: mdStr, meta: conv };
  state.chatBodies[conv.path] = { raw: mdStr, meta: conv, body: mdStr };

  const idx = (state.aiRepo.conversations || []).findIndex((c) => c.id === conv.id);
  if (idx >= 0) state.aiRepo.conversations[idx] = conv;
  else state.aiRepo.conversations = [conv, ...(state.aiRepo.conversations || [])];
  syncChatsIndexFromAiRepo();
  renderAll();

  const cfg = getAiRepoConfig();
  if (cfg.token && conv.repoSource === 'ai-repo') {
    const metaPayload = buildAiMetaPayload(conv, nextTurns.length, nowIso);
    try {
      await commitMultipleFiles({
        owner: cfg.owner,
        repo: cfg.repo,
        branch: cfg.branch,
        files: [
          { path: conv.transcriptPath || `${conv.folderPath}/transcript.jsonl`, content: jsonlStr },
          { path: conv.markdownPath || `${conv.folderPath}/conversation.md`, content: mdStr },
          { path: conv.metaPath || `${conv.folderPath}/meta.json`, content: JSON.stringify(metaPayload, null, 2) + '\n' },
          { path: 'index.json', content: JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n' },
        ],
        message: `Append message to AI conversation: ${conv.title}`,
        token: cfg.token,
      });
      toast(`Saved turn to ${cfg.owner}/${cfg.repo}`, 'ok');
    } catch (err) {
      toast(`Failed to push message: ${err.message}`, 'err');
    }
  } else {
    saveLocalDrafts();
    toast('Appended locally (connect GitHub PAT in Settings to commit live)', 'ok');
  }
}

async function deleteChatEntry(entry) {
  if (!entry) return;
  const ok = window.confirm(`Delete conversation "${entry.title}" and its folder?`);
  if (!ok) return;

  if (entry.repoSource === 'ai-repo') {
    state.aiRepo.conversations = (state.aiRepo.conversations || []).filter((c) => c.id !== entry.id);
    delete state.aiRepo.loadedTranscripts[entry.id];
    delete state.chatBodies[entry.path];
    if (state.selectedChatId === entry.id) {
      state.selectedChatId = state.aiRepo.conversations[0]?.id || null;
    }
    syncChatsIndexFromAiRepo();
    renderAll();

    const cfg = getAiRepoConfig();
    if (cfg.token && entry.folderPath) {
      try {
        const blobs = await listRepoTreeRecursive({
          owner: cfg.owner,
          repo: cfg.repo,
          branch: cfg.branch,
          prefix: entry.folderPath,
          token: cfg.token,
        });
        await commitMultipleFiles({
          owner: cfg.owner,
          repo: cfg.repo,
          branch: cfg.branch,
          files: [{ path: 'index.json', content: JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n' }],
          deletePaths: blobs.map((b) => b.path),
          message: `Delete AI conversation: ${entry.title}`,
          token: cfg.token,
        });
        toast(`Deleted "${entry.title}" from ${cfg.owner}/${cfg.repo}`, 'ok');
      } catch (err) {
        toast(`Failed to delete from GitHub: ${err.message}`, 'err');
      }
    } else {
      saveLocalDrafts();
    }
    return;
  }

  state.chatsIndexDoc.chats = (state.chatsIndexDoc.chats || []).filter((c) => c.id !== entry.id);
  delete state.chatBodies[entry.path];
  if (state.selectedChatId === entry.id) {
    state.selectedChatId = state.chatsIndexDoc.chats[0]?.id || null;
  }
  state.chatsIndexDoc.updatedAt = Date.now();
  renderAll();

  const { owner, repo, branch, token } = state.settings;
  if (token) {
    try {
      await deleteRepoFile({
        owner,
        repo,
        branch,
        path: entry.path,
        message: `Delete AI chat: ${entry.title}`,
        token,
      });
    } catch (err) {
      toast(`Could not delete ${entry.path}: ${err.message}`, 'err');
    }
  }
  await persistDataFile(
    'data/chats/index.json',
    JSON.stringify(state.chatsIndexDoc, null, 2) + '\n',
    `Remove AI chat from index: ${entry.title}`
  );
}

async function deleteTaskById(id) {
  const item = (state.tasksDoc.items || []).find((x) => x.id === id);
  if (!item) return;
  const ok = window.confirm(`Delete "${item.title}"?`);
  if (!ok) return;
  state.tasksDoc.items = state.tasksDoc.items.filter((x) => x.id !== id);
  renderAll();
  await saveTasks(`Delete ${item.kind || 'task'}: ${item.title}`);
}

// ============================================================================
// Shell, Theme & Navigation Rendering
// ============================================================================
function applyThemeAndShell() {
  const theme = state.ui.theme || 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  const themeMeta = document.getElementById('themeColorMeta');
  if (themeMeta) themeMeta.setAttribute('content', theme === 'light' ? '#e9edf4' : '#050608');
  const shell = document.getElementById('appShell');
  shell.classList.toggle('sidebar-collapsed', Boolean(state.ui.sidebarCollapsed));

  const rightPanel = document.getElementById('rightChatsPanel');
  const shouldShowRight = state.ui.rightPanelOpen && state.view !== 'chats';
  rightPanel.classList.toggle('closed', !shouldShowRight);

  const mainView = document.getElementById('mainView');
  if (mainView) {
    mainView.classList.toggle('is-mobile-chats', state.view === 'chats');
  }
  const mobileFab = document.getElementById('mobileFabNewTaskBtn');
  if (mobileFab) {
    const hideFab = state.view === 'chats' && state.aiRepo.mobilePane !== 'list';
    mobileFab.classList.toggle('hidden', hideFab);
  }

  const label = document.getElementById('sidebarRepoLabel');
  if (label) label.textContent = state.settings.githubUsername || state.settings.owner || 'github';
}

function updateSyncIndicators() {
  const dot = document.getElementById('sidebarSyncDot');
  const led = document.getElementById('topbarSyncLed');
  const txt = document.getElementById('topbarSyncText');
  for (const el of [dot, led]) {
    if (!el) continue;
    el.classList.remove('connected', 'error');
    if (state.syncStatus === 'connected') el.classList.add('connected');
    else if (state.syncStatus === 'error') el.classList.add('error');
  }
  if (txt) txt.textContent = state.syncMessage;
}

function renderSidebarAndChrome() {
  const projects = getMergedProjects();
  const openTasks = (state.tasksDoc.items || []).filter((t) => !t.done);
  const chats = state.chatsIndexDoc.chats || [];

  document.getElementById('navProjectsCount').textContent = projects.length;
  document.getElementById('navTasksCount').textContent = openTasks.length;
  document.getElementById('navChatsCount').textContent = chats.length;
  document.getElementById('rightChatsCount').textContent = chats.length;

  // Highlight active nav item (desktop + mobile) with semantic aria-current
  document.querySelectorAll('[data-view]').forEach((btn) => {
    const isActive = btn.dataset.view === state.view;
    btn.classList.toggle('active', isActive);
    if (isActive) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  // Topbar title
  const titles = {
    home: 'Home',
    projects: 'Projects',
    tasks: 'Tasks',
    chats: 'AI Conversations',
  };
  document.getElementById('topbarTitle').textContent = titles[state.view] || 'Work Hub';

  // Active project scope pill
  const scopePill = document.getElementById('activeProjectScopePill');
  if (state.scopeProjectId) {
    scopePill.classList.remove('hidden');
    scopePill.innerHTML = `<span>Project: <strong>${escapeHtml(state.scopeProjectId)}</strong></span><button id="clearScopeBtn" title="Clear project filter">✕</button>`;
    scopePill.querySelector('#clearScopeBtn').addEventListener('click', () => {
      state.scopeProjectId = '';
      renderAll();
    });
  } else {
    scopePill.classList.add('hidden');
    scopePill.innerHTML = '';
  }

  // Pinned projects in sidebar
  const pinnedList = document.getElementById('sidebarPinnedList');
  const pinned = projects.filter((p) => p.pinned).slice(0, 8);
  const shown = pinned.length ? pinned : projects.slice(0, 5);
  pinnedList.innerHTML = shown
    .map((p) => {
      const stMeta = getProjectStatusMeta(p.id);
      const active = state.scopeProjectId.toLowerCase() === p.id.toLowerCase();
      const openCount = getOpenTaskCountForProject(p.id);
      return `<button class="pinned-item ${active ? 'active' : ''}" data-pin-project="${escapeHtml(p.id)}" title="${escapeHtml(p.name)} · Status: ${escapeHtml(stMeta.label)}">
        <span class="lang-dot" style="background:${stMeta.color}"></span>
        <span class="p-name">${escapeHtml(p.name)}</span>
        ${openCount ? `<span class="p-count">${openCount}</span>` : ''}
      </button>`;
    })
    .join('');

  pinnedList.querySelectorAll('[data-pin-project]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = btn.dataset.pinProject;
      state.scopeProjectId = state.scopeProjectId === pid ? '' : pid;
      closeMobileSidebar();
      renderAll();
    });
  });

  applyThemeAndShell();
  updateSyncIndicators();
  updateTopbarDeployPill();
}

function renderAll() {
  renderSidebarAndChrome();
  const main = document.getElementById('mainView');
  if (state.view === 'home') renderHomeView(main);
  else if (state.view === 'projects') renderProjectsView(main);
  else if (state.view === 'tasks') renderTasksView(main);
  else if (state.view === 'chats') renderFullChatsView(main);
  renderRightChatsPanel();
}

// ============================================================================
// View 1: Circle Home Overview + Homepage Frosted-Glass Stat Strips
// ============================================================================
function renderHomeView(container) {
  const projects = getMergedProjects();
  const allItems = (state.tasksDoc.items || []).filter(
    (t) => !state.scopeProjectId || doesProjectMatch(t.projectId, state.scopeProjectId)
  );
  const totalCount = allItems.length;
  const openItems = allItems.filter((t) => !t.done);
  const doneCount = allItems.filter((t) => t.done).length;
  const completionPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  const statusBuckets = { todo: 0, in_progress: 0, idea: 0, hold: 0, closed: 0 };
  for (const t of allItems) {
    const k = getTaskStatusKey(t);
    statusBuckets[k] = (statusBuckets[k] || 0) + 1;
  }

  const highCount = openItems.filter((t) => t.priority === 'high').length;
  const scheduled = openItems.filter((t) => Boolean(t.dateKey));
  const overdueCount = openItems.filter(isOverdue).length;
  const chats = (state.chatsIndexDoc.chats || []).filter(
    (c) => !state.scopeProjectId || doesProjectMatch(c.project, state.scopeProjectId, c.repo)
  );

  const pinnedProjects = projects.filter((p) => p.pinned).slice(0, 6);
  const displayProjects = pinnedProjects.length ? pinnedProjects : projects.slice(0, 4);

  const upNext = [...openItems]
    .sort((a, b) => {
      const oa = isOverdue(a) ? 0 : 1;
      const ob = isOverdue(b) ? 0 : 1;
      if (oa !== ob) return oa - ob;
      const pw = { high: 0, medium: 1, low: 2, none: 3 };
      if ((pw[a.priority] ?? 3) !== (pw[b.priority] ?? 3)) return (pw[a.priority] ?? 3) - (pw[b.priority] ?? 3);
      return (a.dateKey || '9999').localeCompare(b.dateKey || '9999');
    })
    .slice(0, 7);

  // Greeting + Date
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const dateLabel = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

  // SVG Ring Math (radius 46 -> circumference 289.03)
  const ringR = 46;
  const ringCirc = 2 * Math.PI * ringR;
  const ringOffset = ringCirc * (1 - completionPct / 100);

  const segOrder = [
    { key: 'todo', label: 'To Do', dot: 'var(--green)', count: statusBuckets.todo },
    { key: 'in_progress', label: 'In Progress', dot: 'var(--accent)', count: statusBuckets.in_progress },
    { key: 'idea', label: 'Ideas', dot: 'var(--violet)', count: statusBuckets.idea },
    { key: 'hold', label: 'Hold', dot: 'var(--amber)', count: statusBuckets.hold },
    { key: 'closed', label: 'Closed', dot: 'var(--slate-closed)', count: statusBuckets.closed },
  ];

  container.innerHTML = `
    <!-- Editorial Hero Header -->
    <div class="home-hero-head">
      <div>
        <div class="home-greeting-kicker">${escapeHtml(dateLabel)} · Work Studio</div>
        <h2 class="home-greeting-title">${escapeHtml(greeting)}</h2>
      </div>
      <div class="home-hero-actions">
        <button type="button" class="btn btn-sm" id="homePullTapDeckBtn">Pull TapDeck</button>
      </div>
    </div>

    <!-- Dominant Focal Point: Work Pulse Progress Ring + Status Breakdown + Side Bento -->
    <section class="home-focal-grid" aria-label="Work studio overview">
      <div class="glass-card hero-pulse-card">
        <div class="focus-ring-wrap" aria-label="${completionPct}% of work items complete">
          <svg class="focus-ring-svg" viewBox="0 0 112 112" aria-hidden="true">
            <defs>
              <linearGradient id="workHubRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#34d399" />
                <stop offset="100%" stop-color="#38bdf8" />
              </linearGradient>
            </defs>
            <circle class="focus-ring-track" cx="56" cy="56" r="${ringR}"></circle>
            <circle class="focus-ring-arc" cx="56" cy="56" r="${ringR}" stroke-dasharray="${ringCirc.toFixed(2)}" stroke-dashoffset="${ringOffset.toFixed(2)}"></circle>
          </svg>
          <div class="focus-ring-center">
            <span class="focus-ring-pct">${completionPct}%</span>
            <span class="focus-ring-sub">Done</span>
          </div>
        </div>

        <div class="focus-pulse-body">
          <div class="focus-pulse-top">
            <div class="focus-pulse-headline">
              <span class="focus-big-num">${openItems.length}</span>
              <span class="focus-big-label">active work item${openItems.length === 1 ? '' : 's'}</span>
            </div>
            <span class="focus-total-meta">${doneCount}/${totalCount} closed</span>
          </div>

          <div class="status-bar-track" role="img" aria-label="Task status distribution">
            ${
              totalCount > 0
                ? segOrder
                    .filter((s) => s.count > 0)
                    .map(
                      (s) =>
                        `<div class="status-bar-seg seg-${s.key}" style="width:${((s.count / totalCount) * 100).toFixed(1)}%" title="${s.label}: ${s.count}"></div>`
                    )
                    .join('')
                : '<div class="status-bar-seg seg-closed" style="width:100%;opacity:0.2;"></div>'
            }
          </div>

          <div class="status-legend-row">
            ${segOrder
              .map(
                (s) => `
              <button type="button" class="legend-pill" data-jump-status="${s.key}">
                <span class="lang-dot" style="background:${s.dot};width:6px;height:6px;" aria-hidden="true"></span>
                <span>${s.label}</span>
                <strong>${s.count}</strong>
              </button>`
              )
              .join('')}
          </div>

          <div class="focus-health-strip">
            <button type="button" class="health-link" data-jump="tasks-sched">
              <span>Scheduled</span><strong>${scheduled.length}</strong>
            </button>
            <button type="button" class="health-link ${overdueCount ? 'is-warn' : ''}" data-jump="tasks-overdue">
              <span>Overdue</span><strong>${overdueCount}</strong>
            </button>
            <button type="button" class="health-link" data-jump="tasks">
              <span>High priority</span><strong>${highCount}</strong>
            </button>
          </div>
        </div>
      </div>

      <div class="hero-side-stack">
        <button type="button" class="glass-card interactive bento-metric-card" data-jump="projects">
          <div class="bento-card-top">
            <span class="bento-kicker">GitHub Repositories</span>
            <span style="color:var(--text-muted);font-size:12px;" aria-hidden="true">↗</span>
          </div>
          <div class="bento-main-row">
            <span class="bento-big">${projects.length}</span>
            <span class="badge ${state.repoSyncSource === 'curated-only' ? 'badge-hold' : 'badge-active'}">${
              state.repoSyncSource === 'curated-only'
                ? 'Cached'
                : state.settings.token
                ? 'Synced'
                : 'Public'
            }</span>
          </div>
          <span class="bento-sub">${projects.length ? projects.slice(0, 2).map((p) => p.name).join(' · ') : 'Connect PAT for private repos'}</span>
        </button>

        <button type="button" class="glass-card interactive bento-metric-card" data-jump="chats">
          <div class="bento-card-top">
            <span class="bento-kicker">AI Conversations</span>
            <span style="color:var(--text-muted);font-size:12px;" aria-hidden="true">↗</span>
          </div>
          <div class="bento-main-row">
            <span class="bento-big">${chats.length}</span>
            <span class="badge ${state.aiRepo.connected ? 'badge-active' : ''}">${state.aiRepo.connected ? 'Repo Live' : 'AI Repo'}</span>
          </div>
          <span class="bento-sub">${chats.length ? escapeHtml(chats[0].title) : escapeHtml(`${state.settings.aiRepoOwner || 'ravvel12233'}/${state.settings.aiRepoName || 'ai-conversations-UI'}`)}</span>
        </button>
      </div>
    </section>

    <!-- Primary Workspace Split: Up Next Tasks (Left) + Active Repositories (Right) -->
    <div class="home-grid">
      <section class="home-section">
        <div class="section-head">
          <h2>Up Next · Tasks</h2>
          <button type="button" class="btn btn-ghost btn-xs" data-jump="tasks">View all (${openItems.length})&nbsp;→</button>
        </div>
        <div class="glass-card quick-capture-card">
          <form class="quick-add-row" id="homeQuickAddForm">
            <input type="text" class="glass-input" id="homeQuickTitle" placeholder="Quick capture a work task or idea&hellip;" aria-label="Quick capture a work task or idea" required />
            <select class="glass-select" id="homeQuickKind" aria-label="Type">
              <option value="task">Task</option>
              <option value="idea">Idea</option>
            </select>
            <button type="submit" class="btn btn-primary btn-sm">Add</button>
          </form>
          <div class="quick-capture-body">
            <div class="task-list" id="homeTaskList">
              ${upNext.map(renderTaskRowHtml).join('') || '<div class="empty-state">All work items complete.</div>'}
            </div>
          </div>
        </div>
      </section>

      <section class="home-section">
        <div class="section-head">
          <h2>Active Repositories</h2>
          <button type="button" class="btn btn-ghost btn-xs" data-jump="projects">All (${projects.length})&nbsp;→</button>
        </div>
        <div class="projects-grid compact">
          ${
            displayProjects.map((p) => renderProjectCardHtml(p, true)).join('') ||
            '<div class="empty-state">No GitHub repositories loaded yet. Connect a PAT in Settings to load private repos.</div>'
          }
        </div>
      </section>
    </div>

    ${
      chats.length > 0
        ? `
    <section class="home-section">
      <div class="section-head">
        <h2>Recent AI Conversations</h2>
        <div style="display:flex;gap:4px;">
          <button type="button" class="btn btn-ghost btn-xs" id="homeNewChatBtn">+&nbsp;New</button>
          <button type="button" class="btn btn-ghost btn-xs" data-jump="chats">All (${chats.length})&nbsp;→</button>
        </div>
      </div>
      <div class="projects-grid">
        ${chats
          .slice(0, 4)
          .map(
            (c) => `
          <button type="button" class="glass-card interactive chat-item" data-open-chat="${escapeHtml(c.id)}">
            <div class="chat-item-title">${escapeHtml(c.title)}</div>
            <div class="chat-item-summary">${escapeHtml(c.summary || c.path)}</div>
            <div class="chat-item-meta">
              <span>${escapeHtml(c.project || 'general')}</span>
              <span>·</span>
              <span>${escapeHtml(c.updated || '')}</span>
            </div>
          </button>`
          )
          .join('')}
      </div>
    </section>`
        : ''
    }
  `;

  // Bind Home events
  container.querySelectorAll('[data-jump]').forEach((el) => {
    el.addEventListener('click', () => {
      const target = el.dataset.jump;
      if (target === 'settings') openSettingsModal();
      else if (target === 'tasks-sched') {
        state.taskFilter.status = 'active';
        setView('tasks');
      } else if (target === 'tasks-overdue') {
        state.taskFilter.status = 'overdue';
        setView('tasks');
      } else {
        setView(target);
      }
    });
  });

  container.querySelectorAll('[data-jump-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.jumpStatus;
      state.taskFilter.status = k === 'closed' ? 'done' : 'all';
      state.taskFilter.type = k === 'idea' ? 'idea' : 'all';
      state.taskFilter.layout = 'board';
      state.taskFilter.groupBy = 'none';
      saveUiPrefs({ taskLayout: 'board', taskGroupBy: 'none' });
      setView('tasks');
    });
  });

  container.querySelector('#homePullTapDeckBtn')?.addEventListener('click', () => openTapDeckPullModal());
  container.querySelector('#homeNewChatBtn')?.addEventListener('click', () => openChatEditorModal(null));

  container.querySelector('#homeQuickAddForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = container.querySelector('#homeQuickTitle');
    const kind = container.querySelector('#homeQuickKind').value;
    const title = input.value.trim();
    if (!title) return;
    await createQuickTask({ title, kind, projectId: state.scopeProjectId || '' });
    input.value = '';
  });

  bindProjectCardEvents(container);
  bindTaskRowEvents(container);
  upgradeCustomSelects(container);
  container.querySelectorAll('[data-open-chat]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.selectedChatId = btn.dataset.openChat;
      await ensureChatLoaded(state.selectedChatId);
      if (window.innerWidth <= 820) {
        state.aiRepo.mobilePane = 'chat';
        state.aiRepo.scrollToBottomChatId = state.selectedChatId;
        setView('chats');
      } else {
        saveUiPrefs({ rightPanelOpen: true });
        renderAll();
      }
    });
  });
}

// ============================================================================
// View 2: Projects
// ============================================================================
function getChatCountForProject(projectId, repo = '') {
  return (state.chatsIndexDoc.chats || []).filter((c) =>
    doesProjectMatch(c.project, projectId, c.repo, repo)
  ).length;
}

function openProjectInTasksFolder(projectId) {
  state.scopeProjectId = '';
  state.view = 'tasks';
  state.taskFilter.groupBy = 'project';
  state.taskFilter.projectMode = 'folders';
  state.taskFilter.activeFolderProject = projectId;
  state.taskFilter.openMenu = null;
  saveUiPrefs({ taskGroupBy: 'project', taskProjectMode: 'folders' });
  restorePortaledFilterMenus();
  document.getElementById('mobileSheetScrim')?.classList.add('hidden');
  closeGlobalPopover();
  closeMobileSidebar();
  const mainEl = document.getElementById('mainView');
  if (mainEl) mainEl.scrollTop = 0;
  renderAll();
}

function openProjectInChats(projectId) {
  state.scopeProjectId = '';
  state.aiRepo.activeProjectFilter = projectId || '';
  state.aiRepo.mobilePane = 'list';
  state.view = 'chats';
  restorePortaledFilterMenus();
  state.taskFilter.openMenu = null;
  document.getElementById('mobileSheetScrim')?.classList.add('hidden');
  closeGlobalPopover();
  closeMobileSidebar();
  const mainEl = document.getElementById('mainView');
  if (mainEl) mainEl.scrollTop = 0;
  renderAll();
}

function openProjectDestinationMenu(anchorEl, projectId) {
  const p = getMergedProjects().find((x) => x.id === projectId) || { id: projectId, name: projectId, title: projectId, repo: '' };
  const openTasks = getOpenTaskCountForProject(p.id);
  const chatCount = getChatCountForProject(p.id, p.repo);
  openPopoverMenu({
    anchorEl,
    title: `Open · ${p.title || p.name || p.id}`,
    items: [
      {
        value: 'tasks',
        label: 'Tasks',
        dotColor: '#34d399',
        meta: `${openTasks} open`,
        tooltip: `Open Tasks filtered to ${p.title || p.name}`,
      },
      {
        value: 'chats',
        label: 'AI Conversations',
        dotColor: '#38bdf8',
        meta: `${chatCount}`,
        tooltip: `Open AI Conversations filtered to ${p.title || p.name}`,
      },
    ],
    currentValue: '',
    width: 224,
    onSelect: (choice) => {
      if (choice === 'chats') openProjectInChats(p.id);
      else openProjectInTasksFolder(p.id);
    },
  });
}

function renderProjectCardHtml(p, compact = false) {
  const stMeta = getProjectStatusMeta(p.id);
  const openTasks = getOpenTaskCountForProject(p.id);
  const chatCount = getChatCountForProject(p.id, p.repo);
  const isScoped = state.scopeProjectId.toLowerCase() === p.id.toLowerCase();

  const metaParts = [
    p.language || '',
    p.isLiveGitHub && p.stars ? `★ ${p.stars}` : '',
    p.pushedAt ? relativeTime(p.pushedAt) : '',
  ].filter(Boolean);

  return `
    <article class="glass-card interactive project-card clickable-project" data-open-project-menu="${escapeHtml(p.id)}" title="Open ${escapeHtml(p.title)} — choose Tasks or AI Conversations">
      <div class="project-card-top">
        <div class="project-title-wrap">
          <div class="project-name">
            <span class="lang-dot" style="background:${stMeta.color}" title="Status: ${escapeHtml(stMeta.label)}"></span>
            <span title="${escapeHtml(p.title)}">${escapeHtml(p.title)}</span>
          </div>
          ${!compact ? `<div class="project-repo-slug">${escapeHtml(p.repo)}${p.private ? ' · private' : ''}</div>` : ''}
        </div>
        <button type="button" class="badge badge-clickable ${stMeta.badgeClass}" data-change-proj-status="${escapeHtml(p.id)}" aria-haspopup="menu" aria-expanded="false" title="Change project status">
          <span>${escapeHtml(stMeta.label)}</span>
          <span class="badge-caret" aria-hidden="true">▾</span>
        </button>
      </div>
      <p class="project-desc">${escapeHtml(p.notes || 'No project notes yet.')}</p>
      ${
        !compact && p.subProjects?.length
          ? `<div class="project-subrepos" aria-label="Nested repositories">${p.subProjects
              .map(
                (sp) =>
                  `<a class="project-subrepo-chip" href="${escapeHtml(
                    sp.htmlUrl || `https://github.com/${sp.repo}`
                  )}" target="_blank" rel="noopener" title="${escapeHtml(
                    `${sp.title} (${sp.repo}${sp.private ? ', private' : ''})`
                  )}">↳ ${escapeHtml(sp.title)}${sp.private ? ' · private' : ''} ↗</a>`
              )
              .join('')}</div>`
          : ''
      }
      <div class="project-deploy-slot" data-deploy-repo="${escapeHtml(String(p.repo || '').toLowerCase())}" data-deploy-live="${escapeHtml(p.liveUrl || '')}">${renderProjectDeployBadgeHtml(p.repo, p.liveUrl)}</div>
      <div class="project-quick-nav" role="group" aria-label="Open ${escapeHtml(p.title)} in">
        <button type="button" class="project-nav-btn" data-open-project-tasks="${escapeHtml(p.id)}" title="View Tasks for ${escapeHtml(p.title)}">
          <span>Tasks</span>
          <span class="project-nav-count">${openTasks}</span>
        </button>
        <button type="button" class="project-nav-btn" data-open-project-chats="${escapeHtml(p.id)}" title="View AI Conversations for ${escapeHtml(p.title)}">
          <span>Conversations</span>
          <span class="project-nav-count">${chatCount}</span>
        </button>
      </div>
      <div class="project-meta-strip">
        ${metaParts.length ? `<span>${escapeHtml(metaParts.join(' · '))}</span>` : ''}
        <div style="margin-left:auto;display:flex;gap:3px;align-items:center;flex-wrap:wrap;max-width:100%;">
          <button type="button" class="btn btn-xs ${isScoped ? 'btn-primary' : 'btn-ghost'}" data-scope-project="${escapeHtml(p.id)}">
            ${isScoped ? 'Scoped' : 'Filter'}
          </button>
          ${p.htmlUrl ? `<a class="btn btn-ghost btn-xs" href="${escapeHtml(p.htmlUrl)}" target="_blank" rel="noopener" title="Open on GitHub">GitHub&nbsp;↗</a>` : ''}
          ${p.liveUrl ? `<a class="btn btn-ghost btn-xs" href="${escapeHtml(p.liveUrl)}" target="_blank" rel="noopener" title="Open Live URL">Live&nbsp;↗</a>` : ''}
          ${!compact ? `<button type="button" class="icon-btn btn-xs" data-pin-toggle="${escapeHtml(p.id)}" title="${p.pinned ? 'Unpin' : 'Pin'}" aria-label="${p.pinned ? 'Unpin project' : 'Pin project'}">${p.pinned ? '★' : '☆'}</button>` : ''}
          <button type="button" class="icon-btn btn-xs" data-edit-project="${escapeHtml(p.id)}" title="Edit project details" aria-label="Edit project details">✎</button>
        </div>
      </div>
    </article>
  `;
}

function getFilteredProjectsList(allProjects) {
  const q = state.projectFilter.query.trim().toLowerCase();
  const st = state.projectFilter.status;
  return allProjects.filter((p) => {
    const resolved = getProjectStatusMeta(p.id).key;
    if (st !== 'all' && resolved !== st) return false;
    if (q) {
      const subText = (p.subProjects || []).map((sp) => `${sp.title} ${sp.name} ${sp.repo}`).join(' ');
      const hay = `${p.title} ${p.name} ${p.repo} ${p.notes} ${(p.tags || []).join(' ')} ${p.language} ${subText}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderProjectsGridMarkup(filtered, allProjects) {
  return (
    filtered.map((p) => renderProjectCardHtml(p, false)).join('') ||
    `<div class="empty-state">${
      allProjects.length === 0
        ? 'No GitHub repositories loaded yet. Connect a GitHub PAT in Settings to sync private &amp; public repositories.'
        : 'No repositories match your filter.'
    }</div>`
  );
}

function renderProjectsView(container) {
  const allProjects = getMergedProjects();
  const st = state.projectFilter.status;
  const filtered = getFilteredProjectsList(allProjects);

  const projStatusTabs = [
    ['all', 'All', allProjects.length, ''],
    ['active', 'Active', allProjects.filter((p) => getProjectStatusMeta(p.id).key === 'active').length, PROJECT_STATUS_META.active.color],
    ['in_progress', 'In Progress', allProjects.filter((p) => getProjectStatusMeta(p.id).key === 'in_progress').length, PROJECT_STATUS_META.in_progress.color],
    ['planning', 'Planning', allProjects.filter((p) => getProjectStatusMeta(p.id).key === 'planning').length, PROJECT_STATUS_META.planning.color],
    ['hold', 'Hold', allProjects.filter((p) => getProjectStatusMeta(p.id).key === 'hold').length, PROJECT_STATUS_META.hold.color],
    ['closed', 'Closed', allProjects.filter((p) => getProjectStatusMeta(p.id).key === 'closed').length, PROJECT_STATUS_META.closed.color],
  ];
  const currentProjStatusLabel = (projStatusTabs.find(([k]) => k === st) || projStatusTabs[0])[1];

  container.innerHTML = `
    <h2 class="mobile-view-title">Projects</h2>
    <div class="toolbar-row">
      <div class="pill-tabs">
        <button type="button" class="pill-tab ${st !== 'all' ? 'active' : ''}" id="projStatusFilterBtn" aria-haspopup="menu" aria-expanded="false">
          Status: ${escapeHtml(currentProjStatusLabel)}&nbsp;<span aria-hidden="true">▾</span>
        </button>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <input type="search" id="projectSearchInput" class="glass-input" style="width:210px;" placeholder="Search repositories&hellip;" aria-label="Search repositories" autocomplete="off" autocorrect="off" spellcheck="false" value="${escapeHtml(
          state.projectFilter.query
        )}" />
        <button type="button" class="btn btn-ghost btn-sm" id="projectsSyncRulesBtn" title="Sync Global Rules from ai-conversations-UI into active repos (preserves project-specific rules; hard-skips TapDeck &amp; Life_DashBoard)">Sync Rules</button>
        <button type="button" class="btn btn-primary btn-sm" id="projectsNewBtn">+&nbsp;New Project</button>
      </div>
    </div>
    <div class="projects-grid" id="projectsGridHost">
      ${renderProjectsGridMarkup(filtered, allProjects)}
    </div>
  `;

  const gridHost = container.querySelector('#projectsGridHost');

  container.querySelector('#projStatusFilterBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopoverMenu({
      anchorEl: e.currentTarget,
      title: 'Filter by Status',
      items: projStatusTabs.map(([val, label, cnt, dotColor]) => ({
        value: val,
        label,
        meta: cnt,
        dotColor,
      })),
      currentValue: st,
      width: 210,
      onSelect: (val) => {
        state.projectFilter.status = val;
        renderProjectsView(container);
      },
    });
  });

  // Update ONLY the projects grid so search input focus & mobile keyboard are never lost while typing
  container.querySelector('#projectSearchInput')?.addEventListener('input', (e) => {
    state.projectFilter.query = e.target.value;
    if (!gridHost) return;
    const latestAll = getMergedProjects();
    const nextFiltered = getFilteredProjectsList(latestAll);
    gridHost.innerHTML = renderProjectsGridMarkup(nextFiltered, latestAll);
    bindProjectCardEvents(gridHost);
  });

  container.querySelector('#projectsSyncRulesBtn')?.addEventListener('click', (e) => {
    handleSyncGlobalRulesClick(e.currentTarget);
  });

  container.querySelector('#projectsNewBtn')?.addEventListener('click', () => openNewProjectModal());

  bindProjectCardEvents(gridHost || container);
}

async function handleSyncGlobalRulesClick(btnEl) {
  if (!state.settings.token) {
    toast('Add your GitHub PAT in Settings first to sync Global Rules.', 'err');
    openSettingsModal('github');
    return;
  }
  if (btnEl?.disabled) return;
  const origLabel = btnEl ? btnEl.textContent : 'Sync Rules';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Syncing…';
  }
  try {
    const cfg = getAiRepoConfig();
    const extraExcluded = String(state.settings.protectedRepos || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await syncGlobalRulesToActiveRepos({
      projects: state.projectsDoc?.projects || [],
      liveRepos: state.liveRepos || [],
      extraExcluded,
      aiOwner: cfg.owner,
      aiRepo: cfg.repo,
      aiBranch: cfg.branch,
      token: state.settings.token,
      onProgress: ({ current, total }) => {
        if (btnEl) btnEl.textContent = `Syncing (${current}/${total})…`;
      },
    });
    const parts = [];
    if (res.updated.length) parts.push(`${res.updated.length} updated`);
    if (res.unchanged.length) parts.push(`${res.unchanged.length} up to date`);
    if (res.skipped.length) parts.push(`${res.skipped.length} skipped`);
    if (res.errors.length) parts.push(`${res.errors.length} failed`);
    const summary = parts.join(', ') || 'no active repos found';
    if (res.errors.length) {
      const firstErr = res.errors[0];
      toast(`Global Rules sync: ${summary} (${firstErr.repo}: ${firstErr.message})`, 'err');
    } else {
      toast(`Global Rules synced: ${summary}.`);
    }
  } catch (err) {
    toast(`Global Rules sync failed: ${err.message || err}`, 'err');
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = origLabel;
    }
  }
}

function bindProjectCardEvents(container) {
  container.querySelectorAll('[data-open-project-menu]').forEach((cardEl) => {
    cardEl.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      e.stopPropagation();
      openProjectDestinationMenu(cardEl, cardEl.dataset.openProjectMenu);
    });
  });

  container.querySelectorAll('[data-open-project-tasks]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectInTasksFolder(btn.dataset.openProjectTasks);
    });
  });

  container.querySelectorAll('[data-open-project-chats]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectInChats(btn.dataset.openProjectChats);
    });
  });

  container.querySelectorAll('[data-change-proj-status]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectStatusMenu(btn, btn.dataset.changeProjStatus);
    });
  });

  container.querySelectorAll('[data-scope-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.scopeProject;
      state.scopeProjectId = state.scopeProjectId === id ? '' : id;
      renderAll();
    });
  });

  container.querySelectorAll('[data-edit-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const p = getMergedProjects().find((x) => x.id === btn.dataset.editProject);
      if (p) openProjectModal(p);
    });
  });

  container.querySelectorAll('[data-pin-toggle]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.pinToggle;
      const merged = getMergedProjects().find((x) => x.id === id);
      if (!merged) return;
      upsertProjectEntry({ ...merged, status: merged.rawStatus || merged.status, pinned: !merged.pinned });
      await saveProjects(`${merged.pinned ? 'Unpin' : 'Pin'} project ${merged.name}`);
      renderAll();
    });
  });

  container.querySelectorAll('[data-deploy-reload-self]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      forceReloadFreshBuild();
    });
  });
}

function upsertProjectEntry(projectObj) {
  const clean = {
    id: projectObj.id || projectObj.name,
    name: projectObj.name,
    title: projectObj.title || projectObj.name,
    repo: projectObj.repo || `${state.settings.githubUsername || state.settings.owner}/${projectObj.name}`,
    status: projectObj.status || 'active',
    pinned: Boolean(projectObj.pinned),
    category: projectObj.category || 'work',
    language: projectObj.language || '',
    liveUrl: projectObj.liveUrl || '',
    notes: projectObj.notes || '',
    tags: Array.isArray(projectObj.tags) ? projectObj.tags : [],
    ...(projectObj.parentProject ? { parentProject: String(projectObj.parentProject).trim() } : {}),
    ...(projectObj.protected !== undefined ? { protected: Boolean(projectObj.protected) } : {}),
    ...(projectObj.syncGlobalRules !== undefined ? { syncGlobalRules: Boolean(projectObj.syncGlobalRules) } : {}),
  };
  const list = state.projectsDoc.projects || [];
  const idx = list.findIndex((p) => (p.id || p.name).toLowerCase() === clean.id.toLowerCase());
  if (idx >= 0) list[idx] = clean;
  else list.push(clean);
  state.projectsDoc.projects = list;
}

// ============================================================================
// View 3: Work Tasks & Ideas
// ============================================================================
function getTaskStatusKey(t) {
  if (t.done || t.status === 'done' || t.status === 'closed') return 'closed';
  if (t.onHold || t.status === 'hold') return 'hold';
  if (t.status === 'in_progress') return 'in_progress';
  if (t.kind === 'idea' || t.status === 'idea') return 'idea';
  return 'todo';
}

function getTaskStatusLabel(key) {
  return { todo: 'To Do', in_progress: 'In Progress', idea: 'Ideas', hold: 'Hold', closed: 'Closed' }[key] || 'To Do';
}

function pushSortColumn(stack, col) {
  if (stack.length > 0 && stack[0].col === col) {
    stack[0].dir = stack[0].dir === 'asc' ? 'desc' : 'asc';
    return stack;
  }
  const rest = stack.filter((s) => s.col !== col);
  return [{ col, dir: 'asc' }, ...rest];
}

// ============================================================================
// Type-Aware Table Sorting & Per-Column Filtering Engine
// ============================================================================
const COLUMN_FILTER_OPS = {
  text: [
    { id: 'contains', sym: '⊃', label: '⊃ Includes' },
    { id: 'starts_with', sym: 'A*', label: 'A* Starts with' },
    { id: 'ends_with', sym: '*Z', label: '*Z Ends with' },
    { id: 'equals', sym: '=', label: '= Equals' },
    { id: 'not_equals', sym: '≠', label: '≠ Not equal' },
    { id: 'not_contains', sym: '⊅', label: '⊅ Does not include' },
    { id: 'empty', sym: '∅', label: '∅ Is empty' },
    { id: 'not_empty', sym: '•', label: '• Is not empty' },
  ],
  number: [
    { id: 'eq', sym: '=', label: '= Equals' },
    { id: 'neq', sym: '≠', label: '≠ Not equal' },
    { id: 'gt', sym: '>', label: '> Bigger than' },
    { id: 'gte', sym: '≥', label: '≥ Bigger or equal' },
    { id: 'lt', sym: '<', label: '< Smaller than' },
    { id: 'lte', sym: '≤', label: '≤ Smaller or equal' },
    { id: 'between', sym: '↔', label: '↔ Between (a-b)' },
  ],
  date: [
    { id: 'contains', sym: '⊃', label: '⊃ Matches' },
    { id: 'on', sym: '=', label: '= On date' },
    { id: 'before', sym: '<', label: '< Before date' },
    { id: 'on_or_before', sym: '≤', label: '≤ On or before' },
    { id: 'after', sym: '>', label: '> After date' },
    { id: 'on_or_after', sym: '≥', label: '≥ On or after' },
    { id: 'between', sym: '↔', label: '↔ Range (a..b)' },
    { id: 'empty', sym: '∅', label: '∅ No date' },
    { id: 'not_empty', sym: '•', label: '• Has date' },
  ],
  select: [
    { id: 'contains', sym: '⊃', label: '⊃ Includes' },
    { id: 'equals', sym: '=', label: '= Is' },
    { id: 'not_equals', sym: '≠', label: '≠ Is not' },
    { id: 'not_contains', sym: '⊅', label: '⊅ Excludes' },
    { id: 'starts_with', sym: 'A*', label: 'A* Starts with' },
  ],
  priority: [
    { id: 'contains', sym: '⊃', label: '⊃ Includes' },
    { id: 'equals', sym: '=', label: '= Is' },
    { id: 'not_equals', sym: '≠', label: '≠ Is not' },
    { id: 'gt', sym: '>', label: '> Higher than' },
    { id: 'gte', sym: '≥', label: '≥ At least' },
    { id: 'lt', sym: '<', label: '< Lower than' },
    { id: 'lte', sym: '≤', label: '≤ At most' },
  ],
  tags: [
    { id: 'contains', sym: '⊃', label: '⊃ Includes' },
    { id: 'has_tag', sym: '#', label: '# Exact tag' },
    { id: 'starts_with', sym: 'A*', label: 'A* Tag starts with' },
    { id: 'ends_with', sym: '*Z', label: '*Z Tag ends with' },
    { id: 'not_contains', sym: '⊅', label: '⊅ Excludes' },
    { id: 'count_gt', sym: '#>', label: '#> More tags than' },
    { id: 'count_lt', sym: '#<', label: '#< Fewer tags than' },
    { id: 'empty', sym: '∅', label: '∅ No tags' },
    { id: 'not_empty', sym: '•', label: '• Has tags' },
  ],
  boolean: [
    { id: 'match', sym: '?', label: '? Match (yes/no)' },
    { id: 'is_true', sym: '✓', label: '✓ Done (True)' },
    { id: 'is_false', sym: '☐', label: '☐ Open (False)' },
  ],
};

const UNARY_FILTER_OPS = new Set(['empty', 'not_empty', 'is_true', 'is_false']);

const ENUM_META = {
  priority: {
    ranks: { none: 0, low: 1, medium: 2, high: 3 },
    aliases: { none: 0, n: 0, 0: 0, low: 1, l: 1, 1: 1, medium: 2, med: 2, m: 2, 2: 2, high: 3, hi: 3, h: 3, 3: 3 },
  },
  taskStatus: {
    ranks: { todo: 0, in_progress: 1, idea: 2, hold: 3, closed: 4 },
    aliases: {
      todo: 0, 'to do': 0, open: 0, 0: 0,
      in_progress: 1, 'in progress': 1, progress: 1, prog: 1, 1: 1,
      idea: 2, ideas: 2, 2: 2,
      hold: 3, paused: 3, 3: 3,
      closed: 4, done: 4, 4: 4,
    },
  },
  projectState: {
    ranks: { active: 0, in_progress: 1, planning: 2, hold: 3, closed: 4 },
    aliases: {
      active: 0, open: 0, todo: 0, 'to do': 0, 0: 0,
      in_progress: 1, 'in progress': 1, progress: 1, prog: 1, 1: 1,
      planning: 2, plan: 2, idea: 2, ideas: 2, 2: 2,
      hold: 3, paused: 3, 3: 3,
      closed: 4, done: 4, 4: 4,
    },
  },
};

const TASK_TABLE_COLUMNS = [
  { key: 'done', label: '✓', sortLabel: 'Done', type: 'boolean', placeholder: 'y/n', compact: true, thStyle: 'width:94px;' },
  { key: 'title', label: 'Task', sortLabel: 'Task', type: 'text', placeholder: 'Filter task...' },
  { key: 'project', label: 'Project', sortLabel: 'Project', type: 'text', placeholder: 'Filter...' },
  { key: 'status', label: 'Status', sortLabel: 'Status', type: 'select', enumKind: 'taskStatus', placeholder: 'Status...' },
  { key: 'priority', label: 'Priority', sortLabel: 'Priority', type: 'priority', enumKind: 'priority', placeholder: 'low/high...' },
  { key: 'due', label: 'Due', sortLabel: 'Due', type: 'date', placeholder: 'YYYY-MM-DD' },
  { key: 'tags', label: 'Tags', sortLabel: 'Tags', type: 'tags', placeholder: '#tag...' },
];

const FOLDER_TABLE_COLUMNS = [
  { key: 'label', label: 'Project', sortLabel: 'Project', type: 'text', placeholder: 'Filter project...' },
  { key: 'state', label: 'State', sortLabel: 'State', type: 'select', enumKind: 'projectState', placeholder: 'State...' },
  { key: 'progress', label: 'Progress', sortLabel: 'Progress', type: 'number', placeholder: '0-100', compact: true },
  { key: 'open', label: 'Open', sortLabel: 'Open', type: 'number', placeholder: 'num', compact: true },
  { key: 'done', label: 'Done', sortLabel: 'Done', type: 'number', placeholder: 'num', compact: true },
  { key: 'high', label: 'High', sortLabel: 'High', type: 'number', placeholder: 'num', compact: true },
  { key: 'due', label: 'Next Due', sortLabel: 'Next Due', type: 'date', placeholder: 'YYYY-MM-DD' },
  { key: 'tags', label: 'Top Tags', sortLabel: 'Top Tags', type: 'tags', placeholder: '#tag...' },
];

function getDefaultFilterOp(type) {
  return (COLUMN_FILTER_OPS[type] && COLUMN_FILTER_OPS[type][0]?.id) || 'contains';
}

function getFilterStateEntry(filtersMap, colDef) {
  const saved = (filtersMap && filtersMap[colDef.key]) || {};
  const validOps = COLUMN_FILTER_OPS[colDef.type] || COLUMN_FILTER_OPS.text;
  const opValid = saved.op && validOps.some((o) => o.id === saved.op);
  return {
    op: opValid ? saved.op : getDefaultFilterOp(colDef.type),
    val: saved.val ?? '',
  };
}

function isColumnFilterActive(entry) {
  if (!entry) return false;
  if (UNARY_FILTER_OPS.has(entry.op)) return true;
  return String(entry.val || '').trim() !== '';
}

function countActiveColumnFilters(filtersMap, columns) {
  let count = 0;
  for (const col of columns) {
    if (isColumnFilterActive(getFilterStateEntry(filtersMap, col))) count += 1;
  }
  return count;
}

function normalizeDateToken(str) {
  const clean = String(str || '').trim().toLowerCase();
  if (!clean) return '';
  const now = new Date();
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (clean === 'today') return fmt(now);
  if (clean === 'tomorrow') {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return fmt(d);
  }
  if (clean === 'yesterday') {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return fmt(d);
  }
  if (/^\d{2}-\d{2}$/.test(clean)) {
    return `${now.getFullYear()}-${clean}`;
  }
  return clean;
}

function resolveEnumQueryRank(query, enumKind) {
  const meta = ENUM_META[enumKind];
  if (!meta) return null;
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  if (Object.prototype.hasOwnProperty.call(meta.aliases, q)) return meta.aliases[q];
  for (const [alias, rank] of Object.entries(meta.aliases)) {
    if (alias.startsWith(q)) return rank;
  }
  return null;
}

function matchColumnFilter(rawVal, colDef, entry) {
  if (!isColumnFilterActive(entry)) return true;
  const { op, val } = entry;
  const qRaw = String(val || '').trim();
  const qLower = qRaw.toLowerCase();

  if (colDef.type === 'boolean') {
    const boolVal = Boolean(rawVal);
    if (op === 'is_true') return boolVal === true;
    if (op === 'is_false') return boolVal === false;
    if (!qLower) return true;
    if (['1', 'y', 'yes', 't', 'true', 'done', 'checked', '✓'].some((k) => k === qLower || (qLower.length >= 2 && k.startsWith(qLower)))) {
      return boolVal === true;
    }
    if (['0', 'n', 'no', 'f', 'false', 'open', 'todo', 'unchecked'].some((k) => k === qLower || (qLower.length >= 2 && k.startsWith(qLower)))) {
      return boolVal === false;
    }
    return (boolVal ? 'done true yes' : 'open false no').includes(qLower);
  }

  if (colDef.type === 'number') {
    const num = Number(rawVal);
    if (!Number.isFinite(num)) return false;
    const cleaned = qRaw.replace(/[%,\s]+/g, '');
    if (op === 'between') {
      const normalizedRange = qRaw
        .replace(/[%,]+/g, ' ')
        .replace(/(\d)\s*[-–—]\s*(?=-?\d)/g, '$1 ')
        .replace(/\.\.|\bto\b/gi, ' ');
      const nums = (normalizedRange.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
      if (!nums.length) return false;
      if (nums.length === 1) return num >= nums[0];
      const lo = Math.min(nums[0], nums[1]);
      const hi = Math.max(nums[0], nums[1]);
      return num >= lo && num <= hi;
    }
    const target = Number(cleaned);
    if (!Number.isFinite(target)) return false;
    if (op === 'eq') return num === target;
    if (op === 'neq') return num !== target;
    if (op === 'gt') return num > target;
    if (op === 'gte') return num >= target;
    if (op === 'lt') return num < target;
    if (op === 'lte') return num <= target;
    return true;
  }

  if (colDef.type === 'date') {
    const dateKey = String(rawVal?.dateKey || '').trim().slice(0, 10);
    const display = String(rawVal?.display || dateKey).trim().toLowerCase();
    if (op === 'empty') return !dateKey;
    if (op === 'not_empty') return Boolean(dateKey);
    if (op === 'contains') return display.includes(qLower);
    if (!dateKey) return false;
    if (op === 'between') {
      const parts = qRaw.split(/\s*(?:\.\.|,|\bto\b|\s+)\s*/i).map(normalizeDateToken).filter(Boolean);
      if (!parts.length) return false;
      if (parts.length === 1) return dateKey >= parts[0];
      const [a, b] = parts[0] <= parts[1] ? [parts[0], parts[1]] : [parts[1], parts[0]];
      const hiBound = b.length < 10 ? `${b}\uffff` : b;
      return dateKey >= a && dateKey <= hiBound;
    }
    const target = normalizeDateToken(qRaw);
    if (!target) return true;
    const isPartial = target.length < 10;
    if (op === 'on') return isPartial ? dateKey.startsWith(target) : dateKey === target;
    if (op === 'before') return dateKey < target;
    if (op === 'on_or_before') return isPartial ? dateKey <= `${target}\uffff` : dateKey <= target;
    if (op === 'after') return isPartial ? dateKey > `${target}\uffff` : dateKey > target;
    if (op === 'on_or_after') return dateKey >= target;
    return true;
  }

  if (colDef.type === 'select' || colDef.type === 'priority') {
    const keyL = String(rawVal?.key || '').toLowerCase();
    const labelL = String(rawVal?.label || '').toLowerCase();
    if (op === 'contains') return labelL.includes(qLower) || keyL.includes(qLower);
    if (op === 'not_contains') return !labelL.includes(qLower) && !keyL.includes(qLower);
    if (op === 'equals') return labelL === qLower || keyL === qLower;
    if (op === 'not_equals') return labelL !== qLower && keyL !== qLower;
    if (op === 'starts_with') return labelL.startsWith(qLower) || keyL.startsWith(qLower);
    if (colDef.type === 'priority' && ['gt', 'gte', 'lt', 'lte'].includes(op)) {
      const meta = ENUM_META[colDef.enumKind];
      const rowRank = meta ? meta.ranks[keyL] : null;
      const qRank = resolveEnumQueryRank(qRaw, colDef.enumKind);
      if (rowRank == null || qRank == null) return false;
      if (op === 'gt') return rowRank > qRank;
      if (op === 'gte') return rowRank >= qRank;
      if (op === 'lt') return rowRank < qRank;
      if (op === 'lte') return rowRank <= qRank;
    }
    return true;
  }

  if (colDef.type === 'tags') {
    const list = (Array.isArray(rawVal) ? rawVal : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    if (op === 'empty') return list.length === 0;
    if (op === 'not_empty') return list.length > 0;
    const qTag = qLower.replace(/^#+/, '');
    if (op === 'contains') return list.some((tg) => tg.includes(qTag)) || list.join(' ').includes(qTag);
    if (op === 'has_tag') return list.some((tg) => tg === qTag);
    if (op === 'starts_with') return list.some((tg) => tg.startsWith(qTag));
    if (op === 'ends_with') return list.some((tg) => tg.endsWith(qTag));
    if (op === 'not_contains') return !list.some((tg) => tg.includes(qTag));
    if (op === 'count_gt') {
      const n = Number(qTag);
      return Number.isFinite(n) && list.length > n;
    }
    if (op === 'count_lt') {
      const n = Number(qTag);
      return Number.isFinite(n) && list.length < n;
    }
    return true;
  }

  // Default: text
  const str = String(rawVal ?? '').trim();
  const strL = str.toLowerCase();
  if (op === 'empty') return str.length === 0;
  if (op === 'not_empty') return str.length > 0;
  if (op === 'contains') return strL.includes(qLower);
  if (op === 'not_contains') return !strL.includes(qLower);
  if (op === 'starts_with') return strL.startsWith(qLower);
  if (op === 'ends_with') return strL.endsWith(qLower);
  if (op === 'equals') return strL === qLower;
  if (op === 'not_equals') return strL !== qLower;
  return true;
}

function getTaskColumnRawValue(t, colKey) {
  if (colKey === 'done') return Boolean(t.done);
  if (colKey === 'title') return String(t.title || '');
  if (colKey === 'project') return String(t.projectId || '');
  if (colKey === 'status') {
    const stKey = getTaskStatusKey(t);
    return { key: stKey, label: getTaskStatusLabel(stKey) };
  }
  if (colKey === 'priority') {
    const p = String(t.priority || 'none').toLowerCase();
    return { key: p, label: p };
  }
  if (colKey === 'due') return { dateKey: String(t.dateKey || ''), display: formatDue(t) };
  if (colKey === 'tags') return Array.isArray(t.tags) ? t.tags : [];
  return '';
}

function getFolderColumnRawValue(s, colKey) {
  if (colKey === 'label') return String(s.label || '');
  if (colKey === 'state') return { key: s.stateKey, label: s.stateLabel };
  if (colKey === 'progress') return Number(s.completionPct) || 0;
  if (colKey === 'open') return Number(s.openCount) || 0;
  if (colKey === 'done') return Number(s.doneCount) || 0;
  if (colKey === 'high') return Number(s.highCount) || 0;
  if (colKey === 'due') return { dateKey: String(s.nextDue || ''), display: String(s.nextDue || '') };
  if (colKey === 'tags') return Array.isArray(s.topTags) ? s.topTags : [];
  return '';
}

function applyTaskColumnFilters(items) {
  const filters = state.taskFilter.tableFilters || {};
  const activeCols = TASK_TABLE_COLUMNS.filter((c) => isColumnFilterActive(getFilterStateEntry(filters, c)));
  if (!activeCols.length) return items;
  return items.filter((t) =>
    activeCols.every((c) => matchColumnFilter(getTaskColumnRawValue(t, c.key), c, getFilterStateEntry(filters, c)))
  );
}

function applyFolderColumnFilters(statsList) {
  const filters = state.taskFilter.folderTableFilters || {};
  const activeCols = FOLDER_TABLE_COLUMNS.filter((c) => isColumnFilterActive(getFilterStateEntry(filters, c)));
  if (!activeCols.length) return statsList;
  return statsList.filter((s) =>
    activeCols.every((c) => matchColumnFilter(getFolderColumnRawValue(s, c.key), c, getFilterStateEntry(filters, c)))
  );
}

function renderColumnFilterRowHtml(columns, filtersMap, kind) {
  return `
    <tr class="table-filter-row">
      ${columns
        .map((col) => {
          const entry = getFilterStateEntry(filtersMap, col);
          const ops = COLUMN_FILTER_OPS[col.type] || COLUMN_FILTER_OPS.text;
          const active = isColumnFilterActive(entry);
          const isUnary = UNARY_FILTER_OPS.has(entry.op);
          const selectedOpObj = ops.find((o) => o.id === entry.op) || ops[0];
          return `
            <th>
              <div class="col-filter-box ${col.compact ? 'compact' : ''} ${active ? 'active' : ''}" data-filter-box="${escapeHtml(kind)}:${escapeHtml(col.key)}">
                <input
                  type="text"
                  class="col-filter-input"
                  data-col-filter-input="${escapeHtml(col.key)}"
                  data-filter-kind="${escapeHtml(kind)}"
                  value="${escapeHtml(entry.val)}"
                  placeholder="${escapeHtml(isUnary ? selectedOpObj.label : col.placeholder)}"
                  aria-label="Filter ${escapeHtml(col.sortLabel)}"
                  ${isUnary ? 'disabled' : ''}
                />
                <button
                  type="button"
                  class="col-filter-op-btn"
                  data-col-filter-op-btn="${escapeHtml(col.key)}"
                  data-filter-kind="${escapeHtml(kind)}"
                  aria-haspopup="menu"
                  aria-expanded="false"
                  title="Filter type (${escapeHtml(col.type)}): ${escapeHtml(selectedOpObj.label)}"
                  aria-label="${escapeHtml(col.sortLabel)} filter type: ${escapeHtml(selectedOpObj.label)}"
                >${escapeHtml(selectedOpObj.sym || '⊃')}</button>
              </div>
            </th>`;
        })
        .join('')}
      <th></th>
    </tr>
  `;
}

function compareTasksByCol(a, b, col) {
  if (col === 'done') return (a.done ? 1 : 0) - (b.done ? 1 : 0);
  if (col === 'title') {
    return String(a.title || '').localeCompare(String(b.title || ''), undefined, { numeric: true, sensitivity: 'base' });
  }
  if (col === 'project') {
    const pa = String(a.projectId || '').trim();
    const pb = String(b.projectId || '').trim();
    if (!pa && pb) return 1;
    if (pa && !pb) return -1;
    return pa.localeCompare(pb, undefined, { numeric: true, sensitivity: 'base' });
  }
  if (col === 'status') {
    const order = ENUM_META.taskStatus.ranks;
    return (order[getTaskStatusKey(a)] ?? 9) - (order[getTaskStatusKey(b)] ?? 9);
  }
  if (col === 'priority') {
    const order = ENUM_META.priority.ranks;
    return (order[String(a.priority || 'none').toLowerCase()] ?? 0) - (order[String(b.priority || 'none').toLowerCase()] ?? 0);
  }
  if (col === 'due') {
    const da = a.dateKey ? `${a.dateKey}T${String(Math.floor(Number(a.dueHour ?? 23))).padStart(2, '0')}:${String(Math.round(((Number(a.dueHour ?? 23) % 1) * 60))).padStart(2, '0')}` : '';
    const db = b.dateKey ? `${b.dateKey}T${String(Math.floor(Number(b.dueHour ?? 23))).padStart(2, '0')}:${String(Math.round(((Number(b.dueHour ?? 23) % 1) * 60))).padStart(2, '0')}` : '';
    if (!da && db) return 1;
    if (da && !db) return -1;
    return da.localeCompare(db);
  }
  if (col === 'tags') {
    const ta = [...(a.tags || [])].map((x) => String(x).toLowerCase()).sort().join(', ');
    const tb = [...(b.tags || [])].map((x) => String(x).toLowerCase()).sort().join(', ');
    if (!ta && tb) return 1;
    if (ta && !tb) return -1;
    return ta.localeCompare(tb, undefined, { numeric: true, sensitivity: 'base' });
  }
  return 0;
}

function compareFoldersByCol(a, b, col) {
  if (col === 'label') return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' });
  if (col === 'state') {
    const order = ENUM_META.projectState.ranks;
    return (order[a.stateKey] ?? 9) - (order[b.stateKey] ?? 9);
  }
  if (col === 'progress') return (Number(a.completionPct) || 0) - (Number(b.completionPct) || 0);
  if (col === 'open') return (Number(a.openCount) || 0) - (Number(b.openCount) || 0);
  if (col === 'done') return (Number(a.doneCount) || 0) - (Number(b.doneCount) || 0);
  if (col === 'high') return (Number(a.highCount) || 0) - (Number(b.highCount) || 0);
  if (col === 'due') {
    if (!a.nextDue && b.nextDue) return 1;
    if (a.nextDue && !b.nextDue) return -1;
    return a.nextDue.localeCompare(b.nextDue);
  }
  if (col === 'tags') {
    const ta = [...(a.topTags || [])].map((x) => String(x).toLowerCase()).sort().join(', ');
    const tb = [...(b.topTags || [])].map((x) => String(x).toLowerCase()).sort().join(', ');
    if (!ta && tb) return 1;
    if (ta && !tb) return -1;
    return ta.localeCompare(tb, undefined, { numeric: true, sensitivity: 'base' });
  }
  return 0;
}

function sortWithStack(items, stack, comparator) {
  if (!stack || !stack.length) return items;
  return [...items].sort((a, b) => {
    for (const rule of stack) {
      const cmp = comparator(a, b, rule.col);
      if (cmp !== 0) return rule.dir === 'desc' ? -cmp : cmp;
    }
    return 0;
  });
}

function renderSortableTh(col, label, stack, attrName = 'data-sort-col', extraStyle = '', colType = '') {
  const idx = stack.findIndex((s) => s.col === col);
  const active = idx >= 0;
  const arrow = active ? (stack[idx].dir === 'asc' ? '↑' : '↓') : '';
  const ariaSort = active ? (stack[idx].dir === 'asc' ? 'ascending' : 'descending') : 'none';
  const rankBadge = active
    ? `<span class="sort-rank-badge ${idx > 0 ? 'secondary' : ''}" aria-hidden="true">${arrow}${idx + 1}</span>`
    : '';
  const typeHint = colType ? ` (${colType})` : '';
  const numClass = colType === 'number' && col !== 'progress' ? ' num-col' : '';
  return `<th class="sortable-th${numClass} ${active ? 'is-sorted' : ''}" tabindex="0" aria-sort="${ariaSort}" ${attrName}="${escapeHtml(col)}" title="Double-click (or press Enter) to sort by ${escapeHtml(label)}${typeHint}"${extraStyle ? ` style="${extraStyle}"` : ''}>${escapeHtml(label)}${rankBadge}</th>`;
}

function renderTableStatusStripInner(stack, columns, activeFilterCount, kind) {
  const labelsMap = Object.fromEntries(columns.map((c) => [c.key, c.sortLabel || c.label]));
  const parts = [];
  if (stack.length) {
    const summary = stack
      .map((s, i) => `<strong>${i + 1}. ${escapeHtml(labelsMap[s.col] || s.col)} ${s.dir === 'asc' ? '↑' : '↓'}</strong>`)
      .join(' → ');
    parts.push(`Sorted by: ${summary}`);
  }
  if (activeFilterCount > 0) {
    parts.push(`<strong>${activeFilterCount} column filter${activeFilterCount === 1 ? '' : 's'} active</strong>`);
  }
  const textHtml = parts.length
    ? parts.join(' · ')
    : 'Tip: Double-click any column header to sort · Type under any header to filter.';
  const buttons = [];
  if (activeFilterCount > 0) {
    buttons.push(`<button type="button" class="btn btn-ghost btn-xs" data-clear-filters="${escapeHtml(kind)}">Reset filters</button>`);
  }
  if (stack.length > 0) {
    buttons.push(`<button type="button" class="btn btn-ghost btn-xs" data-clear-sort="${escapeHtml(kind)}">Reset sort</button>`);
  }
  return `<span>${textHtml}</span>${buttons.length ? `<span class="table-bar-actions">${buttons.join('')}</span>` : ''}`;
}

function renderSortStatusStrip(stack, columns, activeFilterCount, kind) {
  return `<div class="table-sort-bar" data-table-status="${escapeHtml(kind)}">${renderTableStatusStripInner(stack, columns, activeFilterCount, kind)}</div>`;
}

function renderTaskRowHtml(t) {
  const rtl = isRtlText(t.title) ? ' dir="rtl"' : '';
  const dueStr = formatDue(t);
  const overdue = isOverdue(t);
  const prioClass = t.priority && t.priority !== 'none' ? `prio-${t.priority}` : '';
  const stKey = getTaskStatusKey(t);
  const metaChunks = [];
  if (stKey === 'idea') metaChunks.push('<span class="task-kind-tag idea">Idea</span>');
  else if (stKey === 'hold') metaChunks.push('<span class="task-kind-tag" style="color:var(--amber);">Hold</span>');
  else if (stKey === 'in_progress') metaChunks.push('<span class="task-kind-tag" style="color:var(--accent);">In progress</span>');
  if (t.projectId) {
    const pMeta = getProjectStatusMeta(t.projectId);
    metaChunks.push(
      `<span style="display:inline-flex;align-items:center;gap:5px;"><span class="lang-dot" style="background:${pMeta.color};width:6px;height:6px;" title="Project status: ${escapeHtml(pMeta.label)}"></span>${escapeHtml(t.projectId)}</span>`
    );
  }
  if (dueStr) metaChunks.push(`<span class="task-due ${overdue ? 'overdue' : ''}">${escapeHtml(dueStr)}${overdue ? ' · overdue' : ''}</span>`);
  if ((t.tags || []).length) metaChunks.push(`<span>${t.tags.map((tg) => `#${escapeHtml(tg)}`).join(' ')}</span>`);

  return `
    <div class="task-row ${t.done ? 'is-done' : ''}" data-task-id="${escapeHtml(t.id)}">
      <button class="task-check ${t.done ? 'checked' : ''}" data-toggle-task="${escapeHtml(t.id)}" aria-label="Toggle done">
        ${t.done ? '✓' : ''}
      </button>
      <span class="prio-dot ${prioClass}" title="Priority: ${escapeHtml(t.priority || 'none')}"></span>
      <div class="task-body" data-edit-task="${escapeHtml(t.id)}">
        <div class="task-title"${rtl}>${escapeHtml(t.title)}</div>
        ${metaChunks.length ? `<div class="task-meta">${metaChunks.join('<span class="task-meta-sep">·</span>')}</div>` : ''}
      </div>
      <div class="task-row-actions">
        <button class="icon-btn btn-xs" data-push-td="${escapeHtml(t.id)}" title="Push to TapDeck" aria-label="Push to TapDeck">↗</button>
        <button class="icon-btn btn-xs" data-edit-task="${escapeHtml(t.id)}" title="Edit" aria-label="Edit">✎</button>
        <button class="icon-btn btn-xs danger-icon" data-delete-task="${escapeHtml(t.id)}" title="Delete" aria-label="Delete">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
            <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
          </svg>
        </button>
      </div>
    </div>
  `;
}

function renderTaskCardHtml(t, dragSourceGroup = '') {
  const rtl = isRtlText(t.title) ? ' dir="rtl"' : '';
  const dueStr = formatDue(t);
  const overdue = isOverdue(t);
  const prioClass = t.priority && t.priority !== 'none' ? `prio-${t.priority}` : '';
  const stKey = getTaskStatusKey(t);
  const pMeta = t.projectId ? getProjectStatusMeta(t.projectId) : null;
  const isBoardCard = Boolean(dragSourceGroup);

  return `
    <article class="task-card ${t.done ? 'is-done' : ''}" data-task-id="${escapeHtml(t.id)}"${isBoardCard ? ` draggable="true" data-drag-kind="task" data-drag-id="${escapeHtml(t.id)}" data-drag-from="${escapeHtml(dragSourceGroup)}"` : ''}>
      <div class="task-card-top">
        <button type="button" class="task-check ${t.done ? 'checked' : ''}" data-toggle-task="${escapeHtml(t.id)}" aria-label="Toggle done">
          ${t.done ? '✓' : ''}
        </button>
        <div class="task-body" data-edit-task="${escapeHtml(t.id)}">
          <div class="task-title"${rtl}>${escapeHtml(t.title)}</div>
        </div>
        <span class="prio-dot ${prioClass}" style="margin-top:6px;" title="Priority: ${escapeHtml(t.priority || 'none')}" aria-hidden="true"></span>
      </div>
      ${t.notes ? `<p class="task-card-notes">${escapeHtml(t.notes)}</p>` : ''}
      <div class="task-meta">
        ${t.kind === 'idea' ? '<span class="task-kind-tag idea">Idea</span>' : ''}
        ${
          t.projectId
            ? `<span class="badge"><span class="lang-dot" style="background:${pMeta.color};width:6px;height:6px;" aria-hidden="true"></span>${escapeHtml(t.projectId)}</span>`
            : ''
        }
        ${dueStr ? `<span class="task-due ${overdue ? 'overdue' : ''}">${escapeHtml(dueStr)}</span>` : ''}
        ${(t.tags || []).map((tg) => `<span class="muted-chip">#${escapeHtml(tg)}</span>`).join('')}
      </div>
      <div class="task-card-foot">
        <button type="button" class="badge badge-clickable state-${stKey === 'idea' ? 'ideas' : stKey}" data-inline-cell="status" data-task-id="${escapeHtml(t.id)}" aria-haspopup="menu" aria-expanded="false" title="Move status">
          <span>${escapeHtml(getTaskStatusLabel(stKey))}</span>
          <span class="badge-caret" aria-hidden="true">▾</span>
        </button>
        <div class="task-row-actions" style="opacity:1;">
          <button type="button" class="icon-btn btn-xs" data-push-td="${escapeHtml(t.id)}" title="Push to TapDeck" aria-label="Push to TapDeck">↗</button>
          <button type="button" class="icon-btn btn-xs" data-edit-task="${escapeHtml(t.id)}" title="Edit" aria-label="Edit task">✎</button>
          <button type="button" class="icon-btn btn-xs danger-icon" data-delete-task="${escapeHtml(t.id)}" title="Delete" aria-label="Delete task">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
              <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
            </svg>
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderTaskTableRowsHtml(items) {
  const stack = state.taskFilter.tableSortStack || [];
  const filtered = applyTaskColumnFilters(items);
  const sorted = sortWithStack(filtered, stack, compareTasksByCol);
  if (!sorted.length) {
    return `<tr><td colspan="${TASK_TABLE_COLUMNS.length + 1}" class="table-empty-cell"><div class="table-empty-inner"><span>No tasks match the active column filters.</span><button type="button" class="btn btn-xs" data-clear-filters="task">Reset column filters</button></div></td></tr>`;
  }
  return sorted
    .map((t) => {
      const rtl = isRtlText(t.title) ? ' dir="rtl"' : '';
      const dueStr = formatDue(t);
      const overdue = isOverdue(t);
      const prioClass = t.priority && t.priority !== 'none' ? `prio-${t.priority}` : '';
      const stKey = getTaskStatusKey(t);
      const pMeta = t.projectId ? getProjectStatusMeta(t.projectId) : null;
      return `
        <tr class="${t.done ? 'is-done' : ''}">
          <td>
            <button class="task-check ${t.done ? 'checked' : ''}" data-toggle-task="${escapeHtml(t.id)}" aria-label="Toggle done">${t.done ? '✓' : ''}</button>
          </td>
          <td class="task-body" data-edit-task="${escapeHtml(t.id)}">
            <div class="task-title"${rtl}>${escapeHtml(t.title)}</div>
          </td>
          <td>
            <button type="button" class="inline-cell-btn" data-inline-cell="project" data-task-id="${escapeHtml(t.id)}" aria-haspopup="menu" aria-expanded="false" title="Change project">
              ${
                t.projectId
                  ? `<span class="badge"><span class="lang-dot" style="background:${pMeta.color};width:6px;height:6px;" aria-hidden="true"></span>${escapeHtml(t.projectId)}</span>`
                  : '<span style="color:var(--text-muted);">—</span>'
              }
            </button>
          </td>
          <td>
            <button type="button" class="badge badge-clickable state-${stKey === 'idea' ? 'ideas' : stKey}" data-inline-cell="status" data-task-id="${escapeHtml(t.id)}" aria-haspopup="menu" aria-expanded="false" title="Change status">
              <span>${escapeHtml(getTaskStatusLabel(stKey))}</span>
              <span class="badge-caret" aria-hidden="true">▾</span>
            </button>
          </td>
          <td>
            <button type="button" class="inline-cell-btn" data-inline-cell="priority" data-task-id="${escapeHtml(t.id)}" aria-haspopup="menu" aria-expanded="false" title="Change priority">
              <span style="display:inline-flex;align-items:center;gap:6px;text-transform:capitalize;color:var(--text-secondary);"><span class="prio-dot ${prioClass}" aria-hidden="true"></span>${escapeHtml(t.priority || 'none')}</span>
            </button>
          </td>
          <td>
            <button type="button" class="inline-cell-btn" data-inline-cell="due" data-task-id="${escapeHtml(t.id)}" aria-haspopup="dialog" aria-expanded="false" title="Change due date">
              ${dueStr ? `<span class="task-due ${overdue ? 'overdue' : ''}">${escapeHtml(dueStr)}</span>` : '<span style="color:var(--text-muted);">—</span>'}
            </button>
          </td>
          <td>
            <button type="button" class="inline-cell-btn" data-inline-cell="tags" data-task-id="${escapeHtml(t.id)}" title="Edit tags">
              ${(t.tags || []).length ? t.tags.map((tg) => `<span class="muted-chip" style="margin-right:3px;">#${escapeHtml(tg)}</span>`).join('') : '<span style="color:var(--text-muted);">—</span>'}
            </button>
          </td>
          <td style="text-align:right;">
            <div class="task-row-actions" style="justify-content:flex-end;opacity:1;">
              <button type="button" class="icon-btn btn-xs" data-push-td="${escapeHtml(t.id)}" title="Push to TapDeck" aria-label="Push to TapDeck">↗</button>
              <button type="button" class="icon-btn btn-xs" data-edit-task="${escapeHtml(t.id)}" title="Edit" aria-label="Edit task">✎</button>
              <button type="button" class="icon-btn btn-xs danger-icon" data-delete-task="${escapeHtml(t.id)}" title="Delete" aria-label="Delete task">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <polyline points="3 6 5 6 21 6"></polyline>
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                  <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
                </svg>
              </button>
            </div>
          </td>
        </tr>`;
    })
    .join('');
}

function renderTaskTableHtml(items, groupKey = 'all') {
  if (!items.length) return '<div class="empty-state">No tasks match these filters.</div>';
  const stack = state.taskFilter.tableSortStack || [];
  const filters = state.taskFilter.tableFilters || {};
  const activeCount = countActiveColumnFilters(filters, TASK_TABLE_COLUMNS);

  return `
    ${renderSortStatusStrip(stack, TASK_TABLE_COLUMNS, activeCount, 'task')}
    <div class="task-table-wrap">
      <table class="task-table" data-table-kind="task">
        <thead>
          <tr>
            ${TASK_TABLE_COLUMNS.map((c) => renderSortableTh(c.key, c.label, stack, 'data-sort-col', c.thStyle || '', c.type)).join('')}
            <th style="text-align:right;">Actions</th>
          </tr>
          ${renderColumnFilterRowHtml(TASK_TABLE_COLUMNS, filters, 'task')}
        </thead>
        <tbody data-task-tbody="${escapeHtml(groupKey)}">
          ${renderTaskTableRowsHtml(items)}
        </tbody>
      </table>
    </div>
  `;
}

function buildTaskGroups(items, groupBy) {
  if (groupBy === 'tag') {
    const groups = new Map();
    const untagged = [];
    for (const t of items) {
      const tags = Array.isArray(t.tags) ? t.tags.filter(Boolean) : [];
      if (!tags.length) {
        untagged.push(t);
      } else {
        for (const tag of tags) {
          const key = `tag:${tag.toLowerCase()}`;
          if (!groups.has(key)) groups.set(key, { key, label: `#${tag}`, items: [] });
          groups.get(key).items.push(t);
        }
      }
    }
    const ordered = Array.from(groups.values()).sort((a, b) => a.label.localeCompare(b.label));
    if (untagged.length) ordered.push({ key: 'tag:__untagged', label: 'Untagged', items: untagged });
    return ordered;
  }

  if (groupBy === 'project') {
    const groups = new Map();
    for (const t of items) {
      const label = t.projectId || 'Unassigned';
      const key = `proj:${label.toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, { key, label, items: [], statusMeta: getProjectStatusMeta(label) });
      groups.get(key).items.push(t);
    }
    return Array.from(groups.values()).sort((a, b) => a.label.localeCompare(b.label));
  }

  // 5-column Kanban Board: To Do / In Progress / Ideas / Hold / Closed
  const cols = [
    { key: 'st:todo', label: 'To Do', items: [] },
    { key: 'st:in_progress', label: 'In Progress', items: [] },
    { key: 'st:idea', label: 'Ideas', items: [] },
    { key: 'st:hold', label: 'Hold', items: [] },
    { key: 'st:closed', label: 'Closed', items: [] },
  ];
  const byKey = new Map(cols.map((c) => [c.key, c]));
  for (const t of items) {
    const st = getTaskStatusKey(t);
    byKey.get(`st:${st}`).items.push(t);
  }
  return cols;
}

function renderItemsInLayout(items, layout, groupKey = 'all') {
  if (!items.length) return '<div class="empty-state">No tasks match these filters.</div>';
  if (layout === 'cards') {
    return `<div class="task-cards-grid">${items.map((t) => renderTaskCardHtml(t, '')).join('')}</div>`;
  }
  if (layout === 'table') {
    return renderTaskTableHtml(items, groupKey);
  }
  return `<div class="task-list">${items.map(renderTaskRowHtml).join('')}</div>`;
}

function renderTaskBoardHtml(items, groupBy) {
  if (!items.length) return '<div class="empty-state">No tasks match these filters.</div>';
  const groups = buildTaskGroups(items, groupBy);
  const collapsed = state.taskFilter.collapsedGroups;

  return `
    <div class="task-board">
      ${groups
        .map((g) => {
          const isCollapsed = collapsed.has(g.key);
          const colStatus = g.key.startsWith('st:') ? g.key.slice(3) : g.statusMeta ? g.statusMeta.key : '';
          let dropKind = 'task-status';
          let dropValue = g.key.startsWith('st:') ? g.key.slice(3) : '';
          if (groupBy === 'project') {
            dropKind = 'task-project';
            dropValue = g.label === 'Unassigned' ? '' : g.label;
          } else if (groupBy === 'tag') {
            dropKind = 'task-tag';
            dropValue = g.key === 'tag:__untagged' ? '' : g.label.replace(/^#+/, '');
          }
          return `
          <section class="board-col ${isCollapsed ? 'is-collapsed' : ''}" data-drop-kind="${escapeHtml(dropKind)}" data-drop-value="${escapeHtml(dropValue)}"${colStatus ? ` data-col-status="${escapeHtml(colStatus)}"` : ''}>
            <button type="button" class="task-group-head" data-toggle-group="${escapeHtml(g.key)}" aria-expanded="${!isCollapsed}">
              <span class="task-group-head-left">
                <span class="group-chevron" aria-hidden="true">▾</span>
                ${g.statusMeta ? `<span class="lang-dot" style="background:${g.statusMeta.color}" title="Status: ${escapeHtml(g.statusMeta.label)}" aria-hidden="true"></span>` : ''}
                <span>${escapeHtml(g.label)}</span>
              </span>
              <span class="group-count">${g.items.length}</span>
            </button>
            ${
              isCollapsed
                ? ''
                : `<div class="board-col-cards">${
                    g.items.map((t) => renderTaskCardHtml(t, `${dropKind}:${dropValue}`)).join('') ||
                    '<div class="empty-state" style="padding:14px;">Drop task here</div>'
                  }</div>`
            }
          </section>`;
        })
        .join('')}
    </div>
  `;
}

function getFilteredSortedTasks() {
  const all = state.tasksDoc.items || [];
  const f = state.taskFilter;
  const q = String(f.query || '').trim().toLowerCase();

  const filtered = all.filter((t) => {
    if (state.scopeProjectId && !doesProjectMatch(t.projectId, state.scopeProjectId)) {
      return false;
    }
    if (f.status === 'active' && t.done) return false;
    if (f.status === 'overdue' && !isOverdue(t)) return false;
    if (f.status === 'done' && !t.done) return false;

    if (f.type === 'task' && t.kind === 'idea') return false;
    if (f.type === 'idea' && t.kind !== 'idea') return false;

    if (q) {
      const dueStr = formatDue(t);
      const hay = `${t.title} ${dueStr} ${t.dateKey || ''} ${t.projectId || ''} ${(t.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const pw = { high: 0, medium: 1, low: 2, none: 3 };
  filtered.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const oa = isOverdue(a) ? 0 : 1;
    const ob = isOverdue(b) ? 0 : 1;
    if (oa !== ob) return oa - ob;
    if ((pw[a.priority] ?? 3) !== (pw[b.priority] ?? 3)) return (pw[a.priority] ?? 3) - (pw[b.priority] ?? 3);
    return (a.dateKey || '9999').localeCompare(b.dateKey || '9999');
  });

  return filtered;
}

function getProjectColorDot(projectName) {
  return getProjectStatusMeta(projectName).color;
}

/**
 * Automatically derives project-level properties from ALL tasks belonging to that project
 * harmonized with the project's unified status (Active / In Progress / Planning / Hold / Closed).
 */
function computeProjectFolderStats(projectLabel, visibleItems) {
  const isUnassigned = !projectLabel || String(projectLabel).toLowerCase() === 'unassigned';
  const allForProject = (state.tasksDoc.items || []).filter((t) =>
    isUnassigned ? !t.projectId : doesProjectMatch(t.projectId, projectLabel)
  );
  const totalCount = allForProject.length;
  const doneCount = allForProject.filter((t) => t.done).length;
  const openTasks = allForProject.filter((t) => !t.done);
  const openCount = openTasks.length;
  const inProgressCount = openTasks.filter((t) => t.status === 'in_progress').length;
  const holdCount = openTasks.filter((t) => t.onHold || t.status === 'hold').length;
  const ideaCount = openTasks.filter((t) => t.kind === 'idea' || t.status === 'idea').length;
  const highCount = openTasks.filter((t) => t.priority === 'high').length;
  const overdueCount = openTasks.filter(isOverdue).length;
  const completionPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  const resolvedMeta = getProjectStatusMeta(projectLabel);

  const datedOpen = openTasks.filter((t) => t.dateKey).sort((a, b) => (a.dateKey || '').localeCompare(b.dateKey || ''));
  const nextDueItem = datedOpen[0] || null;
  const nextDue = nextDueItem ? formatDue(nextDueItem) : '';
  const nextDueOverdue = nextDueItem ? isOverdue(nextDueItem) : false;

  const tagCounts = new Map();
  for (const t of allForProject) {
    for (const tg of t.tags || []) {
      const clean = String(tg).trim();
      if (!clean) continue;
      tagCounts.set(clean, (tagCounts.get(clean) || 0) + 1);
    }
  }
  const topTags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([tg]) => tg);

  return {
    label: projectLabel,
    color: resolvedMeta.color,
    visibleCount: visibleItems.length,
    totalCount,
    openCount,
    doneCount,
    inProgressCount,
    holdCount,
    ideaCount,
    highCount,
    overdueCount,
    completionPct,
    stateKey: resolvedMeta.key,
    stateLabel: resolvedMeta.label,
    badgeClass: resolvedMeta.badgeClass,
    nextDue,
    nextDueOverdue,
    topTags,
  };
}

function renderFolderCardHtml(s, showBoardHint = false) {
  return `
    <div role="button" tabindex="0" class="folder-card" data-open-folder="${escapeHtml(s.label)}"${showBoardHint ? ` draggable="true" data-drag-kind="folder" data-drag-id="${escapeHtml(s.label)}"` : ''}>
      <div class="folder-card-head">
        <span class="folder-card-name">
          <span class="lang-dot" style="background:${s.color}" title="Status: ${escapeHtml(s.stateLabel)}" aria-hidden="true"></span>
          <span>${escapeHtml(s.label)}</span>
        </span>
        <button type="button" class="badge badge-clickable ${s.badgeClass}" data-change-proj-status="${escapeHtml(s.label)}" aria-haspopup="menu" aria-expanded="false" title="Change project status">
          <span>${escapeHtml(s.stateLabel)}</span>
          <span class="badge-caret" aria-hidden="true">▾</span>
        </button>
      </div>

      <div class="proj-progress-wrap">
        <div class="proj-progress-track">
          <div class="proj-progress-fill" style="width:${s.completionPct}%"></div>
        </div>
        <span class="proj-progress-pct">${s.doneCount}/${s.totalCount} · ${s.completionPct}%</span>
      </div>

      <div class="folder-card-stats">
        <span class="badge">${s.openCount} open</span>
        ${s.highCount ? `<span class="badge prio-high">${s.highCount} high</span>` : ''}
        ${s.overdueCount ? `<span class="badge prio-high">${s.overdueCount} overdue</span>` : ''}
        ${s.holdCount ? `<span class="badge badge-hold">${s.holdCount} hold</span>` : ''}
        ${s.ideaCount ? `<span class="badge kind-idea">${s.ideaCount} idea${s.ideaCount === 1 ? '' : 's'}</span>` : ''}
        ${s.nextDue ? `<span class="task-due ${s.nextDueOverdue ? 'overdue' : ''}" style="align-self:center;">📅 ${escapeHtml(s.nextDue)}</span>` : ''}
      </div>

      ${
        s.topTags.length
          ? `<div class="folder-card-stats">${s.topTags.map((tg) => `<span class="muted-chip">#${escapeHtml(tg)}</span>`).join('')}</div>`
          : ''
      }

      <div class="folder-card-foot">
        <span>${showBoardHint ? 'Drag or open board' : `${s.visibleCount} matching`}</span>
        <span class="folder-card-open">Enter&nbsp;→</span>
      </div>
    </div>
  `;
}

function renderFolderTableRowsHtml(statsList) {
  const fStack = state.taskFilter.folderTableSortStack || [];
  const filteredStats = applyFolderColumnFilters(statsList);
  const sortedStats = sortWithStack(filteredStats, fStack, compareFoldersByCol);
  if (!sortedStats.length) {
    return `<tr><td colspan="${FOLDER_TABLE_COLUMNS.length + 1}" class="table-empty-cell"><div class="table-empty-inner"><span>No projects match the active column filters.</span><button type="button" class="btn btn-xs" data-clear-filters="folder">Reset column filters</button></div></td></tr>`;
  }
  return sortedStats
    .map(
      (s) => `
    <tr class="folder-table-row" data-open-folder="${escapeHtml(s.label)}">
      <td>
        <span style="display:inline-flex;align-items:center;gap:8px;font-weight:600;color:var(--text-primary);">
          <span class="lang-dot" style="background:${s.color}" title="Status: ${escapeHtml(s.stateLabel)}" aria-hidden="true"></span>
          <span>${escapeHtml(s.label)}</span>
        </span>
      </td>
      <td>
        <button type="button" class="badge badge-clickable ${s.badgeClass}" data-change-proj-status="${escapeHtml(s.label)}" aria-haspopup="menu" aria-expanded="false" title="Change project status">
          <span>${escapeHtml(s.stateLabel)}</span>
          <span class="badge-caret" aria-hidden="true">▾</span>
        </button>
      </td>
      <td>
        <div class="proj-progress-wrap" style="min-width:120px;">
          <div class="proj-progress-track"><div class="proj-progress-fill" style="width:${s.completionPct}%"></div></div>
          <span class="proj-progress-pct">${s.completionPct}%</span>
        </div>
      </td>
      <td class="num-col" style="font-family:var(--font-mono);">${s.openCount}</td>
      <td class="num-col" style="font-family:var(--font-mono);color:var(--text-secondary);">${s.doneCount}</td>
      <td class="num-col">${s.highCount ? `<span class="badge prio-high">${s.highCount}</span>` : '<span style="color:var(--text-muted);font-family:var(--font-mono);">0</span>'}</td>
      <td>${s.nextDue ? `<span class="task-due ${s.nextDueOverdue ? 'overdue' : ''}">${escapeHtml(s.nextDue)}</span>` : '<span style="color:var(--text-muted);">—</span>'}</td>
      <td>${s.topTags.length ? s.topTags.map((tg) => `<span class="muted-chip" style="margin-right:3px;">#${escapeHtml(tg)}</span>`).join('') : '<span style="color:var(--text-muted);">—</span>'}</td>
      <td style="text-align:right;color:var(--accent);font-weight:600;white-space:nowrap;">Enter&nbsp;→</td>
    </tr>`
    )
    .join('');
}

function renderProjectFoldersOuterHtml(items, layout) {
  const groups = buildTaskGroups(items, 'project');
  if (!groups.length) return '<div class="empty-state">No projects match these filters.</div>';

  const statsList = groups.map((g) => computeProjectFolderStats(g.label, g.items));

  // 1. CARDS LAYOUT: Rich frosted-glass project cards grid
  if (layout === 'cards') {
    return `<div class="folder-cards-grid">${statsList.map((s) => renderFolderCardHtml(s, false)).join('')}</div>`;
  }

  // 2. BOARD (KANBAN) LAYOUT: 5 collapsible Kanban columns (To Do / In Progress / Ideas / Hold / Closed)
  if (layout === 'board') {
    const collapsed = state.taskFilter.collapsedGroups;
    const cols = [
      { key: 'fstate:active', label: 'To Do', stateKey: 'active' },
      { key: 'fstate:in_progress', label: 'In Progress', stateKey: 'in_progress' },
      { key: 'fstate:planning', label: 'Ideas', stateKey: 'planning' },
      { key: 'fstate:hold', label: 'Hold', stateKey: 'hold' },
      { key: 'fstate:closed', label: 'Closed', stateKey: 'closed' },
    ];
    const populated = cols.map((c) => ({ ...c, projects: statsList.filter((s) => s.stateKey === c.stateKey) }));

    return `
      <div class="task-board">
        ${populated
          .map((c) => {
            const isCollapsed = collapsed.has(c.key);
            return `
            <section class="board-col ${isCollapsed ? 'is-collapsed' : ''}" data-drop-kind="folder-status" data-drop-value="${escapeHtml(c.stateKey)}" data-col-status="${escapeHtml(c.stateKey)}">
              <button type="button" class="task-group-head" data-toggle-group="${escapeHtml(c.key)}" aria-expanded="${!isCollapsed}">
                <span class="task-group-head-left">
                  <span class="group-chevron" aria-hidden="true">▾</span>
                  <span>${escapeHtml(c.label)}</span>
                </span>
                <span class="group-count">${c.projects.length}</span>
              </button>
              ${
                isCollapsed
                  ? ''
                  : `<div class="board-col-cards">${
                      c.projects.map((s) => renderFolderCardHtml(s, true)).join('') ||
                      '<div class="empty-state" style="padding:14px;">Drop project here</div>'
                    }</div>`
              }
            </section>`;
          })
          .join('')}
      </div>
    `;
  }

  // 3. TABLE LAYOUT: Multi-column project summary table with double-click stacked sorting + per-column filters
  if (layout === 'table') {
    const fStack = state.taskFilter.folderTableSortStack || [];
    const fFilters = state.taskFilter.folderTableFilters || {};
    const activeCount = countActiveColumnFilters(fFilters, FOLDER_TABLE_COLUMNS);
    return `
      ${renderSortStatusStrip(fStack, FOLDER_TABLE_COLUMNS, activeCount, 'folder')}
      <div class="task-table-wrap">
        <table class="task-table" data-table-kind="folder">
          <thead>
            <tr>
              ${FOLDER_TABLE_COLUMNS.map((c) => renderSortableTh(c.key, c.label, fStack, 'data-folder-sort-col', c.thStyle || '', c.type)).join('')}
              <th style="text-align:right;"></th>
            </tr>
            ${renderColumnFilterRowHtml(FOLDER_TABLE_COLUMNS, fFilters, 'folder')}
          </thead>
          <tbody data-folder-tbody="1">
            ${renderFolderTableRowsHtml(statsList)}
          </tbody>
        </table>
      </div>
    `;
  }

  // 4. LIST LAYOUT: Compact single-row clickable project lines with status dot + progress
  return `
    <div class="folder-rows-list">
      ${statsList
        .map((s) => {
          const subParts = [
            `${s.openCount} open`,
            `${s.doneCount} done`,
            s.highCount ? `${s.highCount} high` : '',
            s.nextDue ? `next ${s.nextDue}` : '',
          ].filter(Boolean);
          return `
          <button type="button" class="folder-row" data-open-folder="${escapeHtml(s.label)}">
            <div class="folder-row-left">
              <span class="lang-dot" style="background:${s.color}" title="Status: ${escapeHtml(s.stateLabel)}"></span>
              <div>
                <div class="folder-row-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span>${escapeHtml(s.label)}</span>
                  <span class="badge ${s.badgeClass}">${escapeHtml(s.stateLabel)}</span>
                </div>
                <div class="folder-row-sub">${escapeHtml(subParts.join(' · '))}</div>
              </div>
            </div>
            <div class="folder-row-right">
              <div class="proj-progress-wrap" style="min-width:92px;">
                <div class="proj-progress-track"><div class="proj-progress-fill" style="width:${s.completionPct}%"></div></div>
                <span class="proj-progress-pct">${s.completionPct}%</span>
              </div>
              <span>→</span>
            </div>
          </button>`;
        })
        .join('')}
    </div>
  `;
}

function renderTasksListMarkup(filtered) {
  const { groupBy, projectMode, activeFolderProject, layout, collapsedGroups } = state.taskFilter;
  if (!filtered.length) return '<div class="empty-state">No tasks match these filters.</div>';

  // Group by Project + Folders drill-in mode
  if (groupBy === 'project' && projectMode === 'folders') {
    if (activeFolderProject) {
      const isUnassigned = activeFolderProject.toLowerCase() === 'unassigned';
      const folderItems = filtered.filter((t) =>
        isUnassigned ? !t.projectId : doesProjectMatch(t.projectId, activeFolderProject)
      );
      const pStats = computeProjectFolderStats(activeFolderProject, folderItems);
      const innerHtml =
        layout === 'board'
          ? renderTaskBoardHtml(folderItems, 'none')
          : renderItemsInLayout(folderItems, layout, `folder:${activeFolderProject}`);
      return `
        <div class="folder-breadcrumb">
          <div class="folder-crumb-left">
            <button type="button" class="btn btn-ghost btn-xs" id="backToFoldersBtn">← All Projects</button>
            <span class="folder-crumb-sep">/</span>
            <span class="folder-crumb-name">
              <span class="lang-dot" style="background:${pStats.color}"></span>
              <span>${escapeHtml(activeFolderProject)}</span>
            </span>
            <span class="badge ${pStats.badgeClass}">${escapeHtml(pStats.stateLabel)}</span>
          </div>
          <div class="proj-progress-wrap" style="min-width:120px;">
            <div class="proj-progress-track"><div class="proj-progress-fill" style="width:${pStats.completionPct}%"></div></div>
            <span class="proj-progress-pct">${pStats.doneCount}/${pStats.totalCount} · ${pStats.completionPct}%</span>
          </div>
        </div>
        ${innerHtml}
      `;
    }
    return renderProjectFoldersOuterHtml(filtered, layout);
  }

  if (layout === 'board') {
    return renderTaskBoardHtml(filtered, groupBy);
  }

  if (groupBy === 'tag' || groupBy === 'project') {
    const groups = buildTaskGroups(filtered, groupBy);
    return groups
      .map((g) => {
        const isCollapsed = collapsedGroups.has(g.key);
        return `
        <div class="task-group-block ${isCollapsed ? 'is-collapsed' : ''}">
          <button type="button" class="task-group-head" data-toggle-group="${escapeHtml(g.key)}" aria-expanded="${!isCollapsed}">
            <span class="task-group-head-left">
              <span class="group-chevron">▾</span>
              ${g.statusMeta ? `<span class="lang-dot" style="background:${g.statusMeta.color}" title="Status: ${escapeHtml(g.statusMeta.label)}"></span>` : ''}
              <span>${escapeHtml(g.label)}</span>
              ${g.statusMeta ? `<span class="badge ${g.statusMeta.badgeClass}" style="font-size:10px;padding:1px 6px;">${escapeHtml(g.statusMeta.label)}</span>` : ''}
            </span>
            <span class="group-count">${g.items.length}</span>
          </button>
          ${isCollapsed ? '' : renderItemsInLayout(g.items, layout, g.key)}
        </div>`;
      })
      .join('');
  }

  return renderItemsInLayout(filtered, layout);
}

function renderTasksView(container) {
  const all = state.tasksDoc.items || [];
  const f = state.taskFilter;
  const filtered = getFilteredSortedTasks();

  const projectOptions = getTaskProjectOptions();
  const projectSearchLower = String(f.projectSearch || '').trim().toLowerCase();
  const visibleProjectOptions = projectOptions.filter(
    (p) => !projectSearchLower || p.name.toLowerCase().includes(projectSearchLower)
  );

  const statusOptions = [
    ['active', 'Active', all.filter((t) => !t.done).length],
    ['overdue', 'Overdue', all.filter(isOverdue).length],
    ['done', 'Done', all.filter((t) => t.done).length],
    ['all', 'All', all.length],
  ];
  const statusLabels = { active: 'Active', overdue: 'Overdue', done: 'Done', all: 'All' };

  const typeOptions = [
    ['all', 'All (Tasks & Ideas)', all.length],
    ['task', 'Tasks', all.filter((t) => t.kind !== 'idea').length],
    ['idea', 'Ideas', all.filter((t) => t.kind === 'idea').length],
  ];
  const typeLabels = { all: 'Tasks & Ideas', task: 'Tasks', idea: 'Ideas' };

  const groupOptions = [
    ['none', 'None'],
    ['project', 'Project'],
    ['tag', 'Tag'],
  ];
  const groupLabels = { none: 'None', project: 'Project', tag: 'Tag' };

  const layoutOptions = [
    ['list', 'List'],
    ['cards', 'Cards'],
    ['table', 'Table'],
    ['board', 'Board (Kanban)'],
  ];
  const layoutLabels = { list: 'List', cards: 'Cards', table: 'Table', board: 'Board' };

  restorePortaledFilterMenus();
  document.getElementById('mobileSheetScrim')?.classList.toggle('hidden', !f.openMenu);

  container.innerHTML = `
    <h2 class="mobile-view-title">Tasks</h2>
    <div class="tasks-workspace-card">
      <!-- Unified Linear View Header: Filter Bubbles + Action Cluster -->
      <div class="tasks-view-header">
        <div class="pill-tabs">
          <!-- Bubble 1: Status (Active, Overdue, Done, All) -->
          <div class="filter-dropdown" data-dd="status">
            <button type="button" class="pill-tab ${f.status !== 'all' ? 'active' : ''}" id="statusDropdownBtn" aria-haspopup="menu" aria-expanded="${f.openMenu === 'status'}" aria-controls="statusDropdownMenu">
              Status: ${escapeHtml(statusLabels[f.status] || 'Active')}&nbsp;<span aria-hidden="true">▾</span>
            </button>
            <div class="filter-dropdown-menu ${f.openMenu === 'status' ? '' : 'hidden'}" id="statusDropdownMenu" role="menu" style="width:196px;">
              <div class="filter-dropdown-list">
                ${statusOptions
                  .map(
                    ([val, label, cnt]) => `
                  <button type="button" role="menuitemradio" aria-checked="${f.status === val}" class="filter-dropdown-item ${f.status === val ? 'active' : ''}" data-pick-status="${val}">
                    <span>${label}</span>
                    <span class="pop-item-right">
                      <span class="muted-chip">${cnt}</span>
                      ${f.status === val ? '<span class="pop-check" aria-hidden="true">✓</span>' : ''}
                    </span>
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
          </div>

          <!-- Bubble 2: Type (Tasks, Ideas, All) -->
          <div class="filter-dropdown" data-dd="type">
            <button type="button" class="pill-tab ${f.type !== 'all' ? 'active' : ''}" id="typeDropdownBtn" aria-haspopup="menu" aria-expanded="${f.openMenu === 'type'}" aria-controls="typeDropdownMenu">
              ${escapeHtml(typeLabels[f.type] || 'Tasks & Ideas')}&nbsp;<span aria-hidden="true">▾</span>
            </button>
            <div class="filter-dropdown-menu ${f.openMenu === 'type' ? '' : 'hidden'}" id="typeDropdownMenu" role="menu" style="width:206px;">
              <div class="filter-dropdown-list">
                ${typeOptions
                  .map(
                    ([val, label, cnt]) => `
                  <button type="button" role="menuitemradio" aria-checked="${f.type === val}" class="filter-dropdown-item ${f.type === val ? 'active' : ''}" data-pick-type="${val}">
                    <span>${label}</span>
                    <span class="pop-item-right">
                      <span class="muted-chip">${cnt}</span>
                      ${f.type === val ? '<span class="pop-check" aria-hidden="true">✓</span>' : ''}
                    </span>
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
          </div>

          <!-- Bubble 3: Searchable Projects Dropdown -->
          <div class="filter-dropdown" data-dd="project" id="projectFilterDropdown">
            <button type="button" class="pill-tab ${state.scopeProjectId ? 'active' : ''}" id="projectDropdownBtn" aria-haspopup="menu" aria-expanded="${f.openMenu === 'project'}" aria-controls="projectDropdownMenu">
              ${state.scopeProjectId ? `Project: ${escapeHtml(state.scopeProjectId)}` : 'Projects'}&nbsp;<span aria-hidden="true">▾</span>
            </button>
            <div class="filter-dropdown-menu ${f.openMenu === 'project' ? '' : 'hidden'}" id="projectDropdownMenu" role="menu">
              <input type="search" class="glass-input" id="projectDropdownSearch" placeholder="Search projects&hellip;" aria-label="Search projects" autocomplete="off" autocorrect="off" spellcheck="false" value="${escapeHtml(
                f.projectSearch || ''
              )}" />
              <div class="filter-dropdown-list" id="projectDropdownList">
                <button type="button" role="menuitemradio" aria-checked="${!state.scopeProjectId}" class="filter-dropdown-item ${!state.scopeProjectId ? 'active' : ''}" data-pick-project="">
                  <span>All&nbsp;Projects</span>
                  <span class="pop-item-right">
                    <span class="muted-chip">${all.filter((t) => !t.done).length}</span>
                    ${!state.scopeProjectId ? '<span class="pop-check" aria-hidden="true">✓</span>' : ''}
                  </span>
                </button>
                ${
                  visibleProjectOptions
                    .map(
                      (p) => `
                  <button type="button" role="menuitemradio" aria-checked="${
                    state.scopeProjectId.toLowerCase() === p.id.toLowerCase()
                  }" class="filter-dropdown-item ${
                    state.scopeProjectId.toLowerCase() === p.id.toLowerCase() ? 'active' : ''
                  }" data-pick-project="${escapeHtml(p.id)}">
                    <span class="pop-item-left">
                      <span class="lang-dot" style="background:${getProjectStatusMeta(p.id).color};width:6px;height:6px;" aria-hidden="true"></span>
                      <span class="pop-item-label">${escapeHtml(p.name)}</span>
                    </span>
                    <span class="pop-item-right">
                      <span class="muted-chip">${getOpenTaskCountForProject(p.id)}</span>
                      ${state.scopeProjectId.toLowerCase() === p.id.toLowerCase() ? '<span class="pop-check" aria-hidden="true">✓</span>' : ''}
                    </span>
                  </button>`
                    )
                    .join('') || '<div style="padding:8px;font-size:12px;color:var(--text-muted);text-align:center;">No matching projects</div>'
                }
              </div>
            </div>
          </div>
        </div>

        <div class="tasks-header-actions" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn btn-sm" id="tasksBulkImportBtn">Bulk Import</button>
          <button type="button" class="btn btn-sm" id="tasksPullTapDeckBtn">Pull TapDeck</button>
          <button type="button" class="btn btn-primary btn-sm" id="tasksNewBtn">+&nbsp;New Task</button>
        </div>
      </div>

      <!-- Flush Search + Group + Level + View Sub-Bar -->
      <div class="tasks-controls-bar">
        <div class="search-input-wrap">
          <span class="search-input-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="7"></circle>
              <line x1="20" y1="20" x2="16.65" y2="16.65"></line>
            </svg>
          </span>
          <input type="search" id="taskSearchInput" class="glass-input" placeholder="Search tasks by name, date, or time&hellip;" aria-label="Search tasks by name, date, or time" autocomplete="off" autocorrect="off" spellcheck="false" value="${escapeHtml(
            f.query || ''
          )}" />
        </div>

        <div class="tasks-controls-right">
          <!-- Group By Bubble -->
          <div class="filter-dropdown" data-dd="group">
            <button type="button" class="pill-tab ${f.groupBy !== 'none' ? 'active' : ''}" id="groupDropdownBtn" aria-haspopup="menu" aria-expanded="${f.openMenu === 'group'}" aria-controls="groupDropdownMenu">
              Group: ${escapeHtml(groupLabels[f.groupBy] || 'None')}&nbsp;<span aria-hidden="true">▾</span>
            </button>
            <div class="filter-dropdown-menu align-right ${f.openMenu === 'group' ? '' : 'hidden'}" id="groupDropdownMenu" role="menu" style="width:176px;">
              <div class="filter-dropdown-list">
                ${groupOptions
                  .map(
                    ([val, label]) => `
                  <button type="button" role="menuitemradio" aria-checked="${f.groupBy === val}" class="filter-dropdown-item ${f.groupBy === val ? 'active' : ''}" data-pick-group="${val}">
                    <span>${label}</span>
                    ${f.groupBy === val ? '<span style="color:var(--accent);" aria-hidden="true">✓</span>' : ''}
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
          </div>

          <!-- Inline | Folders Level Switcher (shown when Group by: Project) -->
          ${
            f.groupBy === 'project'
              ? `
            <div class="level-switcher" role="group" aria-label="Project group level">
              <button type="button" class="level-sw-btn ${f.projectMode === 'inline' ? 'active' : ''}" aria-pressed="${f.projectMode === 'inline'}" data-project-mode="inline">Inline</button>
              <button type="button" class="level-sw-btn ${f.projectMode === 'folders' ? 'active' : ''}" aria-pressed="${f.projectMode === 'folders'}" data-project-mode="folders">Folders</button>
            </div>`
              : ''
          }

          <!-- View Layout Bubble Dropdown -->
          <div class="filter-dropdown" data-dd="view">
            <button type="button" class="pill-tab ${f.layout !== 'list' ? 'active' : ''}" id="viewDropdownBtn" aria-haspopup="menu" aria-expanded="${f.openMenu === 'view'}" aria-controls="viewDropdownMenu">
              View: ${escapeHtml(layoutLabels[f.layout] || 'List')}&nbsp;<span aria-hidden="true">▾</span>
            </button>
            <div class="filter-dropdown-menu align-right ${f.openMenu === 'view' ? '' : 'hidden'}" id="viewDropdownMenu" role="menu" style="width:186px;">
              <div class="filter-dropdown-list">
                ${layoutOptions
                  .map(
                    ([val, label]) => `
                  <button type="button" role="menuitemradio" aria-checked="${f.layout === val}" class="filter-dropdown-item ${f.layout === val ? 'active' : ''}" data-pick-layout="${val}">
                    <span>${label}</span>
                    ${f.layout === val ? '<span style="color:var(--accent);" aria-hidden="true">✓</span>' : ''}
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="tasks-content-body" id="tasksListHost">
        ${renderTasksListMarkup(filtered)}
      </div>
    </div>
  `;

  const listHost = container.querySelector('#tasksListHost');
  const bindTableStatusButtons = (root) => {
    root.querySelectorAll('[data-clear-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.clearSort === 'folder') state.taskFilter.folderTableSortStack = [];
        else state.taskFilter.tableSortStack = [];
        refreshListOnly();
      });
    });
    root.querySelectorAll('[data-clear-filters]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.clearFilters === 'folder') state.taskFilter.folderTableFilters = {};
        else state.taskFilter.tableFilters = {};
        refreshListOnly();
      });
    });
  };

  const refreshTableBodiesOnly = (kind) => {
    const filtered = getFilteredSortedTasks();
    if (kind === 'folder') {
      const groups = buildTaskGroups(filtered, 'project');
      const statsList = groups.map((g) => computeProjectFolderStats(g.label, g.items));
      const tbody = listHost.querySelector('tbody[data-folder-tbody]');
      if (tbody) {
        tbody.innerHTML = renderFolderTableRowsHtml(statsList);
        bindTableStatusButtons(tbody);
        bindFolderRowInteractions(tbody);
      }
      const activeCount = countActiveColumnFilters(state.taskFilter.folderTableFilters, FOLDER_TABLE_COLUMNS);
      listHost.querySelectorAll('[data-table-status="folder"]').forEach((bar) => {
        bar.innerHTML = renderTableStatusStripInner(
          state.taskFilter.folderTableSortStack || [],
          FOLDER_TABLE_COLUMNS,
          activeCount,
          'folder'
        );
        bindTableStatusButtons(bar);
      });
      return;
    }

    // Task table(s)
    const { groupBy, activeFolderProject } = state.taskFilter;
    const groupedMap =
      groupBy === 'tag' || groupBy === 'project'
        ? new Map(buildTaskGroups(filtered, groupBy).map((g) => [g.key, g.items]))
        : null;

    listHost.querySelectorAll('tbody[data-task-tbody]').forEach((tbody) => {
      const gKey = tbody.dataset.taskTbody || 'all';
      let baseItems = filtered;
      if (gKey.startsWith('folder:') && activeFolderProject) {
        const isUnassigned = activeFolderProject.toLowerCase() === 'unassigned';
        baseItems = filtered.filter((t) =>
          isUnassigned ? !t.projectId : doesProjectMatch(t.projectId, activeFolderProject)
        );
      } else if (gKey !== 'all' && groupedMap && groupedMap.has(gKey)) {
        baseItems = groupedMap.get(gKey);
      }
      tbody.innerHTML = renderTaskTableRowsHtml(baseItems);
      bindTaskRowEvents(tbody);
      bindTableStatusButtons(tbody);
      bindTableInlineEdits(tbody);
    });

    const activeCount = countActiveColumnFilters(state.taskFilter.tableFilters, TASK_TABLE_COLUMNS);
    listHost.querySelectorAll('[data-table-status="task"]').forEach((bar) => {
      bar.innerHTML = renderTableStatusStripInner(
        state.taskFilter.tableSortStack || [],
        TASK_TABLE_COLUMNS,
        activeCount,
        'task'
      );
      bindTableStatusButtons(bar);
    });
  };

  const bindFolderRowInteractions = (root) => {
    root.querySelectorAll('[data-change-proj-status]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openProjectStatusMenu(btn, btn.dataset.changeProjStatus);
      });
    });
    root.querySelectorAll('[data-open-folder]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-change-proj-status]')) return;
        state.taskFilter.activeFolderProject = el.dataset.openFolder;
        refreshListOnly();
      });
      if (el.getAttribute('role') === 'button') {
        el.addEventListener('keydown', (e) => {
          if (e.target !== el) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            state.taskFilter.activeFolderProject = el.dataset.openFolder;
            refreshListOnly();
          }
        });
      }
    });
  };

  const bindTableInlineEdits = (root) => {
    root.querySelectorAll('[data-inline-cell]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const field = btn.dataset.inlineCell;
        const taskId = btn.dataset.taskId;
        const item = (state.tasksDoc.items || []).find((x) => x.id === taskId);
        if (!item) return;

        if (field === 'status') {
          const cur = getTaskStatusKey(item);
          openPopoverMenu({
            anchorEl: btn,
            title: 'Status',
            items: [
              { value: 'todo', label: 'To Do', dotColor: '#34d399' },
              { value: 'in_progress', label: 'In Progress', dotColor: '#38bdf8' },
              { value: 'idea', label: 'Ideas', dotColor: '#a78bfa' },
              { value: 'hold', label: 'Hold', dotColor: '#fbbf24' },
              { value: 'closed', label: 'Closed', dotColor: '#64748b' },
            ],
            currentValue: cur,
            width: 192,
            onSelect: async (val) => {
              item.status = val === 'closed' ? 'done' : val;
              item.done = val === 'closed';
              item.onHold = val === 'hold';
              item.kind = val === 'idea' ? 'idea' : 'task';
              item.updatedAt = Date.now();
              renderAll();
              await saveTasks(`Update status: ${item.title}`);
            },
          });
          return;
        }

        if (field === 'priority') {
          const cur = String(item.priority || 'none').toLowerCase();
          openPopoverMenu({
            anchorEl: btn,
            title: 'Priority',
            items: [
              { value: 'high', label: 'High', dotColor: '#fb7185' },
              { value: 'medium', label: 'Medium', dotColor: '#fbbf24' },
              { value: 'low', label: 'Low', dotColor: '#38bdf8' },
              { value: 'none', label: 'None', dotColor: '#64748b' },
            ],
            currentValue: cur,
            width: 184,
            onSelect: async (val) => {
              item.priority = val;
              item.updatedAt = Date.now();
              renderAll();
              await saveTasks(`Update priority: ${item.title}`);
            },
          });
          return;
        }

        if (field === 'project') {
          const projOpts = getTaskProjectOptions();
          openPopoverMenu({
            anchorEl: btn,
            title: 'Project',
            searchable: true,
            items: [
              { value: '', label: 'None / General', dotColor: '#64748b' },
              ...projOpts.map((p) => ({
                value: p.id,
                label: p.name,
                dotColor: getProjectStatusMeta(p.id).color,
              })),
            ],
            currentValue: item.projectId || '',
            width: 230,
            onSelect: async (val) => {
              item.projectId = val;
              item.updatedAt = Date.now();
              renderAll();
              await saveTasks(`Update project: ${item.title}`);
            },
          });
          return;
        }

        if (field === 'due') {
          openDatePickerPopover({
            anchorEl: btn,
            dateKey: item.dateKey || '',
            dueHour: item.dueHour,
            onSave: async (newDateKey, newDueHour) => {
              item.dateKey = newDateKey;
              item.dueHour = newDueHour;
              item.updatedAt = Date.now();
              renderAll();
              await saveTasks(`Update due date: ${item.title}`);
            },
          });
          return;
        }

        if (field === 'tags') {
          const td = btn.closest('td');
          if (!td || td.querySelector('.inline-cell-input')) return;
          const origHtml = td.innerHTML;
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'inline-cell-input';
          input.value = (item.tags || []).join(', ');
          input.placeholder = 'tag1, tag2';
          input.setAttribute('aria-label', 'Edit tags');
          td.innerHTML = '';
          td.appendChild(input);
          input.focus();
          input.select();

          let doneEdit = false;
          const commit = async () => {
            if (doneEdit) return;
            doneEdit = true;
            const parsed = input.value
              .split(',')
              .map((s) => s.trim().replace(/^#+/, ''))
              .filter(Boolean);
            const changed = parsed.join(',') !== (item.tags || []).join(',');
            if (changed) {
              item.tags = parsed;
              item.updatedAt = Date.now();
              renderAll();
              await saveTasks(`Update tags: ${item.title}`);
            } else {
              td.innerHTML = origHtml;
              bindTableInlineEdits(td);
            }
          };
          const cancel = () => {
            if (doneEdit) return;
            doneEdit = true;
            td.innerHTML = origHtml;
            bindTableInlineEdits(td);
          };
          input.addEventListener('blur', commit);
          input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              commit();
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              cancel();
            }
          });
        }
      });
    });
  };

  const bindBoardDragAndDrop = (root) => {
    let draggedPayload = null;

    root.querySelectorAll('[draggable="true"][data-drag-kind]').forEach((card) => {
      card.addEventListener('dragstart', (e) => {
        draggedPayload = {
          kind: card.dataset.dragKind,
          id: card.dataset.dragId,
          from: card.dataset.dragFrom || '',
        };
        card.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', JSON.stringify(draggedPayload));
        }
      });

      card.addEventListener('dragend', () => {
        card.classList.remove('is-dragging');
        draggedPayload = null;
        root.querySelectorAll('.board-col.is-drag-over').forEach((c) => c.classList.remove('is-drag-over'));
      });
    });

    root.querySelectorAll('.board-col[data-drop-kind]').forEach((col) => {
      col.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        col.classList.add('is-drag-over');
      });

      col.addEventListener('dragleave', (e) => {
        if (!col.contains(e.relatedTarget)) {
          col.classList.remove('is-drag-over');
        }
      });

      col.addEventListener('drop', async (e) => {
        e.preventDefault();
        col.classList.remove('is-drag-over');
        let payload = draggedPayload;
        if (!payload && e.dataTransfer) {
          try {
            payload = JSON.parse(e.dataTransfer.getData('text/plain') || 'null');
          } catch {
            payload = null;
          }
        }
        if (!payload || !payload.id) return;

        const dropKind = col.dataset.dropKind;
        const dropVal = col.dataset.dropValue ?? '';

        if (payload.kind === 'folder' && dropKind === 'folder-status') {
          await quickSetProjectStatus(payload.id, dropVal);
          return;
        }

        if (payload.kind === 'task') {
          const item = (state.tasksDoc.items || []).find((x) => x.id === payload.id);
          if (!item) return;

          if (dropKind === 'task-status') {
            if (getTaskStatusKey(item) === dropVal) return;
            item.status = dropVal === 'closed' ? 'done' : dropVal;
            item.done = dropVal === 'closed';
            item.onHold = dropVal === 'hold';
            item.kind = dropVal === 'idea' ? 'idea' : 'task';
            item.updatedAt = Date.now();
            renderAll();
            if (dropVal === 'closed' && state.taskFilter.status === 'active') {
              toast('Moved to Closed (switch Status filter to All or Done to view)');
            }
            await saveTasks(`Move task to ${getTaskStatusLabel(dropVal)}: ${item.title}`);
            return;
          }

          if (dropKind === 'task-project') {
            if (String(item.projectId || '').toLowerCase() === dropVal.toLowerCase()) return;
            item.projectId = dropVal;
            item.updatedAt = Date.now();
            renderAll();
            await saveTasks(`Move task to project ${dropVal || 'Unassigned'}: ${item.title}`);
            return;
          }

          if (dropKind === 'task-tag') {
            const fromTag = payload.from.startsWith('task-tag:') ? payload.from.slice('task-tag:'.length) : '';
            if (fromTag.toLowerCase() === dropVal.toLowerCase()) return;
            let nextTags = Array.isArray(item.tags) ? [...item.tags] : [];
            if (!dropVal) {
              nextTags = [];
            } else {
              if (fromTag) {
                nextTags = nextTags.filter((tg) => tg.toLowerCase() !== fromTag.toLowerCase());
              }
              if (!nextTags.some((tg) => tg.toLowerCase() === dropVal.toLowerCase())) {
                nextTags.push(dropVal);
              }
            }
            item.tags = nextTags;
            item.updatedAt = Date.now();
            renderAll();
            await saveTasks(`Move task tag to ${dropVal ? `#${dropVal}` : 'Untagged'}: ${item.title}`);
          }
        }
      });
    });
  };

  const bindListInteractions = () => {
    bindTaskRowEvents(listHost);
    bindTableStatusButtons(listHost);
    bindFolderRowInteractions(listHost);
    bindTableInlineEdits(listHost);
    bindBoardDragAndDrop(listHost);
    listHost.querySelectorAll('[data-toggle-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.toggleGroup;
        if (state.taskFilter.collapsedGroups.has(key)) {
          state.taskFilter.collapsedGroups.delete(key);
        } else {
          state.taskFilter.collapsedGroups.add(key);
        }
        refreshListOnly();
      });
    });
    listHost.querySelector('#backToFoldersBtn')?.addEventListener('click', () => {
      state.taskFilter.activeFolderProject = null;
      refreshListOnly();
    });
    listHost.querySelectorAll('[data-sort-col]').forEach((th) => {
      const triggerSort = () => {
        state.taskFilter.tableSortStack = pushSortColumn(state.taskFilter.tableSortStack, th.dataset.sortCol);
        refreshListOnly();
      };
      th.addEventListener('dblclick', triggerSort);
      th.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          triggerSort();
        }
      });
    });
    listHost.querySelectorAll('[data-folder-sort-col]').forEach((th) => {
      const triggerSort = () => {
        state.taskFilter.folderTableSortStack = pushSortColumn(
          state.taskFilter.folderTableSortStack,
          th.dataset.folderSortCol
        );
        refreshListOnly();
      };
      th.addEventListener('dblclick', triggerSort);
      th.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          triggerSort();
        }
      });
    });

    // Live per-column filter inputs (zero focus loss — only tbody & status strip re-render)
    listHost.querySelectorAll('[data-col-filter-input]').forEach((input) => {
      input.addEventListener('input', () => {
        const col = input.dataset.colFilterInput;
        const kind = input.dataset.filterKind;
        const cols = kind === 'folder' ? FOLDER_TABLE_COLUMNS : TASK_TABLE_COLUMNS;
        const colDef = cols.find((c) => c.key === col);
        const map = kind === 'folder' ? state.taskFilter.folderTableFilters : state.taskFilter.tableFilters;
        const prev = getFilterStateEntry(map, colDef);
        map[col] = { op: prev.op, val: input.value };

        // Keep mirror inputs in multi-group tables synced without touching active element
        listHost
          .querySelectorAll(`[data-col-filter-input="${col}"][data-filter-kind="${kind}"]`)
          .forEach((other) => {
            if (other !== input) other.value = input.value;
            other.closest('.col-filter-box')?.classList.toggle('active', isColumnFilterActive(map[col]));
          });
        refreshTableBodiesOnly(kind);
      });
    });

    // Unified custom popover menu for column filter operator buttons
    listHost.querySelectorAll('[data-col-filter-op-btn]').forEach((opBtn) => {
      opBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const col = opBtn.dataset.colFilterOpBtn;
        const kind = opBtn.dataset.filterKind;
        const cols = kind === 'folder' ? FOLDER_TABLE_COLUMNS : TASK_TABLE_COLUMNS;
        const colDef = cols.find((c) => c.key === col);
        const map = kind === 'folder' ? state.taskFilter.folderTableFilters : state.taskFilter.tableFilters;
        const prev = getFilterStateEntry(map, colDef);
        const ops = COLUMN_FILTER_OPS[colDef.type] || COLUMN_FILTER_OPS.text;

        openPopoverMenu({
          anchorEl: opBtn,
          title: `${colDef.sortLabel} filter (${colDef.type})`,
          items: ops.map((o) => ({ value: o.id, label: o.label })),
          currentValue: prev.op,
          width: 210,
          onSelect: (newOp) => {
            const wasUnary = UNARY_FILTER_OPS.has(prev.op);
            const isUnary = UNARY_FILTER_OPS.has(newOp);
            map[col] = { op: newOp, val: prev.val };
            const opObj = ops.find((o) => o.id === newOp) || ops[0];

            listHost
              .querySelectorAll(`[data-col-filter-op-btn="${col}"][data-filter-kind="${kind}"]`)
              .forEach((otherBtn) => {
                otherBtn.textContent = opObj.sym || '⊃';
                otherBtn.title = `Filter type (${colDef.type}): ${opObj.label}`;
                otherBtn.setAttribute('aria-label', `${colDef.sortLabel} filter type: ${opObj.label}`);
                const box = otherBtn.closest('.col-filter-box');
                const inp = box?.querySelector('.col-filter-input');
                if (inp) {
                  inp.disabled = isUnary;
                  inp.placeholder = isUnary ? opObj.label : colDef.placeholder;
                }
                box?.classList.toggle('active', isColumnFilterActive(map[col]));
              });

            if (wasUnary && !isUnary) {
              opBtn.closest('.col-filter-box')?.querySelector('.col-filter-input')?.focus();
            }
            refreshTableBodiesOnly(kind);
          },
        });
      });
    });
  };
  const refreshListOnly = () => {
    listHost.innerHTML = renderTasksListMarkup(getFilteredSortedTasks());
    bindListInteractions();
  };

  const toggleMenu = (name) => {
    closeGlobalPopover();
    const nextMenu = state.taskFilter.openMenu === name ? null : name;
    restorePortaledFilterMenus();
    state.taskFilter.openMenu = nextMenu;
    const isMobileViewport = window.innerWidth <= 820;
    for (const key of ['status', 'type', 'project', 'group', 'view']) {
      const isOpen = state.taskFilter.openMenu === key;
      const menuEl = document.getElementById(`${key}DropdownMenu`);
      const btnEl = container.querySelector(`#${key}DropdownBtn`);
      if (isOpen && menuEl && isMobileViewport) {
        if (menuEl.parentElement && menuEl.parentElement !== document.body) {
          portaledFilterParents.set(menuEl, menuEl.parentElement);
        }
        document.body.appendChild(menuEl);
      }
      menuEl?.classList.toggle('hidden', !isOpen);
      btnEl?.setAttribute('aria-expanded', String(isOpen));
    }
    document.getElementById('mobileSheetScrim')?.classList.toggle('hidden', !state.taskFilter.openMenu);
    if (state.taskFilter.openMenu === 'project' && !isMobileViewport) {
      setTimeout(() => document.getElementById('projectDropdownSearch')?.focus(), 10);
    }
  };

  for (const key of ['status', 'type', 'project', 'group', 'view']) {
    container.querySelector(`#${key}DropdownBtn`)?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMenu(key);
    });
  }

  container.querySelectorAll('.filter-dropdown-menu').forEach((menu) => {
    menu.addEventListener('click', (e) => e.stopPropagation());
  });

  container.querySelectorAll('[data-pick-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.taskFilter.status = btn.dataset.pickStatus;
      state.taskFilter.openMenu = null;
      renderTasksView(container);
    });
  });

  container.querySelectorAll('[data-pick-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.taskFilter.type = btn.dataset.pickType;
      state.taskFilter.openMenu = null;
      renderTasksView(container);
    });
  });

  container.querySelectorAll('[data-pick-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.taskFilter.groupBy = btn.dataset.pickGroup;
      state.taskFilter.activeFolderProject = null;
      state.taskFilter.openMenu = null;
      saveUiPrefs({ taskGroupBy: state.taskFilter.groupBy });
      renderTasksView(container);
    });
  });

  container.querySelectorAll('[data-project-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.taskFilter.projectMode = btn.dataset.projectMode;
      state.taskFilter.activeFolderProject = null;
      saveUiPrefs({ taskProjectMode: state.taskFilter.projectMode });
      renderTasksView(container);
    });
  });

  container.querySelectorAll('[data-pick-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.taskFilter.layout = btn.dataset.pickLayout;
      state.taskFilter.openMenu = null;
      saveUiPrefs({ taskLayout: state.taskFilter.layout });
      renderTasksView(container);
    });
  });

  // Search bar updates ONLY the task list so input focus is never lost while typing
  container.querySelector('#taskSearchInput')?.addEventListener('input', (e) => {
    state.taskFilter.query = e.target.value;
    refreshListOnly();
  });

  // Project dropdown live search
  container.querySelector('#projectDropdownSearch')?.addEventListener('input', (e) => {
    state.taskFilter.projectSearch = e.target.value;
    const listEl = document.getElementById('projectDropdownList');
    if (!listEl) return;
    const q = e.target.value.trim().toLowerCase();
    const hits = projectOptions.filter((p) => !q || p.name.toLowerCase().includes(q));
    listEl.innerHTML = `
      <button type="button" class="filter-dropdown-item ${!state.scopeProjectId ? 'active' : ''}" data-pick-project="">
        <span>All Projects</span>
        <span class="muted-chip">${all.filter((t) => !t.done).length}</span>
      </button>
      ${
        hits
          .map(
            (p) => `
        <button type="button" class="filter-dropdown-item ${
          state.scopeProjectId.toLowerCase() === p.id.toLowerCase() ? 'active' : ''
        }" data-pick-project="${escapeHtml(p.id)}">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.name)}</span>
          <span class="muted-chip">${getOpenTaskCountForProject(p.id)}</span>
        </button>`
          )
          .join('') || '<div style="padding:8px;font-size:12px;color:var(--text-muted);text-align:center;">No matching projects</div>'
      }
    `;
    bindProjectPickers();
  });

  function bindProjectPickers() {
    const scopeRoot = document.getElementById('projectDropdownMenu') || container;
    scopeRoot.querySelectorAll('[data-pick-project]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scopeProjectId = btn.dataset.pickProject;
        state.taskFilter.activeFolderProject = null;
        state.taskFilter.openMenu = null;
        state.taskFilter.projectSearch = '';
        restorePortaledFilterMenus();
        renderAll();
      });
    });
  }
  bindProjectPickers();

  container.querySelector('#tasksNewBtn')?.addEventListener('click', () => {
    const preProject =
      state.taskFilter.groupBy === 'project' &&
      state.taskFilter.projectMode === 'folders' &&
      state.taskFilter.activeFolderProject &&
      state.taskFilter.activeFolderProject !== 'Unassigned'
        ? state.taskFilter.activeFolderProject
        : state.scopeProjectId || '';
    openTaskModal(preProject ? { projectId: preProject, kind: 'task', priority: 'medium', status: 'todo' } : null);
  });
  container.querySelector('#tasksBulkImportBtn')?.addEventListener('click', () => openBulkImportModal());
  container.querySelector('#tasksPullTapDeckBtn')?.addEventListener('click', () => openTapDeckPullModal());

  bindListInteractions();
}

function bindTaskRowEvents(container) {
  container.querySelectorAll('[data-toggle-task]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.toggleTask;
      const item = (state.tasksDoc.items || []).find((x) => x.id === id);
      if (!item) return;
      item.done = !item.done;
      item.status = item.done ? 'done' : item.kind === 'idea' ? 'idea' : 'todo';
      item.updatedAt = Date.now();
      renderAll();
      await saveTasks(`${item.done ? 'Complete' : 'Reopen'} task: ${item.title}`);
    });
  });

  container.querySelectorAll('[data-edit-task]').forEach((el) => {
    el.addEventListener('click', () => {
      const item = (state.tasksDoc.items || []).find((x) => x.id === el.dataset.editTask);
      if (item) openTaskModal(item);
    });
  });

  container.querySelectorAll('[data-push-td]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = (state.tasksDoc.items || []).find((x) => x.id === btn.dataset.pushTd);
      if (item) openPushToTapDeckModal(item);
    });
  });

  container.querySelectorAll('[data-delete-task]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteTaskById(btn.dataset.deleteTask);
    });
  });
}

async function createQuickTask({ title, kind = 'task', projectId = '', priority = 'medium', dateKey = null, dueHour = null, notes = '', tags = [] }) {
  const now = Date.now();
  const item = {
    id: `rem_${todayKey().replace(/-/g, '')}_${now.toString(36).slice(-4)}`,
    kind,
    title,
    notes,
    projectId: projectId || '',
    tags,
    status: kind === 'idea' ? 'idea' : 'todo',
    priority,
    dateKey: dateKey || null,
    dueHour: dueHour !== '' && dueHour !== null && dueHour !== undefined ? Number(dueHour) : null,
    done: false,
    onHold: false,
    url: '',
    createdAt: now,
    updatedAt: now,
  };
  state.tasksDoc.items = [item, ...(state.tasksDoc.items || [])];
  renderAll();
  await saveTasks(`Add ${kind}: ${title}`);
  return item;
}

// ============================================================================
// View 4: AI Conversations Antigravity Studio (Phases 2 + 3) + Right AI Panel
// ============================================================================
const AI_SLASH_COMMANDS = [
  { cmd: '/plan', desc: 'Switch to Plan Only mode & draft an implementation plan artifact', mode: 'plan', prefix: '/plan ' },
  { cmd: '/review', desc: 'Audit files in this project for bugs, edge cases, and polish', mode: 'plan', prefix: 'Search and review the bound repository files and summarize any bugs or improvements: ' },
  { cmd: '/fix', desc: 'Search, surgically patch, and CI-verify a fix on a preview branch', mode: 'agent', prefix: 'Investigate, surgically patch, and verify this issue on a preview branch: ' },
  { cmd: '/verify', desc: 'Run syntax + Desktop/Mobile Playwright CI check on active preview branch', mode: 'agent', prefix: 'Run run_ci_check (syntax and verify-ui) on the active preview branch and report the results.' },
  { cmd: '/compact', desc: 'Compress older chat history to save context window & token cost', mode: 'agent', action: 'compact', prefix: '/compact' },
  { cmd: '/new-project', desc: 'Propose creating a new GitHub repository & project folder', mode: 'agent', prefix: 'Propose a new GitHub repository for: ' },
];

function getFilteredChats(query, status = 'all') {
  const q = String(query || '').trim().toLowerCase();
  const activeProj = state.aiRepo.activeProjectFilter || state.scopeProjectId || '';
  const merged = q ? getMergedProjects() : null;
  return (state.chatsIndexDoc.chats || []).filter((c) => {
    if (activeProj && !matchesAiChatProject(c, activeProj)) {
      return false;
    }
    if (status !== 'all' && (c.status || 'active') !== status) return false;
    if (q) {
      const projObj = merged.find((p) => doesProjectMatch(p.id, c.project, p.repo, c.repo));
      const hay = `${c.title} ${c.summary || ''} ${c.project || ''} ${projObj?.title || ''} ${c.repo || ''} ${c.model || ''} ${(c.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function buildExecutionPromptForChat(chat, body) {
  const proj = getMergedProjects().find((p) => doesProjectMatch(p.id, chat.project, p.repo, chat.repo));
  const openTasks = (state.tasksDoc.items || [])
    .filter((t) => !t.done && (!chat.project || doesProjectMatch(t.projectId, chat.project, '', chat.repo)))
    .slice(0, 8);

  return [
    `# Execute Plan / AI Conversation: ${chat.title}`,
    proj ? `- **Project / Repo:** ${proj.repo} (${proj.htmlUrl || 'local'})` : `- **Project:** ${normalizeAiProjectId(chat.project)}`,
    `- **Status:** ${chat.status || 'active'} · **Model:** ${chat.model || 'google/gemini-2.5-flash'} · **Updated:** ${String(chat.updated || todayKey()).slice(0, 10)}`,
    openTasks.length ? `\n## Linked Open Work Tasks\n${openTasks.map((t) => `- [ ] [${t.priority}] ${t.title}`).join('\n')}` : '',
    `\n## Conversation / Plan Content\n${body || ''}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function enhanceCodeCopyButtons(root) {
  if (!root) return;
  root.querySelectorAll('pre.md-code').forEach((pre) => {
    if (pre.parentElement?.classList.contains('md-code-wrap')) return;
    const wrap = document.createElement('div');
    wrap.className = 'md-code-wrap';
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'md-code-copy-btn';
    btn.textContent = 'Copy';
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent || '');
        btn.textContent = 'Copied ✓';
        setTimeout(() => (btn.textContent = 'Copy'), 1500);
      } catch {
        toast('Could not copy code block', 'err');
      }
    });
    wrap.appendChild(btn);
  });
}

function getBoundRepoOwnerAndName(conv) {
  if (!conv) return { owner: '', repo: '', branch: 'main' };
  const slug = String(conv.repo || '').trim();
  if (slug.includes('/')) {
    const [owner, repo] = slug.split('/');
    const matched = getMergedProjects().find((p) => String(p.repo || '').toLowerCase() === slug.toLowerCase());
    return { owner, repo, branch: matched?.defaultBranch || 'main' };
  }
  const normProj = normalizeAiProjectId(conv.project);
  if (normProj) {
    const matched = getMergedProjects().find((p) => p.id.toLowerCase() === normProj.toLowerCase());
    if (matched?.repo?.includes('/')) {
      const [owner, repo] = matched.repo.split('/');
      return { owner, repo, branch: matched.defaultBranch || 'main' };
    }
    return { owner: state.settings.owner || 'ravvel12233', repo: normProj, branch: 'main' };
  }
  return { owner: '', repo: '', branch: 'main' };
}

async function loadRepoFilesForMentions(conv) {
  const { owner, repo, branch } = getBoundRepoOwnerAndName(conv);
  if (!owner || !repo) return [];
  const key = `${owner}/${repo}`.toLowerCase();
  if (state.aiRepo.repoFileCache[key]) return state.aiRepo.repoFileCache[key];
  try {
    const blobs = await listRepoTreeRecursive({
      owner,
      repo,
      branch: conv.branch || branch || 'main',
      token: state.settings.token || '',
    });
    const paths = blobs.map((b) => b.path).slice(0, 300);
    state.aiRepo.repoFileCache[key] = paths;
    return paths;
  } catch {
    return [];
  }
}

async function buildAiSystemPromptDetailed({ conv, projectMeta, activeSkills = [], mentions = [], planOnly = false }) {
  const { owner, repo, branch } = getBoundRepoOwnerAndName(conv);
  const protectedLock = isRepoProtected(conv.project) || isRepoProtected(conv.repo);
  const loadedRules = [];
  const loadedSkills = [];
  const loadedMaterials = [];
  const loadedMentions = [];

  const sections = [
    `You are an AI engineering assistant inside Project Dashboard — AI Conversations (Antigravity-style workspace).`,
    `Bound project: "${normalizeAiProjectId(conv.project)}"${owner && repo ? ` (GitHub repo: ${owner}/${repo}, base branch: ${branch}${conv.branch ? `, active preview branch: ${conv.branch}` : ''})` : ' (no code repository bound)'}.`,
    `Active mode: ${
      planOnly
        ? 'PLAN ONLY (read-only; do NOT attempt code edits — write plans as Markdown artifacts via write_artifact)'
        : 'AGENT (use search_project_code + line-range read_project_file to inspect code, ALWAYS prefer edit_project_file for surgical multi-file patches to existing files in 1 atomic commit onto ai/<slug>, use propose_code_edits only for new/deleted files, and run run_ci_check to verify before finishing)'
    }.`,
    protectedLock
      ? `CRITICAL PROTECTION LOCK: "${conv.project}" is marked PROTECTED READ-ONLY. Never attempt code modifications on it.`
      : '',
    `Hard scope rule: Only inspect/edit the bound repository (${owner && repo ? `${owner}/${repo}` : 'none'}), this conversation's artifacts, and its linked work tasks.`,
  ].filter(Boolean);

  // 1. Global Rules (_global/rules/*)
  const rules = state.aiRepo.global?.rules || [];
  for (const r of rules.slice(0, 4)) {
    const txt = await loadAiRepoTextFile(r.path, { retryError: true });
    if (txt && !txt.startsWith(AI_LOAD_ERR_PREFIX) && !txt.startsWith('_Unable')) {
      sections.push(`\n## Global Rule: ${r.name}\n${txt.slice(0, 6000)}`);
      loadedRules.push({ name: r.name, chars: Math.min(txt.length, 6000) });
    }
  }

  // 1b. Bound Repository Rules (AGENTS.md / GEMINI.md from the bound GitHub repo!)
  if (owner && repo) {
    const repoRuleKey = `repo_rules:${owner}/${repo}`.toLowerCase();
    let repoRuleEntry = state.aiRepo.loadedFiles[repoRuleKey];
    if (repoRuleEntry === undefined) {
      let allNotFound = true;
      repoRuleEntry = null;
      for (const candidateFile of ['AGENTS.md', 'GEMINI.md']) {
        try {
          const rFile = await readExternalRepoFile({
            owner,
            repo,
            branch: conv.branch || branch || 'main',
            path: candidateFile,
            token: state.settings.token || '',
          });
          if (rFile?.content?.trim()) {
            repoRuleEntry = { file: candidateFile, content: rFile.content.trim() };
            break;
          }
        } catch (err) {
          if (err?.status !== 404) allNotFound = false;
        }
      }
      // Only cache negative miss if every candidate genuinely returned 404 (avoid poisoning on transient network error)
      if (repoRuleEntry || allNotFound) {
        state.aiRepo.loadedFiles[repoRuleKey] = repoRuleEntry;
      }
    }
    if (repoRuleEntry?.content) {
      sections.push(`\n## Repository Rules (${owner}/${repo}/${repoRuleEntry.file})\n${repoRuleEntry.content.slice(0, 6000)}`);
      loadedRules.push({
        name: `${repo}/${repoRuleEntry.file}`,
        chars: Math.min(repoRuleEntry.content.length, 6000),
      });
    }
  }

  // 2. Active Global Skills (_global/skills/*)
  const allSkills = state.aiRepo.global?.skills || [];
  for (const skId of activeSkills) {
    const sk = allSkills.find((s) => s.id === skId);
    if (!sk) continue;
    const txt = await loadAiRepoTextFile(sk.path, { retryError: true });
    if (txt && !txt.startsWith(AI_LOAD_ERR_PREFIX) && !txt.startsWith('_Unable')) {
      sections.push(`\n## Active Skill: ${sk.name}\n${txt.slice(0, 30000)}`);
      loadedSkills.push({ name: sk.name, chars: Math.min(txt.length, 30000) });
    }
  }

  // 3. Project-Global Materials (projects/<proj>/_materials/*)
  const mats = (projectMeta?.materials || []).filter((m) => m.name.endsWith('.md')).slice(0, 4);
  for (const m of mats) {
    const txt = await loadAiRepoTextFile(m.path, { retryError: true });
    if (txt && !txt.startsWith(AI_LOAD_ERR_PREFIX) && !txt.startsWith('_Unable')) {
      sections.push(`\n## Project Material (${m.name})\n${txt.slice(0, 6000)}`);
      loadedMaterials.push({ name: m.name, chars: Math.min(txt.length, 6000) });
    }
  }

  // 4. Explicit @Mentions attached to this message
  for (const mn of mentions) {
    if (mn.kind === 'file' && owner && repo) {
      try {
        const res = await readExternalRepoFile({
          owner,
          repo,
          branch: conv.branch || branch || 'main',
          path: mn.path,
          token: state.settings.token || '',
        });
        sections.push(`\n## Mentioned File: @${mn.path}\n\`\`\`\n${res.content.slice(0, 14000)}\n\`\`\``);
        loadedMentions.push({ label: `@file: ${mn.path}`, chars: Math.min(res.content.length, 14000) });
      } catch {
        sections.push(`\n## Mentioned File: @${mn.path} (could not read)`);
      }
    } else if (mn.kind === 'material' && mn.path) {
      const txt = await loadAiRepoTextFile(mn.path);
      if (txt && !txt.startsWith(AI_LOAD_ERR_PREFIX) && !txt.startsWith('_Unable')) {
        sections.push(`\n## Mentioned Material: @${mn.label}\n${txt.slice(0, 6000)}`);
        loadedMentions.push({ label: `@material: ${mn.label}`, chars: Math.min(txt.length, 6000) });
      }
    } else if (mn.kind === 'task') {
      const taskObj = (state.tasksDoc.items || []).find((t) => t.id === mn.id);
      if (taskObj) {
        const line = `\n## Mentioned Work Task: ${taskObj.title}\nStatus: ${getTaskStatusLabel(getTaskStatusKey(taskObj))} | Priority: ${taskObj.priority || 'none'} | Due: ${formatDue(taskObj) || 'none'}\nNotes: ${taskObj.notes || '(none)'}`;
        sections.push(line);
        loadedMentions.push({ label: `@task: ${taskObj.title}`, chars: line.length });
      }
    } else if (mn.kind === 'chat') {
      const otherConv = (state.aiRepo.conversations || []).find((c) => c.id === mn.id);
      if (otherConv) {
        const line = `\n## Mentioned Conversation: ${otherConv.title}\nSummary: ${otherConv.summary || otherConv.folderPath}`;
        sections.push(line);
        loadedMentions.push({ label: `@chat: ${otherConv.title}`, chars: line.length });
      }
    }
  }

  return {
    prompt: sections.join('\n'),
    loadedRules,
    loadedSkills,
    loadedMaterials,
    loadedMentions,
  };
}

async function buildAiSystemPrompt(opts) {
  const res = await buildAiSystemPromptDetailed(opts);
  return res.prompt;
}

function getVerifyShotsBranchName(previewBranch) {
  return `verify-shots/${String(previewBranch || '').replace(/[^a-zA-Z0-9._-]/g, '-')}`;
}

let branchVerifyTimers = {};

async function checkBranchCloudVerify(conv, silent = false) {
  if (!conv || !conv.branch) return;
  const { owner, repo } = getBoundRepoOwnerAndName(conv);
  if (!owner || !repo) return;

  const existing = state.aiRepo.branchVerify[conv.id] || {};
  state.aiRepo.branchVerify[conv.id] = { ...existing, loading: true };
  if (!silent && state.view === 'chats') renderAll();

  const run = await fetchBranchVerifyRun({
    owner,
    repo,
    branch: conv.branch,
    workflowFile: 'verify-ui.yml',
    token: state.settings.token || '',
  });

  if (!run) {
    state.aiRepo.branchVerify[conv.id] = {
      status: 'pending',
      htmlUrl: '',
      headSha: '',
      desktopImg: existing.desktopImg || '',
      mobileImg: existing.mobileImg || '',
      report: existing.report || null,
      loading: false,
    };
    if (state.view === 'chats') renderAll();
    return;
  }

  let desktopImg = existing.desktopImg || '';
  let mobileImg = existing.mobileImg || '';
  let report = existing.report || null;

  if (run.status === 'passed' || run.status === 'failed') {
    const shotBranch = getVerifyShotsBranchName(conv.branch);
    const token = state.settings.token || '';
    const [dImg, mImg, repRes] = await Promise.all([
      readExternalRepoDataUrl({ owner, repo, branch: shotBranch, path: 'desktop-verify.png', token }).catch(() => ''),
      readExternalRepoDataUrl({ owner, repo, branch: shotBranch, path: 'mobile-verify.png', token }).catch(() => ''),
      readExternalRepoFile({ owner, repo, branch: shotBranch, path: 'report.json', token }).catch(() => null),
    ]);
    if (dImg) desktopImg = dImg;
    if (mImg) mobileImg = mImg;
    if (repRes?.content) {
      try {
        report = JSON.parse(repRes.content);
      } catch {
        // ignore
      }
    }
  }

  state.aiRepo.branchVerify[conv.id] = {
    status: run.status,
    htmlUrl: run.htmlUrl,
    headSha: run.headSha,
    desktopImg,
    mobileImg,
    report,
    loading: false,
  };
  if (state.view === 'chats') renderAll();

  if (branchVerifyTimers[conv.id]) {
    clearTimeout(branchVerifyTimers[conv.id]);
    delete branchVerifyTimers[conv.id];
  }
  if (run.status === 'running') {
    branchVerifyTimers[conv.id] = setTimeout(() => {
      if (conv.branch && state.selectedChatId === conv.id) {
        checkBranchCloudVerify(conv, true);
      }
    }, 8000);
  }
}

async function mergeConversationBranchToMain(conv) {
  if (!conv || !conv.branch) return;
  const { owner, repo, branch: baseBranch } = getBoundRepoOwnerAndName(conv);
  if (!owner || !repo) return;
  if (isRepoProtected(repo) || isRepoProtected(`${owner}/${repo}`)) {
    toast(`Blocked: ${repo} is in Protected Read-Only Repositories.`, 'err');
    return;
  }
  if (!state.settings.token) {
    toast('Add your Fine-Grained GitHub PAT in Settings to merge.', 'err');
    openSettingsModal('github');
    return;
  }
  const ok = window.confirm(`Merge preview branch "${conv.branch}" into "${baseBranch}" on ${owner}/${repo}?`);
  if (!ok) return;

  try {
    await mergeBranchIntoBase({
      owner,
      repo,
      head: conv.branch,
      base: baseBranch || 'main',
      commitMessage: `Merge ${conv.branch} (${conv.title}) via AI Conversations`,
      deleteHead: true,
      token: state.settings.token,
    });
    const mergedBranch = conv.branch;
    conv.branch = '';
    conv.prUrl = '';
    conv.status = 'executed';
    conv.updated = new Date().toISOString();
    delete state.aiRepo.branchVerify[conv.id];
    await persistAiConversationState(conv, `Mark merged: ${mergedBranch}`, [], { metadataOnly: true });
    renderAll();
    boostDeployWatch(120000, 2000);
    toast(`Merged ${mergedBranch} into ${baseBranch} — watching live deploy!`, 'ok');
  } catch (err) {
    toast(`Merge failed: ${err.message}`, 'err');
  }
}

async function persistAiConversationState(
  conv,
  commitMessage,
  extraFiles = [],
  { metadataOnly = false } = {}
) {
  const cfg = getAiRepoConfig();
  // Ensure hydrated meta.json fields are loaded before writing back to GitHub
  if (conv.repoSource === 'ai-repo' && !state.aiRepo.loadedTranscripts[conv.id]) {
    await ensureChatLoaded(conv.id);
  }
  const loaded = state.aiRepo.loadedTranscripts[conv.id];
  if (loaded?.meta) {
    mergeHydratedAiMeta(conv, loaded.meta);
  }
  const hasLoadedTranscript = Boolean(loaded && Array.isArray(loaded.turns));
  const turns = hasLoadedTranscript ? loaded.turns : [];
  const wouldWipeTranscript =
    !hasLoadedTranscript || (Number(conv.turnCount) > 0 && turns.length === 0);
  const skipTranscriptFiles = metadataOnly || wouldWipeTranscript;
  const effectiveTurnCount = skipTranscriptFiles ? Number(conv.turnCount) || turns.length : turns.length;
  const nowIso = conv.updated || new Date().toISOString();

  if (!skipTranscriptFiles) {
    const mdStr = renderTurnsToMarkdownMirror(conv, turns);
    state.aiRepo.loadedTranscripts[conv.id] = { turns, markdown: mdStr, meta: conv };
    state.chatBodies[conv.path] = { raw: mdStr, meta: conv, body: mdStr };
  } else if (loaded) {
    loaded.meta = conv;
  }

  const idx = (state.aiRepo.conversations || []).findIndex((c) => c.id === conv.id);
  if (idx >= 0) state.aiRepo.conversations[idx] = conv;
  else state.aiRepo.conversations = [conv, ...(state.aiRepo.conversations || [])];
  syncChatsIndexFromAiRepo();

  if (!cfg.token || conv.repoSource !== 'ai-repo') {
    saveLocalDrafts();
    return false;
  }

  const metaPayload = buildAiMetaPayload(conv, effectiveTurnCount, nowIso);
  const files = [...extraFiles];
  if (!skipTranscriptFiles) {
    const mdStr = renderTurnsToMarkdownMirror(conv, turns);
    const jsonlStr = turns.map((t) => JSON.stringify(t)).join('\n') + (turns.length ? '\n' : '');
    files.push(
      { path: conv.transcriptPath || `${conv.folderPath}/transcript.jsonl`, content: jsonlStr },
      { path: conv.markdownPath || `${conv.folderPath}/conversation.md`, content: mdStr }
    );
  }
  files.push(
    { path: conv.metaPath || `${conv.folderPath}/meta.json`, content: JSON.stringify(metaPayload, null, 2) + '\n' },
    { path: 'index.json', content: JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n' }
  );

  await commitMultipleFiles({
    owner: cfg.owner,
    repo: cfg.repo,
    branch: cfg.branch,
    files,
    message: commitMessage || `Update AI conversation: ${conv.title}`,
    token: cfg.token,
  });
  return true;
}

async function promoteArtifactToProjectMaterials(conv, artifact) {
  if (!conv || !artifact) return;
  const content = await loadAiRepoTextFile(artifact.path);
  if (!content || content.startsWith(AI_LOAD_ERR_PREFIX) || content.startsWith('_Unable')) {
    toast('Could not load artifact content to promote.', 'err');
    return;
  }
  const projId = normalizeAiProjectId(conv.project);
  const targetPath = `projects/${projId}/_materials/${artifact.name}`;
  let projObj = (state.aiRepo.projects || []).find((p) => doesProjectMatch(p.id, projId, p.repo, conv.repo));
  let createdProjMeta = false;
  if (!projObj) {
    createdProjMeta = true;
    projObj = {
      id: projId,
      name: projId,
      repo: conv.repo || '',
      protected: isRepoProtected(projId),
      defaultModel: state.settings.defaultAiModel || 'google/gemini-2.5-flash',
      notes: '',
      folderPath: `projects/${projId}`,
      materials: [],
      conversationCount: 1,
      lastUpdated: new Date().toISOString(),
    };
    state.aiRepo.projects = [projObj, ...(state.aiRepo.projects || [])];
  }
  if (!projObj.materials.some((m) => m.path === targetPath)) {
    projObj.materials.push({ name: artifact.name, path: targetPath, size: content.length });
  }
  state.aiRepo.loadedFiles[targetPath] = content;

  const cfg = getAiRepoConfig();
  if (cfg.token) {
    try {
      const commitFiles = [
        { path: targetPath, content },
        { path: 'index.json', content: JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n' },
      ];
      if (createdProjMeta) {
        commitFiles.unshift({
          path: `projects/${projId}/_project.json`,
          content:
            JSON.stringify(
              {
                id: projObj.id,
                name: projObj.name,
                repo: projObj.repo,
                protected: projObj.protected,
                defaultModel: projObj.defaultModel,
                notes: projObj.notes,
              },
              null,
              2
            ) + '\n',
        });
      }
      await commitMultipleFiles({
        owner: cfg.owner,
        repo: cfg.repo,
        branch: cfg.branch,
        files: commitFiles,
        message: `Promote ${artifact.name} to ${projId} project materials`,
        token: cfg.token,
      });
      toast(`Promoted ${artifact.name} to ${projId} Project Materials!`, 'ok');
    } catch (err) {
      toast(`Promote failed: ${err.message}`, 'err');
    }
  } else {
    saveLocalDrafts();
    toast('Promoted locally (connect GitHub PAT to commit)', 'ok');
  }
  renderAll();
}

function openAddMaterialOrSkillModal(kind, projectId = '') {
  const isSkill = kind === 'skill';
  const card = openModal(`
    <div class="modal-header">
      <h3>${isSkill ? 'New Global Skill (SKILL.md)' : `New Project Material (${escapeHtml(normalizeAiProjectId(projectId))})`}</h3>
      <button type="button" class="icon-btn" data-close-modal>✕</button>
    </div>
    <form id="aiAddMatForm" class="form-grid">
      <div class="form-field full">
        <label>${isSkill ? 'Skill Slug Name' : 'Filename (.md)'}</label>
        <input type="text" class="glass-input" name="name" required placeholder="${isSkill ? 'e.g. design-audit' : 'e.g. api-spec.md'}" />
      </div>
      ${
        isSkill
          ? `<div class="form-field full">
              <label>Short Description</label>
              <input type="text" class="glass-input" name="desc" placeholder="When and how models should apply this skill..." />
            </div>`
          : ''
      }
      <div class="form-field full">
        <label>Markdown Content</label>
        <textarea class="glass-textarea mono" name="content" required placeholder="# Instructions / Context&#10;&#10;- Rule 1&#10;- Rule 2"></textarea>
      </div>
      <div class="modal-footer full" style="grid-column:1/-1;">
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
        <button type="submit" class="btn btn-primary btn-sm">Save &amp; Commit</button>
      </div>
    </form>
  `);

  card.querySelector('#aiAddMatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const rawName = String(fd.get('name') || '').trim();
    const rawContent = String(fd.get('content') || '').trim();
    const desc = String(fd.get('desc') || '').trim();
    const cfg = getAiRepoConfig();
    closeModal();

    if (isSkill) {
      const slug = slugify(rawName);
      const path = `_global/skills/${slug}/SKILL.md`;
      const fullMd = `---\nname: ${slug}\ndescription: ${desc || slug}\n---\n\n${rawContent}\n`;
      state.aiRepo.global = state.aiRepo.global || { rules: [], skills: [] };
      const existing = state.aiRepo.global.skills.find((s) => s.id === slug);
      if (existing) {
        existing.description = desc || slug;
      } else {
        state.aiRepo.global.skills.push({ id: slug, name: slug, description: desc || slug, path });
      }
      state.aiRepo.loadedFiles[path] = fullMd;
      if (cfg.token) {
        try {
          await commitMultipleFiles({
            owner: cfg.owner,
            repo: cfg.repo,
            branch: cfg.branch,
            files: [
              { path, content: fullMd },
              { path: 'index.json', content: JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n' },
            ],
            message: `Add global skill: ${slug}`,
            token: cfg.token,
          });
          toast(`Committed global skill "${slug}" to ${cfg.owner}/${cfg.repo}`, 'ok');
        } catch (err) {
          toast(`Skill commit failed: ${err.message}`, 'err');
        }
      } else {
        saveLocalDrafts();
        toast('Saved skill locally', 'ok');
      }
    } else {
      let fname = rawName.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
      if (!fname.toLowerCase().endsWith('.md')) fname += '.md';
      const projId = normalizeAiProjectId(projectId);
      const path = `projects/${projId}/_materials/${fname}`;
      let projObj = (state.aiRepo.projects || []).find((p) => doesProjectMatch(p.id, projId, p.repo));
      let createdProjMeta = false;
      if (!projObj) {
        createdProjMeta = true;
        projObj = {
          id: projId,
          name: projId,
          repo: `${cfg.owner}/${projId}`,
          protected: isRepoProtected(projId),
          defaultModel: state.settings.defaultAiModel || 'google/gemini-2.5-flash',
          notes: '',
          folderPath: `projects/${projId}`,
          materials: [],
          conversationCount: 0,
          lastUpdated: new Date().toISOString(),
        };
        state.aiRepo.projects = [projObj, ...(state.aiRepo.projects || [])];
      }
      if (!projObj.materials.some((m) => m.path === path)) {
        projObj.materials.push({ name: fname, path, size: rawContent.length });
      }
      state.aiRepo.loadedFiles[path] = rawContent + '\n';
      if (cfg.token) {
        try {
          const commitFiles = [
            { path, content: rawContent + '\n' },
            { path: 'index.json', content: JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n' },
          ];
          if (createdProjMeta) {
            commitFiles.unshift({
              path: `projects/${projId}/_project.json`,
              content:
                JSON.stringify(
                  {
                    id: projObj.id,
                    name: projObj.name,
                    repo: projObj.repo,
                    protected: projObj.protected,
                    defaultModel: projObj.defaultModel,
                    notes: projObj.notes,
                  },
                  null,
                  2
                ) + '\n',
            });
          }
          await commitMultipleFiles({
            owner: cfg.owner,
            repo: cfg.repo,
            branch: cfg.branch,
            files: commitFiles,
            message: `Add project material ${fname} to ${projId}`,
            token: cfg.token,
          });
          toast(`Committed material "${fname}" to ${projId}`, 'ok');
        } catch (err) {
          toast(`Material commit failed: ${err.message}`, 'err');
        }
      } else {
        saveLocalDrafts();
        toast('Saved material locally', 'ok');
      }
    }
    renderAll();
  });
}

async function approveProposedNewProject(conv, proposal) {
  if (!state.settings.token) {
    toast('Add your Fine-Grained GitHub PAT in Settings first.', 'err');
    openSettingsModal('github');
    return;
  }
  try {
    const created = await createGitHubRepo({
      name: proposal.name,
      description: proposal.description || '',
      isPrivate: proposal.isPrivate !== false,
      autoInit: true,
      token: state.settings.token,
    });
    const cfg = getAiRepoConfig();
    try {
      const [repoOwner, repoName] = String(created.fullName || '').split('/');
      if (repoOwner && repoName) {
        await seedNewRepoGlobalRules({
          owner: repoOwner,
          repo: repoName,
          branch: created.defaultBranch || 'main',
          title: created.name,
          aiOwner: cfg.owner,
          aiRepo: cfg.repo,
          aiBranch: cfg.branch,
          token: state.settings.token,
        });
      }
    } catch (seedErr) {
      console.warn('Global rules seed skipped:', seedErr);
    }
    state.liveRepos = [created, ...(state.liveRepos || []).filter((r) => r.id.toLowerCase() !== created.id.toLowerCase())];
    upsertProjectEntry({
      id: created.id,
      name: created.name,
      title: created.name,
      repo: created.fullName,
      status: 'active',
      pinned: true,
      notes: created.description || '',
      tags: [],
    });
    await saveProjects(`Add new project ${created.name} via AI conversation`);

    const newProjEntry = {
      id: created.name,
      name: created.name,
      repo: created.fullName,
      protected: false,
      defaultModel: state.settings.defaultAiModel || 'google/gemini-2.5-flash',
      notes: created.description || '',
      folderPath: `projects/${created.name}`,
      materials: [{ name: 'README.md', path: `projects/${created.name}/_materials/README.md`, size: 0 }],
      conversationCount: 0,
      lastUpdated: new Date().toISOString(),
    };
    state.aiRepo.projects = [newProjEntry, ...(state.aiRepo.projects || [])];
    await commitMultipleFiles({
      owner: cfg.owner,
      repo: cfg.repo,
      branch: cfg.branch,
      files: [
        {
          path: `projects/${created.name}/_project.json`,
          content: JSON.stringify(
            {
              id: newProjEntry.id,
              name: newProjEntry.name,
              repo: newProjEntry.repo,
              protected: false,
              defaultModel: newProjEntry.defaultModel,
              notes: newProjEntry.notes,
            },
            null,
            2
          ) + '\n',
        },
        {
          path: `projects/${created.name}/_materials/README.md`,
          content: `# ${created.name} — Project Materials\n\n${created.description || 'Shared project context.'}\n`,
        },
        { path: 'index.json', content: JSON.stringify(buildAiRepoIndexPayload(), null, 2) + '\n' },
      ],
      message: `Scaffold project folder ${created.name}`,
      token: cfg.token,
    });

    proposal.status = 'created';
    proposal.htmlUrl = created.htmlUrl;
    renderAll();
    toast(`Created GitHub repo ${created.fullName} & project folder!`, 'ok');
  } catch (err) {
    toast(`Repo creation failed: ${err.message}`, 'err');
  }
}

function updateStreamingBubbleInDom() {
  const el = document.getElementById('aiStreamingTurn');
  if (!el) return;
  const comp = state.aiRepo.composer;
  const statusEl = el.querySelector('[data-stream-status]');
  if (statusEl) statusEl.textContent = comp.streamStatus || 'Streaming…';

  const thinkWrap = el.querySelector('[data-stream-thinking]');
  if (thinkWrap) {
    if (comp.streamThinking) {
      thinkWrap.classList.remove('hidden');
      const body = thinkWrap.querySelector('.ai-turn-details-body');
      if (body) body.textContent = comp.streamThinking;
    } else {
      thinkWrap.classList.add('hidden');
    }
  }

  const toolsWrap = el.querySelector('[data-stream-tools]');
  if (toolsWrap) {
    if (comp.streamToolCalls.length) {
      toolsWrap.classList.remove('hidden');
      const chips = toolsWrap.querySelector('.ai-tool-chips');
      if (chips) {
        chips.innerHTML = comp.streamToolCalls
          .map((tc) => {
            const sym = tc.status === 'running' ? '⟳' : tc.status === 'error' ? '✕' : '✓';
            return `<span class="muted-chip">${sym} ${escapeHtml(tc.name)}${tc.summary ? `: ${escapeHtml(tc.summary.slice(0, 34))}` : ''}</span>`;
          })
          .join('');
      }
    } else {
      toolsWrap.classList.add('hidden');
    }
  }

  const bodyEl = el.querySelector('[data-stream-body]');
  if (bodyEl) {
    bodyEl.innerHTML = comp.streamText ? renderMarkdown(comp.streamText) : '<p style="color:var(--text-muted);">Waiting for model…</p>';
  }

  const scroller = document.getElementById('aiTurnsScroll');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
}

async function runConversationCompaction(conv, { silent = false, signal = null } = {}) {
  if (!conv) return false;
  const orKey = (state.settings.openRouterKey || '').trim();
  if (!orKey) {
    if (!silent) toast('Add your OpenRouter API key in Settings to compact history.', 'err');
    return false;
  }
  await ensureChatLoaded(conv.id);
  const loaded = state.aiRepo.loadedTranscripts[conv.id] || { turns: [] };
  const activeModel = state.aiRepo.composer.model || conv.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash';
  const packed = packConversationContext({
    model: activeModel,
    compactedSummary: conv.compactedSummary || '',
    compactedUpToTurnId: conv.compactedUpToTurnId || '',
    historyTurns: loaded.turns || [],
  });

  if (!packed.compactionCandidates.length) {
    if (!silent) toast('Not enough older turns to compact yet (keeps newest 6 turns intact).', 'ok');
    return false;
  }

  if (!silent) toast(`Compacting ${packed.compactionCandidates.length} older turns…`, 'ok');
  try {
    const res = await compactConversationHistory({
      apiKey: orKey,
      model: activeModel,
      existingSummary: conv.compactedSummary || '',
      turnsToCompact: packed.compactionCandidates,
      signal,
    });
    conv.compactedSummary = res.summary;
    conv.compactedUpToTurnId = res.upToTurnId;
    conv.updated = new Date().toISOString();
    await persistAiConversationState(
      conv,
      `Compact context (${packed.compactionCandidates.length} turns): ${conv.title}`,
      [],
      { metadataOnly: true }
    ).catch(() => {});
    if (!silent) {
      toast(`Compacted ${packed.compactionCandidates.length} older turns — full history kept safe in GitHub.`, 'ok');
      renderAll();
    }
    return true;
  } catch (err) {
    if (!silent) toast(`Compaction failed: ${err.message}`, 'err');
    return false;
  }
}

async function openContextInspectorModal(conv) {
  if (!conv) return;
  await ensureChatLoaded(conv.id);
  const comp = state.aiRepo.composer;
  const activeModel = comp.model || conv.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash';
  const modelMeta = getModelMeta(activeModel);
  const loaded = state.aiRepo.loadedTranscripts[conv.id] || { turns: [] };
  const grouped = getAiProjectsGrouped();
  const projectMeta = grouped.all.find((p) =>
    doesProjectMatch(p.id, conv.project, p.repo, conv.repo)
  );

  const detailed = await buildAiSystemPromptDetailed({
    conv,
    projectMeta,
    activeSkills: comp.activeSkills || [],
    mentions: comp.mentions || [],
    planOnly: comp.mode === 'plan',
  });
  const packed = packConversationContext({
    model: activeModel,
    systemPrompt: detailed.prompt,
    compactedSummary: conv.compactedSummary || '',
    compactedUpToTurnId: conv.compactedUpToTurnId || '',
    historyTurns: loaded.turns || [],
    userMessage: comp.text || '',
    userImages: comp.pendingImages || [],
  });

  const barColor = packed.fillPct >= 80 ? 'var(--rose)' : packed.fillPct >= 55 ? 'var(--amber)' : 'var(--accent)';
  const card = openModal(`
    <div class="modal-header">
      <h3>Context &amp; Token Inspector</h3>
      <button type="button" class="icon-btn" data-close-modal>✕</button>
    </div>
    <div class="ctx-inspector-body">
      <div class="ctx-meter-box">
        <div class="ctx-meter-top">
          <strong>${escapeHtml(modelMeta.label)}</strong>
          <span class="mono" style="font-size:12px;color:var(--text-secondary);">
            ~${formatTokenCompact(packed.estimatedPromptTokens)} / ${formatTokenCompact(packed.budgetTokens)} budget (${packed.fillPct}%)
          </span>
        </div>
        <div class="ctx-progress-track">
          <div class="ctx-progress-fill" style="width:${packed.fillPct}%;background:${barColor};"></div>
        </div>
        <div class="ctx-meter-meta">
          <span>Model window: ${formatTokenCompact(modelMeta.contextWindow)}</span>
          <span>Turns packed: ${packed.includedTurnCount} / ${packed.totalTurnCount}</span>
          <span>Session cost: ${formatUsdCompact(conv.totalCostUsd || 0)}</span>
        </div>
      </div>

      <div class="ctx-section-grid">
        <div class="ctx-chip-block">
          <div class="ctx-block-label">Global Rules (${detailed.loadedRules.length})</div>
          <div class="ai-files-grid">
            ${detailed.loadedRules.map((r) => `<span class="muted-chip">${escapeHtml(r.name)}</span>`).join('') || '<span style="font-size:12px;color:var(--text-muted);">None loaded</span>'}
          </div>
        </div>
        <div class="ctx-chip-block">
          <div class="ctx-block-label">Active Skills (${detailed.loadedSkills.length})</div>
          <div class="ai-files-grid">
            ${detailed.loadedSkills.map((s) => `<span class="muted-chip">⚡ ${escapeHtml(s.name)}</span>`).join('') || '<span style="font-size:12px;color:var(--text-muted);">None toggled</span>'}
          </div>
        </div>
        <div class="ctx-chip-block">
          <div class="ctx-block-label">Project Materials (${detailed.loadedMaterials.length})</div>
          <div class="ai-files-grid">
            ${detailed.loadedMaterials.map((m) => `<span class="muted-chip">📄 ${escapeHtml(m.name)}</span>`).join('') || '<span style="font-size:12px;color:var(--text-muted);">None</span>'}
          </div>
        </div>
        <div class="ctx-chip-block">
          <div class="ctx-block-label">Attached @Mentions (${detailed.loadedMentions.length})</div>
          <div class="ai-files-grid">
            ${detailed.loadedMentions.map((m) => `<span class="muted-chip">${escapeHtml(m.label)}</span>`).join('') || '<span style="font-size:12px;color:var(--text-muted);">None</span>'}
          </div>
        </div>
      </div>

      ${
        conv.compactedSummary
          ? `<details class="ai-turn-details">
              <summary>Compacted Summary Active (${conv.compactedSummary.length} chars)</summary>
              <div class="ai-turn-details-body">${escapeHtml(conv.compactedSummary)}</div>
            </details>`
          : ''
      }

      <details class="ai-turn-details">
        <summary>Inspect Compiled System Prompt (${detailed.prompt.length} chars)</summary>
        <div class="ai-turn-details-body" style="max-height:220px;overflow:auto;">${escapeHtml(packed.systemPromptCompiled)}</div>
      </details>

      <div class="modal-footer">
        ${
          conv.compactedSummary
            ? '<button type="button" class="btn btn-ghost btn-xs" id="ctxClearCompactBtn" style="margin-right:auto;">Clear Compaction</button>'
            : ''
        }
        <button type="button" class="btn btn-sm" id="ctxCompactNowBtn" ${packed.compactionCandidates.length ? '' : 'disabled'}>Compact Now (${packed.compactionCandidates.length} turns)</button>
        <button type="button" class="btn btn-primary btn-sm" data-close-modal>Done</button>
      </div>
    </div>
  `);

  card.querySelector('#ctxCompactNowBtn')?.addEventListener('click', async () => {
    closeModal();
    await runConversationCompaction(conv, { silent: false });
  });
  card.querySelector('#ctxClearCompactBtn')?.addEventListener('click', async () => {
    conv.compactedSummary = '';
    conv.compactedUpToTurnId = '';
    closeModal();
    await persistAiConversationState(conv, `Clear compaction: ${conv.title}`, [], { metadataOnly: true }).catch(() => {});
    toast('Cleared compacted summary — full recent window restored.', 'ok');
    renderAll();
  });
}

function renderUnifiedPatchHtml(patchText) {
  if (!patchText) return '<div style="padding:10px;font-size:12px;color:var(--text-muted);">Binary or large diff omitted by GitHub API.</div>';
  return `<pre class="diff-pre">${patchText
    .split('\n')
    .slice(0, 260)
    .map((line) => {
      const cls = line.startsWith('@@')
        ? 'diff-hunk'
        : line.startsWith('+')
        ? 'diff-add'
        : line.startsWith('-')
        ? 'diff-del'
        : 'diff-ctx';
      return `<span class="diff-line ${cls}">${escapeHtml(line)}</span>`;
    })
    .join('\n')}</pre>`;
}

async function openBranchDiffModal(conv) {
  if (!conv || !conv.branch) return;
  const { owner, repo, branch: baseBranch } = getBoundRepoOwnerAndName(conv);
  if (!owner || !repo) return;

  const card = openModal(`
    <div class="modal-header">
      <h3>Preview Diff · <code>${escapeHtml(conv.branch)}</code></h3>
      <button type="button" class="icon-btn" data-close-modal>✕</button>
    </div>
    <div id="diffModalContent" class="empty-state" style="padding:24px;">Loading diff against <strong>${escapeHtml(baseBranch)}</strong>…</div>
  `);

  try {
    const cmp = await compareBranches({
      owner,
      repo,
      base: baseBranch || 'main',
      head: conv.branch,
      token: state.settings.token || '',
    });
    const totalAdd = cmp.files.reduce((a, f) => a + f.additions, 0);
    const totalDel = cmp.files.reduce((a, f) => a + f.deletions, 0);
    const bodyEl = card.querySelector('#diffModalContent');
    if (!bodyEl) return;

    bodyEl.outerHTML = `
      <div class="diff-modal-body">
        <div class="diff-summary-bar">
          <span><strong>${cmp.files.length}</strong> file${cmp.files.length === 1 ? '' : 's'} changed · <strong>${cmp.totalCommits}</strong> commit${cmp.totalCommits === 1 ? '' : 's'} ahead of <code>${escapeHtml(baseBranch)}</code></span>
          <span class="mono"><span style="color:var(--green);">+${totalAdd}</span> <span style="color:var(--rose);">-${totalDel}</span></span>
        </div>
        <div class="diff-files-list">
          ${
            cmp.files
              .map(
                (f, i) => `
            <details class="diff-file-card" ${i < 3 ? 'open' : ''}>
              <summary class="diff-file-head">
                <span class="diff-file-name">${escapeHtml(f.filename)}</span>
                <span class="diff-file-stats mono">
                  <span class="badge">${escapeHtml(f.status)}</span>
                  <span style="color:var(--green);">+${f.additions}</span>
                  <span style="color:var(--rose);">-${f.deletions}</span>
                </span>
              </summary>
              <div class="diff-patch-wrap">${renderUnifiedPatchHtml(f.patch)}</div>
            </details>`
              )
              .join('') || '<div class="empty-state">No file differences between this branch and base.</div>'
          }
        </div>
        <div class="modal-footer">
          ${cmp.htmlUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(cmp.htmlUrl)}" target="_blank" rel="noopener" style="margin-right:auto;">GitHub Diff&nbsp;↗</a>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Close</button>
          <button type="button" class="btn btn-primary btn-sm" id="diffModalMergeBtn">Merge to Main</button>
        </div>
      </div>
    `;
    card.querySelector('#diffModalMergeBtn')?.addEventListener('click', () => {
      closeModal();
      mergeConversationBranchToMain(conv);
    });
  } catch (err) {
    const bodyEl = card.querySelector('#diffModalContent');
    if (bodyEl) bodyEl.innerHTML = `<p style="color:var(--rose);margin:0;">Could not load diff: ${escapeHtml(err.message)}</p>`;
  }
}

async function sendLiveAiConversationMessage(conv, overrideText = null) {
  const comp = state.aiRepo.composer;
  if (comp.streaming) return;
  const text = String(overrideText !== null ? overrideText : comp.text || '').trim();
  const images = [...(comp.pendingImages || [])];
  if (!text && !images.length) return;

  // Handle instant /compact slash command directly without burning an agent turn
  if (/^\/compact\b/i.test(text) && !images.length) {
    comp.text = '';
    comp.popup = null;
    await runConversationCompaction(conv, { silent: false });
    return;
  }

  await ensureChatLoaded(conv.id);
  const loaded = state.aiRepo.loadedTranscripts[conv.id];
  if (
    !loaded ||
    loaded.loadFailed ||
    (Number(conv.turnCount) > 0 && (!Array.isArray(loaded.turns) || loaded.turns.length === 0))
  ) {
    toast('Could not load existing transcript from GitHub — tap Refresh before sending to prevent overwriting history.', 'err');
    return;
  }
  const historyBeforeSend = [...(loaded.turns || [])];
  const nowIso = new Date().toISOString();

  // Prepare image files for atomic commit into attachments/
  const extraFiles = [];
  const attNames = [];
  for (const img of images) {
    const safeName = img.name || `img_${Date.now()}.png`;
    const attPath = `${conv.folderPath}/attachments/${safeName}`;
    attNames.push(safeName);
    extraFiles.push({ path: attPath, content: img.base64, encoding: 'base64' });
    state.aiRepo.loadedImages[attPath] = img.dataUrl;
    if (!conv.attachments.some((a) => a.path === attPath)) {
      conv.attachments.push({ name: safeName, path: attPath, size: Math.round((img.base64.length * 3) / 4) });
    }
  }

  // Append user turn immediately (tagged source: 'web' for safe bidirectional PC sync)
  const userTurn = {
    id: `turn_${historyBeforeSend.length + 1}`,
    role: 'user',
    source: 'web',
    timestamp: nowIso,
    text: text || '(Image attachment)',
    attachments: attNames,
  };
  loaded.turns = [...historyBeforeSend, userTurn];
  conv.turnCount = loaded.turns.length;
  conv.updated = nowIso;
  if (!conv.summary) conv.summary = (text || 'Image attachment').slice(0, 140);

  const selectedModel = comp.model || conv.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash';
  conv.model = selectedModel;
  const planOnly = comp.mode === 'plan';
  const useWebSearch = Boolean(comp.webSearch);
  const mentionsSnapshot = [...(comp.mentions || [])];
  const skillsSnapshot = [...(comp.activeSkills || [])];

  // Reset composer inputs
  comp.text = '';
  comp.mentions = [];
  comp.pendingImages = [];
  comp.popup = null;

  const orKey = (state.settings.openRouterKey || '').trim();

  // If no OpenRouter API key is configured yet, save note/turn cleanly to GitHub & guide user
  if (!orKey) {
    renderAll();
    try {
      await persistAiConversationState(conv, `Append turn to ${conv.title}`, extraFiles);
      toast('Saved turn to GitHub (add OpenRouter key in Settings → AI Conversations for live AI replies)', 'ok', {
        actionLabel: 'Add Key',
        onAction: () => openSettingsModal('ai'),
        duration: 7000,
      });
    } catch (err) {
      toast(`Commit failed: ${err.message}`, 'err');
    }
    renderAll();
    return;
  }

  // Live OpenRouter Streaming Agent Turn (up to 25 rounds + dynamic context + auto-compaction)!
  const abortCtrl = new AbortController();
  comp.streaming = true;
  comp.streamText = '';
  comp.streamThinking = '';
  comp.streamToolCalls = [];
  comp.streamStatus = 'Preparing context…';
  comp.streamPromptTokens = 0;
  comp.streamCostUsd = 0;
  comp.abortController = abortCtrl;
  renderAll();
  const scroller = document.getElementById('aiTurnsScroll');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;

  const { owner: boundOwner, repo: boundRepo, branch: boundBranch } = getBoundRepoOwnerAndName(conv);
  const grouped = getAiProjectsGrouped();
  const projectMeta = grouped.all.find((p) =>
    doesProjectMatch(p.id, conv.project, p.repo, conv.repo)
  );
  const protectedLock = isRepoProtected(conv.project) || isRepoProtected(conv.repo);
  const toolCtx = {
    boundProject: normalizeAiProjectId(conv.project),
    boundRepoOwner: boundOwner,
    boundRepoName: boundRepo,
    boundBranch: boundBranch || 'main',
    previewBranch: conv.branch || `ai/${conv.slug || slugify(conv.title)}`,
    activePreviewBranch: conv.branch || '',
    convSlug: conv.slug || slugify(conv.title),
    convTitle: conv.title,
    planOnly,
    isProtected: protectedLock,
    token: state.settings.token || '',
    signal: abortCtrl.signal,
    fileCache: new Map(),
    deletedPaths: new Set(),
    onCodeEdits: async (effect) => {
      conv.branch = effect.branch;
      toolCtx.activePreviewBranch = effect.branch;
      if (effect.prUrl) conv.prUrl = effect.prUrl;
      conv.status = 'active';
    },
    onCiResult: () => {
      if (conv.branch) setTimeout(() => checkBranchCloudVerify(conv, true), 1500);
    },
    onWriteArtifact: async ({ filename, content }) => {
      const artPath = `${conv.folderPath}/artifacts/${filename}`;
      extraFiles.push({ path: artPath, content: content + '\n' });
      state.aiRepo.loadedFiles[artPath] = content + '\n';
      if (!conv.artifacts.some((a) => a.path === artPath)) {
        conv.artifacts.push({ name: filename, path: artPath, size: content.length });
      }
      state.aiRepo.auxOpen = true;
      state.aiRepo.auxTab = 'artifacts';
      state.aiRepo.activeFilePath = artPath;
      return { path: artPath, filename };
    },
    onCreateTask: async (taskPayload) => {
      return createQuickTask({
        ...taskPayload,
        projectId: resolveCanonicalProjectId(conv.project, conv.repo),
      });
    },
    onProposeNewProject: (proposal) => {
      const list = state.aiRepo.pendingProjectProposals[conv.id] || [];
      list.push({ ...proposal, status: 'pending' });
      state.aiRepo.pendingProjectProposals[conv.id] = list;
    },
  };

  try {
    const systemPrompt = await buildAiSystemPrompt({
      conv,
      projectMeta,
      activeSkills: skillsSnapshot,
      mentions: mentionsSnapshot,
      planOnly,
    });

    // Auto-compact older history smoothly if approaching context budget
    const prePack = packConversationContext({
      model: selectedModel,
      systemPrompt,
      compactedSummary: conv.compactedSummary || '',
      compactedUpToTurnId: conv.compactedUpToTurnId || '',
      historyTurns: historyBeforeSend,
      userMessage: text,
      userImages: images,
    });
    if (prePack.shouldAutoCompact) {
      comp.streamStatus = `Auto-compacting ${prePack.compactionCandidates.length} older turns…`;
      updateStreamingBubbleInDom();
      await runConversationCompaction(conv, { silent: true, signal: abortCtrl.signal });
    }

    const tools = getAiToolDefinitions({
      planOnly,
      hasCodeRepo: Boolean(boundOwner && boundRepo),
      isProtected: protectedLock,
    });

    const result = await runOpenRouterAgentTurn({
      apiKey: orKey,
      model: selectedModel,
      systemPrompt,
      compactedSummary: conv.compactedSummary || '',
      compactedUpToTurnId: conv.compactedUpToTurnId || '',
      historyTurns: historyBeforeSend,
      userMessage: text,
      userImages: images,
      tools,
      webSearch: useWebSearch,
      maxRounds: 25,
      signal: abortCtrl.signal,
      onToolExecute: (name, args, hooks) =>
        executeAiTool(name, args, {
          ...toolCtx,
          activePreviewBranch: conv.branch || toolCtx.activePreviewBranch || '',
          onStatusUpdate: hooks?.onStatusUpdate,
        }),
      onStreamUpdate: ({ text: sText, thinking: sThink, toolCalls: sTools, statusLabel, promptTokens, costUsd }) => {
        comp.streamText = sText;
        comp.streamThinking = sThink;
        comp.streamToolCalls = sTools;
        comp.streamStatus = statusLabel;
        if (promptTokens) comp.streamPromptTokens = promptTokens;
        if (costUsd) comp.streamCostUsd = costUsd;
        updateStreamingBubbleInDom();
      },
    });

    const assistantTurn = {
      id: `turn_${loaded.turns.length + 1}`,
      role: 'assistant',
      source: 'web',
      timestamp: new Date().toISOString(),
      model: result.model || selectedModel,
      text: result.text,
      thinking: result.thinking || '',
      toolCalls: (result.toolCalls || []).map((tc) => ({ name: tc.name, summary: tc.summary })),
      citations: result.citations || [],
      usage: result.usage || null,
    };
    loaded.turns = [...loaded.turns, assistantTurn];
    conv.turnCount = loaded.turns.length;
    conv.updated = assistantTurn.timestamp;
    if (result.usage?.promptTokens) conv.lastPromptTokens = result.usage.promptTokens;
    if (result.usage?.costUsd) conv.totalCostUsd = (Number(conv.totalCostUsd) || 0) + result.usage.costUsd;

    comp.streaming = false;
    comp.abortController = null;
    renderAll();

    try {
      await persistAiConversationState(conv, `Chat turn (${selectedModel}): ${conv.title}`, extraFiles);
      toast(`Synced turn to ${getAiRepoConfig().owner}/${getAiRepoConfig().repo}`, 'ok');
    } catch (commitErr) {
      toast(`Reply generated, GitHub save failed: ${commitErr.message}`, 'err');
    }

    if (conv.branch) {
      setTimeout(() => checkBranchCloudVerify(conv, true), 4000);
    }
  } catch (err) {
    comp.streaming = false;
    comp.abortController = null;
    if (err.name === 'AbortError') {
      if (comp.streamText.trim()) {
        loaded.turns = [
          ...loaded.turns,
          {
            id: `turn_${loaded.turns.length + 1}`,
            role: 'assistant',
            source: 'web',
            timestamp: new Date().toISOString(),
            model: selectedModel,
            text: comp.streamText.trim() + '\n\n_(Stopped)_',
            thinking: comp.streamThinking || '',
            toolCalls: comp.streamToolCalls.map((tc) => ({ name: tc.name, summary: tc.summary })),
          },
        ];
        conv.turnCount = loaded.turns.length;
      }
      toast('Stopped streaming', 'ok');
    } else {
      toast(`OpenRouter error: ${err.message}`, 'err');
    }
    await persistAiConversationState(conv, `Save turn: ${conv.title}`, extraFiles).catch(() => {});
    renderAll();
  }
}

function renderAiTurnsHtml(turns, conv) {
  if (!turns || !turns.length) {
    return '<div class="empty-state">No turns in this conversation yet. Type a prompt below (or try <code>/plan</code> or <code>@</code> to attach repo files).</div>';
  }
  return turns
    .map((t) => {
      const isUser = t.role === 'user';
      const tsLabel = t.timestamp ? String(t.timestamp).replace('T', ' ').slice(0, 16) : '';
      const tools = Array.isArray(t.toolCalls) ? t.toolCalls : [];
      const atts = Array.isArray(t.attachments) ? t.attachments : [];
      const cites = Array.isArray(t.citations) ? t.citations : [];
      const usageTag =
        !isUser && t.usage?.totalTokens
          ? `<span class="muted-chip" style="padding:0 5px;font-size:10px;">${formatTokenCompact(t.usage.totalTokens)} tok${
              t.usage.costUsd ? ` · ${formatUsdCompact(t.usage.costUsd)}` : ''
            }</span>`
          : '';
      return `
        <article class="ai-turn ${isUser ? 'role-user' : 'role-assistant'}">
          <div class="ai-turn-head">
            <span class="ai-turn-role">${isUser ? 'You' : escapeHtml(t.model || 'Assistant')}</span>
            <span style="display:inline-flex;align-items:center;gap:6px;">${usageTag}<span>${escapeHtml(tsLabel)}</span></span>
          </div>
          ${
            !isUser && t.thinking
              ? `<details class="ai-turn-details">
                  <summary>Thinking notes</summary>
                  <div class="ai-turn-details-body">${escapeHtml(t.thinking)}</div>
                </details>`
              : ''
          }
          ${
            !isUser && tools.length
              ? `<details class="ai-turn-details">
                  <summary>Tool calls (${tools.length})</summary>
                  <div class="ai-tool-chips">
                    ${tools
                      .map(
                        (tc) =>
                          `<span class="muted-chip" title="${escapeHtml(tc.summary || tc.name)}">✓ ${escapeHtml(tc.name)}${
                            tc.summary ? `: ${escapeHtml(tc.summary.slice(0, 34))}` : ''
                          }</span>`
                      )
                      .join('')}
                  </div>
                </details>`
              : ''
          }
          ${
            atts.length
              ? `<div class="ai-files-grid">
                  ${atts
                    .map((a) => {
                      const attPath = `${conv?.folderPath || ''}/attachments/${a}`;
                      return `<button type="button" class="ai-file-chip" style="padding:3px 8px;font-size:11px;" data-open-attachment="${escapeHtml(attPath)}">📎 ${escapeHtml(a)}</button>`;
                    })
                    .join('')}
                </div>`
              : ''
          }
          <div class="md-content">${renderMarkdown(t.text || '')}</div>
          ${
            cites.length
              ? `<div class="ai-citations-row">
                  <span class="ai-citations-label">🌐 Sources:</span>
                  ${cites
                    .slice(0, 6)
                    .map((ct) => {
                      let host = ct.title || ct.url;
                      try {
                        host = new URL(ct.url).hostname.replace(/^www\./, '');
                      } catch {
                        // ignore
                      }
                      return `<a class="ai-cite-chip" href="${escapeHtml(ct.url)}" target="_blank" rel="noopener" title="${escapeHtml(ct.title || ct.url)}">${escapeHtml(host)}&nbsp;↗</a>`;
                    })
                    .join('')}
                </div>`
              : ''
          }
        </article>`;
    })
    .join('');
}

function openImageLightboxModal(title, src) {
  openModal(`
    <div class="modal-header">
      <h3>${escapeHtml(title)}</h3>
      <button type="button" class="icon-btn" data-close-modal>✕</button>
    </div>
    <div style="text-align:center;max-height:75dvh;overflow:auto;">
      <img src="${src}" alt="${escapeHtml(title)}" style="max-width:100%;border-radius:10px;border:1px solid var(--border-hairline);" />
    </div>
  `);
}

function scheduleSafeChatsRerender(container) {
  if (state.view !== 'chats') return;
  const active = document.activeElement;
  const isTypingInChats =
    active &&
    (active.id === 'fullChatSearch' ||
      active.id === 'globalPopoverSearch' ||
      active.id === 'aiAppendInput');
  if (isTypingInChats) {
    if (!active.dataset.deferredChatsRerender) {
      active.dataset.deferredChatsRerender = '1';
      active.addEventListener(
        'blur',
        () => {
          delete active.dataset.deferredChatsRerender;
          if (state.view === 'chats') renderFullChatsView(container);
        },
        { once: true }
      );
    }
    return;
  }
  renderFullChatsView(container);
}

function renderChatsListMarkup({ chats, selectedId, activeProjFilter, groupedProjects, repoSlug, searchQuery = '' }) {
  if (!chats.length) {
    if (state.aiRepo.source === 'needs-pat') {
      return `<div class="empty-state" style="padding:18px 14px;">
        <p style="margin:0;font-size:12.5px;">Add your Fine-Grained GitHub PAT in Settings to unlock private repo <strong>${escapeHtml(repoSlug)}</strong> and all your synced chats.</p>
        <button type="button" class="btn btn-primary btn-xs" id="mobileListAiSettingsBtn">Open GitHub Settings</button>
      </div>`;
    }
    return `<div class="empty-state" style="padding:16px;">${
      String(searchQuery || '').trim()
        ? 'No conversations match your search.'
        : 'No conversations in this project yet.'
    }</div>`;
  }

  const renderChatItemBtn = (c, showProjectBadge) => `
    <button type="button" class="chat-item ${selectedId && selectedId === c.id ? 'active' : ''}" data-select-chat="${escapeHtml(c.id)}">
      <div class="chat-item-title">${c.pinned ? '★ ' : ''}${escapeHtml(c.title)}</div>
      <div class="chat-item-summary">${escapeHtml(c.summary || c.folderPath || c.path)}</div>
      <div class="chat-item-meta">
        ${
          showProjectBadge
            ? `<span class="badge"><span class="lang-dot" style="background:${getProjectStatusMeta(c.project).color};width:6px;height:6px;"></span>${escapeHtml(normalizeAiProjectId(c.project))}</span>`
            : ''
        }
        ${c.branch ? '<span class="badge badge-in_progress">🌿 PR</span>' : ''}
        ${c.turnCount ? `<span>${c.turnCount} turns</span>` : ''}
        ${c.artifacts?.length ? `<span>📄 ${c.artifacts.length}</span>` : ''}
        <span>${escapeHtml(String(c.updated || '').slice(0, 10))}</span>
      </div>
    </button>`;

  if (activeProjFilter) {
    return chats.map((c) => renderChatItemBtn(c, true)).join('');
  }

  // Unfiltered ("All Projects"): group conversations by project with collapsible toggles
  const groupMap = new Map();
  for (const c of chats) {
    const matchedProj = (groupedProjects?.all || []).find((p) => matchesAiChatProject(c, p.id, p.repo)) || null;
    const rawId = normalizeAiProjectId(c.project);
    const groupId = matchedProj ? matchedProj.id : rawId;
    const groupKey = groupId.toLowerCase();
    if (!groupMap.has(groupKey)) {
      const label = matchedProj ? getAiProjectDisplayLabel(matchedProj) : groupId === 'other' ? 'Other / General' : groupId;
      const color = groupId === 'other' ? '#94a3b8' : getProjectStatusMeta(groupId).color;
      groupMap.set(groupKey, {
        key: groupKey,
        id: groupId,
        label,
        tooltip: matchedProj?.repo ? `${label} (${matchedProj.repo})` : label,
        color,
        protected: Boolean(matchedProj?.protected || isRepoProtected(groupId) || isRepoProtected(c.repo)),
        latestUpdated: '',
        items: [],
      });
    }
    const g = groupMap.get(groupKey);
    g.items.push(c);
    const upd = String(c.updated || c.created || '');
    if (upd && upd > g.latestUpdated) g.latestUpdated = upd;
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => {
    if (a.id === 'other') return 1;
    if (b.id === 'other') return -1;
    return (
      String(b.latestUpdated || '').localeCompare(String(a.latestUpdated || '')) ||
      b.items.length - a.items.length ||
      a.label.localeCompare(b.label)
    );
  });

  const hasSearch = Boolean(String(searchQuery || '').trim());
  return groups
    .map((g) => {
      const isCollapsed = !hasSearch && state.aiRepo.collapsedProjectGroups.has(g.key);
      return `
        <div class="ai-chat-group ${isCollapsed ? 'is-collapsed' : ''}" data-chat-group="${escapeHtml(g.key)}">
          <div class="ai-chat-group-head-row">
            <button type="button" class="ai-chat-group-toggle" data-toggle-chat-group="${escapeHtml(g.key)}" aria-expanded="${!isCollapsed}" title="Toggle ${escapeHtml(g.label)} conversations">
              <span class="group-chevron" aria-hidden="true">▾</span>
              <span class="lang-dot" style="background:${g.color};width:6px;height:6px;" aria-hidden="true"></span>
              <span class="ai-chat-group-name" title="${escapeHtml(g.tooltip)}">${escapeHtml(g.label)}${g.protected ? ' 🔒' : ''}</span>
              <span class="muted-chip ai-chat-group-count">${g.items.length}</span>
            </button>
            <div class="ai-chat-group-actions">
              <button type="button" class="ai-chat-group-filter-btn" data-focus-chat-project="${escapeHtml(g.id)}" title="Filter to ${escapeHtml(g.label)}" aria-label="Filter conversations to ${escapeHtml(g.label)}">Filter</button>
              <button type="button" class="ai-proj-row-add" data-new-chat-proj="${escapeHtml(g.id)}" title="New conversation in ${escapeHtml(g.label)}" aria-label="New conversation in ${escapeHtml(g.label)}">+</button>
            </div>
          </div>
          ${
            isCollapsed
              ? ''
              : `<div class="ai-chat-group-items">
                  ${g.items.map((c) => renderChatItemBtn(c, false)).join('')}
                </div>`
          }
        </div>`;
    })
    .join('');
}

function renderFullChatsView(container) {
  const cfg = getAiRepoConfig();
  const repoSlug = `${cfg.owner}/${cfg.repo}`;
  const groupedProjects = getAiProjectsGrouped();
  const activeProjFilter = state.aiRepo.activeProjectFilter || state.scopeProjectId || '';
  const allConvsCount = (state.chatsIndexDoc.chats || []).length;

  const chats = getFilteredChats(state.chatFilter.query, state.chatFilter.status);
  const selected = chats.find((c) => c.id === state.selectedChatId) || chats[0] || null;
  if (selected && selected.id !== state.selectedChatId) {
    state.selectedChatId = selected.id;
    state.aiRepo.activeFilePath = '';
    state.aiRepo.composer.model = selected.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash';
  }

  const loadedAi = selected && selected.repoSource === 'ai-repo' ? state.aiRepo.loadedTranscripts[selected.id] : null;
  const loadedLegacy = selected ? state.chatBodies[selected.path] : null;
  if (selected && ((selected.repoSource === 'ai-repo' && !loadedAi) || (!selected.repoSource && !loadedLegacy))) {
    ensureChatLoaded(selected.id).then(() => {
      scheduleSafeChatsRerender(container);
    });
  }

  const selectedProjMeta = selected
    ? groupedProjects.all.find((p) => matchesAiChatProject(selected, p.id, p.repo)) || null
    : null;
  const isSelectedProtected = selected ? isRepoProtected(selected.project) || isRepoProtected(selected.repo) : false;

  const comp = state.aiRepo.composer;
  const activeModelId = comp.model || selected?.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash';
  const activeModelObj = OPENROUTER_MODELS.find((m) => m.id === activeModelId) || { id: activeModelId, label: activeModelId.split('/').pop() };
  const hasOrKey = Boolean((state.settings.openRouterKey || '').trim());

  const artifacts = selected?.artifacts || [];
  const attachments = selected?.attachments || [];
  const projMaterials = selectedProjMeta?.materials || [];
  const globalRules = state.aiRepo.global?.rules || [];
  const globalSkills = state.aiRepo.global?.skills || [];
  const proposals = selected ? state.aiRepo.pendingProjectProposals[selected.id] || [] : [];
  const verifyInfo = selected?.branch ? state.aiRepo.branchVerify[selected.id] || null : null;

  const activeProjObj = activeProjFilter
    ? groupedProjects.all.find((p) => doesProjectMatch(normalizeAiProjectId(activeProjFilter), p.id, '', p.repo)) || {
        id: normalizeAiProjectId(activeProjFilter),
        name: normalizeAiProjectId(activeProjFilter),
        title: normalizeAiProjectId(activeProjFilter) === 'other' ? 'Other / General' : activeProjFilter,
        conversationCount: chats.length,
      }
    : null;
  const activeProjValue = activeProjObj ? activeProjObj.id : '';
  const activeProjLabel = activeProjObj ? getAiProjectDisplayLabel(activeProjObj) : 'All Projects';
  const activeProjCount = activeProjObj ? activeProjObj.conversationCount ?? chats.length : allConvsCount;
  const activeProjColor = activeProjObj
    ? activeProjObj.id === 'other'
      ? '#94a3b8'
      : getProjectStatusMeta(activeProjObj.id).color
    : '#38bdf8';

  // --- Preview Branch & Cloud Playwright Verify Banner ---
  let verifyBannerHtml = '';
  if (selected?.branch) {
    const vSt = verifyInfo?.status || 'pending';
    const vClass = vSt === 'passed' ? 'is-passed' : vSt === 'failed' ? 'is-failed' : '';
    const vBadge =
      vSt === 'running'
        ? '<span class="deploy-badge is-deploying"><span class="deploy-spinner">⟳</span> Cloud Playwright Verifying…</span>'
        : vSt === 'passed'
        ? '<span class="deploy-badge is-live">✓ Cloud Verify Passed</span>'
        : vSt === 'failed'
        ? '<span class="deploy-badge is-failed">✕ Cloud Verify Failed</span>'
        : '<span class="muted-chip">Preview Branch Ready</span>';

    verifyBannerHtml = `
      <div class="ai-verify-banner ${vClass}">
        <div class="ai-verify-top">
          <div class="ai-verify-info">
            <span class="muted-chip">🌿 ${escapeHtml(selected.branch)}</span>
            ${vBadge}
          </div>
          <div class="ai-verify-actions">
            <button type="button" class="btn btn-ghost btn-xs" id="aiViewDiffBtn">View Diff</button>
            <button type="button" class="btn btn-ghost btn-xs" id="aiCheckVerifyBtn">${verifyInfo?.loading ? 'Checking…' : 'Check Verify'}</button>
            ${verifyInfo?.htmlUrl ? `<a class="btn btn-ghost btn-xs" href="${escapeHtml(verifyInfo.htmlUrl)}" target="_blank" rel="noopener">Run Log&nbsp;↗</a>` : ''}
            ${selected.prUrl ? `<a class="btn btn-ghost btn-xs" href="${escapeHtml(selected.prUrl)}" target="_blank" rel="noopener">PR&nbsp;↗</a>` : ''}
            <button type="button" class="btn btn-primary btn-xs" id="aiMergeBranchBtn">Merge to Main</button>
          </div>
        </div>
        ${
          verifyInfo?.desktopImg || verifyInfo?.mobileImg
            ? `<div class="ai-verify-shots">
                ${
                  verifyInfo.desktopImg
                    ? `<div class="ai-verify-shot-card">
                        <span>Desktop (1440×900)</span>
                        <img src="${verifyInfo.desktopImg}" alt="Desktop Cloud Verify" data-lightbox-title="Desktop Preview (1440×900)" />
                      </div>`
                    : ''
                }
                ${
                  verifyInfo.mobileImg
                    ? `<div class="ai-verify-shot-card">
                        <span>Mobile (390×844)</span>
                        <img src="${verifyInfo.mobileImg}" alt="Mobile Cloud Verify" data-lightbox-title="Mobile Preview (390×844)" />
                      </div>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
    `;
  }

  // --- Right Auxiliary Pane (Artifacts, Attachments & Scratch) ---
  let auxBodyHtml = '';
  if (selected) {
    if (state.aiRepo.auxTab === 'artifacts') {
      const scratchFiles = selected.scratch || [];
      const allConvFiles = [
        ...artifacts.map((a) => ({ ...a, kind: 'artifact' })),
        ...attachments.map((a) => ({ ...a, kind: 'attachment' })),
        ...scratchFiles.map((a) => ({ ...a, kind: 'scratch' })),
      ];
      const activePath =
        state.aiRepo.activeFilePath && allConvFiles.some((f) => f.path === state.aiRepo.activeFilePath)
          ? state.aiRepo.activeFilePath
          : allConvFiles[0]?.path || '';
      const activeFileObj = allConvFiles.find((f) => f.path === activePath) || null;

      const renderLoadErrBox = (msg, kind, filePath) => `
        <div class="empty-state" style="padding:14px;display:flex;flex-direction:column;gap:8px;align-items:center;text-align:center;">
          <span style="color:var(--rose);font-size:12px;">${escapeHtml(msg)}</span>
          <button type="button" class="btn btn-xs" data-retry-ai-asset="${escapeHtml(kind)}" data-retry-path="${escapeHtml(filePath)}">↻ Retry</button>
        </div>`;

      let previewHtml = '<div class="empty-state" style="padding:18px;">No artifacts, attachments, or scratch files yet. Ask the AI to write a plan or attach a screenshot.</div>';
      if (activeFileObj) {
        const isImg = /\.(png|jpe?g|webp|gif)$/i.test(activeFileObj.name);
        const isHtml = /\.html?$/i.test(activeFileObj.name);
        const isCode = /\.(m?js|cjs|ts|tsx|jsx|json|css|svg|ps1|sh|py|ya?ml|sql|txt)$/i.test(activeFileObj.name);

        if (isImg) {
          const cachedImg = state.aiRepo.loadedImages[activeFileObj.path];
          if (cachedImg === undefined) {
            loadAiRepoAttachmentImage(activeFileObj.path).then(() => {
              scheduleSafeChatsRerender(container);
            });
          }
          const isImgErr = typeof cachedImg === 'string' && cachedImg.startsWith(AI_LOAD_ERR_PREFIX);
          const imgIcon = activeFileObj.kind === 'attachment' ? '📎' : '🖼️';
          previewHtml = `
            <div class="ai-file-preview-card">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;">
                <strong style="font-size:12px;overflow-wrap:anywhere;">${imgIcon} ${escapeHtml(activeFileObj.name)}</strong>
                <span class="muted-chip">${Math.round((activeFileObj.size || 0) / 1024)} KB</span>
              </div>
              ${
                cachedImg === undefined
                  ? '<p style="color:var(--text-muted);font-size:12px;">Loading image from private repo…</p>'
                  : isImgErr
                  ? renderLoadErrBox(cachedImg.slice(AI_LOAD_ERR_PREFIX.length), 'img', activeFileObj.path)
                  : `<img class="ai-attachment-img" src="${cachedImg}" alt="${escapeHtml(activeFileObj.name)}" data-lightbox-title="${escapeHtml(activeFileObj.name)}" style="cursor:zoom-in;" />`
              }
            </div>`;
        } else if (isHtml) {
          const cachedHtml = state.aiRepo.loadedFiles[activeFileObj.path];
          if (cachedHtml === undefined) {
            loadAiRepoTextFile(activeFileObj.path).then(() => {
              scheduleSafeChatsRerender(container);
            });
          }
          const isHtmlErr = typeof cachedHtml === 'string' && cachedHtml.startsWith(AI_LOAD_ERR_PREFIX);
          const htmlMode = state.aiRepo.htmlPreviewMode || 'preview';
          previewHtml = `
            <div class="ai-file-preview-card">
              <div class="ai-artifact-actions" style="justify-content:space-between;align-items:center;">
                <strong style="font-size:12px;overflow-wrap:anywhere;">🌐 ${escapeHtml(activeFileObj.name)}</strong>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="btn btn-xs ${htmlMode === 'preview' ? 'btn-primary' : 'btn-ghost'}" id="auxHtmlModeBtn" data-html-mode="${htmlMode === 'preview' ? 'source' : 'preview'}">${htmlMode === 'preview' ? 'View Source' : 'Live Preview'}</button>
                </div>
              </div>
              ${
                cachedHtml === undefined
                  ? '<p style="color:var(--text-muted);font-size:12px;">Loading HTML prototype…</p>'
                  : isHtmlErr
                  ? renderLoadErrBox(cachedHtml.slice(AI_LOAD_ERR_PREFIX.length), 'text', activeFileObj.path)
                  : htmlMode === 'preview'
                  ? `<iframe class="ai-html-preview-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="${escapeHtml(activeFileObj.name)}" srcdoc="${escapeHtml(cachedHtml)}"></iframe>`
                  : `<pre class="md-code" style="max-height:420px;overflow:auto;"><code>${escapeHtml(cachedHtml.slice(0, 60000))}${cachedHtml.length > 60000 ? '\n… (truncated source preview)' : ''}</code></pre>`
              }
            </div>`;
        } else if (isCode) {
          const cachedCode = state.aiRepo.loadedFiles[activeFileObj.path];
          if (cachedCode === undefined) {
            loadAiRepoTextFile(activeFileObj.path).then(() => {
              scheduleSafeChatsRerender(container);
            });
          }
          const isCodeErr = typeof cachedCode === 'string' && cachedCode.startsWith(AI_LOAD_ERR_PREFIX);
          const icon = activeFileObj.kind === 'scratch' ? '🧪' : '📄';
          previewHtml = `
            <div class="ai-file-preview-card">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;">
                <strong style="font-size:12px;overflow-wrap:anywhere;">${icon} ${escapeHtml(activeFileObj.name)}</strong>
                <span class="muted-chip">${Math.round((activeFileObj.size || 0) / 1024)} KB</span>
              </div>
              ${
                cachedCode === undefined
                  ? '<p style="color:var(--text-muted);font-size:12px;">Loading file…</p>'
                  : isCodeErr
                  ? renderLoadErrBox(cachedCode.slice(AI_LOAD_ERR_PREFIX.length), 'text', activeFileObj.path)
                  : `<pre class="md-code" style="max-height:420px;overflow:auto;"><code>${escapeHtml(cachedCode.slice(0, 60000))}${cachedCode.length > 60000 ? '\n… (truncated preview)' : ''}</code></pre>`
              }
            </div>`;
        } else {
          const cachedMd = state.aiRepo.loadedFiles[activeFileObj.path];
          if (cachedMd === undefined) {
            loadAiRepoTextFile(activeFileObj.path).then(() => {
              scheduleSafeChatsRerender(container);
            });
          }
          const isMdErr = typeof cachedMd === 'string' && cachedMd.startsWith(AI_LOAD_ERR_PREFIX);
          previewHtml = `
            <div class="ai-file-preview-card">
              <div class="ai-artifact-actions">
                <button type="button" class="btn btn-primary btn-xs" id="auxApproveArtifactBtn" data-art-name="${escapeHtml(activeFileObj.name)}">✓ Approve &amp; Proceed</button>
                <button type="button" class="btn btn-xs" id="auxPromoteArtifactBtn" data-art-path="${escapeHtml(activeFileObj.path)}">↑ Promote to Project</button>
              </div>
              ${
                cachedMd === undefined
                  ? '<p style="color:var(--text-muted);">Loading artifact…</p>'
                  : isMdErr
                  ? renderLoadErrBox(cachedMd.slice(AI_LOAD_ERR_PREFIX.length), 'text', activeFileObj.path)
                  : `<div class="md-content" style="font-size:12.5px;">${renderMarkdown(parseFrontmatter(cachedMd).body || cachedMd)}</div>`
              }
            </div>`;
        }
      }

      auxBodyHtml = `
        <div class="ai-aux-scroll">
          ${
            allConvFiles.length
              ? `<div class="ai-files-grid">
                  ${allConvFiles
                    .map((f) => {
                      const icon =
                        f.kind === 'attachment'
                          ? '📎'
                          : f.kind === 'scratch'
                          ? '🧪'
                          : /\.(png|jpe?g|webp|gif)$/i.test(f.name)
                          ? '🖼️'
                          : /\.html?$/i.test(f.name)
                          ? '🌐'
                          : '📄';
                      return `
                    <button type="button" class="ai-file-chip ${f.path === activePath ? 'active' : ''}" data-pick-ai-file="${escapeHtml(f.path)}">
                      <span>${icon}</span>
                      <span>${escapeHtml(f.name)}</span>
                    </button>`;
                    })
                    .join('')}
                </div>`
              : ''
          }
          ${previewHtml}
        </div>
      `;
    } else {
      const allMatFiles = [
        ...projMaterials.map((m) => ({ ...m, group: `Project` })),
        ...globalRules.map((r) => ({ ...r, group: 'Rule' })),
        ...globalSkills.map((sk) => ({ ...sk, group: 'Skill' })),
      ];
      const activePath =
        state.aiRepo.activeFilePath && allMatFiles.some((f) => f.path === state.aiRepo.activeFilePath)
          ? state.aiRepo.activeFilePath
          : allMatFiles[0]?.path || '';
      const activeMat = allMatFiles.find((f) => f.path === activePath) || null;
      let previewHtml = '<div class="empty-state" style="padding:18px;">No project materials or global skills yet.</div>';
      if (activeMat) {
        const cached = state.aiRepo.loadedFiles[activeMat.path];
        if (cached === undefined) {
          loadAiRepoTextFile(activeMat.path).then(() => {
            scheduleSafeChatsRerender(container);
          });
        }
        const isMatErr = typeof cached === 'string' && cached.startsWith(AI_LOAD_ERR_PREFIX);
        previewHtml = `
          <div class="ai-file-preview-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
              <strong style="font-size:12px;">${escapeHtml(activeMat.name)}</strong>
              <span class="badge">${escapeHtml(activeMat.group)}</span>
            </div>
            ${
              cached === undefined
                ? '<p style="color:var(--text-muted);">Loading material…</p>'
                : isMatErr
                ? `<div class="empty-state" style="padding:14px;display:flex;flex-direction:column;gap:8px;align-items:center;text-align:center;">
                     <span style="color:var(--rose);font-size:12px;">${escapeHtml(cached.slice(AI_LOAD_ERR_PREFIX.length))}</span>
                     <button type="button" class="btn btn-xs" data-retry-ai-asset="text" data-retry-path="${escapeHtml(activeMat.path)}">↻ Retry</button>
                   </div>`
                : `<div class="md-content" style="font-size:12.5px;">${renderMarkdown(parseFrontmatter(cached).body || cached)}</div>`
            }
          </div>`;
      }

      auxBodyHtml = `
        <div class="ai-aux-scroll">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-xs" id="auxAddProjMatBtn">+&nbsp;Project Material</button>
            <button type="button" class="btn btn-ghost btn-xs" id="auxAddSkillBtn">+&nbsp;Global Skill</button>
          </div>
          ${
            allMatFiles.length
              ? `<div class="ai-files-grid">
                  ${allMatFiles
                    .map(
                      (f) => `
                    <button type="button" class="ai-file-chip ${f.path === activePath ? 'active' : ''}" data-pick-ai-file="${escapeHtml(f.path)}">
                      <span class="muted-chip" style="padding:0 5px;font-size:10px;">${escapeHtml(f.group)}</span>
                      <span>${escapeHtml(f.name)}</span>
                    </button>`
                    )
                    .join('')}
                </div>`
              : ''
          }
          ${previewHtml}
        </div>
      `;
    }
  }

  // --- Center Pane Markup ---
  let centerPaneHtml = '';
  if (selected) {
    const turnsHtml =
      selected.repoSource === 'ai-repo'
        ? loadedAi
          ? loadedAi.turns.length
            ? renderAiTurnsHtml(loadedAi.turns, selected)
            : `<div class="md-content">${renderMarkdown(loadedAi.markdown || '')}</div>`
          : '<div class="empty-state">Loading transcript from GitHub…</div>'
        : `<div class="md-content">${
            loadedLegacy ? renderMarkdown(loadedLegacy.body) : '<p style="color:var(--text-muted);">Loading conversation…</p>'
          }</div>`;

    const streamingHtml = comp.streaming
      ? `
      <article class="ai-turn role-assistant is-streaming" id="aiStreamingTurn">
        <div class="ai-turn-head">
          <span class="ai-turn-role">${escapeHtml(activeModelObj.label)}</span>
          <span class="ai-stream-status"><span class="deploy-spinner">⟳</span> <span data-stream-status>${escapeHtml(comp.streamStatus || 'Streaming…')}</span></span>
        </div>
        <details class="ai-turn-details ${comp.streamThinking ? '' : 'hidden'}" data-stream-thinking>
          <summary>Thinking…</summary>
          <div class="ai-turn-details-body">${escapeHtml(comp.streamThinking || '')}</div>
        </details>
        <details class="ai-turn-details ${comp.streamToolCalls.length ? '' : 'hidden'}" open data-stream-tools>
          <summary>Tool calls</summary>
          <div class="ai-tool-chips"></div>
        </details>
        <div class="md-content" data-stream-body>${comp.streamText ? renderMarkdown(comp.streamText) : '<p style="color:var(--text-muted);">Connecting to OpenRouter…</p>'}</div>
      </article>`
      : '';

    const proposalsHtml = proposals
      .map(
        (pr, idx) => `
      <div class="ai-proposal-card">
        <div style="min-width:0;flex:1;">
          <strong style="font-size:12.5px;">📦 Proposed New Repository: <code>${escapeHtml(pr.name)}</code></strong>
          <div style="font-size:11.5px;color:var(--text-secondary);">${escapeHtml(pr.description || (pr.isPrivate ? 'Private GitHub repository' : 'Public GitHub repository'))}</div>
        </div>
        ${
          pr.status === 'created'
            ? `<a class="badge badge-active" href="${escapeHtml(pr.htmlUrl || '#')}" target="_blank" rel="noopener">✓ Created&nbsp;↗</a>`
            : `<button type="button" class="btn btn-primary btn-xs" data-approve-project-idx="${idx}">Approve &amp; Create</button>`
        }
      </div>`
      )
      .join('');

    const quickCtx = packConversationContext({
      model: activeModelId,
      compactedSummary: selected.compactedSummary || '',
      compactedUpToTurnId: selected.compactedUpToTurnId || '',
      historyTurns: loadedAi?.turns || [],
      userMessage: comp.text || '',
      userImages: comp.pendingImages || [],
    });
    const ctxTokensDisplay = selected.lastPromptTokens || quickCtx.estimatedPromptTokens;
    const ctxFillClass = quickCtx.fillPct >= 78 ? 'is-warn' : '';

    centerPaneHtml = `
      <div class="section-head ai-chat-head" style="flex-wrap:wrap;gap:8px;">
        <button type="button" class="icon-btn btn-xs mobile-chat-only" id="mobileChatBackBtn" title="Back to chats" aria-label="Back to chats">←</button>
        <div class="ai-chat-head-info" style="min-width:0;flex:1;">
          <h2 class="ai-chat-head-title" style="font-size:15.5px;margin-bottom:4px;">${escapeHtml(selected.title)}</h2>
          <div class="task-meta ai-chat-head-meta">
            <span class="badge ${getProjectStatusMeta(selected.project).badgeClass}"><span class="lang-dot" style="background:${getProjectStatusMeta(selected.project).color};width:6px;height:6px;"></span>${escapeHtml(normalizeAiProjectId(selected.project))}</span>
            ${isSelectedProtected ? '<span class="badge badge-hold" title="Write-locked read-only repository">🔒 Protected</span>' : ''}
            <span class="badge desktop-chat-action">${escapeHtml(selected.status || 'active')}</span>
            <span class="muted-chip">${loadedAi?.turns?.length ?? selected.turnCount ?? 0} turns</span>
            ${(selected.tags || []).map((tg) => `<span class="muted-chip desktop-chat-action">#${escapeHtml(tg)}</span>`).join('')}
          </div>
        </div>
        <div class="ai-chat-head-actions" style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="icon-btn btn-xs desktop-chat-action" id="pinSelectedChatBtn" title="${selected.pinned ? 'Unpin' : 'Pin'} conversation" aria-label="Toggle pin">${selected.pinned ? '★' : '☆'}</button>
          <button type="button" class="btn btn-ghost btn-xs desktop-chat-action" id="copyExecPromptBtn" title="Copy conversation context">Copy</button>
          <button type="button" class="btn btn-ghost btn-xs desktop-chat-action" id="extractChatTaskBtn">+&nbsp;Task</button>
          <button type="button" class="btn btn-ghost btn-xs desktop-chat-action" id="editSelectedChatBtn">Edit</button>
          <button type="button" class="btn btn-xs ${state.aiRepo.auxOpen ? 'btn-primary' : ''}" id="toggleAuxPaneBtn" title="Artifacts & Materials"><span class="desktop-chat-action">Artifacts</span><span class="mobile-chat-only">📄</span>&nbsp;(${artifacts.length + attachments.length + (selected?.scratch?.length || 0)})</button>
          <button type="button" class="icon-btn btn-xs mobile-chat-only" id="mobileChatMoreBtn" aria-haspopup="menu" aria-expanded="false" title="Conversation actions" aria-label="Conversation actions">⋯</button>
          <button type="button" class="icon-btn btn-xs danger-icon desktop-chat-action" id="deleteSelectedChatBtn" title="Delete conversation" aria-label="Delete conversation">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
              <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
            </svg>
          </button>
        </div>
      </div>

      ${verifyBannerHtml}
      ${proposalsHtml}

      <div class="chat-detail-scroll" id="aiTurnsScroll">
        ${turnsHtml}
        ${streamingHtml}
      </div>

      <!-- Antigravity Studio Composer -->
      <div class="ai-composer-shell" id="aiComposerShell">
        <div class="ai-composer-popup hidden" id="aiComposerPopup"></div>

        <div class="ai-composer-toolbar">
          <div class="ai-composer-pills">
            <button type="button" class="ai-mini-pill" id="aiModelPickerBtn" aria-haspopup="menu" aria-expanded="false" title="Switch OpenRouter model (Gemini / Claude / GPT)">
              <span>${escapeHtml(activeModelObj.label)}</span>
              <span aria-hidden="true">▾</span>
            </button>
            <button type="button" class="ai-mini-pill ${comp.mode === 'plan' ? 'is-plan' : 'active'}" id="aiModeToggleBtn" title="Agent mode can patch code & run CI on preview branches; Plan Only is read-only">
              ${comp.mode === 'plan' ? 'Plan Only' : 'Agent'}
            </button>
            <button type="button" class="ai-mini-pill ${comp.webSearch ? 'active' : ''}" id="aiWebSearchToggleBtn" title="Toggle live OpenRouter Web Search with source citations">
              🌐&nbsp;Web${comp.webSearch ? ' ON' : ''}
            </button>
            <button type="button" class="ai-mini-pill ${comp.activeSkills.length ? 'active' : ''}" id="aiSkillsPickerBtn" aria-haspopup="menu" aria-expanded="false" title="Attach global skills from _global/skills/">
              Skills${comp.activeSkills.length ? ` (${comp.activeSkills.length})` : ''}&nbsp;▾
            </button>
            <button type="button" class="ai-mini-pill ${ctxFillClass}" id="aiContextMeterBtn" title="Inspect loaded model context, tokens, cost & compact history">
              📊&nbsp;${formatTokenCompact(ctxTokensDisplay)}${selected.totalCostUsd ? ` · ${formatUsdCompact(selected.totalCostUsd)}` : ''}
            </button>
            <button type="button" class="ai-mini-pill" id="aiMentionBtn" title="Attach @file, @material, @task, or @chat">@&nbsp;Context</button>
            <button type="button" class="ai-mini-pill" id="aiSlashBtn" title="Slash commands (/plan, /review, /fix, /verify, /compact)">/&nbsp;Cmd</button>
          </div>
          <div class="ai-composer-pills">
            <input type="file" id="aiImageFileInput" accept="image/*" multiple class="hidden" />
            <button type="button" class="ai-mini-pill" id="aiAttachImgBtn" title="Upload screenshot or paste with Ctrl+V">📎&nbsp;Image</button>
            ${
              !hasOrKey
                ? `<button type="button" class="ai-mini-pill" id="aiSetupOrKeyBtn" style="color:var(--amber);border-color:rgba(251,191,36,0.35);">+ OpenRouter Key</button>`
                : ''
            }
          </div>
        </div>

        ${
          comp.mentions.length || comp.pendingImages.length || comp.activeSkills.length
            ? `<div class="ai-context-chips">
                ${comp.activeSkills
                  .map(
                    (sk) => `<span class="ai-ctx-chip" style="border-color:rgba(167,139,250,0.45);background:rgba(167,139,250,0.12);color:var(--violet);">⚡ ${escapeHtml(sk)} <button type="button" data-rm-skill="${escapeHtml(sk)}">✕</button></span>`
                  )
                  .join('')}
                ${comp.mentions
                  .map(
                    (mn, i) => `<span class="ai-ctx-chip">@${escapeHtml(mn.kind)}: ${escapeHtml(mn.label)} <button type="button" data-rm-mention="${i}">✕</button></span>`
                  )
                  .join('')}
                ${comp.pendingImages
                  .map(
                    (img, i) => `<span class="ai-img-thumb-chip"><img src="${img.dataUrl}" alt="${escapeHtml(img.name)}" /><span>${escapeHtml(img.name.slice(0, 18))}</span><button type="button" data-rm-img="${i}">✕</button></span>`
                  )
                  .join('')}
              </div>`
            : ''
        }

        <form class="ai-composer-input-row" id="aiAppendForm">
          <textarea class="glass-input" id="aiAppendInput" rows="1" placeholder="${
            hasOrKey
              ? `Message ${escapeHtml(activeModelObj.label)}…`
              : `Write a note… (add OpenRouter key for AI)`
          }" aria-label="AI conversation prompt">${escapeHtml(comp.text || '')}</textarea>
          ${
            comp.streaming
              ? `<button type="button" class="btn btn-danger btn-sm" id="aiStopStreamBtn">Stop</button>`
              : `<button type="submit" class="btn btn-primary btn-sm" id="aiSendPromptBtn">${hasOrKey ? 'Send' : 'Save Note'}</button>`
          }
        </form>
      </div>
    `;
  } else {
    const statusHint =
      state.aiRepo.source === 'needs-pat'
        ? `Add your Fine-Grained GitHub PAT in Settings to connect private repo <strong>${escapeHtml(repoSlug)}</strong>.`
        : state.aiRepo.source === 'missing'
        ? `Push <strong>${escapeHtml(repoSlug)}</strong> to GitHub (or open Settings → AI Conversations to check the repo name).`
        : state.aiRepo.errorMsg
        ? escapeHtml(state.aiRepo.errorMsg)
        : `No conversations in this filter yet. Click <strong>+ New</strong> to start one inside <strong>${escapeHtml(
            activeProjFilter || 'any project'
          )}</strong>.`;

    centerPaneHtml = `
      <div class="empty-state" style="margin:auto 0;">
        <p style="margin:0;">${statusHint}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="btn btn-primary btn-sm" id="emptyNewChatBtn">+&nbsp;New Conversation</button>
          <button type="button" class="btn btn-sm" id="emptyAiSettingsBtn">AI Repo Settings</button>
        </div>
      </div>
    `;
  }

  const auxOpenClass = selected && state.aiRepo.auxOpen ? '' : 'aux-closed';
  const mobilePane = !selected ? 'list' : state.aiRepo.mobilePane || 'list';
  if (!selected && state.aiRepo.mobilePane !== 'list') {
    state.aiRepo.mobilePane = 'list';
  }
  const mobileFabEl = document.getElementById('mobileFabNewTaskBtn');
  if (mobileFabEl && state.view === 'chats') {
    mobileFabEl.classList.toggle('hidden', mobilePane !== 'list');
  }

  container.innerHTML = `
    <h2 class="mobile-view-title">AI Conversations</h2>
    <div class="chats-workspace ${auxOpenClass}" data-mobile-pane="${escapeHtml(mobilePane)}">
      <section class="glass-card chats-list-pane">
        <div class="section-head">
          <h2 id="chatsListHeading">AI Conversations (${chats.length})</h2>
          <div style="display:flex;gap:5px;">
            <button type="button" class="btn btn-ghost btn-xs" id="aiSidebarNewProjBtn" title="Create new GitHub project">+&nbsp;Project</button>
            <button type="button" class="btn btn-primary btn-xs" id="fullNewChatBtn">+&nbsp;New</button>
          </div>
        </div>

        <div class="ai-repo-strip">
          <span class="ai-repo-strip-left">
            <span class="status-led ${state.aiRepo.connected ? 'connected' : state.aiRepo.source === 'error' ? 'error' : ''}" aria-hidden="true"></span>
            <span class="ai-repo-strip-slug" title="${escapeHtml(repoSlug)}">${escapeHtml(repoSlug)}</span>
          </span>
          <button type="button" class="btn btn-ghost btn-xs" id="aiRepoSettingsMiniBtn" style="min-height:22px;padding:2px 6px;">Config</button>
        </div>

        <div class="ai-proj-filter-bar" aria-label="Filter conversations by project">
          <button type="button" class="ai-proj-filter-trigger ${activeProjFilter ? 'active' : ''}" id="aiProjectFilterBtn" aria-haspopup="menu" aria-expanded="false" title="Filter AI conversations by project">
            <span class="ai-proj-filter-left">
              ${
                activeProjFilter
                  ? `<span class="lang-dot" style="background:${activeProjColor};width:7px;height:7px;" aria-hidden="true"></span>`
                  : `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"></path></svg>`
              }
              <span class="ai-proj-filter-label">${escapeHtml(activeProjLabel)}</span>
            </span>
            <span class="ai-proj-filter-right">
              <span class="muted-chip" style="padding:0 6px;font-size:10.5px;">${activeProjCount}</span>
              <span class="ai-proj-filter-caret" aria-hidden="true">▾</span>
            </span>
          </button>
          ${
            activeProjFilter
              ? `<button type="button" class="icon-btn btn-xs ai-proj-clear-btn" id="aiClearProjectFilterBtn" title="Show all projects" aria-label="Clear project filter">✕</button>`
              : ''
          }
        </div>

        <input type="search" id="fullChatSearch" class="glass-input" placeholder="Search AI conversations&hellip;" aria-label="Search AI conversations" autocomplete="off" autocorrect="off" spellcheck="false" value="${escapeHtml(
          state.chatFilter.query
        )}" />

        <div class="chats-scroll" id="chatsListScrollHost">
          ${renderChatsListMarkup({
            chats,
            selectedId: selected?.id || '',
            activeProjFilter,
            groupedProjects,
            repoSlug,
            searchQuery: state.chatFilter.query,
          })}
        </div>
      </section>

      <section class="glass-card chat-detail-pane">
        ${centerPaneHtml}
      </section>

      <aside class="glass-card ai-aux-pane" aria-label="Artifacts and Materials">
        <div class="section-head">
          <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">
            <button type="button" class="icon-btn btn-xs mobile-chat-only" id="mobileAuxBackBtn" title="Back to chat" aria-label="Back to chat">←</button>
            <div class="pill-tabs">
              <button type="button" class="pill-tab ${state.aiRepo.auxTab === 'artifacts' ? 'active' : ''}" data-aux-tab="artifacts">Artifacts (${artifacts.length + attachments.length + (selected?.scratch?.length || 0)})</button>
              <button type="button" class="pill-tab ${state.aiRepo.auxTab === 'materials' ? 'active' : ''}" data-aux-tab="materials">Materials (${projMaterials.length + globalSkills.length + globalRules.length})</button>
            </div>
          </div>
          <button type="button" class="icon-btn btn-xs desktop-chat-action" id="closeAuxPaneBtn" title="Close pane" aria-label="Close artifacts pane">✕</button>
        </div>
        ${auxBodyHtml}
      </aside>
    </div>
  `;

  enhanceCodeCopyButtons(container);

  const chatsListHost = container.querySelector('#chatsListScrollHost');
  const chatsListHeadingEl = container.querySelector('#chatsListHeading');

  const bindChatsListEvents = (root) => {
    if (!root) return;
    root.querySelector('#mobileListAiSettingsBtn')?.addEventListener('click', () => openSettingsModal('github'));

    root.querySelectorAll('[data-toggle-chat-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.toggleChatGroup;
        if (state.aiRepo.collapsedProjectGroups.has(key)) {
          state.aiRepo.collapsedProjectGroups.delete(key);
        } else {
          state.aiRepo.collapsedProjectGroups.add(key);
        }
        refreshChatsListOnly();
      });
    });

    root.querySelectorAll('[data-focus-chat-project]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.aiRepo.activeProjectFilter = btn.dataset.focusChatProject || '';
        state.scopeProjectId = '';
        renderAll();
      });
    });

    root.querySelectorAll('[data-new-chat-proj]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openChatEditorModal(null, btn.dataset.newChatProj);
      });
    });

    root.querySelectorAll('[data-select-chat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.selectedChatId = btn.dataset.selectChat;
        state.aiRepo.activeFilePath = '';
        state.aiRepo.mobilePane = 'chat';
        state.aiRepo.scrollToBottomChatId = state.selectedChatId;
        renderFullChatsView(container);
        await ensureChatLoaded(state.selectedChatId);
        const nextConv = (state.chatsIndexDoc.chats || []).find((c) => c.id === state.selectedChatId);
        if (nextConv) {
          state.aiRepo.composer.model = nextConv.model || state.settings.defaultAiModel || 'google/gemini-2.5-flash';
          if (nextConv.branch) checkBranchCloudVerify(nextConv, true);
        }
        scheduleSafeChatsRerender(container);
      });
    });
  };

  const refreshChatsListOnly = () => {
    const nextChats = getFilteredChats(state.chatFilter.query, state.chatFilter.status);
    if (chatsListHeadingEl) chatsListHeadingEl.textContent = `AI Conversations (${nextChats.length})`;
    if (!chatsListHost) return;
    chatsListHost.innerHTML = renderChatsListMarkup({
      chats: nextChats,
      selectedId: state.selectedChatId || '',
      activeProjFilter,
      groupedProjects,
      repoSlug,
      searchQuery: state.chatFilter.query,
    });
    bindChatsListEvents(chatsListHost);
  };

  // --- Bind Left Sidebar Events ---
  container.querySelector('#fullNewChatBtn')?.addEventListener('click', () =>
    openChatEditorModal(null, activeProjFilter || '')
  );
  container.querySelector('#emptyNewChatBtn')?.addEventListener('click', () =>
    openChatEditorModal(null, activeProjFilter || '')
  );
  container.querySelector('#aiSidebarNewProjBtn')?.addEventListener('click', () => openNewProjectModal());
  container.querySelector('#aiRepoSettingsMiniBtn')?.addEventListener('click', () => openSettingsModal('ai'));
  container.querySelector('#emptyAiSettingsBtn')?.addEventListener('click', () => openSettingsModal('ai'));

  container.querySelector('#aiProjectFilterBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const btn = e.currentTarget;
    const latestGroups = getAiProjectsGrouped();
    const totalCount = (state.chatsIndexDoc.chats || []).length;
    const items = [
      {
        value: '',
        label: 'All Projects',
        dotColor: '#38bdf8',
        meta: totalCount,
        searchText: 'all projects everything unfiltered',
        tooltip: 'Show conversations across all projects (grouped by project)',
      },
      ...latestGroups.all.map((p) => {
        const displayLabel = getAiProjectDisplayLabel(p);
        const dotColor = p.id === 'other' ? '#94a3b8' : getProjectStatusMeta(p.id).color;
        return {
          value: p.id,
          label: `${displayLabel}${p.protected ? ' 🔒' : ''}`,
          dotColor,
          meta: p.conversationCount || 0,
          searchText: `${displayLabel} ${p.name || ''} ${p.id || ''} ${p.repo || ''}`,
          tooltip: p.repo ? `${displayLabel} (${p.repo})` : displayLabel,
        };
      }),
    ];
    openPopoverMenu({
      anchorEl: btn,
      title: 'Filter by Project',
      items,
      currentValue: activeProjValue,
      searchable: true,
      searchPlaceholder: 'Search projects…',
      width: Math.max(248, Math.round(btn.getBoundingClientRect().width)),
      onSelect: (val) => {
        state.aiRepo.activeProjectFilter = val || '';
        state.scopeProjectId = '';
        renderAll();
      },
    });
  });

  container.querySelector('#aiClearProjectFilterBtn')?.addEventListener('click', () => {
    state.aiRepo.activeProjectFilter = '';
    state.scopeProjectId = '';
    renderAll();
  });

  // Update ONLY the conversation list so #fullChatSearch focus & mobile keyboard are never lost while typing
  container.querySelector('#fullChatSearch')?.addEventListener('input', (e) => {
    state.chatFilter.query = e.target.value;
    refreshChatsListOnly();
  });

  bindChatsListEvents(chatsListHost);

  // --- Bind Mobile Back & Aux Pane Events ---
  container.querySelector('#mobileChatBackBtn')?.addEventListener('click', () => {
    state.aiRepo.mobilePane = 'list';
    renderFullChatsView(container);
  });
  container.querySelector('#mobileAuxBackBtn')?.addEventListener('click', () => {
    state.aiRepo.mobilePane = 'chat';
    renderFullChatsView(container);
  });
  container.querySelectorAll('[data-aux-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiRepo.auxTab = btn.dataset.auxTab;
      state.aiRepo.activeFilePath = '';
      renderFullChatsView(container);
    });
  });
  container.querySelector('#toggleAuxPaneBtn')?.addEventListener('click', () => {
    if (window.innerWidth <= 820) {
      state.aiRepo.auxOpen = true;
      state.aiRepo.mobilePane = 'aux';
    } else {
      state.aiRepo.auxOpen = !state.aiRepo.auxOpen;
    }
    renderFullChatsView(container);
  });
  container.querySelector('#closeAuxPaneBtn')?.addEventListener('click', () => {
    state.aiRepo.auxOpen = false;
    renderFullChatsView(container);
  });
  container.querySelectorAll('[data-pick-ai-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiRepo.activeFilePath = btn.dataset.pickAiFile;
      renderFullChatsView(container);
    });
  });
  container.querySelectorAll('[data-lightbox-title]').forEach((img) => {
    img.addEventListener('click', () => openImageLightboxModal(img.dataset.lightboxTitle, img.src));
  });
  container.querySelectorAll('[data-open-attachment]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiRepo.auxOpen = true;
      state.aiRepo.auxTab = 'artifacts';
      state.aiRepo.activeFilePath = btn.dataset.openAttachment;
      if (window.innerWidth <= 820) state.aiRepo.mobilePane = 'aux';
      renderFullChatsView(container);
    });
  });

  if (!selected) return;

  // Auto-scroll to newest turn when opening a chat
  if (state.aiRepo.scrollToBottomChatId === selected.id && (loadedAi || loadedLegacy)) {
    state.aiRepo.scrollToBottomChatId = '';
    requestAnimationFrame(() => {
      const scroller = document.getElementById('aiTurnsScroll');
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
  }

  // Mobile overflow actions sheet (Pin, Copy, + Task, Edit, Delete)
  container.querySelector('#mobileChatMoreBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopoverMenu({
      anchorEl: e.currentTarget,
      title: selected.title,
      items: [
        { value: 'pin', label: selected.pinned ? '☆ Unpin conversation' : '★ Pin conversation' },
        { value: 'copy', label: 'Copy conversation context' },
        { value: 'task', label: '+ Create linked Work Task' },
        { value: 'edit', label: 'Edit conversation details' },
        { value: 'delete', label: 'Delete conversation' },
      ],
      currentValue: '',
      width: 230,
      onSelect: async (action) => {
        if (action === 'pin') {
          selected.pinned = !selected.pinned;
          renderAll();
          await persistAiConversationState(
            selected,
            `${selected.pinned ? 'Pin' : 'Unpin'} conversation: ${selected.title}`,
            [],
            { metadataOnly: true }
          ).catch(() => {});
        } else if (action === 'copy') {
          await ensureChatLoaded(selected.id);
          const prompt = buildExecutionPromptForChat(selected, state.chatBodies[selected.path]?.body || '');
          await navigator.clipboard.writeText(prompt);
          toast('Copied AI conversation context!');
        } else if (action === 'task') {
          openTaskModal({
            title: `Follow up: ${selected.title}`,
            projectId: resolveCanonicalProjectId(selected.project, selected.repo),
            kind: 'task',
            priority: 'medium',
            notes: `Source AI conversation: ${selected.folderPath || selected.path}`,
          });
        } else if (action === 'edit') {
          await ensureChatLoaded(selected.id);
          openChatEditorModal(selected);
        } else if (action === 'delete') {
          await deleteChatEntry(selected);
          state.aiRepo.mobilePane = 'list';
          renderAll();
        }
      },
    });
  });

  // --- Bind Selected Conversation Actions ---
  container.querySelector('#pinSelectedChatBtn')?.addEventListener('click', async () => {
    selected.pinned = !selected.pinned;
    renderAll();
    await persistAiConversationState(
      selected,
      `${selected.pinned ? 'Pin' : 'Unpin'} conversation: ${selected.title}`,
      [],
      { metadataOnly: true }
    ).catch(() => {});
  });
  container.querySelector('#editSelectedChatBtn')?.addEventListener('click', async () => {
    await ensureChatLoaded(selected.id);
    openChatEditorModal(selected);
  });
  container.querySelector('#deleteSelectedChatBtn')?.addEventListener('click', () => deleteChatEntry(selected));
  container.querySelector('#extractChatTaskBtn')?.addEventListener('click', () => {
    openTaskModal({
      title: `Follow up: ${selected.title}`,
      projectId: resolveCanonicalProjectId(selected.project, selected.repo),
      kind: 'task',
      priority: 'medium',
      notes: `Source AI conversation: ${selected.folderPath || selected.path}`,
    });
  });
  container.querySelector('#copyExecPromptBtn')?.addEventListener('click', async () => {
    await ensureChatLoaded(selected.id);
    const prompt = buildExecutionPromptForChat(selected, state.chatBodies[selected.path]?.body || '');
    await navigator.clipboard.writeText(prompt);
    toast('Copied AI conversation context!');
  });

  // Preview Branch Verify, Diff & Merge Actions
  container.querySelector('#aiViewDiffBtn')?.addEventListener('click', () => openBranchDiffModal(selected));
  container.querySelector('#aiCheckVerifyBtn')?.addEventListener('click', () => checkBranchCloudVerify(selected, false));
  container.querySelector('#aiMergeBranchBtn')?.addEventListener('click', () => mergeConversationBranchToMain(selected));

  // Proposal Cards (1-Tap Create Repo)
  container.querySelectorAll('[data-approve-project-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pr = proposals[Number(btn.dataset.approveProjectIdx)];
      if (pr) approveProposedNewProject(selected, pr);
    });
  });

  // Aux Artifact Actions
  container.querySelectorAll('[data-retry-ai-asset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.retryAiAsset;
      const p = btn.dataset.retryPath;
      if (kind === 'img') delete state.aiRepo.loadedImages[p];
      else delete state.aiRepo.loadedFiles[p];
      renderFullChatsView(container);
    });
  });
  container.querySelector('#auxHtmlModeBtn')?.addEventListener('click', (e) => {
    state.aiRepo.htmlPreviewMode = e.currentTarget.dataset.htmlMode || 'preview';
    renderFullChatsView(container);
  });
  container.querySelector('#auxApproveArtifactBtn')?.addEventListener('click', (e) => {
    const artName = e.currentTarget.dataset.artName;
    state.aiRepo.composer.mode = 'agent';
    sendLiveAiConversationMessage(selected, `Approved artifact "${artName}". Proceed with implementation on a preview branch.`);
  });
  container.querySelector('#auxPromoteArtifactBtn')?.addEventListener('click', (e) => {
    const artPath = e.currentTarget.dataset.artPath;
    const artObj = artifacts.find((a) => a.path === artPath);
    if (artObj) promoteArtifactToProjectMaterials(selected, artObj);
  });
  container.querySelector('#auxAddProjMatBtn')?.addEventListener('click', () =>
    openAddMaterialOrSkillModal('material', normalizeAiProjectId(selected.project))
  );
  container.querySelector('#auxAddSkillBtn')?.addEventListener('click', () =>
    openAddMaterialOrSkillModal('skill', '')
  );

  // --- Composer Popups (Model, Skills, Slash Commands, @Mentions, Image Upload) ---
  container.querySelector('#aiModelPickerBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopoverMenu({
      anchorEl: e.currentTarget,
      title: 'OpenRouter Model',
      items: OPENROUTER_MODELS.map((m) => ({ value: m.id, label: m.label, meta: m.badge })),
      currentValue: activeModelId,
      width: 240,
      onSelect: (val) => {
        comp.model = val;
        renderFullChatsView(container);
      },
    });
  });

  container.querySelector('#aiModeToggleBtn')?.addEventListener('click', () => {
    comp.mode = comp.mode === 'plan' ? 'agent' : 'plan';
    renderFullChatsView(container);
  });

  container.querySelector('#aiWebSearchToggleBtn')?.addEventListener('click', () => {
    comp.webSearch = !comp.webSearch;
    renderFullChatsView(container);
  });

  container.querySelector('#aiContextMeterBtn')?.addEventListener('click', () => {
    openContextInspectorModal(selected);
  });

  container.querySelector('#aiSkillsPickerBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!globalSkills.length) {
      toast('No global skills indexed yet — click Materials → + Global Skill to add one.');
      return;
    }
    openPopoverMenu({
      anchorEl: e.currentTarget,
      title: 'Toggle Global Skills',
      items: globalSkills.map((sk) => ({
        value: sk.id,
        label: sk.name,
        meta: comp.activeSkills.includes(sk.id) ? 'ON' : '',
      })),
      currentValue: comp.activeSkills[0] || '',
      width: 240,
      onSelect: (val) => {
        if (comp.activeSkills.includes(val)) {
          comp.activeSkills = comp.activeSkills.filter((x) => x !== val);
        } else {
          comp.activeSkills = [...comp.activeSkills, val];
        }
        renderFullChatsView(container);
      },
    });
  });

  container.querySelector('#aiSetupOrKeyBtn')?.addEventListener('click', () => openSettingsModal('ai'));
  container.querySelector('#aiStopStreamBtn')?.addEventListener('click', () => comp.abortController?.abort());

  // Remove context chips
  container.querySelectorAll('[data-rm-skill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      comp.activeSkills = comp.activeSkills.filter((s) => s !== btn.dataset.rmSkill);
      renderFullChatsView(container);
    });
  });
  container.querySelectorAll('[data-rm-mention]').forEach((btn) => {
    btn.addEventListener('click', () => {
      comp.mentions.splice(Number(btn.dataset.rmMention), 1);
      renderFullChatsView(container);
    });
  });
  container.querySelectorAll('[data-rm-img]').forEach((btn) => {
    btn.addEventListener('click', () => {
      comp.pendingImages.splice(Number(btn.dataset.rmImg), 1);
      renderFullChatsView(container);
    });
  });

  // Image picker & clipboard paste
  const addImageFiles = (fileList) => {
    for (const file of Array.from(fileList || [])) {
      if (!file.type.startsWith('image/')) continue;
      if (file.size > 4 * 1024 * 1024) {
        toast(`Skipped ${file.name} (>4MB)`, 'err');
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const base64 = dataUrl.split(',')[1] || '';
        const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const name = file.name && file.name !== 'image.png' ? file.name : `screenshot_${Date.now().toString(36)}.${ext}`;
        comp.pendingImages.push({ name, dataUrl, base64, mimeType: file.type });
        renderFullChatsView(container);
      };
      reader.readAsDataURL(file);
    }
  };
  const fileInp = container.querySelector('#aiImageFileInput');
  container.querySelector('#aiAttachImgBtn')?.addEventListener('click', () => fileInp?.click());
  fileInp?.addEventListener('change', (e) => addImageFiles(e.target.files));

  // Inline Slash & @Mention Popup Renderer
  const popupEl = container.querySelector('#aiComposerPopup');
  const inpEl = container.querySelector('#aiAppendInput');

  const closePopup = () => {
    comp.popup = null;
    if (popupEl) {
      popupEl.classList.add('hidden');
      popupEl.innerHTML = '';
    }
  };

  const renderPopup = async (type, query = '') => {
    if (!popupEl) return;
    comp.popup = { type, query };
    const q = String(query || '').trim().toLowerCase();

    if (type === 'slash') {
      const hits = AI_SLASH_COMMANDS.filter((c) => !q || c.cmd.includes(q) || c.desc.toLowerCase().includes(q));
      popupEl.innerHTML = `
        <div class="ai-popup-head">Slash Commands</div>
        ${hits
          .map(
            (c, i) => `
          <button type="button" class="filter-dropdown-item" data-pick-slash="${i}">
            <span class="pop-item-left"><strong>${escapeHtml(c.cmd)}</strong><span style="color:var(--text-muted);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.desc)}</span></span>
          </button>`
          )
          .join('')}
      `;
      popupEl.classList.remove('hidden');
      popupEl.querySelectorAll('[data-pick-slash]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const cmd = hits[Number(btn.dataset.pickSlash)];
          if (!cmd) return;
          closePopup();
          if (cmd.action === 'compact') {
            comp.text = '';
            await runConversationCompaction(selected, { silent: false });
            return;
          }
          comp.mode = cmd.mode;
          comp.text = cmd.prefix;
          renderFullChatsView(container);
          setTimeout(() => document.getElementById('aiAppendInput')?.focus(), 10);
        });
      });
      return;
    }

    // @Mention popup: Materials + Open Tasks + Repo Files + Other Chats
    const repoFiles = await loadRepoFilesForMentions(selected);
    const items = [
      ...projMaterials.map((m) => ({ kind: 'material', label: m.name, path: m.path, meta: 'Material' })),
      ...(state.tasksDoc.items || [])
        .filter((t) => !t.done)
        .slice(0, 12)
        .map((t) => ({ kind: 'task', label: t.title, id: t.id, meta: 'Task' })),
      ...repoFiles.map((fp) => ({ kind: 'file', label: fp, path: fp, meta: 'Repo File' })),
      ...(state.aiRepo.conversations || [])
        .filter((c) => c.id !== selected.id)
        .slice(0, 8)
        .map((c) => ({ kind: 'chat', label: c.title, id: c.id, meta: 'Chat' })),
    ]
      .filter((it) => !q || it.label.toLowerCase().includes(q) || it.kind.includes(q))
      .slice(0, 14);

    popupEl.innerHTML = `
      <div class="ai-popup-head">Attach Context (@file · @material · @task · @chat)</div>
      ${
        items
          .map(
            (it, i) => `
          <button type="button" class="filter-dropdown-item" data-pick-mention="${i}">
            <span class="pop-item-label">${escapeHtml(it.label)}</span>
            <span class="muted-chip">${escapeHtml(it.meta)}</span>
          </button>`
          )
          .join('') || '<div style="padding:8px;font-size:12px;color:var(--text-muted);text-align:center;">No matching context</div>'
      }
    `;
    popupEl.classList.remove('hidden');
    popupEl.querySelectorAll('[data-pick-mention]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const picked = items[Number(btn.dataset.pickMention)];
        if (picked && !comp.mentions.some((m) => m.kind === picked.kind && m.label === picked.label)) {
          comp.mentions.push(picked);
        }
        // Strip trailing @query token from textarea
        comp.text = String(inpEl?.value || '').replace(/@[^\s]*$/, '').trimStart();
        closePopup();
        renderFullChatsView(container);
        setTimeout(() => document.getElementById('aiAppendInput')?.focus(), 10);
      });
    });
  };

  container.querySelector('#aiSlashBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (comp.popup?.type === 'slash') closePopup();
    else renderPopup('slash', '');
  });
  container.querySelector('#aiMentionBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (comp.popup?.type === 'mention') closePopup();
    else renderPopup('mention', '');
  });

  if (inpEl) {
    inpEl.addEventListener('input', () => {
      comp.text = inpEl.value;
      const val = inpEl.value;
      if (val.startsWith('/') && !val.includes(' ')) {
        renderPopup('slash', val.slice(1));
      } else {
        const atMatch = val.match(/(?:^|\s)@([^\s]*)$/);
        if (atMatch) renderPopup('mention', atMatch[1]);
        else if (comp.popup) closePopup();
      }
    });
    inpEl.addEventListener('paste', (e) => {
      const files = e.clipboardData?.files;
      if (files && files.length) addImageFiles(files);
    });
    inpEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && comp.popup) {
        e.preventDefault();
        closePopup();
      } else if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 820) {
        e.preventDefault();
        closePopup();
        sendLiveAiConversationMessage(selected);
      }
    });
  }

  container.querySelector('#aiAppendForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    closePopup();
    await sendLiveAiConversationMessage(selected);
  });
}

function renderRightChatsPanel() {
  const panel = document.getElementById('rightChatsPanel');
  if (panel.classList.contains('closed')) return;
  const bodyEl = document.getElementById('rightChatsBody');
  const chats = getFilteredChats(state.rightPanelSearch, 'all');
  const selected = chats.find((c) => c.id === state.selectedChatId) || chats[0] || null;
  const loaded = selected ? state.chatBodies[selected.path] : null;

  if (selected && !loaded) {
    ensureChatLoaded(selected.id).then(() => renderRightChatsPanel());
  }

  bodyEl.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:5px;">
      ${
        chats
          .slice(0, 8)
          .map(
            (c) => `
        <button class="chat-item ${selected && selected.id === c.id ? 'active' : ''}" data-rp-chat="${escapeHtml(c.id)}">
          <div class="chat-item-title">${escapeHtml(c.title)}</div>
          <div class="chat-item-meta">
            <span style="display:inline-flex;align-items:center;gap:5px;"><span class="lang-dot" style="background:${getProjectStatusMeta(c.project).color};width:6px;height:6px;"></span>${escapeHtml(c.project || 'general')}</span>
            <span>·</span>
            <span>${escapeHtml(c.updated || '')}</span>
          </div>
        </button>`
          )
          .join('') ||
        (!state.settings.token
          ? `<div class="empty-state" style="padding:14px 10px;display:flex;flex-direction:column;gap:8px;align-items:center;text-align:center;">
               <span>Connect your GitHub PAT to load private AI conversations from <code>${escapeHtml(getAiRepoConfig().repo)}</code>.</span>
               <button type="button" class="btn btn-primary btn-xs" id="rpConnectPatBtn">Open GitHub Settings</button>
             </div>`
          : '<div class="empty-state">No chats match.</div>')
      }
    </div>
    ${
      selected
        ? `
      <div class="glass-card" style="padding:12px;margin-top:4px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px;">
          <strong style="font-size:12.5px;">Preview</strong>
          <div style="display:flex;gap:4px;">
            <button class="btn btn-ghost btn-xs" id="rpCopyPromptBtn">Copy</button>
            <button class="btn btn-ghost btn-xs" id="rpOpenFullBtn">Open ↗</button>
            <button class="btn btn-danger btn-xs" id="rpDeleteChatBtn">Delete</button>
          </div>
        </div>
        <div class="md-content" style="font-size:12.5px;">
          ${loaded ? renderMarkdown(loaded.body) : '<p>Loading...</p>'}
        </div>
      </div>
    `
        : ''
    }
  `;

  bodyEl.querySelectorAll('[data-rp-chat]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.selectedChatId = btn.dataset.rpChat;
      await ensureChatLoaded(state.selectedChatId);
      renderRightChatsPanel();
    });
  });

  bodyEl.querySelector('#rpConnectPatBtn')?.addEventListener('click', () => openSettingsModal('github'));
  bodyEl.querySelector('#rpOpenFullBtn')?.addEventListener('click', () => setView('chats'));
  bodyEl.querySelector('#rpDeleteChatBtn')?.addEventListener('click', () => {
    if (selected) deleteChatEntry(selected);
  });
  bodyEl.querySelector('#rpCopyPromptBtn')?.addEventListener('click', async () => {
    if (!selected) return;
    await ensureChatLoaded(selected.id);
    await navigator.clipboard.writeText(buildExecutionPromptForChat(selected, state.chatBodies[selected.path]?.body || ''));
    toast('Copied prompt to clipboard!');
  });
}

// ============================================================================
// Modals (Task, Bulk Import, Project, Chat Editor, TapDeck Pull/Push, Settings, Cmd+K)
// ============================================================================
function bindModalCloseButtons(card) {
  card.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', closeModal);
  });
}

let lastModalTriggerEl = null;

function openModal(html) {
  lastModalTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = document.getElementById('modalOverlay');
  const card = document.getElementById('modalCard');
  card.classList.remove('qc-modal-card');
  card.innerHTML = html;
  const heading = card.querySelector('.modal-header h3');
  if (heading) {
    heading.id = 'activeModalTitle';
    overlay.setAttribute('aria-labelledby', 'activeModalTitle');
  } else {
    overlay.removeAttribute('aria-labelledby');
  }
  overlay.classList.remove('hidden');
  bindModalCloseButtons(card);
  upgradeCustomSelects(card);
  return card;
}

function closeModal() {
  closeGlobalPopover();
  const overlay = document.getElementById('modalOverlay');
  if (overlay.classList.contains('hidden')) return;
  overlay.classList.add('hidden');
  const card = document.getElementById('modalCard');
  card.classList.remove('qc-modal-card');
  card.innerHTML = '';
  if (lastModalTriggerEl && document.contains(lastModalTriggerEl)) {
    lastModalTriggerEl.focus();
  }
  lastModalTriggerEl = null;
}

function sanitizeRepoSlug(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

function openNewProjectModal() {
  openQuickCaptureModal({ mode: 'project', existing: null });
}

function openTaskModal(existing) {
  const mode = existing?.kind === 'idea' ? 'idea' : 'task';
  openQuickCaptureModal({ mode, existing: existing || null });
}

function openQuickCaptureModal({ mode = 'task', existing = null } = {}) {
  const isEdit = Boolean(existing && existing.id);
  let activeMode = isEdit ? (existing.kind === 'idea' ? 'idea' : 'task') : mode; // 'task' | 'idea' | 'project'

  const t = existing || {
    kind: activeMode === 'idea' ? 'idea' : 'task',
    title: '',
    notes: '',
    projectId: state.scopeProjectId || '',
    tags: [],
    status: activeMode === 'idea' ? 'idea' : 'todo',
    priority: 'medium',
    dateKey: '',
    dueHour: null,
    url: '',
  };

  const initialTimeVal =
    t.dueHour !== null && t.dueHour !== undefined && t.dueHour !== ''
      ? `${String(Math.floor(Number(t.dueHour))).padStart(2, '0')}:${String(
          Math.round((Number(t.dueHour) % 1) * 60)
        ).padStart(2, '0')}`
      : '';

  const draft = {
    // Task / Idea fields
    title: t.title || '',
    notes: t.notes || '',
    projectId: t.projectId || '',
    status: isEdit
      ? getTaskStatusKey(t)
      : activeMode === 'idea'
      ? 'idea'
      : 'todo',
    priority: String(t.priority || 'medium').toLowerCase(),
    scheduled: Boolean(t.dateKey),
    dateKey: t.dateKey || '',
    dueTime: initialTimeVal,
    tagsStr: (t.tags || []).join(', '),
    url: t.url || '',
    detailsOpen: Boolean(t.url),
    // Project fields
    repoName: '',
    repoDesc: '',
    isPrivate: true,
    autoInit: true,
    pinned: true,
    projStatus: 'active',
    projTagsStr: '',
    projTitle: '',
    projLiveUrl: '',
    projDetailsOpen: false,
    projError: '',
    projBusy: false,
  };

  const offsetDateStr = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const nextWeekendStr = () => {
    const d = new Date();
    const day = d.getDay();
    const add = day === 6 ? 7 : (6 - day + 7) % 7 || 6;
    return offsetDateStr(add);
  };

  const quickDates = [
    { label: 'Today', val: offsetDateStr(0) },
    { label: 'Tomorrow', val: offsetDateStr(1) },
    { label: 'Weekend', val: nextWeekendStr() },
    { label: 'Next Week', val: offsetDateStr(7) },
  ];
  const quickTimes = ['09:00', '13:00', '18:00', '21:00'];

  const statusMetaList = [
    { value: 'todo', label: 'To Do', dotColor: '#34d399' },
    { value: 'in_progress', label: 'In Progress', dotColor: '#38bdf8' },
    { value: 'idea', label: 'Ideas', dotColor: '#a78bfa' },
    { value: 'hold', label: 'Hold', dotColor: '#fbbf24' },
    { value: 'closed', label: 'Closed', dotColor: '#64748b' },
  ];
  const projStatusList = [
    { value: 'auto', label: 'Auto (from tasks)', dotColor: '#94a3b8' },
    { value: 'active', label: 'Active', dotColor: PROJECT_STATUS_META.active.color },
    { value: 'in_progress', label: 'In Progress', dotColor: PROJECT_STATUS_META.in_progress.color },
    { value: 'planning', label: 'Planning', dotColor: PROJECT_STATUS_META.planning.color },
    { value: 'hold', label: 'Hold', dotColor: PROJECT_STATUS_META.hold.color },
  ];
  const priorityCaptions = {
    none: 'No priority assigned',
    low: 'Low priority · background work',
    medium: 'Standard priority',
    high: 'High priority · surfaced at top',
  };

  const card = openModal('<div id="qcModalRoot"></div>');
  card.classList.add('qc-modal-card');

  const renderContent = (focusTarget = '') => {
    const owner = state.settings.githubUsername || state.settings.owner || 'github';
    const hasPat = Boolean(state.settings.token);
    const projects = getTaskProjectOptions();
    const curStatusObj = statusMetaList.find((s) => s.value === draft.status) || statusMetaList[0];
    const curProjStatusObj = projStatusList.find((s) => s.value === draft.projStatus) || projStatusList[1];
    const projDot = draft.projectId ? getProjectStatusMeta(draft.projectId).color : '#64748b';
    const slug = sanitizeRepoSlug(draft.repoName);

    const headerTitle = isEdit ? 'Edit Task' : activeMode === 'project' ? 'New GitHub Project' : 'Quick Capture';

    card.innerHTML = `
      <div class="modal-header qc-modal-head">
        <div class="qc-head-left">
          <span class="qc-head-icon" aria-hidden="true">${activeMode === 'project' ? '📦' : '⚡'}</span>
          <h3 class="qc-head-title" id="activeModalTitle">${escapeHtml(headerTitle)}</h3>
          ${!isEdit ? '<span class="qc-kbd">Alt+N</span>' : ''}
        </div>
        <button type="button" class="qc-close-btn" data-close-modal aria-label="Close modal">✕</button>
      </div>

      <!-- TapDeck-Style Top Segmented Mode Switcher -->
      <div class="qc-seg-track" role="tablist" aria-label="Capture type">
        ${
          !isEdit
            ? `<button type="button" role="tab" aria-selected="${activeMode === 'project'}" class="qc-seg-btn ${activeMode === 'project' ? 'active' : ''}" data-qc-mode="project">Project</button>`
            : ''
        }
        <button type="button" role="tab" aria-selected="${activeMode === 'task'}" class="qc-seg-btn ${activeMode === 'task' ? 'active' : ''}" data-qc-mode="task">Task</button>
        <button type="button" role="tab" aria-selected="${activeMode === 'idea'}" class="qc-seg-btn ${activeMode === 'idea' ? 'active' : ''}" data-qc-mode="idea">Idea</button>
      </div>

      ${
        activeMode === 'project'
          ? `
      <form id="qcProjectForm" class="qc-form">
        <div class="qc-scroll-body">
        <!-- Cluster 1: Repository Name + Description -->
        <div class="qc-cluster">
          <input type="text" class="qc-title-input" id="qcRepoName" required value="${escapeHtml(draft.repoName)}" placeholder="Repository name (e.g. ai-assistant)" autocomplete="off" />
          <div class="qc-slug-hint">
            <span>GitHub:</span>
            <strong id="qcSlugPreview">github.com/${escapeHtml(owner)}/${escapeHtml(slug || 'repo-name')}</strong>
          </div>
          <textarea class="qc-notes-input" id="qcRepoDesc" placeholder="Short description (optional)&hellip;">${escapeHtml(draft.repoDesc)}</textarea>
        </div>

        <!-- Cluster 2: Visibility + Repository Setup Switches -->
        <div class="qc-cluster">
          <div class="qc-seg-block">
            <div class="qc-seg-track compact" role="group" aria-label="Repository visibility">
              <button type="button" class="qc-seg-btn ${draft.isPrivate ? 'active' : ''}" data-qc-vis="private">🔒 Private</button>
              <button type="button" class="qc-seg-btn ${!draft.isPrivate ? 'active' : ''}" data-qc-vis="public">🌐 Public</button>
            </div>
            <div class="qc-seg-caption">${
              draft.isPrivate
                ? 'Only you and invited collaborators can access this repository'
                : 'Anyone on GitHub can view this repository'
            }</div>
          </div>
          <div class="qc-row">
            <div class="qc-row-left">
              <span class="qc-row-label">Initialize with README</span>
              <span class="qc-row-sub">Creates default main branch immediately</span>
            </div>
            <button type="button" role="switch" aria-checked="${draft.autoInit}" class="ios-switch ${draft.autoInit ? 'on' : ''}" id="qcAutoInitSwitch" aria-label="Initialize with README"></button>
          </div>
          <div class="qc-row">
            <div class="qc-row-left">
              <span class="qc-row-label">Pin to Home &amp; Sidebar</span>
              <span class="qc-row-sub">Keep quick access in navigation</span>
            </div>
            <button type="button" role="switch" aria-checked="${draft.pinned}" class="ios-switch ${draft.pinned ? 'on' : ''}" id="qcPinnedSwitch" aria-label="Pin to Home and Sidebar"></button>
          </div>
        </div>

        <!-- Cluster 3: Dashboard Properties (Own Row Each) -->
        <div class="qc-cluster">
          <div class="qc-row">
            <span class="qc-row-label">Initial Status</span>
            <button type="button" class="qc-row-val" id="qcProjStatusBtn" aria-haspopup="menu" aria-expanded="false">
              <span class="lang-dot" style="background:${curProjStatusObj.dotColor};width:7px;height:7px;" aria-hidden="true"></span>
              <span class="qc-row-val-text">${escapeHtml(curProjStatusObj.label)}</span>
              <span class="badge-caret" aria-hidden="true">▾</span>
            </button>
          </div>
          <div class="qc-row">
            <label class="qc-row-label" for="qcProjTags">Tags</label>
            <input type="text" class="qc-row-inline-input" id="qcProjTags" value="${escapeHtml(draft.projTagsStr)}" placeholder="web, ai, tool" />
          </div>
        </div>

        <!-- Cluster 4: Collapsible Details -->
        <div class="qc-cluster">
          <button type="button" class="qc-row qc-row-clickable" id="qcProjDetailsToggle" aria-expanded="${draft.projDetailsOpen}">
            <span class="qc-row-label">Details</span>
            <span class="qc-details-chevron ${draft.projDetailsOpen ? 'open' : ''}" aria-hidden="true">›</span>
          </button>
          ${
            draft.projDetailsOpen
              ? `
          <div class="qc-row">
            <label class="qc-row-label" for="qcProjTitle">Display Title</label>
            <input type="text" class="qc-row-inline-input" id="qcProjTitle" value="${escapeHtml(draft.projTitle)}" placeholder="Friendly name (optional)" />
          </div>
          <div class="qc-row">
            <label class="qc-row-label" for="qcProjLiveUrl">Live URL</label>
            <input type="url" class="qc-row-inline-input" id="qcProjLiveUrl" value="${escapeHtml(draft.projLiveUrl)}" placeholder="https://..." />
          </div>`
              : ''
          }
        </div>

        ${
          draft.projError
            ? `
        <div class="qc-notice err">
          <span>${escapeHtml(draft.projError)}</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="qcOpenSettingsBtn">Settings</button>
            <a class="btn btn-xs" href="https://github.com/new?name=${encodeURIComponent(slug)}&description=${encodeURIComponent(draft.repoDesc)}&visibility=${draft.isPrivate ? 'private' : 'public'}" target="_blank" rel="noopener">GitHub.com&nbsp;↗</a>
          </div>
        </div>`
            : !hasPat
            ? `
        <div class="qc-notice warn">
          <span>Connect a GitHub PAT to create repos directly from here.</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="qcOpenSettingsBtn">Settings</button>
            <a class="btn btn-xs" href="https://github.com/new?name=${encodeURIComponent(slug)}&description=${encodeURIComponent(draft.repoDesc)}&visibility=${draft.isPrivate ? 'private' : 'public'}" target="_blank" rel="noopener">GitHub.com&nbsp;↗</a>
          </div>
        </div>`
            : `
        <div class="qc-notice">
          <span>Connected as <strong>@${escapeHtml(owner)}</strong> · Creates live repository on GitHub</span>
        </div>`
        }
        </div>

        <div class="qc-footer">
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-accent-pill btn-sm" id="qcCreateRepoBtn" ${draft.projBusy ? 'disabled' : ''}>
            ${draft.projBusy ? 'Creating on GitHub…' : 'Create Project on GitHub'}
          </button>
        </div>
      </form>`
          : `
      <form id="qcTaskForm" class="qc-form">
        <div class="qc-scroll-body">
        <!-- Cluster 1: Title + Notes -->
        <div class="qc-cluster">
          <input type="text" class="qc-title-input" id="qcTaskTitle" required value="${escapeHtml(draft.title)}" placeholder="${
            activeMode === 'idea' ? 'Capture a work idea…' : 'What needs to happen?'
          }" />
          <textarea class="qc-notes-input" id="qcTaskNotes" placeholder="Notes (optional)&hellip;">${escapeHtml(draft.notes)}</textarea>
        </div>

        <!-- Cluster 2: Schedule (Toggle + Quick Date/Time Chips + Custom Picker) -->
        <div class="qc-cluster">
          <div class="qc-row">
            <div class="qc-row-left">
              <span class="qc-row-label">
                <span aria-hidden="true">📅</span>
                <span>${
                  draft.scheduled && draft.dateKey
                    ? `Scheduled · ${escapeHtml(draft.dateKey)}${draft.dueTime ? ` ${escapeHtml(draft.dueTime)}` : ''}`
                    : 'No Date · Flexible'
                }</span>
              </span>
              <span class="qc-row-sub">${
                draft.scheduled && draft.dateKey ? 'Due date & schedule active' : 'Stays unscheduled until set'
              }</span>
            </div>
            <button type="button" role="switch" aria-checked="${draft.scheduled}" class="ios-switch ${draft.scheduled ? 'on' : ''}" id="qcScheduleSwitch" aria-label="Toggle schedule"></button>
          </div>
          <div class="qc-chip-rows">
            <div class="qc-chip-line">
              <span class="qc-chip-label">Date</span>
              <div class="qc-chip-group">
                ${quickDates
                  .map(
                    (qd) =>
                      `<button type="button" class="qc-chip ${draft.scheduled && draft.dateKey === qd.val ? 'active' : ''}" data-qc-date="${qd.val}">${qd.label}</button>`
                  )
                  .join('')}
              </div>
            </div>
            <div class="qc-chip-line">
              <span class="qc-chip-label">Time</span>
              <div class="qc-chip-group">
                ${quickTimes
                  .map(
                    (qt) =>
                      `<button type="button" class="qc-chip mono ${draft.scheduled && draft.dueTime === qt ? 'active' : ''}" data-qc-time="${qt}">${qt}</button>`
                  )
                  .join('')}
              </div>
            </div>
            ${
              draft.scheduled
                ? `
            <div class="qc-custom-dt-row">
              <input type="date" class="glass-input" id="qcCustomDate" value="${escapeHtml(draft.dateKey)}" aria-label="Custom due date" />
              <input type="time" class="glass-input" id="qcCustomTime" value="${escapeHtml(draft.dueTime)}" aria-label="Custom due time" />
            </div>`
                : ''
            }
          </div>
        </div>

        <!-- Cluster 3: Priority + Dedicated Rows for Project, Status, Tags -->
        <div class="qc-cluster">
          <div class="qc-seg-block">
            <div class="qc-seg-track compact" role="group" aria-label="Priority">
              ${[
                ['none', 'None', '#64748b'],
                ['low', 'Low', '#38bdf8'],
                ['medium', 'Medium', '#fbbf24'],
                ['high', 'High', '#fb7185'],
              ]
                .map(
                  ([val, label, dot]) => `
                <button type="button" class="qc-seg-btn ${draft.priority === val ? 'active' : ''}" data-qc-prio="${val}">
                  <span class="lang-dot" style="background:${dot};width:6px;height:6px;" aria-hidden="true"></span>
                  <span>${label}</span>
                </button>`
                )
                .join('')}
            </div>
            <div class="qc-seg-caption">${escapeHtml(priorityCaptions[draft.priority] || priorityCaptions.medium)}</div>
          </div>

          <div class="qc-row">
            <span class="qc-row-label">Project</span>
            <button type="button" class="qc-row-val" id="qcProjectBtn" aria-haspopup="menu" aria-expanded="false">
              <span class="lang-dot" style="background:${projDot};width:7px;height:7px;" aria-hidden="true"></span>
              <span class="qc-row-val-text">${escapeHtml(draft.projectId || 'None / General')}</span>
              <span class="badge-caret" aria-hidden="true">▾</span>
            </button>
          </div>

          <div class="qc-row">
            <span class="qc-row-label">Status</span>
            <button type="button" class="qc-row-val" id="qcStatusBtn" aria-haspopup="menu" aria-expanded="false">
              <span class="lang-dot" style="background:${curStatusObj.dotColor};width:7px;height:7px;" aria-hidden="true"></span>
              <span class="qc-row-val-text">${escapeHtml(curStatusObj.label)}</span>
              <span class="badge-caret" aria-hidden="true">▾</span>
            </button>
          </div>

          <div class="qc-row">
            <label class="qc-row-label" for="qcTagsInput">Tags</label>
            <input type="text" class="qc-row-inline-input" id="qcTagsInput" value="${escapeHtml(draft.tagsStr)}" placeholder="ui, bugfix, launch" />
          </div>
        </div>

        <!-- Cluster 4: Collapsible Details (Reference URL) -->
        <div class="qc-cluster">
          <button type="button" class="qc-row qc-row-clickable" id="qcDetailsToggle" aria-expanded="${draft.detailsOpen}">
            <span class="qc-row-label">Details</span>
            <span class="qc-details-chevron ${draft.detailsOpen ? 'open' : ''}" aria-hidden="true">›</span>
          </button>
          ${
            draft.detailsOpen
              ? `
          <div class="qc-row">
            <label class="qc-row-label" for="qcUrlInput">Reference URL</label>
            <input type="url" class="qc-row-inline-input" id="qcUrlInput" value="${escapeHtml(draft.url)}" placeholder="https://github.com/..." />
          </div>`
              : ''
          }
        </div>
        </div>

        <div class="qc-footer">
          ${isEdit ? '<button type="button" class="btn btn-danger btn-sm" id="deleteTaskBtn" style="margin-right:auto;">Delete</button>' : ''}
          ${isEdit ? '<button type="button" class="btn btn-sm" id="modalPushTapDeckBtn">Push to TapDeck</button>' : ''}
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-accent-pill btn-sm">${
            isEdit ? 'Save Changes' : activeMode === 'idea' ? 'Add Idea' : 'Add Task'
          }</button>
        </div>
      </form>`
      }
    `;

    bindModalCloseButtons(card);

    // Top mode switcher
    card.querySelectorAll('[data-qc-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.qcMode;
        if (nextMode === activeMode) return;
        activeMode = nextMode;
        if (activeMode === 'idea' && draft.status === 'todo') draft.status = 'idea';
        else if (activeMode === 'task' && draft.status === 'idea') draft.status = 'todo';
        renderContent(activeMode === 'project' ? '#qcRepoName' : '#qcTaskTitle');
      });
    });

    if (activeMode === 'project') {
      const repoNameInp = card.querySelector('#qcRepoName');
      const slugEl = card.querySelector('#qcSlugPreview');
      repoNameInp?.addEventListener('input', () => {
        draft.repoName = repoNameInp.value;
        draft.projError = '';
        if (slugEl) slugEl.textContent = `github.com/${owner}/${sanitizeRepoSlug(draft.repoName) || 'repo-name'}`;
      });
      card.querySelector('#qcRepoDesc')?.addEventListener('input', (e) => {
        draft.repoDesc = e.target.value;
      });
      card.querySelectorAll('[data-qc-vis]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draft.isPrivate = btn.dataset.qcVis === 'private';
          renderContent();
        });
      });
      card.querySelector('#qcAutoInitSwitch')?.addEventListener('click', () => {
        draft.autoInit = !draft.autoInit;
        renderContent();
      });
      card.querySelector('#qcPinnedSwitch')?.addEventListener('click', () => {
        draft.pinned = !draft.pinned;
        renderContent();
      });
      card.querySelector('#qcProjStatusBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openPopoverMenu({
          anchorEl: e.currentTarget,
          title: 'Initial Status',
          items: projStatusList,
          currentValue: draft.projStatus,
          width: 210,
          onSelect: (val) => {
            draft.projStatus = val;
            renderContent();
          },
        });
      });
      card.querySelector('#qcProjTags')?.addEventListener('input', (e) => {
        draft.projTagsStr = e.target.value;
      });
      card.querySelector('#qcProjDetailsToggle')?.addEventListener('click', () => {
        draft.projDetailsOpen = !draft.projDetailsOpen;
        renderContent();
      });
      card.querySelector('#qcProjTitle')?.addEventListener('input', (e) => {
        draft.projTitle = e.target.value;
      });
      card.querySelector('#qcProjLiveUrl')?.addEventListener('input', (e) => {
        draft.projLiveUrl = e.target.value;
      });
      card.querySelector('#qcOpenSettingsBtn')?.addEventListener('click', () => {
        closeModal();
        openSettingsModal('github');
      });

      card.querySelector('#qcProjectForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const repoSlug = sanitizeRepoSlug(draft.repoName);
        if (!repoSlug) {
          draft.projError = 'Enter a valid repository name (letters, numbers, hyphens).';
          renderContent('#qcRepoName');
          return;
        }
        if (!state.settings.token) {
          draft.projError = 'Add a GitHub PAT in Settings (with repo scope or Administration: Read & Write) to create repositories directly.';
          renderContent();
          return;
        }

        draft.projBusy = true;
        draft.projError = '';
        renderContent();

        try {
          const created = await createGitHubRepo({
            name: repoSlug,
            description: draft.repoDesc,
            isPrivate: draft.isPrivate,
            autoInit: draft.autoInit,
            homepage: draft.projLiveUrl,
            token: state.settings.token,
          });

          let seededRules = false;
          let seedWarning = '';
          try {
            const cfg = getAiRepoConfig();
            const [repoOwner, repoName] = String(created.fullName || '').split('/');
            if (repoOwner && repoName) {
              const seedRes = await seedNewRepoGlobalRules({
                owner: repoOwner,
                repo: repoName,
                branch: created.defaultBranch || 'main',
                title: draft.projTitle.trim() || created.name,
                aiOwner: cfg.owner,
                aiRepo: cfg.repo,
                aiBranch: cfg.branch,
                token: state.settings.token,
              });
              seededRules = Boolean(seedRes?.ok && !seedRes?.skipped);
            }
          } catch (seedErr) {
            seedWarning = seedErr?.message || 'could not seed global rules';
            console.warn('Global rules seed skipped:', seedErr);
          }

          state.liveRepos = [
            created,
            ...(state.liveRepos || []).filter((r) => r.name.toLowerCase() !== created.name.toLowerCase()),
          ];
          state.repoSyncSource = 'github-auth';

          const parsedTags = draft.projTagsStr
            .split(',')
            .map((s) => s.trim().replace(/^#+/, ''))
            .filter(Boolean);

          upsertProjectEntry({
            id: created.name,
            name: created.name,
            title: draft.projTitle.trim() || created.name,
            repo: created.fullName,
            status: draft.projStatus || 'active',
            liveUrl: draft.projLiveUrl.trim(),
            language: created.language || '',
            notes: draft.repoDesc.trim(),
            tags: parsedTags,
            pinned: draft.pinned,
          });

          closeModal();
          setView('projects');
          toast(
            seededRules
              ? `Created ${created.fullName} + seeded Global Rules!`
              : seedWarning
                ? `Created ${created.fullName} (Global Rules seed skipped: ${seedWarning})`
                : `Created GitHub repo ${created.fullName}!`
          );
          await saveProjects(`Add newly created GitHub project: ${created.name}`);
        } catch (err) {
          draft.projBusy = false;
          draft.projError =
            err.status === 403
              ? `GitHub denied repo creation (403): ${err.message}. Your PAT needs "repo" scope (classic) or Account "Administration: Read & Write" (fine-grained).`
              : err.message || 'Could not create GitHub repository.';
          renderContent();
        }
      });
    } else {
      card.querySelector('#qcTaskTitle')?.addEventListener('input', (e) => {
        draft.title = e.target.value;
      });
      card.querySelector('#qcTaskNotes')?.addEventListener('input', (e) => {
        draft.notes = e.target.value;
      });
      card.querySelector('#qcScheduleSwitch')?.addEventListener('click', () => {
        draft.scheduled = !draft.scheduled;
        if (draft.scheduled && !draft.dateKey) draft.dateKey = offsetDateStr(0);
        if (!draft.scheduled) {
          draft.dateKey = '';
          draft.dueTime = '';
        }
        renderContent();
      });
      card.querySelectorAll('[data-qc-date]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draft.scheduled = true;
          draft.dateKey = btn.dataset.qcDate;
          renderContent();
        });
      });
      card.querySelectorAll('[data-qc-time]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draft.scheduled = true;
          if (!draft.dateKey) draft.dateKey = offsetDateStr(0);
          draft.dueTime = draft.dueTime === btn.dataset.qcTime ? '' : btn.dataset.qcTime;
          renderContent();
        });
      });
      card.querySelector('#qcCustomDate')?.addEventListener('change', (e) => {
        draft.dateKey = e.target.value;
        draft.scheduled = Boolean(draft.dateKey);
        renderContent();
      });
      card.querySelector('#qcCustomTime')?.addEventListener('change', (e) => {
        draft.dueTime = e.target.value;
        if (draft.dueTime && !draft.dateKey) draft.dateKey = offsetDateStr(0);
        renderContent();
      });
      card.querySelectorAll('[data-qc-prio]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draft.priority = btn.dataset.qcPrio;
          renderContent();
        });
      });
      card.querySelector('#qcProjectBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openPopoverMenu({
          anchorEl: e.currentTarget,
          title: 'Project',
          searchable: true,
          items: [
            { value: '', label: 'None / General', dotColor: '#64748b' },
            ...projects.map((p) => ({
              value: p.id,
              label: p.name,
              dotColor: getProjectStatusMeta(p.id).color,
            })),
          ],
          currentValue: draft.projectId,
          width: 236,
          onSelect: (val) => {
            draft.projectId = val;
            renderContent();
          },
        });
      });
      card.querySelector('#qcStatusBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openPopoverMenu({
          anchorEl: e.currentTarget,
          title: 'Status',
          items: statusMetaList,
          currentValue: draft.status,
          width: 200,
          onSelect: (val) => {
            draft.status = val;
            if (val === 'idea') activeMode = 'idea';
            renderContent();
          },
        });
      });
      card.querySelector('#qcTagsInput')?.addEventListener('input', (e) => {
        draft.tagsStr = e.target.value;
      });
      card.querySelector('#qcDetailsToggle')?.addEventListener('click', () => {
        draft.detailsOpen = !draft.detailsOpen;
        renderContent(draft.detailsOpen ? '#qcUrlInput' : '');
      });
      card.querySelector('#qcUrlInput')?.addEventListener('input', (e) => {
        draft.url = e.target.value;
      });

      card.querySelector('#qcTaskForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const cleanTitle = draft.title.trim();
        if (!cleanTitle) {
          card.querySelector('#qcTaskTitle')?.focus();
          return;
        }
        let dueHour = null;
        if (draft.scheduled && draft.dateKey && draft.dueTime && draft.dueTime.includes(':')) {
          const [h, m] = draft.dueTime.split(':').map(Number);
          if (Number.isFinite(h)) dueHour = Number((h + (Number.isFinite(m) ? m / 60 : 0)).toFixed(2));
        }
        const tags = draft.tagsStr
          .split(',')
          .map((s) => s.trim().replace(/^#+/, ''))
          .filter(Boolean);

        const isClosed = draft.status === 'closed' || draft.status === 'done';
        const now = Date.now();
        const record = {
          id: isEdit ? t.id : `rem_${todayKey().replace(/-/g, '')}_${now.toString(36).slice(-4)}`,
          kind: activeMode === 'idea' || draft.status === 'idea' ? 'idea' : 'task',
          title: cleanTitle,
          notes: draft.notes.trim(),
          projectId: draft.projectId || '',
          tags,
          status: isClosed ? 'done' : draft.status,
          priority: draft.priority || 'medium',
          dateKey: draft.scheduled && draft.dateKey ? draft.dateKey : null,
          dueHour,
          done: isClosed,
          onHold: draft.status === 'hold',
          url: draft.url.trim(),
          createdAt: isEdit ? t.createdAt || now : now,
          updatedAt: now,
        };

        if (isEdit) {
          const idx = state.tasksDoc.items.findIndex((x) => x.id === t.id);
          if (idx >= 0) state.tasksDoc.items[idx] = record;
        } else {
          state.tasksDoc.items = [record, ...(state.tasksDoc.items || [])];
        }
        closeModal();
        renderAll();
        await saveTasks(`${isEdit ? 'Update' : 'Add'} ${record.kind}: ${record.title}`);
      });

      card.querySelector('#deleteTaskBtn')?.addEventListener('click', async () => {
        state.tasksDoc.items = state.tasksDoc.items.filter((x) => x.id !== t.id);
        closeModal();
        renderAll();
        await saveTasks(`Delete task: ${t.title}`);
      });

      card.querySelector('#modalPushTapDeckBtn')?.addEventListener('click', () => {
        openPushToTapDeckModal(t);
      });
    }

    if (focusTarget) {
      setTimeout(() => card.querySelector(focusTarget)?.focus(), 10);
    }
  };

  renderContent(activeMode === 'project' ? '#qcRepoName' : '#qcTaskTitle');
}

function openBulkImportModal() {
  const projects = getTaskProjectOptions();
  const card = openModal(`
    <div class="modal-header">
      <h3>Bulk Import Work Backlog</h3>
      <button class="icon-btn" data-close-modal>✕</button>
    </div>
    <p class="form-hint">Paste one item per line (plain lines or Markdown <code>- [ ]</code> checkboxes). Every line becomes a work item in <code>data/tasks.json</code>.</p>
    <form id="bulkImportForm" class="form-grid">
      <div class="form-field">
        <label>Default Project</label>
        <select class="glass-select" name="projectId">
          <option value="">None / General</option>
          ${projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Default Type</label>
        <select class="glass-select" name="kind">
          <option value="task">Task</option>
          <option value="idea">Idea</option>
        </select>
      </div>
      <div class="form-field full">
        <label>Items (1 per line)</label>
        <textarea class="glass-textarea mono" name="lines" placeholder="- [ ] Set up custom domain&#10;- [ ] Export AI chat summaries&#10;Research dashboard keyboard shortcuts"></textarea>
      </div>
      <div class="modal-footer full" style="grid-column:1/-1;">
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
        <button type="submit" class="btn btn-primary btn-sm">Import All</button>
      </div>
    </form>
  `);

  card.querySelector('#bulkImportForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const projectId = String(fd.get('projectId') || '');
    const kind = String(fd.get('kind') || 'task');
    const rawLines = String(fd.get('lines') || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*•]\s*(\[[ xX]\]\s*)?/, '').trim())
      .filter(Boolean);

    if (!rawLines.length) {
      toast('Paste at least one line to import.', 'err');
      return;
    }
    const now = Date.now();
    const newItems = rawLines.map((title, i) => ({
      id: `rem_${todayKey().replace(/-/g, '')}_${(now + i).toString(36).slice(-4)}`,
      kind,
      title,
      notes: '',
      projectId,
      tags: ['backlog-import'],
      status: kind === 'idea' ? 'idea' : 'todo',
      priority: 'medium',
      dateKey: null,
      dueHour: null,
      done: false,
      onHold: false,
      url: '',
      createdAt: now + i,
      updatedAt: now + i,
    }));
    state.tasksDoc.items = [...newItems, ...(state.tasksDoc.items || [])];
    closeModal();
    renderAll();
    await saveTasks(`Bulk import ${newItems.length} work items`);
  });
}

function openProjectModal(existing) {
  const p = existing || {
    id: '',
    name: '',
    title: '',
    repo: `${state.settings.githubUsername || state.settings.owner}/`,
    status: 'active',
    pinned: true,
    language: 'TypeScript',
    liveUrl: '',
    notes: '',
    tags: [],
  };

  const card = openModal(`
    <div class="modal-header">
      <h3>${existing ? `Edit Project · ${escapeHtml(p.name)}` : 'Add Project Override'}</h3>
      <button class="icon-btn" data-close-modal>✕</button>
    </div>
    <form id="projectModalForm" class="form-grid">
      <div class="form-field">
        <label>Repo Name / ID</label>
        <input type="text" class="glass-input" name="name" required value="${escapeHtml(p.name || '')}" ${existing ? 'readonly' : ''} placeholder="my-repo" />
      </div>
      <div class="form-field">
        <label>Display Title</label>
        <input type="text" class="glass-input" name="title" value="${escapeHtml(p.title || '')}" placeholder="Friendly display name" />
      </div>
      <div class="form-field">
        <label>GitHub Repo (owner/name)</label>
        <input type="text" class="glass-input" name="repo" value="${escapeHtml(p.repo || '')}" />
      </div>
      <div class="form-field">
        <label>Status</label>
        <select class="glass-select" name="status">
          <option value="auto" ${(p.rawStatus || 'auto') === 'auto' ? 'selected' : ''}>Auto (from tasks)</option>
          <option value="active" ${p.rawStatus === 'active' || p.status === 'active' && !p.rawStatus ? 'selected' : ''}>Active (To Do)</option>
          <option value="in_progress" ${p.rawStatus === 'in_progress' ? 'selected' : ''}>In Progress</option>
          <option value="planning" ${p.rawStatus === 'planning' ? 'selected' : ''}>Planning (Ideas)</option>
          <option value="hold" ${p.rawStatus === 'hold' || p.rawStatus === 'paused' ? 'selected' : ''}>Hold</option>
          <option value="closed" ${p.rawStatus === 'closed' || p.rawStatus === 'archived' ? 'selected' : ''}>Closed</option>
        </select>
      </div>
      <div class="form-field">
        <label>Live Website URL</label>
        <input type="url" class="glass-input" name="liveUrl" value="${escapeHtml(p.liveUrl || '')}" placeholder="https://..." />
      </div>
      <div class="form-field">
        <label>Primary Language</label>
        <input type="text" class="glass-input" name="language" value="${escapeHtml(p.language || '')}" placeholder="TypeScript" />
      </div>
      <div class="form-field full">
        <label>Tags (comma separated)</label>
        <input type="text" class="glass-input" name="tags" value="${escapeHtml((p.tags || []).join(', '))}" />
      </div>
      <div class="form-field full">
        <label>Notes</label>
        <textarea class="glass-textarea" name="notes">${escapeHtml(p.notes || '')}</textarea>
      </div>
      <div class="form-field full" style="flex-direction:row;align-items:center;gap:8px;">
        <input type="checkbox" id="projPinnedChk" name="pinned" ${p.pinned ? 'checked' : ''} />
        <label for="projPinnedChk" style="margin:0;">Pin to Home &amp; Sidebar</label>
      </div>
      <div class="modal-footer full" style="grid-column:1/-1;">
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
        <button type="submit" class="btn btn-primary btn-sm">Save Project</button>
      </div>
    </form>
  `);

  card.querySelector('#projectModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name') || '').trim();
    upsertProjectEntry({
      id: existing?.id || name,
      name,
      title: String(fd.get('title') || '').trim() || name,
      repo: String(fd.get('repo') || '').trim(),
      status: fd.get('status'),
      liveUrl: String(fd.get('liveUrl') || '').trim(),
      language: String(fd.get('language') || '').trim(),
      notes: String(fd.get('notes') || '').trim(),
      tags: String(fd.get('tags') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      pinned: Boolean(fd.get('pinned')),
    });
    closeModal();
    renderAll();
    await saveProjects(`Update project metadata: ${name}`);
  });
}

function openChatEditorModal(existing, defaultProjectId = '') {
  const isEdit = Boolean(existing);
  const loadedBody = existing ? state.chatBodies[existing.path]?.body || '' : '';
  const allProjects = getAiProjectsGrouped().all;
  const c = existing || {
    id: `conv_${todayKey().replace(/-/g, '')}_${Date.now().toString(36).slice(-4)}`,
    title: '',
    project: defaultProjectId || state.aiRepo.activeProjectFilter || state.scopeProjectId || 'project_dashboard',
    status: 'active',
    model: state.settings.defaultAiModel || 'google/gemini-2.5-flash',
    tags: [],
    summary: '',
    updated: todayKey(),
    repoSource: 'ai-repo',
  };

  const modelOpts = [
    ['google/gemini-2.5-flash', 'Gemini 2.5 Flash (Fast)'],
    ['google/gemini-2.5-pro', 'Gemini 2.5 Pro (Deep)'],
    ['anthropic/claude-sonnet-4', 'Claude Sonnet 4'],
    ['openai/gpt-4.1', 'GPT-4.1'],
  ];

  const card = openModal(`
    <div class="modal-header">
      <h3>${isEdit ? 'Edit AI Conversation' : 'New AI Conversation'}</h3>
      <button type="button" class="icon-btn" data-close-modal>✕</button>
    </div>
    <form id="chatModalForm" class="form-grid">
      <div class="form-field full">
        <label>Conversation Title</label>
        <input type="text" class="glass-input" name="title" required value="${escapeHtml(c.title || '')}" placeholder="e.g. Auth refactor plan" />
      </div>
      <div class="form-field">
        <label>${isEdit && existing?.folderPath ? 'Project Folder (Fixed after creation)' : 'Project Folder (Derived from Repos)'}</label>
        ${isEdit && existing?.folderPath ? `<input type="hidden" name="project" value="${escapeHtml(normalizeAiProjectId(c.project))}" />` : ''}
        <select class="glass-select" name="${isEdit && existing?.folderPath ? 'project_locked' : 'project'}" ${isEdit && existing?.folderPath ? 'disabled' : ''}>
          ${(allProjects.some((p) => String(p.id || '').toLowerCase() === 'other')
            ? allProjects
            : [...allProjects, { id: 'other', name: 'Other / General', repo: `${state.settings.owner || 'ravvel12233'}/other` }]
          )
            .filter((p) => p.id !== '_general')
            .map(
              (p) =>
                `<option value="${escapeHtml(p.id)}" ${
                  doesProjectMatch(normalizeAiProjectId(c.project), p.id, c.repo, p.repo) ? 'selected' : ''
                }>${escapeHtml(p.id === 'other' ? 'Other / General' : p.name || p.id)}${p.protected ? ' (Protected)' : ''}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Model</label>
        <select class="glass-select" name="model">
          ${modelOpts
            .map(([val, label]) => `<option value="${val}" ${c.model === val ? 'selected' : ''}>${label}</option>`)
            .join('')}
          ${
            c.model && !modelOpts.some(([v]) => v === c.model)
              ? `<option value="${escapeHtml(c.model)}" selected>${escapeHtml(c.model)}</option>`
              : ''
          }
        </select>
      </div>
      <div class="form-field">
        <label>Status</label>
        <select class="glass-select" name="status">
          <option value="active" ${c.status === 'active' ? 'selected' : ''}>Active</option>
          <option value="plan" ${c.status === 'plan' ? 'selected' : ''}>Plan</option>
          <option value="executed" ${c.status === 'executed' ? 'selected' : ''}>Executed</option>
          <option value="draft" ${c.status === 'draft' ? 'selected' : ''}>Draft</option>
        </select>
      </div>
      <div class="form-field">
        <label>Tags (comma separated)</label>
        <input type="text" class="glass-input" name="tags" value="${escapeHtml((c.tags || []).join(', '))}" placeholder="plan, ui, backend" />
      </div>
      <div class="form-field full">
        <label>Short Summary</label>
        <input type="text" class="glass-input" name="summary" value="${escapeHtml(c.summary || '')}" placeholder="1-line summary shown in list" />
      </div>
      ${
        !isEdit || c.repoSource !== 'ai-repo'
          ? `
        <div class="form-field full">
          <label>${isEdit ? 'Markdown Content' : 'Initial Prompt / Opening Notes'}</label>
          <textarea class="glass-textarea mono" name="body" ${isEdit ? 'required' : ''} placeholder="# Goal&#10;&#10;Describe what we want to build or plan...">${escapeHtml(loadedBody)}</textarea>
        </div>`
          : ''
      }
      <div class="modal-footer full" style="grid-column:1/-1;">
        ${isEdit ? '<button type="button" class="btn btn-danger btn-sm" id="deleteChatModalBtn" style="margin-right:auto;">Delete</button>' : ''}
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
        <button type="submit" class="btn btn-primary btn-sm">${isEdit ? 'Save Changes' : 'Create Conversation'}</button>
      </div>
    </form>
  `);

  card.querySelector('#deleteChatModalBtn')?.addEventListener('click', async () => {
    closeModal();
    await deleteChatEntry(existing);
  });

  card.querySelector('#chatModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const title = String(fd.get('title') || '').trim();
    const bodyText = String(fd.get('body') || '').trim();
    const projVal = normalizeAiProjectId(fd.get('project'));
    const path = isEdit ? existing.path : `data/chats/${todayKey()}-${slugify(title)}.md`;
    const entry = {
      ...c,
      id: c.id,
      title,
      project: projVal,
      model: String(fd.get('model') || state.settings.defaultAiModel || 'google/gemini-2.5-flash'),
      status: String(fd.get('status') || 'active'),
      tags: String(fd.get('tags') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      updated: new Date().toISOString(),
      summary: String(fd.get('summary') || '').trim() || bodyText.slice(0, 120).replace(/\s+/g, ' '),
      path,
    };
    closeModal();
    state.selectedChatId = entry.id;
    state.aiRepo.activeDetailTab = 'transcript';
    state.aiRepo.mobilePane = 'chat';
    state.aiRepo.scrollToBottomChatId = entry.id;
    await saveChatFile(entry, bodyText, !isEdit);
    renderAll();
  });
}

// ============================================================================
// Step 4: Zero-Code TapDeck ↔ Project Dashboard Bridge Modals (Supabase)
// ============================================================================
async function ensureValidTapDeckToken() {
  const { tapdeckSupabaseUrl, tapdeckAnonKey } = state.settings;
  let sess = state.tapdeckSession;
  if (!sess?.accessToken) return null;
  if (sess.expiresAt && Date.now() > sess.expiresAt - 60000 && sess.refreshToken) {
    try {
      sess = await refreshTapDeckSession({
        url: tapdeckSupabaseUrl,
        anonKey: tapdeckAnonKey,
        refreshToken: sess.refreshToken,
      });
      saveTapDeckSession(sess);
    } catch {
      saveTapDeckSession(null);
      return null;
    }
  }
  return sess.accessToken;
}

async function openTapDeckPullModal() {
  const { tapdeckSupabaseUrl, tapdeckAnonKey, tapdeckSpaceName } = state.settings;
  const token = await ensureValidTapDeckToken();

  if (!tapdeckSupabaseUrl || !tapdeckAnonKey || !token) {
    const card = openModal(`
      <div class="modal-header">
        <h3>Pull Notes from TapDeck Space</h3>
        <button class="icon-btn" data-close-modal>✕</button>
      </div>
      <p class="form-hint">Connect to your existing TapDeck Supabase database once in Settings — <strong>zero TapDeck code changes</strong> needed. Project Dashboard will read strictly from your <strong>${escapeHtml(
        tapdeckSpaceName || 'Project Dashboard'
      )}</strong> Space so you can checkbox-select work notes and push them to GitHub.</p>
      <div class="modal-footer">
        <button class="btn btn-ghost btn-sm" data-close-modal>Close</button>
        <button class="btn btn-primary btn-sm" id="goTdSettingsBtn">Open TapDeck Bridge Settings</button>
      </div>
    `);
    card.querySelector('#goTdSettingsBtn').addEventListener('click', () => openSettingsModal('tapdeck'));
    return;
  }

  const card = openModal(`
    <div class="modal-header">
      <h3>Pull from TapDeck Space</h3>
      <button class="icon-btn" data-close-modal>✕</button>
    </div>
    <p class="form-hint">Loading synced Spaces &amp; Notes from your TapDeck Supabase DB...</p>
  `);

  try {
    const snap = await fetchTapDeckRecords({
      url: tapdeckSupabaseUrl,
      anonKey: tapdeckAnonKey,
      accessToken: token,
      spaceName: tapdeckSpaceName || 'Project Dashboard',
    });
    state.tapdeckSnapshot = snap;
    renderTapDeckPullSelector(card, snap, snap.matchedSpace?.id || snap.spaces[0]?.id || '', false);
  } catch (err) {
    card.innerHTML = `
      <div class="modal-header">
        <h3>TapDeck Pull Error</h3>
        <button class="icon-btn" data-close-modal>✕</button>
      </div>
      <p class="form-hint" style="color:var(--rose);">${escapeHtml(err.message)}</p>
      <div class="modal-footer">
        <button class="btn btn-sm" id="retryTdSettingsBtn">Check TapDeck Settings</button>
        <button class="btn btn-ghost btn-sm" data-close-modal>Close</button>
      </div>
    `;
    card.querySelector('[data-close-modal]')?.addEventListener('click', closeModal);
    card.querySelector('#retryTdSettingsBtn')?.addEventListener('click', () => openSettingsModal('tapdeck'));
  }
}

function renderTapDeckPullSelector(card, snap, selectedSpaceId, includeAllInbox) {
  const items = filterItemsForTapDeckSpace(snap, selectedSpaceId, includeAllInbox);
  const projects = getMergedProjects();

  card.innerHTML = `
    <div class="modal-header">
      <h3>Pull from TapDeck Space (Zero TapDeck Edits)</h3>
      <button class="icon-btn" data-close-modal>✕</button>
    </div>
    <div class="form-grid">
      <div class="form-field">
        <label>TapDeck Space</label>
        <select class="glass-select" id="tdSpaceSelect">
          <option value="">All Spaces (show all)</option>
          ${snap.spaces
            .map(
              (s) =>
                `<option value="${escapeHtml(s.id)}" ${s.id === selectedSpaceId ? 'selected' : ''}>${escapeHtml(
                  `${s.icon || '📁'} ${s.name}`
                )}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Import Into GitHub Project</label>
        <select class="glass-select" id="tdTargetProject">
          <option value="">General / Unassigned</option>
          ${projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Import As</label>
        <select class="glass-select" id="tdImportMode">
          <option value="task">Work Task (data/tasks.json)</option>
          <option value="idea">Work Idea (data/tasks.json)</option>
          <option value="chat">AI Conversation (ai-conversations-UI)</option>
        </select>
      </div>
      <div class="form-field" style="justify-content:flex-end;">
        <label style="display:flex;align-items:center;gap:7px;cursor:pointer;padding-top:18px;">
          <input type="checkbox" id="tdIncludeInboxChk" ${includeAllInbox ? 'checked' : ''} />
          Include untriaged Voice Inbox
        </label>
      </div>
    </div>

    <div class="task-list" style="max-height:290px;overflow-y:auto;">
      ${
        items
          .map(
            (it) => `
        <label class="task-row" style="cursor:pointer;">
          <input type="checkbox" class="td-pick-chk" value="${escapeHtml(it.key)}" style="margin-top:3px;" />
          <div style="min-width:0;flex:1;">
            <div class="task-title">${escapeHtml(it.title)}</div>
            <div class="task-meta">
              <span class="badge">${escapeHtml(it.sourceType)}</span>
              ${it.body ? `<span style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(it.body.slice(0, 90))}</span>` : ''}
            </div>
          </div>
        </label>`
          )
          .join('') ||
        '<div class="empty-state">No notes or items in this TapDeck Space yet. Create a note in your TapDeck "Project Dashboard" Space and tap Refresh!</div>'
      }
    </div>

    <div class="modal-footer">
      <button class="btn btn-ghost btn-sm" id="tdSelectAllBtn" style="margin-right:auto;">Select All</button>
      <button class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
      <button class="btn btn-primary btn-sm" id="tdImportConfirmBtn">Push Selected to GitHub</button>
    </div>
  `;

  bindModalCloseButtons(card);
  card.querySelector('#tdSpaceSelect').addEventListener('change', (e) => {
    renderTapDeckPullSelector(card, snap, e.target.value, includeAllInbox);
  });
  card.querySelector('#tdIncludeInboxChk').addEventListener('change', (e) => {
    renderTapDeckPullSelector(card, snap, selectedSpaceId, e.target.checked);
  });
  card.querySelector('#tdSelectAllBtn').addEventListener('click', () => {
    const boxes = card.querySelectorAll('.td-pick-chk');
    const allChecked = Array.from(boxes).every((b) => b.checked);
    boxes.forEach((b) => (b.checked = !allChecked));
  });

  card.querySelector('#tdImportConfirmBtn').addEventListener('click', async () => {
    const keys = new Set(Array.from(card.querySelectorAll('.td-pick-chk:checked')).map((b) => b.value));
    const chosen = items.filter((it) => keys.has(it.key));
    if (!chosen.length) {
      toast('Select at least one note or item to push.', 'err');
      return;
    }
    const targetProject = card.querySelector('#tdTargetProject').value;
    const mode = card.querySelector('#tdImportMode').value;
    closeModal();

    if (mode === 'chat') {
      const baseTs = Date.now();
      for (let i = 0; i < chosen.length; i++) {
        const it = chosen[i];
        const entry = {
          id: `chat_${todayKey().replace(/-/g, '')}_${(baseTs + i).toString(36).slice(-5)}`,
          title: it.title,
          project: targetProject || 'general',
          status: 'draft',
          tags: Array.from(new Set([...(it.tags || []), 'from-tapdeck'])),
          updated: todayKey(),
          summary: (it.body || it.title).slice(0, 120),
          path: `data/chats/${todayKey()}-${slugify(it.title)}.md`,
        };
        await saveChatFile(entry, `# ${it.title}\n\n${it.body || ''}`, true);
      }
    } else {
      const now = Date.now();
      const imported = chosen.map((it, i) => ({
        id: `rem_td_${(now + i).toString(36).slice(-6)}`,
        kind: mode,
        title: it.title,
        notes: it.body || '',
        projectId: targetProject || '',
        tags: Array.from(new Set([...(it.tags || []), 'from-tapdeck'])),
        status: mode === 'idea' ? 'idea' : 'todo',
        priority: it.priority || 'medium',
        dateKey: it.dateKey || null,
        dueHour: it.dueHour ?? null,
        done: false,
        onHold: false,
        url: it.url || '',
        createdAt: now + i,
        updatedAt: now + i,
      }));
      state.tasksDoc.items = [...imported, ...(state.tasksDoc.items || [])];
      await saveTasks(`Pull ${imported.length} item(s) from TapDeck Space`);
    }
    renderAll();
  });
}

async function openPushToTapDeckModal(item) {
  const token = await ensureValidTapDeckToken();
  const hasSupabase = Boolean(state.settings.tapdeckSupabaseUrl && state.settings.tapdeckAnonKey && token);
  const snippet = buildTapDeckActionsSnippet(item, 'create_task');

  const card = openModal(`
    <div class="modal-header">
      <h3>Push to TapDeck (Zero TapDeck Code Changes)</h3>
      <button class="icon-btn" data-close-modal>✕</button>
    </div>
    <p class="form-hint">Item: <strong>${escapeHtml(item.title)}</strong></p>
    ${
      hasSupabase
        ? `
      <div class="form-grid">
        <div class="form-field full">
          <label>Send to TapDeck Cloud Sync As</label>
          <select class="glass-select" id="pushTdKind">
            <option value="reminder">TapDeck Task (syncs to phone Plan tab)</option>
            <option value="note">TapDeck Note (syncs to Brain / Space)</option>
          </select>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary btn-sm" id="pushTdDirectBtn">Push Directly via Supabase</button>
        <button class="btn btn-sm" id="copyTdSnippetBtn">Copy tapdeck-actions JSON</button>
      </div>
    `
        : `
      <p class="form-hint">Connect TapDeck Supabase in Settings for 1-click cloud push, or copy the native <code>tapdeck-actions</code> snippet below and paste it into TapDeck Brain right now:</p>
      <pre class="md-code" style="font-size:11.5px;margin:0;padding:10px;border-radius:10px;background:rgba(2,6,23,0.7);overflow-x:auto;"><code>${escapeHtml(
        snippet
      )}</code></pre>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary btn-sm" id="copyTdSnippetBtn">Copy tapdeck-actions JSON</button>
        <button class="btn btn-sm" id="openTdBridgeSetupBtn">Connect Supabase Bridge</button>
      </div>
    `
    }
    <div class="modal-footer">
      <button class="btn btn-ghost btn-sm" data-close-modal>Close</button>
    </div>
  `);

  card.querySelector('#copyTdSnippetBtn')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(snippet);
    toast('Copied tapdeck-actions block — paste in TapDeck Brain!');
  });
  card.querySelector('#openTdBridgeSetupBtn')?.addEventListener('click', () => openSettingsModal('tapdeck'));
  card.querySelector('#pushTdDirectBtn')?.addEventListener('click', async () => {
    const targetKind = card.querySelector('#pushTdKind').value;
    try {
      const listId = state.tapdeckSnapshot?.defaultReminderListId || 'list_general';
      const spaceId = state.tapdeckSnapshot?.matchedSpace?.id || null;
      await pushItemToTapDeck({
        url: state.settings.tapdeckSupabaseUrl,
        anonKey: state.settings.tapdeckAnonKey,
        accessToken: token,
        targetKind,
        item,
        reminderListId: listId,
        spaceId,
      });
      closeModal();
      toast(`Pushed "${item.title}" to TapDeck Cloud!`);
    } catch (err) {
      toast(err.message, 'err');
    }
  });
}

// ============================================================================
// Settings Modal (GitHub | TapDeck Bridge | Automation & Runner)
// ============================================================================
function openSettingsModal(initialTab = 'github') {
  let activeTab = initialTab;

  const card = openModal('');

  const renderSettingsBody = () => {
    const s = state.settings;
    const tdSess = state.tapdeckSession;
    card.innerHTML = `
      <div class="modal-header">
        <h3>Settings</h3>
        <button class="icon-btn" data-close-modal>✕</button>
      </div>
      <div class="pill-tabs">
        <button type="button" class="pill-tab ${activeTab === 'github' ? 'active' : ''}" data-s-tab="github">GitHub Sync</button>
        <button type="button" class="pill-tab ${activeTab === 'ai' ? 'active' : ''}" data-s-tab="ai">AI Conversations</button>
        <button type="button" class="pill-tab ${activeTab === 'tapdeck' ? 'active' : ''}" data-s-tab="tapdeck">TapDeck Bridge</button>
        <button type="button" class="pill-tab ${activeTab === 'automation' ? 'active' : ''}" data-s-tab="automation">Automation</button>
      </div>

      ${
        activeTab === 'github'
          ? `
        <form id="settingsGithubForm" class="form-grid">
          <div class="form-field">
            <label>GitHub Username (for repo list)</label>
            <input type="text" class="glass-input" name="githubUsername" value="${escapeHtml(s.githubUsername)}" />
          </div>
          <div class="form-field">
            <label>Hub Repo Owner</label>
            <input type="text" class="glass-input" name="owner" value="${escapeHtml(s.owner)}" />
          </div>
          <div class="form-field">
            <label>Hub Repo Name</label>
            <input type="text" class="glass-input" name="repo" value="${escapeHtml(s.repo)}" />
          </div>
          <div class="form-field">
            <label>Branch</label>
            <input type="text" class="glass-input" name="branch" value="${escapeHtml(s.branch || 'main')}" />
          </div>
          <div class="form-field full">
            <label>Fine-Grained GitHub PAT (stored ONLY on this device)</label>
            <input type="password" class="glass-input" name="token" value="${escapeHtml(s.token || '')}" placeholder="github_pat_... (All repositories · Contents, PRs, Actions, Administration)" />
            <p class="form-hint">Enables private repos (including <code>ai-conversations-UI</code>), creating new GitHub projects, and 1-tap commits directly from your phone.</p>
          </div>
          <div class="form-field full">
            <label>Token Storage Scope</label>
            <select class="glass-select" name="tokenStorage">
              <option value="local" ${s.tokenStorage === 'local' ? 'selected' : ''}>Remember on this device (localStorage)</option>
              <option value="session" ${s.tokenStorage === 'session' ? 'selected' : ''}>Current tab only (sessionStorage)</option>
            </select>
          </div>
          <div class="modal-footer full" style="grid-column:1/-1;">
            <button type="button" class="btn btn-sm" id="testGhBtn" style="margin-right:auto;">Test Connection</button>
            <button type="button" class="btn btn-ghost btn-sm" id="clearDraftsBtn">Clear Drafts</button>
            <button type="submit" class="btn btn-primary btn-sm">Save &amp; Sync</button>
          </div>
        </form>
      `
          : activeTab === 'ai'
          ? `
        <form id="settingsAiForm" class="form-grid">
          <div class="form-field">
            <label>AI Conversations Repo Owner</label>
            <input type="text" class="glass-input" name="aiRepoOwner" value="${escapeHtml(s.aiRepoOwner || s.owner || 'ravvel12233')}" />
          </div>
          <div class="form-field">
            <label>AI Conversations Repo Name</label>
            <input type="text" class="glass-input" name="aiRepoName" value="${escapeHtml(s.aiRepoName || 'ai-conversations-UI')}" />
          </div>
          <div class="form-field">
            <label>Branch</label>
            <input type="text" class="glass-input" name="aiRepoBranch" value="${escapeHtml(s.aiRepoBranch || 'main')}" />
          </div>
          <div class="form-field">
            <label>Default Model (OpenRouter)</label>
            <select class="glass-select" name="defaultAiModel">
              <option value="google/gemini-2.5-flash" ${s.defaultAiModel === 'google/gemini-2.5-flash' ? 'selected' : ''}>Gemini 2.5 Flash</option>
              <option value="google/gemini-2.5-pro" ${s.defaultAiModel === 'google/gemini-2.5-pro' ? 'selected' : ''}>Gemini 2.5 Pro</option>
              <option value="anthropic/claude-sonnet-4" ${s.defaultAiModel === 'anthropic/claude-sonnet-4' ? 'selected' : ''}>Claude Sonnet 4</option>
              <option value="openai/gpt-4.1" ${s.defaultAiModel === 'openai/gpt-4.1' ? 'selected' : ''}>GPT-4.1</option>
            </select>
          </div>
          <div class="form-field full">
            <label>OpenRouter API Key (Gemini + Claude + GPT from one key · device-only)</label>
            <input type="password" class="glass-input" name="openRouterKey" value="${escapeHtml(s.openRouterKey || '')}" placeholder="sk-or-v1-... (enables direct browser AI chats across Gemini, Claude & GPT)" />
            <p class="form-hint">Saved strictly on this device alongside your GitHub PAT — never committed to GitHub.</p>
          </div>
          <div class="form-field full">
            <label>Protected Read-Only Repositories (comma separated)</label>
            <input type="text" class="glass-input" name="protectedRepos" value="${escapeHtml(s.protectedRepos || 'tapdeck, tapdeck-mobile, Life_DashBoard')}" placeholder="tapdeck, tapdeck-mobile, Life_DashBoard" />
            <p class="form-hint">Hard write-lock in dashboard code: TapDeck (<code>tapdeck</code>, <code>tapdeck-mobile</code>, <code>Life_DashBoard</code>) and any repos listed here can never be edited or rule-synced.</p>
          </div>
          <div class="modal-footer full" style="grid-column:1/-1;">
            <button type="button" class="btn btn-sm" id="testAiRepoBtn" style="margin-right:auto;">Test AI Repo</button>
            <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Save &amp; Sync</button>
          </div>
        </form>
      `
          : activeTab === 'tapdeck'
          ? `
        <div class="form-grid">
          <p class="form-hint full" style="grid-column:1/-1;">Zero TapDeck code changes. Connect to your existing TapDeck Supabase project (same values as TapDeck's <code>VITE_SUPABASE_URL</code> &amp; <code>VITE_SUPABASE_ANON_KEY</code>).</p>
          <div class="form-field full">
            <label>TapDeck Supabase URL</label>
            <input type="url" class="glass-input" id="tdUrlInput" value="${escapeHtml(s.tapdeckSupabaseUrl || '')}" placeholder="https://YOUR_PROJECT_REF.supabase.co" />
          </div>
          <div class="form-field full">
            <label>TapDeck Supabase Publishable / Anon Key</label>
            <input type="password" class="glass-input" id="tdAnonInput" value="${escapeHtml(s.tapdeckAnonKey || '')}" placeholder="eyJ... or sb_publishable_..." />
          </div>
          <div class="form-field full">
            <label>TapDeck Space Name to Pull From</label>
            <input type="text" class="glass-input" id="tdSpaceInput" value="${escapeHtml(s.tapdeckSpaceName || 'Project Dashboard')}" />
          </div>

          ${
            tdSess?.accessToken
              ? `
            <div class="glass-card full" style="grid-column:1/-1;padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:12.5px;color:var(--green);">Signed in as ${escapeHtml(tdSess.email || 'TapDeck user')}</span>
              <button class="btn btn-danger btn-xs" id="tdSignOutBtn">Sign Out</button>
            </div>
          `
              : `
            <div class="form-field full">
              <label>Sign In to TapDeck Account (Email 6-Digit OTP or Password)</label>
              <input type="email" class="glass-input" id="tdEmailInput" placeholder="you@example.com" />
            </div>
            <div class="form-field">
              <label>6-Digit OTP Code</label>
              <input type="text" class="glass-input" id="tdOtpInput" placeholder="123456" />
            </div>
            <div class="form-field">
              <label>Or Password</label>
              <input type="password" class="glass-input" id="tdPassInput" placeholder="Optional password" />
            </div>
            <div class="full" style="grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" id="tdSendOtpBtn">Send 6-Digit OTP</button>
              <button type="button" class="btn btn-primary btn-sm" id="tdVerifyOtpBtn">Verify OTP</button>
              <button type="button" class="btn btn-sm" id="tdPassSignInBtn">Sign In w/ Password</button>
            </div>
          `
          }
          <div class="modal-footer full" style="grid-column:1/-1;">
            <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Close</button>
            <button type="button" class="btn btn-primary btn-sm" id="saveTdConfigBtn">Save TapDeck Config</button>
          </div>
        </div>
      `
          : `
        <form id="settingsAutoForm" class="form-grid">
          <p class="form-hint full" style="grid-column:1/-1;">Configure Step 6 plan execution runners and workflow dispatch. For Step 5 temporary 1-hour GitHub App sessions on your PC, see <code>docs/GITHUB_SESSION_AUTOMATION.md</code>.</p>
          <div class="form-field full">
            <label>Default GitHub Actions Workflow File</label>
            <input type="text" class="glass-input" name="defaultWorkflowFile" value="${escapeHtml(
              s.defaultWorkflowFile || 'rebuild-index.yml'
            )}" />
          </div>
          <div class="form-field full">
            <label>Optional Local Runner / Antigravity SDK Webhook URL</label>
            <input type="url" class="glass-input" name="runnerWebhookUrl" value="${escapeHtml(
              s.runnerWebhookUrl || ''
            )}" placeholder="http://127.0.0.1:4100/execute" />
          </div>
          <div class="modal-footer full" style="grid-column:1/-1;">
            <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Save Automation Settings</button>
          </div>
        </form>
      `
      }
    `;

    bindModalCloseButtons(card);
    upgradeCustomSelects(card);
    card.querySelectorAll('[data-s-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.sTab;
        renderSettingsBody();
      });
    });

    card.querySelector('#settingsGithubForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      saveSettings({
        githubUsername: String(fd.get('githubUsername') || '').trim(),
        owner: String(fd.get('owner') || '').trim(),
        repo: String(fd.get('repo') || '').trim(),
        branch: String(fd.get('branch') || 'main').trim(),
        token: String(fd.get('token') || '').trim(),
        tokenStorage: fd.get('tokenStorage'),
      });
      closeModal();
      toast('Saved GitHub settings — syncing...');
      await loadAllData(true);
    });

    card.querySelector('#testGhBtn')?.addEventListener('click', async () => {
      const form = card.querySelector('#settingsGithubForm');
      const fd = new FormData(form);
      const res = await verifyGitHubConnection({
        owner: String(fd.get('owner') || '').trim(),
        repo: String(fd.get('repo') || '').trim(),
        token: String(fd.get('token') || '').trim(),
      });
      toast(res.message, res.ok ? 'ok' : 'err');
    });

    card.querySelector('#settingsAiForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      saveSettings({
        aiRepoOwner: String(fd.get('aiRepoOwner') || '').trim() || state.settings.owner || 'ravvel12233',
        aiRepoName: String(fd.get('aiRepoName') || '').trim() || 'ai-conversations-UI',
        aiRepoBranch: String(fd.get('aiRepoBranch') || 'main').trim(),
        defaultAiModel: String(fd.get('defaultAiModel') || 'google/gemini-2.5-flash').trim(),
        openRouterKey: String(fd.get('openRouterKey') || '').trim(),
        protectedRepos: String(fd.get('protectedRepos') || 'tapdeck, tapdeck-mobile, Life_DashBoard').trim(),
      });
      state.aiRepo.loadedTranscripts = {};
      state.aiRepo.loadedFiles = {};
      closeModal();
      toast('Saved AI Conversations settings — syncing...');
      await loadAiConversationsRepo();
      if (state.selectedChatId) await ensureChatLoaded(state.selectedChatId);
      renderAll();
    });

    card.querySelector('#testAiRepoBtn')?.addEventListener('click', async () => {
      const form = card.querySelector('#settingsAiForm');
      const fd = new FormData(form);
      const ownerVal = String(fd.get('aiRepoOwner') || '').trim();
      const repoVal = String(fd.get('aiRepoName') || '').trim();
      const branchVal = String(fd.get('aiRepoBranch') || 'main').trim();
      try {
        const res = await readExternalRepoFile({
          owner: ownerVal,
          repo: repoVal,
          branch: branchVal,
          path: 'index.json',
          token: state.settings.token || '',
        });
        const doc = JSON.parse(res.content);
        const count = (doc.conversations || []).length;
        toast(`Connected to ${ownerVal}/${repoVal} (${count} conversation${count === 1 ? '' : 's'})`, 'ok');
      } catch (err) {
        toast(`AI Repo check failed: ${err.message}`, 'err');
      }
    });

    card.querySelector('#clearDraftsBtn')?.addEventListener('click', async () => {
      localStorage.removeItem(STORAGE.LOCAL_DATA);
      state.aiRepo.conversations = [];
      state.aiRepo.projects = [];
      state.aiRepo.loadedTranscripts = {};
      toast('Cleared local draft overrides');
      closeModal();
      await loadAllData(false);
    });

    // TapDeck settings handlers
    const persistTdFields = () => {
      saveSettings({
        tapdeckSupabaseUrl: card.querySelector('#tdUrlInput').value.trim(),
        tapdeckAnonKey: card.querySelector('#tdAnonInput').value.trim(),
        tapdeckSpaceName: card.querySelector('#tdSpaceInput').value.trim() || 'Project Dashboard',
      });
    };

    card.querySelector('#saveTdConfigBtn')?.addEventListener('click', () => {
      persistTdFields();
      toast('Saved TapDeck Bridge config');
      closeModal();
    });

    card.querySelector('#tdSendOtpBtn')?.addEventListener('click', async () => {
      persistTdFields();
      try {
        await sendTapDeckEmailOtp({
          url: state.settings.tapdeckSupabaseUrl,
          anonKey: state.settings.tapdeckAnonKey,
          email: card.querySelector('#tdEmailInput').value,
        });
        toast('Sent 6-digit OTP to your email!');
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    card.querySelector('#tdVerifyOtpBtn')?.addEventListener('click', async () => {
      persistTdFields();
      try {
        const sess = await verifyTapDeckEmailOtp({
          url: state.settings.tapdeckSupabaseUrl,
          anonKey: state.settings.tapdeckAnonKey,
          email: card.querySelector('#tdEmailInput').value,
          otpCode: card.querySelector('#tdOtpInput').value,
        });
        saveTapDeckSession(sess);
        toast(`Connected TapDeck as ${sess.email}!`);
        renderSettingsBody();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    card.querySelector('#tdPassSignInBtn')?.addEventListener('click', async () => {
      persistTdFields();
      try {
        const sess = await signInTapDeckPassword({
          url: state.settings.tapdeckSupabaseUrl,
          anonKey: state.settings.tapdeckAnonKey,
          email: card.querySelector('#tdEmailInput').value,
          password: card.querySelector('#tdPassInput').value,
        });
        saveTapDeckSession(sess);
        toast(`Connected TapDeck as ${sess.email}!`);
        renderSettingsBody();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    card.querySelector('#tdSignOutBtn')?.addEventListener('click', () => {
      saveTapDeckSession(null);
      state.tapdeckSnapshot = null;
      toast('Signed out of TapDeck Bridge');
      renderSettingsBody();
    });

    card.querySelector('#settingsAutoForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      saveSettings({
        defaultWorkflowFile: String(fd.get('defaultWorkflowFile') || '').trim(),
        runnerWebhookUrl: String(fd.get('runnerWebhookUrl') || '').trim(),
      });
      toast('Saved automation settings');
      closeModal();
    });
  };

  renderSettingsBody();
}

// ============================================================================
// Circle-Style Command Palette (Ctrl+K / Cmd+K)
// ============================================================================
function openCommandPalette() {
  const projects = getMergedProjects();
  const tasks = state.tasksDoc.items || [];
  const chats = state.chatsIndexDoc.chats || [];

  const actions = [
    { label: 'Go to Home', kind: 'Nav', run: () => setView('home') },
    { label: 'Go to Projects', kind: 'Nav', run: () => setView('projects') },
    { label: 'Go to Tasks', kind: 'Nav', run: () => setView('tasks') },
    { label: 'Go to AI Conversations', kind: 'Nav', run: () => setView('chats') },
    { label: 'New Task / Idea', kind: 'Action', run: () => openTaskModal(null) },
    { label: 'Watch Recent Git Push Deployments', kind: 'Deploy', run: () => { boostDeployWatch(120000, 100); toast('Watching GitHub deployments for 2 min'); } },
    { label: 'New AI Conversation / Plan', kind: 'Action', run: () => openChatEditorModal(null) },
    { label: 'Pull Notes from TapDeck Space', kind: 'TapDeck', run: () => openTapDeckPullModal() },
    { label: 'Bulk Import Work Backlog', kind: 'Action', run: () => openBulkImportModal() },
    { label: 'Open GitHub & TapDeck Settings', kind: 'Settings', run: () => openSettingsModal() },
    { label: 'Toggle Dark / Light Frosted Glass', kind: 'Theme', run: () => toggleTheme() },
    ...projects.map((p) => ({
      label: `Filter Project: ${p.title}`,
      kind: 'Project',
      run: () => {
        state.scopeProjectId = p.id;
        setView('tasks');
      },
    })),
    ...tasks.slice(0, 15).map((t) => ({
      label: t.title,
      kind: t.kind || 'Task',
      run: () => openTaskModal(t),
    })),
    ...chats.map((c) => ({
      label: c.title,
      kind: 'Chat',
      run: async () => {
        state.selectedChatId = c.id;
        await ensureChatLoaded(c.id);
        setView('chats');
      },
    })),
  ];

  const card = openModal(`
    <div class="modal-header">
      <h3>Command Palette</h3>
      <button class="icon-btn" data-close-modal>✕</button>
    </div>
    <input type="search" id="cmdSearchInput" class="glass-input" placeholder="Type a command, project, task, or chat..." autocomplete="off" autocorrect="off" spellcheck="false" autofocus />
    <div class="cmd-list" id="cmdResultsList"></div>
  `);

  const input = card.querySelector('#cmdSearchInput');
  const listEl = card.querySelector('#cmdResultsList');

  const renderList = () => {
    const q = input.value.trim().toLowerCase();
    const hits = actions.filter((a) => !q || a.label.toLowerCase().includes(q) || a.kind.toLowerCase().includes(q)).slice(0, 14);
    listEl.innerHTML =
      hits
        .map(
          (h, idx) => `
      <button class="cmd-item ${idx === 0 ? 'selected' : ''}" data-cmd-idx="${idx}">
        <span>${escapeHtml(h.label)}</span>
        <span class="badge">${escapeHtml(h.kind)}</span>
      </button>`
        )
        .join('') || '<div class="empty-state">No matches.</div>';

    listEl.querySelectorAll('[data-cmd-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeModal();
        hits[Number(btn.dataset.cmdIdx)].run();
      });
    });

    input.onkeydown = (ev) => {
      if (ev.key === 'Enter' && hits[0]) {
        ev.preventDefault();
        closeModal();
        hits[0].run();
      }
    };
  };

  input.addEventListener('input', renderList);
  renderList();
  setTimeout(() => input.focus(), 20);
}

// ============================================================================
// Helpers, URL Hooks & Boot
// ============================================================================
function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function setView(view) {
  if (view === 'chats' && state.view === 'chats' && state.aiRepo.mobilePane !== 'list') {
    state.aiRepo.mobilePane = 'list';
  }
  state.view = view;
  restorePortaledFilterMenus();
  state.taskFilter.openMenu = null;
  document.getElementById('mobileSheetScrim')?.classList.add('hidden');
  closeGlobalPopover();
  closeMobileSidebar();
  const mainEl = document.getElementById('mainView');
  if (mainEl) mainEl.scrollTop = 0;
  renderAll();
}

function toggleTheme() {
  const next = state.ui.theme === 'dark' ? 'light' : 'dark';
  saveUiPrefs({ theme: next });
  applyThemeAndShell();
}

function closeMobileSidebar() {
  document.getElementById('sidebar').classList.remove('mobile-open');
  document.getElementById('sidebarBackdrop').classList.remove('open');
}

function handleUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const addTask = params.get('addTask');
  const importTapDeck = params.get('importTapDeck');
  const project = params.get('project');
  const kind = params.get('kind') || 'task';

  if (project) state.scopeProjectId = project;

  if (addTask) {
    setView('tasks');
    openTaskModal({
      title: addTask,
      projectId: project || '',
      kind: kind === 'idea' ? 'idea' : 'task',
      priority: 'medium',
      status: kind === 'idea' ? 'idea' : 'todo',
      dateKey: '',
    });
  } else if (importTapDeck === '1' || importTapDeck === 'true') {
    openTapDeckPullModal();
  }
}

function wireGlobalEvents() {
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  document.getElementById('workspaceHomeBtn').addEventListener('click', () => {
    state.scopeProjectId = '';
    setView('home');
  });

  document.getElementById('toggleSidebarBtn').addEventListener('click', () => {
    saveUiPrefs({ sidebarCollapsed: !state.ui.sidebarCollapsed });
    applyThemeAndShell();
  });

  document.getElementById('mobileMenuBtn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('mobile-open');
    document.getElementById('sidebarBackdrop').classList.toggle('open');
  });
  document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

  document.getElementById('openCmdBtn').addEventListener('click', openCommandPalette);
  document.getElementById('sidebarTapDeckBtn').addEventListener('click', () => {
    closeMobileSidebar();
    openTapDeckPullModal();
  });
  document.getElementById('sidebarSettingsBtn').addEventListener('click', () => {
    closeMobileSidebar();
    openSettingsModal('github');
  });
  document.getElementById('deployWatchPill')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openDeployWatchPopover(e.currentTarget);
  });
  document.getElementById('syncStatusPill').addEventListener('click', () => openSettingsModal('github'));
  document.querySelectorAll('[data-quick-create]').forEach((btn) => {
    btn.addEventListener('click', () => openQuickCaptureModal({ mode: btn.dataset.quickCreate }));
  });
  document.getElementById('mobileFabNewTaskBtn')?.addEventListener('click', () =>
    openQuickCaptureModal({ mode: state.view === 'projects' ? 'project' : 'task' })
  );
  document.getElementById('refreshAllBtn').addEventListener('click', async () => {
    toast('Refreshing GitHub data & deployments...');
    await loadAllData(true);
    pollDeployStatuses({ includeAll: true, silent: false });
  });
  document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);

  document.getElementById('toggleRightPanelBtn').addEventListener('click', () => {
    if (state.view === 'chats') {
      setView('home');
      saveUiPrefs({ rightPanelOpen: true });
    } else {
      saveUiPrefs({ rightPanelOpen: !state.ui.rightPanelOpen });
    }
    renderAll();
  });
  document.getElementById('closeRightPanelBtn').addEventListener('click', () => {
    saveUiPrefs({ rightPanelOpen: false });
    applyThemeAndShell();
  });
  document.getElementById('rightNewChatBtn').addEventListener('click', () => openChatEditorModal(null));
  document.getElementById('rightChatSearch').addEventListener('input', (e) => {
    state.rightPanelSearch = e.target.value;
    renderRightChatsPanel();
  });

  document.getElementById('modalOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'modalOverlay') closeModal();
  });

  const closeTaskDropdowns = () => {
    closePopoverAndTaskMenus();
    closeGlobalPopover();
  };

  document.getElementById('globalPopoverMenu')?.addEventListener('click', (e) => e.stopPropagation());
  document.getElementById('popoverScrim')?.addEventListener('click', closeGlobalPopover);
  document.getElementById('mobileSheetScrim')?.addEventListener('click', closeTaskDropdowns);
  window.addEventListener('click', closeTaskDropdowns);

  let lastWindowWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    const widthChanged = Math.abs(window.innerWidth - lastWindowWidth) > 2;
    lastWindowWidth = window.innerWidth;
    const pop = document.getElementById('globalPopoverMenu');
    const focusInsidePop = Boolean(pop && !pop.classList.contains('hidden') && pop.contains(document.activeElement));
    const activeInputFocused = Boolean(
      document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)
    );
    if (!activeInputFocused) {
      syncIosStandaloneViewportHeight();
    }
    if (widthChanged && !focusInsidePop) {
      closeGlobalPopover();
    } else if (pop && !pop.classList.contains('hidden') && activePopoverAnchor && window.innerWidth > 820) {
      positionGlobalPopover(pop, activePopoverAnchor);
    }
    updateTopbarDeployPill();
  });
  window.addEventListener('orientationchange', () => setTimeout(syncIosStandaloneViewportHeight, 120));
  window.addEventListener('focusout', () => setTimeout(syncIosStandaloneViewportHeight, 120));

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    } else if (e.altKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      openQuickCaptureModal({ mode: state.view === 'projects' ? 'project' : 'task' });
    } else if (e.key === 'Escape') {
      const pop = document.getElementById('globalPopoverMenu');
      if (pop && !pop.classList.contains('hidden')) {
        closeGlobalPopover();
        return;
      }
      closeModal();
      closeMobileSidebar();
      closeTaskDropdowns();
      if (window.innerWidth < 1280 && state.ui.rightPanelOpen) {
        saveUiPrefs({ rightPanelOpen: false });
        applyThemeAndShell();
      }
    } else if (
      e.key === '[' &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName || '')
    ) {
      saveUiPrefs({ sidebarCollapsed: !state.ui.sidebarCollapsed });
      applyThemeAndShell();
    }
  });
}

function syncIosStandaloneViewportHeight() {
  const root = document.documentElement;
  const isStandalone =
    window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches;
  const isIOS =
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (!isStandalone || !isIOS) {
    root.style.removeProperty('--app-height');
    return;
  }

  const isPortrait = window.innerHeight >= window.innerWidth;
  const physicalH = isPortrait
    ? Math.max(window.screen.height || 0, window.screen.width || 0)
    : Math.min(window.screen.height || 0, window.screen.width || 0);
  const gap = physicalH - window.innerHeight;

  // On iOS standalone PWAs with black-translucent + viewport-fit=cover, WebKit often
  // launches with innerHeight short by the top status bar height (~47–59px).
  const targetH = gap > 8 && gap <= 100 ? physicalH : window.innerHeight;
  if (targetH > 0) {
    root.style.setProperty('--app-height', `${targetH}px`);
  }
}

async function boot() {
  syncIosStandaloneViewportHeight();
  applyThemeAndShell();
  wireGlobalEvents();
  await loadAllData(false);
  handleUrlParams();

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        state.deploy.swRegistration = reg;
      })
      .catch(() => {});
  }

  startDeployWatcher();
}

boot();

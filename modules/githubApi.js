/**
 * 100% GitHub-Powered Zero-Backend API Client
 * - Reads static ./data/* files on GitHub Pages (zero token required) OR live GitHub Contents API
 * - Auto-fetches public repos (anonymous) OR all public + private repos (authenticated PAT)
 * - Writes JSON/Markdown directly via GitHub Contents API (PUT /repos/{owner}/{repo}/contents/{path})
 * - Supports Step 6 GitHub Actions workflow_dispatch triggering
 */

const GITHUB_API = 'https://api.github.com';
const REPO_CACHE_KEY = 'pd_github_repos_cache_v1';
const REPO_CACHE_TTL_MS = 5 * 60 * 1000;

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const clean = String(b64).replace(/\n/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function buildHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function fetchGitHubRepos({ username, token, forceRefresh = false }) {
  if (!username && !token) return { repos: [], source: 'none', rateRemaining: null };

  if (!forceRefresh) {
    try {
      const cached = JSON.parse(localStorage.getItem(REPO_CACHE_KEY) || 'null');
      if (
        cached &&
        cached.key === `${username || ''}::${Boolean(token)}` &&
        Date.now() - cached.ts < REPO_CACHE_TTL_MS
      ) {
        return { repos: cached.repos, source: 'cache', rateRemaining: cached.rateRemaining ?? null };
      }
    } catch {
      // ignore storage errors
    }
  }

  // Authenticated PAT fetches BOTH private and public owned repos; anonymous fetches public repos
  const endpoint = token
    ? `${GITHUB_API}/user/repos?affiliation=owner,collaborator&sort=updated&per_page=100`
    : `${GITHUB_API}/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=100`;

  const res = await fetch(endpoint, { headers: buildHeaders(token) });
  const rateRemaining = res.headers.get('x-ratelimit-remaining');

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`GitHub repos fetch failed (${res.status}): ${errText.slice(0, 140)}`);
  }

  const raw = await res.json();
  const repos = (Array.isArray(raw) ? raw : []).map((r) => ({
    id: r.name,
    name: r.name,
    fullName: r.full_name,
    description: r.description || '',
    htmlUrl: r.html_url,
    homepage: r.homepage || '',
    language: r.language || '',
    stars: r.stargazers_count || 0,
    forks: r.forks_count || 0,
    openIssues: r.open_issues_count || 0,
    private: Boolean(r.private),
    archived: Boolean(r.archived),
    defaultBranch: r.default_branch || 'main',
    pushedAt: r.pushed_at || r.updated_at || '',
    topics: Array.isArray(r.topics) ? r.topics : [],
  }));

  try {
    localStorage.setItem(
      REPO_CACHE_KEY,
      JSON.stringify({
        key: `${username || ''}::${Boolean(token)}`,
        ts: Date.now(),
        repos,
        rateRemaining,
      })
    );
  } catch {
    // ignore quota errors
  }

  return { repos, source: token ? 'github-auth' : 'github-public', rateRemaining };
}

export async function readRepoFile({ owner, repo, branch = 'main', path, token, preferStatic = true }) {
  const cleanPath = String(path).replace(/^\/+/, '');

  // If authenticated with a PAT & repo configured, read fresh from GitHub Contents API (zero CDN lag!)
  if (token && owner && repo && !preferStatic) {
    const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath
      .split('/')
      .map(encodeURIComponent)
      .join('/')}?ref=${encodeURIComponent(branch)}`;
    const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      return {
        content: base64ToUtf8(data.content || ''),
        sha: data.sha || null,
        source: 'github-api',
      };
    }
  }

  // Fallback / default: fetch directly from relative GitHub Pages / local static server
  const localRes = await fetch(`./${cleanPath}?t=${Date.now()}`, { cache: 'no-store' });
  if (!localRes.ok) {
    throw new Error(`Could not load ${cleanPath} (${localRes.status})`);
  }
  return {
    content: await localRes.text(),
    sha: null,
    source: 'static',
  };
}

export async function getFileSha({ owner, repo, branch = 'main', path, token }) {
  const cleanPath = String(path).replace(/^\/+/, '');
  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to fetch SHA for ${cleanPath} (${res.status})`);
  const data = await res.json();
  return data.sha || null;
}

export async function writeRepoFile({ owner, repo, branch = 'main', path, content, message, token, sha = null }) {
  if (!token) throw new Error('GitHub PAT not configured. Add a repo-scoped token in Settings to save to GitHub.');
  if (!owner || !repo) throw new Error('GitHub owner and repo name are required in Settings.');

  const cleanPath = String(path).replace(/^\/+/, '');
  const resolvedSha = sha || (await getFileSha({ owner, repo, branch, path: cleanPath, token }));

  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  const body = {
    message: message || `Update ${cleanPath} via Project Dashboard`,
    content: utf8ToBase64(content),
    branch,
  };
  if (resolvedSha) body.sha = resolvedSha;

  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      ...buildHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const e = new Error(err.message || `GitHub commit failed (${res.status})`);
    e.status = res.status;
    throw e;
  }
  const data = await res.json();
  return {
    ok: true,
    sha: data.content?.sha || null,
    commitUrl: data.commit?.html_url || '',
  };
}

export async function deleteRepoFile({ owner, repo, branch = 'main', path, message, token, sha = null }) {
  if (!token) throw new Error('GitHub PAT not configured.');
  if (!owner || !repo) throw new Error('GitHub owner and repo name are required.');

  const cleanPath = String(path).replace(/^\/+/, '');
  const resolvedSha = sha || (await getFileSha({ owner, repo, branch, path: cleanPath, token }));
  if (!resolvedSha) return { ok: true, alreadyMissing: true };

  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  const res = await fetch(url, {
    method: 'DELETE',
    headers: {
      ...buildHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: message || `Delete ${cleanPath} via Project Dashboard`,
      sha: resolvedSha,
      branch,
    }),
  });

  if (!res.ok && res.status !== 404) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `GitHub delete failed (${res.status})`);
  }
  return { ok: true };
}

export async function verifyGitHubConnection({ owner, repo, token }) {
  if (!token) return { ok: false, message: 'No token provided.' };
  const userRes = await fetch(`${GITHUB_API}/user`, { headers: buildHeaders(token) });
  if (!userRes.ok) return { ok: false, message: `Invalid token (${userRes.status})` };
  const user = await userRes.json();

  let repoOk = false;
  let repoMsg = '';
  if (owner && repo) {
    const repoRes = await fetch(
      `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { headers: buildHeaders(token) }
    );
    repoOk = repoRes.ok;
    if (repoOk) {
      const r = await repoRes.json();
      repoMsg = r.permissions?.push ? 'read/write verified' : 'read-only (Contents write missing)';
    } else {
      repoMsg = `repo ${owner}/${repo} not accessible (${repoRes.status})`;
    }
  }
  return {
    ok: true,
    login: user.login,
    repoOk,
    message: `Connected as @${user.login}${repoMsg ? ` · ${repoMsg}` : ''}`,
  };
}

export async function dispatchGitHubWorkflow({ owner, repo, workflowFile, ref = 'main', inputs = {}, token }) {
  if (!token) throw new Error('GitHub PAT required to dispatch workflows.');
  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...buildHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref, inputs }),
  });
  if (res.status !== 204 && !res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `Workflow dispatch failed (${res.status})`);
  }
  return { ok: true };
}

export async function createGitHubRepo({
  name,
  description = '',
  isPrivate = true,
  autoInit = true,
  homepage = '',
  token,
}) {
  if (!token) {
    throw new Error('GitHub PAT required to create repositories. Connect one in Settings (needs repo scope or Administration: Read & Write).');
  }
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Repository name is required.');

  const payload = {
    name: cleanName,
    description: String(description || '').trim(),
    private: Boolean(isPrivate),
    auto_init: Boolean(autoInit),
  };
  if (homepage && String(homepage).trim()) {
    payload.homepage = String(homepage).trim();
  }

  const res = await fetch(`${GITHUB_API}/user/repos`, {
    method: 'POST',
    headers: {
      ...buildHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.errors?.[0]?.message || data.message || `GitHub repo creation failed (${res.status})`;
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }

  // Invalidate repo cache so next fetch includes the newly created repo
  try {
    localStorage.removeItem(REPO_CACHE_KEY);
  } catch {
    // ignore storage errors
  }

  return {
    id: data.name,
    name: data.name,
    fullName: data.full_name,
    description: data.description || '',
    htmlUrl: data.html_url,
    homepage: data.homepage || '',
    language: data.language || '',
    stars: data.stargazers_count || 0,
    forks: data.forks_count || 0,
    openIssues: data.open_issues_count || 0,
    private: Boolean(data.private),
    archived: Boolean(data.archived),
    defaultBranch: data.default_branch || 'main',
    pushedAt: data.pushed_at || data.updated_at || new Date().toISOString(),
    topics: Array.isArray(data.topics) ? data.topics : [],
  };
}

const ACTIVE_RUN_STATES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const ACTIVE_DEPLOY_STATES = new Set(['queued', 'in_progress', 'pending']);
const FAIL_STATES = new Set(['failure', 'error', 'timed_out', 'action_required', 'cancelled', 'startup_failure']);

function isDeployLikeWorkflow(run) {
  const hay = `${run?.name || ''} ${run?.path || ''}`;
  return /pages|deploy|publish|build|release|vercel|netlify|cloudflare/i.test(hay);
}

function formatStageLabel(rawName) {
  const clean = String(rawName || '').trim();
  if (!clean) return '';
  const low = clean.toLowerCase();
  if (low === 'build') return 'Build';
  if (low === 'deploy') return 'Deploy';
  if (low === 'queued' || low === 'waiting' || low === 'requested') return 'Queued';
  if (low === 'in_progress' || low === 'pending') return 'Building';
  if (low === 'report-build-status') return 'Build Check';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Fetches live deployment pipeline status for a GitHub repository by combining:
 * 1) GitHub Actions workflow runs (+ live jobs when active for `build -> deploy` stage)
 * 2) GitHub Deployments & Deployment Statuses (GitHub Pages, Vercel, Netlify, Cloudflare Pages)
 */
export async function fetchRepoDeployStatus({ owner, repo, token = '' }) {
  if (!owner || !repo) return null;
  const headers = buildHeaders(token);
  const base = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const repoKey = `${owner}/${repo}`.toLowerCase();

  const [runsRes, deploysRes] = await Promise.all([
    fetch(`${base}/actions/runs?per_page=6`, { headers, cache: 'no-store' }).catch(() => null),
    fetch(`${base}/deployments?per_page=3`, { headers, cache: 'no-store' }).catch(() => null),
  ]);

  const rateRemaining =
    runsRes?.headers?.get('x-ratelimit-remaining') ??
    deploysRes?.headers?.get('x-ratelimit-remaining') ??
    null;

  if (
    (runsRes?.status === 403 && runsRes.headers.get('x-ratelimit-remaining') === '0') ||
    (deploysRes?.status === 403 && deploysRes.headers.get('x-ratelimit-remaining') === '0')
  ) {
    return {
      repoKey,
      owner,
      repo,
      state: 'idle',
      rateLimited: true,
      rateRemaining: '0',
    };
  }

  let selectedRun = null;
  if (runsRes && runsRes.ok) {
    const runsData = await runsRes.json().catch(() => ({}));
    const runs = Array.isArray(runsData.workflow_runs) ? runsData.workflow_runs : [];
    const activeRuns = runs.filter((r) => ACTIVE_RUN_STATES.has(String(r.status || '').toLowerCase()));
    selectedRun =
      activeRuns.find(isDeployLikeWorkflow) ||
      activeRuns[0] ||
      runs.find(isDeployLikeWorkflow) ||
      runs[0] ||
      null;
  }

  let selectedDeploy = null;
  let deployStatus = null;
  if (deploysRes && deploysRes.ok) {
    const deploys = await deploysRes.json().catch(() => []);
    if (Array.isArray(deploys) && deploys.length > 0) {
      selectedDeploy =
        deploys.find((d) => /pages|prod/i.test(String(d.environment || ''))) || deploys[0];
      if (selectedDeploy?.id) {
        const stRes = await fetch(
          `${base}/deployments/${selectedDeploy.id}/statuses?per_page=1`,
          { headers, cache: 'no-store' }
        ).catch(() => null);
        if (stRes && stRes.ok) {
          const stList = await stRes.json().catch(() => []);
          deployStatus = Array.isArray(stList) && stList.length > 0 ? stList[0] : null;
        }
      }
    }
  }

  const runStatus = String(selectedRun?.status || '').toLowerCase();
  const runConclusion = String(selectedRun?.conclusion || '').toLowerCase();
  const runIsActive = Boolean(selectedRun) && ACTIVE_RUN_STATES.has(runStatus);

  const depState = String(deployStatus?.state || '').toLowerCase();
  const depIsActive = Boolean(deployStatus) && ACTIVE_DEPLOY_STATES.has(depState);

  let stages = [];
  let activeStage = '';
  if (selectedRun && runIsActive) {
    const jobsRes = await fetch(`${base}/actions/runs/${selectedRun.id}/jobs?per_page=10`, {
      headers,
      cache: 'no-store',
    }).catch(() => null);
    if (jobsRes && jobsRes.ok) {
      const jobsData = await jobsRes.json().catch(() => ({}));
      const jobs = (Array.isArray(jobsData.jobs) ? jobsData.jobs : []).filter(
        (j) => String(j.name || '').toLowerCase() !== 'report-build-status'
      );
      stages = jobs.map((j) => ({
        name: formatStageLabel(j.name),
        rawName: j.name || '',
        status: String(j.status || '').toLowerCase(),
        conclusion: String(j.conclusion || '').toLowerCase(),
      }));
      const runningJob =
        stages.find((j) => j.status === 'in_progress') ||
        stages.find((j) => j.status === 'queued' || j.status === 'waiting') ||
        null;
      activeStage = runningJob ? runningJob.name : formatStageLabel(runStatus);
    }
    if (!activeStage) activeStage = formatStageLabel(runStatus);
  }

  const envUrl = deployStatus?.environment_url || '';
  const depLogUrl = deployStatus?.log_url || deployStatus?.target_url || '';

  // Case 1: Actions workflow run is actively queued / building / deploying
  if (runIsActive) {
    return {
      repoKey,
      owner,
      repo,
      state: 'deploying',
      rawStatus: runStatus,
      stage: activeStage || 'Deploying',
      stages,
      source: 'actions',
      workflowName: selectedRun.name || 'Actions',
      environment: selectedDeploy?.environment || '',
      runId: selectedRun.id,
      deploymentId: selectedDeploy?.id || null,
      headSha: String(selectedRun.head_sha || '').slice(0, 7),
      commitTitle: String(selectedRun.display_title || selectedRun.head_commit?.message || '')
        .split('\n')[0]
        .trim(),
      startedAt: selectedRun.run_started_at || selectedRun.created_at || new Date().toISOString(),
      updatedAt: selectedRun.updated_at || selectedRun.created_at || new Date().toISOString(),
      finishedAt: '',
      logUrl: selectedRun.html_url || depLogUrl,
      environmentUrl: envUrl,
      versionId: `run:${selectedRun.id}`,
      rateRemaining,
      rateLimited: false,
    };
  }

  // Case 2: External/Platform Deployment (Vercel, Netlify, Cloudflare Pages, etc.) is active
  if (depIsActive) {
    const depStage =
      depState === 'queued'
        ? 'Queued'
        : selectedDeploy?.environment
        ? `${formatStageLabel(selectedDeploy.environment)} · Deploying`
        : 'Deploying';
    return {
      repoKey,
      owner,
      repo,
      state: 'deploying',
      rawStatus: depState,
      stage: depStage,
      stages: [],
      source: 'deployment',
      workflowName: selectedDeploy?.environment || 'Deployment',
      environment: selectedDeploy?.environment || '',
      runId: selectedRun?.id || null,
      deploymentId: selectedDeploy?.id || null,
      headSha: String(selectedDeploy?.sha || '').slice(0, 7),
      commitTitle: String(deployStatus?.description || selectedDeploy?.description || '').trim(),
      startedAt: selectedDeploy?.created_at || deployStatus?.created_at || new Date().toISOString(),
      updatedAt: deployStatus?.updated_at || deployStatus?.created_at || new Date().toISOString(),
      finishedAt: '',
      logUrl: depLogUrl || selectedRun?.html_url || '',
      environmentUrl: envUrl,
      versionId: `dep:${selectedDeploy?.id || ''}`,
      rateRemaining,
      rateLimited: false,
    };
  }

  // Case 3: Settled — pick the freshest completed signal (Actions run vs Deployment status)
  const runTs = selectedRun ? Date.parse(selectedRun.updated_at || selectedRun.created_at || '') || 0 : 0;
  const depTs = deployStatus ? Date.parse(deployStatus.updated_at || deployStatus.created_at || '') || 0 : 0;

  if (!selectedRun && !deployStatus) {
    return {
      repoKey,
      owner,
      repo,
      state: 'idle',
      rawStatus: 'none',
      stage: '',
      stages: [],
      source: 'none',
      workflowName: '',
      environment: '',
      runId: null,
      deploymentId: null,
      headSha: '',
      commitTitle: '',
      startedAt: '',
      updatedAt: '',
      finishedAt: '',
      logUrl: '',
      environmentUrl: '',
      versionId: '',
      rateRemaining,
      rateLimited: false,
    };
  }

  // Prefer external deployment if it is strictly newer by >30s than Actions (e.g. Vercel/Netlify/CF without Actions)
  const useDeployment = Boolean(deployStatus) && (!selectedRun || depTs > runTs + 30000);

  if (useDeployment) {
    const normState =
      depState === 'success' ? 'live' : FAIL_STATES.has(depState) ? 'failed' : 'idle';
    return {
      repoKey,
      owner,
      repo,
      state: normState,
      rawStatus: depState,
      stage: normState === 'live' ? 'Live' : normState === 'failed' ? 'Failed' : formatStageLabel(depState),
      stages: [],
      source: 'deployment',
      workflowName: selectedDeploy?.environment || 'Deployment',
      environment: selectedDeploy?.environment || '',
      runId: selectedRun?.id || null,
      deploymentId: selectedDeploy?.id || null,
      headSha: String(selectedDeploy?.sha || '').slice(0, 7),
      commitTitle: String(deployStatus?.description || selectedDeploy?.description || '').trim(),
      startedAt: selectedDeploy?.created_at || '',
      updatedAt: deployStatus?.updated_at || deployStatus?.created_at || '',
      finishedAt: deployStatus?.updated_at || deployStatus?.created_at || '',
      logUrl: depLogUrl || selectedRun?.html_url || '',
      environmentUrl: envUrl,
      versionId: `dep:${selectedDeploy?.id || ''}:${depState}`,
      rateRemaining,
      rateLimited: false,
    };
  }

  const normState =
    runConclusion === 'success' ? 'live' : FAIL_STATES.has(runConclusion) ? 'failed' : 'idle';
  return {
    repoKey,
    owner,
    repo,
    state: normState,
    rawStatus: runConclusion || runStatus,
    stage: normState === 'live' ? 'Live' : normState === 'failed' ? 'Failed' : formatStageLabel(runConclusion || runStatus),
    stages: [],
    source: 'actions',
    workflowName: selectedRun.name || 'Actions',
    environment: selectedDeploy?.environment || '',
    runId: selectedRun.id,
    deploymentId: selectedDeploy?.id || null,
    headSha: String(selectedRun.head_sha || '').slice(0, 7),
    commitTitle: String(selectedRun.display_title || selectedRun.head_commit?.message || '')
      .split('\n')[0]
      .trim(),
    startedAt: selectedRun.run_started_at || selectedRun.created_at || '',
    updatedAt: selectedRun.updated_at || selectedRun.created_at || '',
    finishedAt: selectedRun.updated_at || selectedRun.created_at || '',
    logUrl: selectedRun.html_url || depLogUrl,
    environmentUrl: envUrl,
    versionId: `run:${selectedRun.id}:${runConclusion || runStatus}`,
    rateRemaining,
    rateLimited: false,
  };
}

// ============================================================================
// AI Conversations Repo & Atomic Multi-File Git Operations (Phase 1+)
// ============================================================================

function encodeRepoPath(filePath) {
  return String(filePath || '')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

/**
 * Reads a UTF-8 text file directly from any GitHub repository (supports private repos with PAT).
 */
export async function readExternalRepoFile({ owner, repo, branch = 'main', path, token = '' }) {
  if (!owner || !repo || !path) throw new Error('owner, repo, and path are required.');
  const encoded = encodeRepoPath(path);
  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const err = new Error(errData.message || `GitHub read failed for ${path} (${res.status})`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  // Files > 1MB return empty content with a git blob sha; fall back to Git Blobs API
  if (!data.content && data.sha) {
    const blobRes = await fetch(
      `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(data.sha)}`,
      { headers: buildHeaders(token), cache: 'no-store' }
    );
    if (!blobRes.ok) {
      const err = new Error(`GitHub blob read failed for ${path} (${blobRes.status})`);
      err.status = blobRes.status;
      throw err;
    }
    const blob = await blobRes.json();
    return {
      content: base64ToUtf8(blob.content || ''),
      sha: data.sha,
      size: data.size || 0,
      source: 'github-blob',
    };
  }

  return {
    content: base64ToUtf8(data.content || ''),
    sha: data.sha || null,
    size: data.size || 0,
    source: 'github-api',
  };
}

/**
 * Reads a binary file (e.g. PNG/JPG attachment from a private repo) as a data: URL.
 */
export async function readExternalRepoDataUrl({ owner, repo, branch = 'main', path, token = '', mimeType = '' }) {
  const encoded = encodeRepoPath(path);
  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' });
  if (!res.ok) {
    const err = new Error(`GitHub binary read failed for ${path} (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  let b64 = String(data.content || '').replace(/\n/g, '');
  if (!b64 && data.sha) {
    const blobRes = await fetch(
      `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(data.sha)}`,
      { headers: buildHeaders(token), cache: 'no-store' }
    );
    if (!blobRes.ok) throw new Error(`GitHub binary blob failed (${blobRes.status})`);
    const blob = await blobRes.json();
    b64 = String(blob.content || '').replace(/\n/g, '');
  }
  const ext = String(path).split('.').pop().toLowerCase();
  const resolvedMime =
    mimeType ||
    {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
      svg: 'image/svg+xml',
      pdf: 'application/pdf',
    }[ext] ||
    'application/octet-stream';
  return `data:${resolvedMime};base64,${b64}`;
}

/**
 * Lists files/directories at a path in any GitHub repository.
 */
export async function listRepoContents({ owner, repo, branch = 'main', path = '', token = '' }) {
  const encoded = encodeRepoPath(path);
  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${encoded ? `/${encoded}` : ''}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' });
  if (res.status === 404) return [];
  if (!res.ok) {
    const err = new Error(`GitHub list failed for ${path || '/'} (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

/**
 * Lists all blob file paths recursively under an optional prefix in a repo branch.
 */
export async function listRepoTreeRecursive({ owner, repo, branch = 'main', prefix = '', token = '' }) {
  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' });
  if (!res.ok) {
    const err = new Error(`GitHub tree read failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const cleanPrefix = String(prefix || '').replace(/^\/+|\/+$/g, '');
  const tree = Array.isArray(data.tree) ? data.tree : [];
  return tree
    .filter((item) => item.type === 'blob')
    .filter((item) => !cleanPrefix || item.path === cleanPrefix || item.path.startsWith(`${cleanPrefix}/`))
    .map((item) => ({ path: item.path, sha: item.sha, size: item.size || 0 }));
}

/**
 * Writes a binary file (already base64 encoded) directly to GitHub via Contents API.
 */
export async function writeBinaryRepoFile({ owner, repo, branch = 'main', path, base64Content, message, token, sha = null }) {
  if (!token) throw new Error('GitHub PAT required to upload files.');
  const cleanPath = String(path).replace(/^\/+/, '');
  const resolvedSha = sha || (await getFileSha({ owner, repo, branch, path: cleanPath, token }));
  const url = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(cleanPath)}`;
  const body = {
    message: message || `Upload ${cleanPath} via Project Dashboard`,
    content: String(base64Content || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, ''),
    branch,
  };
  if (resolvedSha) body.sha = resolvedSha;

  const res = await fetch(url, {
    method: 'PUT',
    headers: { ...buildHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `GitHub binary upload failed (${res.status})`);
  }
  const data = await res.json();
  return { ok: true, sha: data.content?.sha || null, commitUrl: data.commit?.html_url || '' };
}

/**
 * Commits multiple file additions/updates and/or deletions in ONE atomic Git commit
 * using GitHub's Git Data API (Refs -> Commit -> Blobs -> Tree -> Commit -> Update Ref).
 * Each entry in `files`: { path: string, content: string, encoding?: 'utf-8' | 'base64' }
 */
export async function commitMultipleFiles({
  owner,
  repo,
  branch = 'main',
  files = [],
  deletePaths = [],
  message = 'Update via Project Dashboard',
  token,
}) {
  if (!token) throw new Error('GitHub PAT required to commit changes.');
  if (!owner || !repo) throw new Error('Owner and repo are required.');

  const baseUrl = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const headers = { ...buildHeaders(token), 'Content-Type': 'application/json' };

  // 1. Create blobs once for all added/modified files (reusable across fast-forward retries)
  const treeEntries = [];
  for (const f of files) {
    const cleanPath = String(f.path || '').replace(/^\/+/, '');
    if (!cleanPath) continue;
    const isBase64 = f.encoding === 'base64';
    const blobRes = await fetch(`${baseUrl}/git/blobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        content: isBase64
          ? String(f.content || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '')
          : String(f.content ?? ''),
        encoding: isBase64 ? 'base64' : 'utf-8',
      }),
    });
    if (!blobRes.ok) {
      const err = await blobRes.json().catch(() => ({}));
      throw new Error(err.message || `Blob creation failed for ${cleanPath} (${blobRes.status})`);
    }
    const blob = await blobRes.json();
    treeEntries.push({
      path: cleanPath,
      mode: '100644',
      type: 'blob',
      sha: blob.sha,
    });
  }

  // 2. Add deletion entries (sha: null removes file from tree)
  for (const delPath of deletePaths) {
    const cleanDel = String(delPath || '').replace(/^\/+/, '');
    if (!cleanDel) continue;
    treeEntries.push({
      path: cleanDel,
      mode: '100644',
      type: 'blob',
      sha: null,
    });
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // 3. Get current branch HEAD commit SHA
    const refRes = await fetch(`${baseUrl}/git/ref/heads/${encodeURIComponent(branch)}`, {
      headers: buildHeaders(token),
      cache: 'no-store',
    });
    if (!refRes.ok) {
      const err = await refRes.json().catch(() => ({}));
      throw new Error(err.message || `Could not read branch ${branch} (${refRes.status})`);
    }
    const refData = await refRes.json();
    const baseCommitSha = refData.object?.sha;
    if (!baseCommitSha) throw new Error('Missing base commit SHA.');
    if (!treeEntries.length) return { ok: true, commitSha: baseCommitSha, unchanged: true };

    // 4. Get base commit tree SHA
    const commitRes = await fetch(`${baseUrl}/git/commits/${encodeURIComponent(baseCommitSha)}`, {
      headers: buildHeaders(token),
      cache: 'no-store',
    });
    if (!commitRes.ok) throw new Error(`Could not read base commit (${commitRes.status})`);
    const commitData = await commitRes.json();
    const baseTreeSha = commitData.tree?.sha;

    // 5. Create new tree
    const treeRes = await fetch(`${baseUrl}/git/trees`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        base_tree: baseTreeSha,
        tree: treeEntries,
      }),
    });
    if (!treeRes.ok) {
      const err = await treeRes.json().catch(() => ({}));
      throw new Error(err.message || `Git tree creation failed (${treeRes.status})`);
    }
    const newTree = await treeRes.json();

    // 6. Create new commit
    const newCommitRes = await fetch(`${baseUrl}/git/commits`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message,
        tree: newTree.sha,
        parents: [baseCommitSha],
      }),
    });
    if (!newCommitRes.ok) {
      const err = await newCommitRes.json().catch(() => ({}));
      throw new Error(err.message || `Git commit creation failed (${newCommitRes.status})`);
    }
    const newCommit = await newCommitRes.json();

    // 7. Update branch ref (retry cleanly if a concurrent bot commit advanced HEAD)
    const updateRefRes = await fetch(`${baseUrl}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ sha: newCommit.sha, force: false }),
    });
    if (updateRefRes.ok) {
      return {
        ok: true,
        commitSha: newCommit.sha,
        commitUrl: newCommit.html_url || `https://github.com/${owner}/${repo}/commit/${newCommit.sha}`,
      };
    }
    const err = await updateRefRes.json().catch(() => ({}));
    if ((updateRefRes.status === 422 || updateRefRes.status === 409) && attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 650 * attempt));
      continue;
    }
    throw new Error(err.message || `Branch update failed (${updateRefRes.status})`);
  }
}

// ============================================================================
// Preview Branch, Pull Request, 1-Tap Merge & Cloud Verification Helpers (Phase 3)
// ============================================================================

/**
 * Ensures `branch` exists on the repo (creating it from `baseBranch` if missing),
 * then commits all added/modified/deleted files atomically onto `branch`.
 */
export async function commitFilesToPreviewBranch({
  owner,
  repo,
  baseBranch = 'main',
  branch,
  files = [],
  deletePaths = [],
  message = 'AI update via Project Dashboard',
  token,
}) {
  if (!token) throw new Error('GitHub PAT required.');
  if (!branch) throw new Error('Preview branch name is required.');

  const baseUrl = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  // Check if preview branch already exists
  const checkRes = await fetch(`${baseUrl}/git/ref/heads/${encodeURIComponent(branch)}`, {
    headers: buildHeaders(token),
    cache: 'no-store',
  });

  if (checkRes.status === 404) {
    // Get baseBranch SHA and create the preview branch
    const baseRefRes = await fetch(`${baseUrl}/git/ref/heads/${encodeURIComponent(baseBranch)}`, {
      headers: buildHeaders(token),
      cache: 'no-store',
    });
    if (!baseRefRes.ok) {
      throw new Error(`Base branch "${baseBranch}" not found (${baseRefRes.status})`);
    }
    const baseRef = await baseRefRes.json();
    const createRes = await fetch(`${baseUrl}/git/refs`, {
      method: 'POST',
      headers: { ...buildHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ref: `refs/heads/${branch}`,
        sha: baseRef.object.sha,
      }),
    });
    if (!createRes.ok) {
      const err = await createRes.json().catch(() => ({}));
      throw new Error(err.message || `Could not create branch ${branch} (${createRes.status})`);
    }
  } else if (!checkRes.ok) {
    throw new Error(`Could not inspect branch ${branch} (${checkRes.status})`);
  }

  return commitMultipleFiles({
    owner,
    repo,
    branch,
    files,
    deletePaths,
    message,
    token,
  });
}

/**
 * Opens a Pull Request from `head` into `base`, or returns the existing open PR.
 */
export async function createOrGetPullRequest({ owner, repo, head, base = 'main', title, body = '', token }) {
  if (!token) throw new Error('GitHub PAT required.');
  const baseUrl = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  const existingRes = await fetch(
    `${baseUrl}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}&base=${encodeURIComponent(base)}`,
    { headers: buildHeaders(token), cache: 'no-store' }
  );
  if (existingRes.ok) {
    const existing = await existingRes.json();
    if (Array.isArray(existing) && existing.length > 0) {
      return {
        number: existing[0].number,
        htmlUrl: existing[0].html_url,
        title: existing[0].title,
        alreadyExisted: true,
      };
    }
  }

  const createRes = await fetch(`${baseUrl}/pulls`, {
    method: 'POST',
    headers: { ...buildHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: title || `AI Update: ${head}`,
      head,
      base,
      body,
    }),
  });
  const data = await createRes.json().catch(() => ({}));
  if (!createRes.ok) {
    throw new Error(data.errors?.[0]?.message || data.message || `PR creation failed (${createRes.status})`);
  }
  return {
    number: data.number,
    htmlUrl: data.html_url,
    title: data.title,
    alreadyExisted: false,
  };
}

/**
 * Merges `head` branch into `base` (1-tap Merge to Main from phone/desktop)
 * and optionally cleans up the preview branch afterward.
 */
export async function mergeBranchIntoBase({
  owner,
  repo,
  head,
  base = 'main',
  commitMessage = '',
  deleteHead = true,
  token,
}) {
  if (!token) throw new Error('GitHub PAT required.');
  const baseUrl = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  const res = await fetch(`${baseUrl}/merges`, {
    method: 'POST',
    headers: { ...buildHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      base,
      head,
      commit_message: commitMessage || `Merge ${head} into ${base} via Project Dashboard`,
    }),
  });

  if (res.status === 204) {
    return { ok: true, alreadyMerged: true, sha: null };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Merge failed (${res.status})`);
  }

  if (deleteHead && head && head !== base) {
    await fetch(`${baseUrl}/git/refs/heads/${encodeURIComponent(head)}`, {
      method: 'DELETE',
      headers: buildHeaders(token),
    }).catch(() => {});
  }

  return {
    ok: true,
    alreadyMerged: false,
    sha: data.sha || null,
    commitUrl: data.html_url || '',
  };
}

/**
 * Fetches latest GitHub Actions cloud verification run (verify-ui.yml) for a preview branch.
 */
export async function fetchBranchVerifyRun({ owner, repo, branch, workflowFile = 'verify-ui.yml', token = '' }) {
  if (!owner || !repo || !branch) return null;
  const baseUrl = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const url = `${baseUrl}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?branch=${encodeURIComponent(branch)}&per_page=1`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => ({}));
  const run = Array.isArray(data.workflow_runs) ? data.workflow_runs[0] : null;
  if (!run) return null;

  const status = String(run.status || '').toLowerCase();
  const conclusion = String(run.conclusion || '').toLowerCase();
  const isRunning = ACTIVE_RUN_STATES.has(status);
  const norm = isRunning
    ? 'running'
    : conclusion === 'success'
    ? 'passed'
    : FAIL_STATES.has(conclusion)
    ? 'failed'
    : 'idle';

  return {
    id: run.id,
    status: norm,
    rawStatus: status,
    conclusion,
    htmlUrl: run.html_url || '',
    headSha: String(run.head_sha || '').slice(0, 7),
    startedAt: run.run_started_at || run.created_at || '',
    updatedAt: run.updated_at || run.created_at || '',
  };
}

/**
 * Fetches the newest workflow run on `branch` created at or after `sinceMs` (for CI dispatch polling).
 */
export async function fetchLatestWorkflowRunSince({ owner, repo, workflowFile, branch, sinceMs = 0, token = '' }) {
  if (!owner || !repo || !workflowFile || !branch) return null;
  const baseUrl = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const url = `${baseUrl}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?branch=${encodeURIComponent(branch)}&per_page=5`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => ({}));
  const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  const match =
    runs.find((r) => {
      const ts = Date.parse(r.created_at || r.run_started_at || '') || 0;
      return ts >= sinceMs - 15000;
    }) || null;
  if (!match) return null;

  const status = String(match.status || '').toLowerCase();
  const conclusion = String(match.conclusion || '').toLowerCase();
  const isRunning = ACTIVE_RUN_STATES.has(status);
  const norm = isRunning
    ? 'running'
    : conclusion === 'success'
    ? 'passed'
    : FAIL_STATES.has(conclusion)
    ? 'failed'
    : 'idle';

  return {
    id: match.id,
    status: norm,
    rawStatus: status,
    conclusion,
    htmlUrl: match.html_url || '',
    headSha: String(match.head_sha || '').slice(0, 7),
    createdAt: match.created_at || '',
    updatedAt: match.updated_at || '',
  };
}

/**
 * Compares `base...head` on GitHub and returns changed files with unified diff patches & line counts.
 */
export async function compareBranches({ owner, repo, base = 'main', head, token = '' }) {
  if (!owner || !repo || !head) throw new Error('owner, repo, and head branch are required.');
  const baseUrl = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const url = `${baseUrl}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `Branch compare failed (${res.status})`);
  }
  const data = await res.json();
  const files = (Array.isArray(data.files) ? data.files : []).map((f) => ({
    filename: f.filename || '',
    status: f.status || 'modified',
    additions: Number(f.additions) || 0,
    deletions: Number(f.deletions) || 0,
    changes: Number(f.changes) || 0,
    patch: String(f.patch || ''),
    blobUrl: f.blob_url || '',
  }));
  return {
    status: data.status || 'ahead',
    aheadBy: Number(data.ahead_by) || 0,
    behindBy: Number(data.behind_by) || 0,
    totalCommits: Number(data.total_commits) || 0,
    htmlUrl: data.html_url || '',
    files,
  };
}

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
    throw new Error(err.message || `GitHub commit failed (${res.status})`);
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

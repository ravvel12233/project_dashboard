import { listRepoContents, readExternalRepoFile, writeRepoFile } from './githubApi.js';

export const GLOBAL_RULES_START = '<!-- GLOBAL-RULES:START -->';
export const GLOBAL_RULES_END = '<!-- GLOBAL-RULES:END -->';
export const EXCLUDED_REPOS = new Set([
  'tapdeck',
  'tapdeck-mobile',
  'life_dashboard',
  'ai-conversations-ui',
  'skills-cloud-bridge',
]);

export function stripFrontmatter(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const m = text.match(/^---\n[\s\S]*?\n---\n?([\s\S]*)$/);
  return (m ? m[1] : text).trim();
}

export function isExcludedRepo(repoFullName, extraExcluded = []) {
  const full = String(repoFullName || '').trim().toLowerCase();
  const name = full.split('/').pop().trim().toLowerCase();
  if (!name || EXCLUDED_REPOS.has(name)) return true;
  for (const item of extraExcluded || []) {
    const clean = String(item || '').trim().toLowerCase();
    if (!clean) continue;
    const short = clean.includes('/') ? clean.split('/').pop() : clean;
    if (clean === full || short === name) return true;
  }
  return false;
}

export function renderGlobalRulesBlock(ruleFiles) {
  const sections = (ruleFiles || [])
    .map(({ filename, content }) => {
      const body = stripFrontmatter(content);
      return body ? { filename, body } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.filename.localeCompare(b.filename))
    .map((r) => r.body);

  return [
    GLOBAL_RULES_START,
    '<!-- Managed automatically from ravvel12233/ai-conversations-UI/_global/rules/ — edit global rules there. Keep repo-specific rules outside these markers. -->',
    '',
    sections.join('\n\n---\n\n'),
    GLOBAL_RULES_END,
  ].join('\n');
}

export function mergeManagedAgentsMd(existingContent, globalBlock, repoTitle = 'Project') {
  const normalizedBlock = String(globalBlock || '').replace(/\r\n/g, '\n').trim();
  const existing = String(existingContent || '').replace(/\r\n/g, '\n');

  if (!existing.trim()) {
    return [
      `# AGENTS.md — ${repoTitle}`,
      '',
      normalizedBlock,
      '',
      '## Project-Specific Rules',
      '<!-- Add rules, build steps, or guardrails specific to this repository below. They are never overwritten by Global Rules sync. -->',
      '',
    ].join('\n');
  }

  const startIdx = existing.indexOf(GLOBAL_RULES_START);
  const endIdx = existing.indexOf(GLOBAL_RULES_END);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx);
    const after = existing.slice(endIdx + GLOBAL_RULES_END.length);
    return `${before}${normalizedBlock}${after}`.replace(/\n*$/, '\n');
  }

  return [
    `# AGENTS.md — ${repoTitle}`,
    '',
    normalizedBlock,
    '',
    '---',
    '',
    '## Project-Specific Rules (Preserved)',
    '',
    existing.trim(),
    '',
  ].join('\n');
}

export function buildStarterGeminiMd(repoTitle = 'Project') {
  return [
    '---',
    `description: Workspace & GitHub-first rules for ${repoTitle} (auto-loaded by Antigravity).`,
    '---',
    '',
    `# GEMINI.md — ${repoTitle}`,
    '',
    'Follow all Global Rules and Project-Specific Rules in [AGENTS.md](./AGENTS.md).',
    '',
  ].join('\n');
}

export function buildStarterClaudeMd() {
  return '@AGENTS.md\n';
}

export async function fetchGlobalRulesBlock({
  aiOwner = 'ravvel12233',
  aiRepo = 'ai-conversations-UI',
  aiBranch = 'main',
  token = '',
}) {
  if (!token) {
    throw new Error('GitHub PAT required to read global rules from ai-conversations-UI.');
  }
  const entries = await listRepoContents({
    owner: aiOwner,
    repo: aiRepo,
    branch: aiBranch,
    path: '_global/rules',
    token,
  });
  const mdEntries = entries
    .filter((e) => e.type === 'file' && /\.md$/i.test(e.name))
    .filter((e) => !e.name.startsWith('.') && !['readme.md', 'index.md'].includes(e.name.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (mdEntries.length === 0) {
    throw new Error(`No global rule Markdown files found in ${aiOwner}/${aiRepo}/_global/rules.`);
  }

  const ruleFiles = [];
  for (const entry of mdEntries) {
    const file = await readExternalRepoFile({
      owner: aiOwner,
      repo: aiRepo,
      branch: aiBranch,
      path: entry.path,
      token,
    });
    ruleFiles.push({ filename: entry.name, content: file.content });
  }

  return {
    globalBlock: renderGlobalRulesBlock(ruleFiles),
    ruleFiles,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readOptionalFile({ owner, repo, branch, path, token }) {
  try {
    const res = await readExternalRepoFile({ owner, repo, branch, path, token });
    return { exists: true, content: res.content || '', sha: res.sha || null };
  } catch (err) {
    if (err.status === 404 || err.status === 409) {
      return { exists: false, content: '', sha: null };
    }
    throw err;
  }
}

async function writeWithRetry(params, maxAttempts = 2) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await writeRepoFile(params);
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && (err.status === 404 || err.status === 409 || err.status === 422)) {
        await sleep(900);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function seedNewRepoGlobalRules({
  owner,
  repo,
  branch = 'main',
  title = '',
  aiOwner = 'ravvel12233',
  aiRepo = 'ai-conversations-UI',
  aiBranch = 'main',
  token = '',
}) {
  if (!owner || !repo) throw new Error('Target owner and repo are required.');
  if (isExcludedRepo(`${owner}/${repo}`)) {
    return { ok: true, skipped: true, reason: 'protected/excluded' };
  }

  const { globalBlock, ruleFiles } = await fetchGlobalRulesBlock({
    aiOwner,
    aiRepo,
    aiBranch,
    token,
  });

  const displayTitle = title || repo;
  const agentsContent = mergeManagedAgentsMd('', globalBlock, displayTitle);
  const geminiContent = buildStarterGeminiMd(displayTitle);

  await writeWithRetry({
    owner,
    repo,
    branch,
    path: 'AGENTS.md',
    content: agentsContent,
    message: 'Seed global rules in AGENTS.md from ai-conversations-UI',
    token,
  });

  await writeWithRetry({
    owner,
    repo,
    branch,
    path: 'GEMINI.md',
    content: geminiContent,
    message: 'Add starter GEMINI.md pointing to AGENTS.md',
    token,
  });

  await writeWithRetry({
    owner,
    repo,
    branch,
    path: 'CLAUDE.md',
    content: buildStarterClaudeMd(),
    message: 'Add starter CLAUDE.md pointing to AGENTS.md',
    token,
  });

  return { ok: true, skipped: false, ruleCount: ruleFiles.length };
}

export async function syncGlobalRulesToActiveRepos({
  projects = [],
  liveRepos = [],
  extraExcluded = [],
  aiOwner = 'ravvel12233',
  aiRepo = 'ai-conversations-UI',
  aiBranch = 'main',
  token = '',
  onProgress = null,
}) {
  const { globalBlock, ruleFiles } = await fetchGlobalRulesBlock({
    aiOwner,
    aiRepo,
    aiBranch,
    token,
  });

  const liveByFull = new Map();
  for (const r of liveRepos || []) {
    if (r?.fullName) liveByFull.set(r.fullName.toLowerCase(), r);
  }

  const activeTargets = (projects || []).filter(
    (p) => p?.repo && (p.status || 'active') === 'active' && p.syncGlobalRules !== false && !p.protected
  );

  const updated = [];
  const unchanged = [];
  const skipped = [];
  const errors = [];

  for (let i = 0; i < activeTargets.length; i += 1) {
    const entry = activeTargets[i];
    const repoSlug = String(entry.repo).trim();
    const [owner, repo] = repoSlug.split('/');

    if (typeof onProgress === 'function') {
      onProgress({ current: i + 1, total: activeTargets.length, repo: repoSlug });
    }

    if (!owner || !repo || isExcludedRepo(repoSlug, extraExcluded)) {
      skipped.push({ repo: repoSlug, reason: 'protected/excluded' });
      continue;
    }

    const liveMeta = liveByFull.get(repoSlug.toLowerCase());
    if (liveMeta?.archived) {
      skipped.push({ repo: repoSlug, reason: 'archived' });
      continue;
    }

    const branch = liveMeta?.defaultBranch || 'main';
    const title = entry.title || entry.name || repo;

    try {
      const agentsFile = await readOptionalFile({ owner, repo, branch, path: 'AGENTS.md', token });
      const nextAgents = mergeManagedAgentsMd(agentsFile.content, globalBlock, title);
      const currentAgentsNorm = agentsFile.content.replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
      const agentsChanged = !agentsFile.exists || currentAgentsNorm !== nextAgents;

      const geminiFile = await readOptionalFile({ owner, repo, branch, path: 'GEMINI.md', token });
      const needsGemini = !geminiFile.exists;

      const claudeFile = await readOptionalFile({ owner, repo, branch, path: 'CLAUDE.md', token });
      const needsClaude = !claudeFile.exists;

      if (!agentsChanged && !needsGemini && !needsClaude) {
        unchanged.push(repoSlug);
        continue;
      }

      if (agentsChanged) {
        await writeRepoFile({
          owner,
          repo,
          branch,
          path: 'AGENTS.md',
          content: nextAgents,
          message: 'Sync global rules from ai-conversations-UI',
          token,
          sha: agentsFile.sha,
        });
      }
      if (needsGemini) {
        await writeRepoFile({
          owner,
          repo,
          branch,
          path: 'GEMINI.md',
          content: buildStarterGeminiMd(title),
          message: 'Add starter GEMINI.md pointing to AGENTS.md',
          token,
        });
      }
      if (needsClaude) {
        await writeRepoFile({
          owner,
          repo,
          branch,
          path: 'CLAUDE.md',
          content: buildStarterClaudeMd(),
          message: 'Add starter CLAUDE.md pointing to AGENTS.md',
          token,
        });
      }
      updated.push(repoSlug);
    } catch (err) {
      errors.push({ repo: repoSlug, message: err.message || 'Sync failed' });
    }
  }

  return {
    ruleCount: ruleFiles.length,
    updated,
    unchanged,
    skipped,
    errors,
  };
}

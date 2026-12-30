/**
 * Hard-Sandboxed AI Tool Router for Project Dashboard (Option #1 Parity Upgrade)
 * - Enforces strict per-project / per-conversation isolation IN CODE before any GitHub API call runs.
 * - Supports:
 *   1. list_project_files       — recursive repo file listing
 *   2. read_project_file        — line-range numbered reader (start_line / end_line) with in-memory cache
 *   3. search_project_code      — repo-wide text/regex grep across preview or base branch
 *   4. edit_project_file        — surgical multi-file target->replacement atomic patcher to `ai/<slug>`
 *   5. propose_code_edits       — full-file creation / replacement / deletion onto `ai/<slug>`
 *   6. run_ci_check             — sandboxed GitHub Actions runner on `ai/<slug>` (syntax, verify-ui, npm-test, npm-build)
 *   7. write_artifact           — conversation Markdown artifact writer
 *   8. create_work_task         — linked Work Task / Idea creator
 *   9. propose_new_project      — 1-tap user approval card for new GitHub repos
 * - Code edits and CI checks are NEVER allowed on `main` or protected repos (e.g. `tapdeck`).
 */
import {
  commitFilesToPreviewBranch,
  createOrGetPullRequest,
  dispatchGitHubWorkflow,
  fetchLatestWorkflowRunSince,
  listRepoTreeRecursive,
  readExternalRepoFile,
} from './githubApi.js';

const BINARY_OR_IGNORED_RE =
  /(^|\/)(node_modules|dist|build|\.git|\.next|coverage|vendor)\/|\.(png|jpe?g|gif|webp|ico|svg|pdf|zip|gz|tar|mp4|mp3|wav|woff2?|ttf|eot|lock|min\.js|min\.css)$/i;

export function getAiToolDefinitions({ planOnly = false, hasCodeRepo = false, isProtected = false } = {}) {
  const tools = [];

  if (hasCodeRepo) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'list_project_files',
          description:
            'List file paths in the currently bound GitHub repository (read-only). Use prefix to narrow results.',
          parameters: {
            type: 'object',
            properties: {
              prefix: { type: 'string', description: 'Optional directory prefix, e.g. "modules" or "data"' },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read_project_file',
          description:
            'Read numbered lines from any file inside the bound GitHub repository (read-only). Supports start_line and end_line (1-based inclusive, max 800 lines per call) so you can inspect large files cleanly.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative path inside the bound repository, e.g. "app.js"' },
              start_line: { type: 'integer', description: '1-based start line (default 1)' },
              end_line: { type: 'integer', description: '1-based inclusive end line (default start_line + 399, max 800 lines)' },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'search_project_code',
          description:
            'Search (grep) across text/code files in the currently bound GitHub repository (works on private repos and active preview branches). Returns exact path:line snippets.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Search string or regular expression pattern' },
              is_regex: { type: 'boolean', description: 'Treat query as a regex pattern (default false)' },
              case_sensitive: { type: 'boolean', description: 'Case-sensitive search (default false)' },
              path_prefix: { type: 'string', description: 'Optional directory prefix to limit search, e.g. "modules"' },
              file_ext: { type: 'string', description: 'Optional file extension filter without dot, e.g. "js", "css", "md"' },
              max_results: { type: 'integer', description: 'Max matching lines to return (default 40, max 80)' },
            },
            required: ['query'],
          },
        },
      }
    );

    if (!planOnly && !isProtected) {
      tools.push(
        {
          type: 'function',
          function: {
            name: 'edit_project_file',
            description:
              'PREFERRED tool for editing existing files. Surgically applies exact target->replacement text patches across one or more files in ONE atomic commit onto the safe preview branch (ai/<slug>) and updates the PR. Always inspect the target lines with read_project_file first. Include enough surrounding lines in target so it matches uniquely.',
            parameters: {
              type: 'object',
              properties: {
                commit_message: { type: 'string', description: 'Short imperative Git commit message' },
                summary: { type: 'string', description: 'Brief human-readable summary of what changed' },
                files: {
                  type: 'array',
                  description: 'List of files and exact patches to apply atomically in one commit',
                  items: {
                    type: 'object',
                    properties: {
                      path: { type: 'string', description: 'Relative path in the bound repo' },
                      edits: {
                        type: 'array',
                        description: 'Non-overlapping exact { target, replacement } pairs for this file',
                        items: {
                          type: 'object',
                          properties: {
                            target: { type: 'string', description: 'Exact existing snippet to replace (whitespace matters)' },
                            replacement: { type: 'string', description: 'Replacement text (empty string to delete)' },
                            replace_all: { type: 'boolean', description: 'Set true only if replacing multiple identical matches intentionally' },
                          },
                          required: ['target', 'replacement'],
                        },
                      },
                    },
                    required: ['path', 'edits'],
                  },
                },
              },
              required: ['commit_message', 'files'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'propose_code_edits',
            description:
              'Create brand-new files, delete files, or write full small files atomically onto the safe preview branch (ai/<slug>). For modifying existing medium/large files, ALWAYS use edit_project_file instead.',
            parameters: {
              type: 'object',
              properties: {
                commit_message: { type: 'string', description: 'Short imperative Git commit message' },
                summary: { type: 'string', description: 'Brief human-readable summary of what changed' },
                files: {
                  type: 'array',
                  description: 'Complete file contents to create or overwrite',
                  items: {
                    type: 'object',
                    properties: {
                      path: { type: 'string', description: 'Relative path in the bound repo' },
                      content: { type: 'string', description: 'Complete UTF-8 file contents' },
                    },
                    required: ['path', 'content'],
                  },
                },
                delete_paths: {
                  type: 'array',
                  description: 'Optional relative file paths to delete',
                  items: { type: 'string' },
                },
              },
              required: ['commit_message'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'run_ci_check',
            description:
              'Run a sandboxed GitHub Actions verification check on the active preview branch (ai/<slug>) and return real exit status, stdout/stderr, and Desktop+Mobile Playwright error reports (~35-50s). Requires an active preview branch created via edit_project_file or propose_code_edits.',
            parameters: {
              type: 'object',
              properties: {
                preset: {
                  type: 'string',
                  enum: ['syntax', 'verify-ui', 'npm-test', 'npm-build'],
                  description: 'Check preset: "syntax" (node --check on all JS), "verify-ui" (headless Playwright Desktop+Mobile), "npm-test", or "npm-build"',
                },
                timeout_seconds: {
                  type: 'integer',
                  description: 'Max seconds to wait for CI completion (default 105, max 150)',
                },
              },
              required: ['preset'],
            },
          },
        }
      );
    }
  }

  tools.push(
    {
      type: 'function',
      function: {
        name: 'write_artifact',
        description:
          'Save a Markdown plan, report, or design document inside THIS conversation folder (artifacts/<filename>).',
        parameters: {
          type: 'object',
          properties: {
            filename: {
              type: 'string',
              description: 'Filename ending in .md, e.g. "implementation_plan.md" or "audit_report.md"',
            },
            title: { type: 'string', description: 'Human-readable artifact title' },
            content: { type: 'string', description: 'Full Markdown document content' },
          },
          required: ['filename', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_work_task',
        description: 'Create a linked work task or idea inside the Project Dashboard Tasks tab.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Clear short task or idea title' },
            kind: { type: 'string', enum: ['task', 'idea'], description: 'Whether this is a task or idea' },
            priority: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
            tags: { type: 'array', items: { type: 'string' } },
            due_date: { type: 'string', description: 'Optional YYYY-MM-DD due date' },
            notes: { type: 'string', description: 'Optional context notes' },
          },
          required: ['title'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'propose_new_project',
        description:
          'Propose creating a brand-new GitHub repository & project folder. Renders a 1-tap user approval card in the chat (does not create without approval).',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Repository slug name, e.g. "my-new-tool"' },
            description: { type: 'string', description: 'Short repository description' },
            is_private: { type: 'boolean', description: 'Whether the new repo should be private (default true)' },
          },
          required: ['name'],
        },
      },
    }
  );

  return tools;
}

function sanitizeRelativeRepoPath(raw) {
  const clean = String(raw || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  if (!clean || clean.includes('..') || clean.startsWith('.git/')) {
    throw new Error(`Invalid or unsafe repository path: "${raw}"`);
  }
  return clean;
}

function getFileCache(ctx) {
  if (!ctx.fileCache) ctx.fileCache = new Map();
  return ctx.fileCache;
}

async function readBoundFileCached(ctx, safePath) {
  if (ctx.deletedPaths && ctx.deletedPaths.has(safePath)) {
    throw new Error(`File "${safePath}" was deleted on preview branch ${ctx.activePreviewBranch || ctx.previewBranch}.`);
  }
  const cache = getFileCache(ctx);
  const tryBranches = ctx.activePreviewBranch
    ? [ctx.activePreviewBranch, ctx.boundBranch || 'main']
    : [ctx.boundBranch || 'main'];

  for (const br of tryBranches) {
    const key = `${br}:${safePath}`;
    if (cache.has(key)) {
      return { content: cache.get(key), branch: br };
    }
  }

  let lastErr = null;
  for (const br of tryBranches) {
    try {
      const res = await readExternalRepoFile({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: br,
        path: safePath,
        token: ctx.token,
      });
      cache.set(`${br}:${safePath}`, res.content);
      return { content: res.content, branch: br };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Could not read ${safePath}`);
}

function applySurgicalEditsToText(originalContent, edits, filePath) {
  const usesCrlf = /\r\n/.test(originalContent) && !originalContent.replace(/\r\n/g, '').includes('\n');
  const norm = originalContent.replace(/\r\n/g, '\n');

  // Validate ALL targets against the pre-edit snapshot (non-overlapping, atomic)
  const located = [];
  const errors = [];

  for (let i = 0; i < edits.length; i++) {
    const ed = edits[i] || {};
    const target = String(ed.target ?? '').replace(/\r\n/g, '\n');
    const replacement = String(ed.replacement ?? '').replace(/\r\n/g, '\n');
    const replaceAll = Boolean(ed.replace_all);

    if (!target) {
      errors.push(`Edit #${i + 1} in ${filePath}: empty target string.`);
      continue;
    }

    const matches = [];
    let pos = 0;
    while (true) {
      const idx = norm.indexOf(target, pos);
      if (idx === -1) break;
      matches.push({ start: idx, end: idx + target.length });
      pos = idx + target.length;
    }

    if (matches.length === 0) {
      const preview = target.slice(0, 90).replace(/\n/g, '\\n');
      errors.push(`Edit #${i + 1} in ${filePath}: target not found ("${preview}${target.length > 90 ? '…' : ''}"). Read the file lines first and match exact whitespace.`);
      continue;
    }

    if (matches.length > 1 && !replaceAll) {
      errors.push(
        `Edit #${i + 1} in ${filePath}: target matched ${matches.length} times. Include more surrounding lines to make it unique, or set replace_all: true.`
      );
      continue;
    }

    for (const m of matches) {
      located.push({ start: m.start, end: m.end, replacement, editIdx: i });
    }
  }

  if (errors.length) {
    return { ok: false, errors };
  }

  // Sort spans ascending and check for overlaps
  located.sort((a, b) => a.start - b.start);
  for (let i = 1; i < located.length; i++) {
    if (located[i].start < located[i - 1].end) {
      return {
        ok: false,
        errors: [
          `Overlapping edits in ${filePath} (edit #${located[i - 1].editIdx + 1} and edit #${located[i].editIdx + 1}). Combine neighboring edits into one edit.`,
        ],
      };
    }
  }

  // Apply replacements cleanly from start to end
  let out = '';
  let cursor = 0;
  let additions = 0;
  let deletions = 0;
  for (const span of located) {
    out += norm.slice(cursor, span.start);
    out += span.replacement;
    const oldLines = norm.slice(span.start, span.end).split('\n').length;
    const newLines = span.replacement ? span.replacement.split('\n').length : 0;
    if (newLines >= oldLines) {
      additions += Math.max(1, newLines - oldLines + (oldLines > 0 ? 1 : 0));
      deletions += oldLines > 0 ? 1 : 0;
    } else {
      deletions += oldLines - newLines + (newLines > 0 ? 1 : 0);
      additions += newLines > 0 ? 1 : 0;
    }
    cursor = span.end;
  }
  out += norm.slice(cursor);

  const finalContent = usesCrlf ? out.replace(/\n/g, '\r\n') : out;
  return { ok: true, content: finalContent, additions, deletions, editCount: located.length };
}

function assertEditableSandbox(ctx) {
  if (ctx.planOnly) {
    return 'Sandbox blocked: Plan Only mode is active (code edits disabled).';
  }
  if (!ctx.boundRepoOwner || !ctx.boundRepoName) {
    return 'Sandbox blocked: conversation is not bound to a GitHub repository.';
  }
  if (ctx.isProtected) {
    return `Sandbox blocked: "${ctx.boundRepoName}" is in Protected Read-Only Repositories.`;
  }
  if (!ctx.token) {
    return 'GitHub PAT is required in Settings to commit preview branch edits.';
  }
  return '';
}

async function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function getShotBranchName(branch) {
  return `verify-shots/${String(branch || '').replace(/[^a-zA-Z0-9._-]/g, '-')}`;
}

/**
 * Executes a single sandboxed AI tool call and returns a JSON-serializable result + side-effect metadata.
 */
export async function executeAiTool(toolName, rawArgs, ctx) {
  let args = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      args = JSON.parse(rawArgs || '{}');
    } catch {
      args = {};
    }
  }
  args = args && typeof args === 'object' ? args : {};

  // 1. list_project_files
  if (toolName === 'list_project_files') {
    if (!ctx.boundRepoOwner || !ctx.boundRepoName) {
      return { ok: false, error: 'This conversation is not bound to a GitHub repository.' };
    }
    const prefix = args.prefix ? sanitizeRelativeRepoPath(args.prefix) : '';
    const refBranch = ctx.activePreviewBranch || ctx.boundBranch || 'main';
    let entries;
    let usedBranch = refBranch;
    try {
      entries = await listRepoTreeRecursive({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: refBranch,
        prefix,
        token: ctx.token,
      });
    } catch {
      usedBranch = ctx.boundBranch || 'main';
      entries = await listRepoTreeRecursive({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: usedBranch,
        prefix,
        token: ctx.token,
      });
    }
    const capped = entries.slice(0, 180).map((e) => ({ path: e.path, size: e.size }));
    return {
      ok: true,
      repo: `${ctx.boundRepoOwner}/${ctx.boundRepoName}`,
      branch: usedBranch,
      totalFiles: entries.length,
      truncated: entries.length > 180,
      files: capped.map((f) => f.path),
    };
  }

  // 2. read_project_file (numbered line-range reader)
  if (toolName === 'read_project_file') {
    if (!ctx.boundRepoOwner || !ctx.boundRepoName) {
      return { ok: false, error: 'This conversation is not bound to a GitHub repository.' };
    }
    const safePath = sanitizeRelativeRepoPath(args.path);
    let fileRes;
    try {
      fileRes = await readBoundFileCached(ctx, safePath);
    } catch (err) {
      return { ok: false, error: err?.message || `Could not read ${safePath}` };
    }

    const lines = fileRes.content.replace(/\r\n/g, '\n').split('\n');
    const totalLines = lines.length;
    const rawStart = Number(args.start_line);
    const startLine = Number.isFinite(rawStart) && rawStart >= 1 ? Math.min(Math.floor(rawStart), totalLines) : 1;
    const rawEnd = Number(args.end_line);
    const requestedEnd =
      Number.isFinite(rawEnd) && rawEnd >= startLine ? Math.floor(rawEnd) : startLine + 399;
    const endLine = Math.min(totalLines, startLine + 799, requestedEnd);

    const outLines = [];
    let charCount = 0;
    let actualEnd = startLine - 1;
    let byteTruncated = false;
    const MAX_CHARS = 46000;

    for (let ln = startLine; ln <= endLine; ln++) {
      const formatted = `${ln}: ${lines[ln - 1]}`;
      if (charCount + formatted.length + 1 > MAX_CHARS && outLines.length > 0) {
        byteTruncated = true;
        break;
      }
      outLines.push(formatted);
      charCount += formatted.length + 1;
      actualEnd = ln;
    }

    return {
      ok: true,
      path: safePath,
      branch: fileRes.branch,
      startLine,
      endLine: actualEnd,
      totalLines,
      hasMore: actualEnd < totalLines,
      truncated: byteTruncated || actualEnd < totalLines,
      content: outLines.join('\n'),
    };
  }

  // 3. search_project_code (repo-wide grep)
  if (toolName === 'search_project_code') {
    if (!ctx.boundRepoOwner || !ctx.boundRepoName) {
      return { ok: false, error: 'This conversation is not bound to a GitHub repository.' };
    }
    const query = String(args.query || '');
    if (!query) return { ok: false, error: 'Search query is required.' };

    const isRegex = Boolean(args.is_regex);
    const caseSensitive = Boolean(args.case_sensitive);
    const prefix = args.path_prefix ? sanitizeRelativeRepoPath(args.path_prefix) : '';
    const extFilter = String(args.file_ext || '').replace(/^\./, '').trim().toLowerCase();
    const maxResults = Math.min(80, Math.max(1, Number(args.max_results) || 40));

    let matcher;
    if (isRegex) {
      try {
        const re = new RegExp(query, caseSensitive ? '' : 'i');
        matcher = (line) => re.test(line);
      } catch (err) {
        return { ok: false, error: `Invalid regex "${query}": ${err.message}` };
      }
    } else {
      const needle = caseSensitive ? query : query.toLowerCase();
      matcher = (line) => (caseSensitive ? line : line.toLowerCase()).includes(needle);
    }

    const refBranch = ctx.activePreviewBranch || ctx.boundBranch || 'main';
    let entries;
    let usedBranch = refBranch;
    try {
      entries = await listRepoTreeRecursive({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: refBranch,
        prefix,
        token: ctx.token,
      });
    } catch {
      usedBranch = ctx.boundBranch || 'main';
      entries = await listRepoTreeRecursive({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: usedBranch,
        prefix,
        token: ctx.token,
      });
    }

    const candidates = entries.filter((e) => {
      if (BINARY_OR_IGNORED_RE.test(e.path)) return false;
      if (e.size > 650000) return false;
      if (extFilter && !e.path.toLowerCase().endsWith(`.${extFilter}`)) return false;
      return true;
    }).slice(0, 75);

    const matches = [];
    let filesSearched = 0;
    const BATCH = 6;

    for (let i = 0; i < candidates.length && matches.length < maxResults; i += BATCH) {
      const slice = candidates.slice(i, i + BATCH);
      const results = await Promise.all(
        slice.map(async (item) => {
          try {
            const res = await readBoundFileCached(ctx, item.path);
            return { path: item.path, content: res.content };
          } catch {
            return null;
          }
        })
      );
      for (const fileObj of results) {
        if (!fileObj) continue;
        filesSearched += 1;
        const lines = fileObj.content.replace(/\r\n/g, '\n').split('\n');
        for (let ln = 0; ln < lines.length; ln++) {
          if (matcher(lines[ln])) {
            matches.push({
              path: fileObj.path,
              line: ln + 1,
              text: lines[ln].trim().slice(0, 220),
            });
            if (matches.length >= maxResults) break;
          }
        }
        if (matches.length >= maxResults) break;
      }
    }

    return {
      ok: true,
      query,
      branch: usedBranch,
      filesSearched,
      matchCount: matches.length,
      truncated: matches.length >= maxResults,
      matches,
    };
  }

  // 4. edit_project_file (surgical multi-file target -> replacement atomic patcher)
  if (toolName === 'edit_project_file') {
    const blockErr = assertEditableSandbox(ctx);
    if (blockErr) return { ok: false, error: blockErr };

    // Accept either { files: [{ path, edits }] } or shorthand { path, edits }
    let fileSpecs = Array.isArray(args.files) ? args.files : [];
    if (!fileSpecs.length && args.path && Array.isArray(args.edits)) {
      fileSpecs = [{ path: args.path, edits: args.edits }];
    }
    if (!fileSpecs.length) {
      return { ok: false, error: 'Provide files: [{ path, edits: [{ target, replacement }] }].' };
    }

    const patchedFiles = [];
    const diffSummary = [];
    const allErrors = [];

    for (const spec of fileSpecs) {
      let safePath;
      try {
        safePath = sanitizeRelativeRepoPath(spec.path);
      } catch (err) {
        allErrors.push(err.message);
        continue;
      }
      const edits = Array.isArray(spec.edits) ? spec.edits : [];
      if (!edits.length) {
        allErrors.push(`No edits provided for ${safePath}.`);
        continue;
      }

      let current;
      try {
        current = await readBoundFileCached(ctx, safePath);
      } catch (err) {
        allErrors.push(`Could not read ${safePath}: ${err.message}`);
        continue;
      }

      const applied = applySurgicalEditsToText(current.content, edits, safePath);
      if (!applied.ok) {
        allErrors.push(...applied.errors);
        continue;
      }

      patchedFiles.push({ path: safePath, content: applied.content });
      diffSummary.push({
        path: safePath,
        additions: applied.additions,
        deletions: applied.deletions,
        editsApplied: applied.editCount,
      });
    }

    if (allErrors.length) {
      return {
        ok: false,
        error: `Atomic patch aborted (0 files committed):\n- ${allErrors.join('\n- ')}`,
      };
    }

    const previewBranch = ctx.previewBranch || `ai/${ctx.convSlug || 'update'}`;
    const commitMsg = String(args.commit_message || `AI patch from ${ctx.convTitle || 'chat'}`).trim();

    const commitRes = await commitFilesToPreviewBranch({
      owner: ctx.boundRepoOwner,
      repo: ctx.boundRepoName,
      baseBranch: ctx.boundBranch || 'main',
      branch: previewBranch,
      files: patchedFiles,
      deletePaths: [],
      message: commitMsg,
      token: ctx.token,
    });

    // Update cache with new committed file contents on the preview branch
    const cache = getFileCache(ctx);
    for (const pf of patchedFiles) {
      cache.set(`${previewBranch}:${pf.path}`, pf.content);
    }

    let prInfo = null;
    try {
      prInfo = await createOrGetPullRequest({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        head: previewBranch,
        base: ctx.boundBranch || 'main',
        title: `AI: ${ctx.convTitle || previewBranch}`,
        body: [
          `Proposed via **Project Dashboard — AI Conversations** (Surgical Patch)`,
          args.summary ? `\n### Summary\n${args.summary}` : '',
          `\n### Files Patched\n${diffSummary
            .map((d) => `- \`${d.path}\` (+${d.additions} / -${d.deletions}, ${d.editsApplied} edit${d.editsApplied === 1 ? '' : 's'})`)
            .join('\n')}`,
        ]
          .filter(Boolean)
          .join('\n'),
        token: ctx.token,
      });
    } catch {
      // PR creation optional; branch commit already succeeded
    }

    ctx.activePreviewBranch = previewBranch;
    const effect = {
      type: 'code_edits',
      repo: `${ctx.boundRepoOwner}/${ctx.boundRepoName}`,
      branch: previewBranch,
      baseBranch: ctx.boundBranch || 'main',
      commitSha: commitRes.commitSha,
      commitUrl: commitRes.commitUrl,
      prUrl: prInfo?.htmlUrl || '',
      prNumber: prInfo?.number || null,
      summary: String(args.summary || commitMsg),
      filesChanged: patchedFiles.map((f) => f.path),
      diffSummary,
    };
    if (ctx.onCodeEdits) await ctx.onCodeEdits(effect);

    return {
      ok: true,
      ...effect,
      note: 'Surgical patches committed atomically to preview branch (not main). You can now call run_ci_check or present the preview to the user.',
    };
  }

  // 5. propose_code_edits (new files / full small files / deletions)
  if (toolName === 'propose_code_edits') {
    const blockErr = assertEditableSandbox(ctx);
    if (blockErr) return { ok: false, error: blockErr };

    const filesInput = Array.isArray(args.files) ? args.files : [];
    const deleteInput = Array.isArray(args.delete_paths) ? args.delete_paths : [];
    if (!filesInput.length && !deleteInput.length) {
      return { ok: false, error: 'No files or deletions supplied.' };
    }

    const safeFiles = filesInput.map((f) => ({
      path: sanitizeRelativeRepoPath(f.path),
      content: String(f.content ?? ''),
    }));
    const safeDeletes = deleteInput.map((p) => sanitizeRelativeRepoPath(p));
    const previewBranch = ctx.previewBranch || `ai/${ctx.convSlug || 'update'}`;
    const commitMsg = String(args.commit_message || `AI update from ${ctx.convTitle || 'chat'}`).trim();

    const commitRes = await commitFilesToPreviewBranch({
      owner: ctx.boundRepoOwner,
      repo: ctx.boundRepoName,
      baseBranch: ctx.boundBranch || 'main',
      branch: previewBranch,
      files: safeFiles,
      deletePaths: safeDeletes,
      message: commitMsg,
      token: ctx.token,
    });

    const cache = getFileCache(ctx);
    const boundBr = ctx.boundBranch || 'main';
    for (const sf of safeFiles) {
      cache.set(`${previewBranch}:${sf.path}`, sf.content);
      ctx.deletedPaths?.delete(sf.path);
    }
    for (const sd of safeDeletes) {
      cache.delete(`${previewBranch}:${sd}`);
      cache.delete(`${boundBr}:${sd}`);
      if (!ctx.deletedPaths) ctx.deletedPaths = new Set();
      ctx.deletedPaths.add(sd);
    }

    let prInfo = null;
    try {
      prInfo = await createOrGetPullRequest({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        head: previewBranch,
        base: ctx.boundBranch || 'main',
        title: `AI: ${ctx.convTitle || previewBranch}`,
        body: [
          `Proposed via **Project Dashboard — AI Conversations**`,
          args.summary ? `\n### Summary\n${args.summary}` : '',
          `\n### Files Changed\n${safeFiles.map((f) => `- \`${f.path}\``).join('\n')}${
            safeDeletes.length ? `\n${safeDeletes.map((d) => `- ~~${d}~~ (deleted)`).join('\n')}` : ''
          }`,
        ]
          .filter(Boolean)
          .join('\n'),
        token: ctx.token,
      });
    } catch {
      // PR creation is optional; branch commit already succeeded
    }

    ctx.activePreviewBranch = previewBranch;
    const effect = {
      type: 'code_edits',
      repo: `${ctx.boundRepoOwner}/${ctx.boundRepoName}`,
      branch: previewBranch,
      baseBranch: ctx.boundBranch || 'main',
      commitSha: commitRes.commitSha,
      commitUrl: commitRes.commitUrl,
      prUrl: prInfo?.htmlUrl || '',
      prNumber: prInfo?.number || null,
      summary: String(args.summary || commitMsg),
      filesChanged: [...safeFiles.map((f) => f.path), ...safeDeletes.map((d) => `${d} (deleted)`)],
    };
    if (ctx.onCodeEdits) await ctx.onCodeEdits(effect);

    return {
      ok: true,
      ...effect,
      note: 'Committed to preview branch (not main). Cloud verification workflow will run automatically if configured.',
    };
  }

  // 6. run_ci_check (Sandboxed GitHub Actions CI runner strictly on ai/** preview branches)
  if (toolName === 'run_ci_check') {
    const blockErr = assertEditableSandbox(ctx);
    if (blockErr) return { ok: false, error: blockErr };

    const branch = String(ctx.activePreviewBranch || '').trim();
    if (!branch || !branch.startsWith('ai/')) {
      return {
        ok: false,
        error: 'No active ai/<slug> preview branch yet. Commit your edits via edit_project_file or propose_code_edits before running CI checks.',
      };
    }

    const allowedPresets = ['syntax', 'verify-ui', 'npm-test', 'npm-build'];
    const preset = allowedPresets.includes(args.preset) ? args.preset : 'syntax';
    const workflowFile = preset === 'verify-ui' ? 'verify-ui.yml' : 'ai-ci-runner.yml';
    const timeoutSec = Math.min(150, Math.max(30, Number(args.timeout_seconds) || 105));
    const startedMs = Date.now();

    ctx.onStatusUpdate?.(`Dispatching CI (${preset})…`);
    try {
      await dispatchGitHubWorkflow({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        workflowFile,
        ref: branch,
        inputs: preset === 'verify-ui' ? {} : { preset },
        token: ctx.token,
      });
    } catch (err) {
      return {
        ok: false,
        preset,
        branch,
        error: `Could not dispatch ${workflowFile} on ${branch}: ${err.message}. Ensure ${workflowFile} exists in this repository.`,
      };
    }

    // Poll until run finishes or times out
    let run = null;
    while (Date.now() - startedMs < timeoutSec * 1000) {
      await sleepWithAbort(4000, ctx.signal);
      const elapsed = Math.round((Date.now() - startedMs) / 1000);
      ctx.onStatusUpdate?.(`CI ${preset} running (${elapsed}s)…`);
      run = await fetchLatestWorkflowRunSince({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        workflowFile,
        branch,
        sinceMs: startedMs,
        token: ctx.token,
      });
      if (run && (run.status === 'passed' || run.status === 'failed')) {
        break;
      }
    }

    const durationSec = Math.round((Date.now() - startedMs) / 1000);
    if (!run || run.status === 'running') {
      return {
        ok: false,
        timedOut: true,
        preset,
        branch,
        durationSec,
        runUrl: run?.htmlUrl || '',
        note: `CI run is still executing after ${durationSec}s. The user can watch it finish in the preview banner.`,
      };
    }

    // Pull structured ci-result.json or report.json from verify-shots/<slug>
    const shotBranch = getShotBranchName(branch);
    let parsedResult = null;
    const resultPath = preset === 'verify-ui' ? 'report.json' : 'ci-result.json';
    try {
      const resFile = await readExternalRepoFile({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: shotBranch,
        path: resultPath,
        token: ctx.token,
      });
      parsedResult = JSON.parse(resFile.content);
    } catch {
      // Fallback: no structured JSON found; return run conclusion & URL
    }

    if (ctx.onCiResult) {
      ctx.onCiResult({ preset, branch, run, parsedResult });
    }

    return {
      ok: run.status === 'passed',
      preset,
      branch,
      status: run.status,
      conclusion: run.conclusion,
      durationSec,
      runUrl: run.htmlUrl,
      exitCode: parsedResult?.exitCode ?? (run.status === 'passed' ? 0 : 1),
      stdout: String(parsedResult?.stdout || '').slice(0, 6000),
      stderr: String(parsedResult?.stderr || '').slice(0, 6000),
      report: preset === 'verify-ui' ? parsedResult : undefined,
    };
  }

  // 7. write_artifact
  if (toolName === 'write_artifact') {
    let fname = String(args.filename || 'plan.md')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!fname.toLowerCase().endsWith('.md')) fname += '.md';
    const content = String(args.content || '').trim();
    if (!content) return { ok: false, error: 'Artifact content cannot be empty.' };
    if (ctx.onWriteArtifact) {
      const saved = await ctx.onWriteArtifact({
        filename: fname,
        title: String(args.title || fname),
        content,
      });
      return { ok: true, ...saved };
    }
    return { ok: false, error: 'Artifact writer unavailable.' };
  }

  // 8. create_work_task
  if (toolName === 'create_work_task') {
    const title = String(args.title || '').trim();
    if (!title) return { ok: false, error: 'Task title is required.' };
    if (ctx.onCreateTask) {
      const created = await ctx.onCreateTask({
        title,
        kind: args.kind === 'idea' ? 'idea' : 'task',
        priority: ['high', 'medium', 'low', 'none'].includes(args.priority) ? args.priority : 'medium',
        tags: Array.isArray(args.tags) ? args.tags : [],
        dateKey: args.due_date || null,
        notes: String(args.notes || '').trim(),
      });
      return { ok: true, id: created?.id || '', title };
    }
    return { ok: false, error: 'Task creator unavailable.' };
  }

  // 9. propose_new_project
  if (toolName === 'propose_new_project') {
    const cleanName = String(args.name || '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9._-]/g, '');
    if (!cleanName) return { ok: false, error: 'Valid repository name is required.' };
    const proposal = {
      type: 'new_project',
      name: cleanName,
      description: String(args.description || '').trim(),
      isPrivate: args.is_private !== false,
    };
    if (ctx.onProposeNewProject) ctx.onProposeNewProject(proposal);
    return {
      ok: true,
      pendingUserApproval: true,
      ...proposal,
      note: 'Presented a 1-tap Approve & Create card to the user in the chat UI.',
    };
  }

  return { ok: false, error: `Unknown tool "${toolName}"` };
}

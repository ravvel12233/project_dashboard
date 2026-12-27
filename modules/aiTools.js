/**
 * Hard-Sandboxed AI Tool Router for Project Dashboard (Phase 3)
 * - Enforces strict per-project / per-conversation isolation IN CODE before any GitHub API call runs.
 * - Code edits are ALWAYS scoped to the single bound project repo and written to a preview branch (`ai/<slug>`),
 *   never directly to `main`, and strictly blocked for protected repos (e.g. `tapdeck`).
 */
import {
  commitFilesToPreviewBranch,
  createOrGetPullRequest,
  listRepoTreeRecursive,
  readExternalRepoFile,
} from './githubApi.js';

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
            'Read the UTF-8 contents of a file inside the currently bound GitHub repository (read-only).',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative path inside the bound repository, e.g. "app.js"' },
            },
            required: ['path'],
          },
        },
      }
    );

    if (!planOnly && !isProtected) {
      tools.push({
        type: 'function',
        function: {
          name: 'propose_code_edits',
          description:
            'Commit one or more complete file updates/creations/deletions atomically onto the safe preview branch (ai/<slug>) of the bound repository and open/update a Pull Request. NEVER edits main directly. Always read a file before editing it and pass the complete updated file content.',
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
            required: ['commit_message', 'files'],
          },
        },
      });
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

  if (toolName === 'list_project_files') {
    if (!ctx.boundRepoOwner || !ctx.boundRepoName) {
      return { ok: false, error: 'This conversation is not bound to a GitHub repository.' };
    }
    const prefix = args.prefix ? sanitizeRelativeRepoPath(args.prefix) : '';
    const refBranch = ctx.activePreviewBranch || ctx.boundBranch || 'main';
    let entries;
    try {
      entries = await listRepoTreeRecursive({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: refBranch,
        prefix,
        token: ctx.token,
      });
    } catch {
      entries = await listRepoTreeRecursive({
        owner: ctx.boundRepoOwner,
        repo: ctx.boundRepoName,
        branch: ctx.boundBranch || 'main',
        prefix,
        token: ctx.token,
      });
    }
    const capped = entries.slice(0, 140).map((e) => e.path);
    return {
      ok: true,
      repo: `${ctx.boundRepoOwner}/${ctx.boundRepoName}`,
      branch: refBranch,
      totalFiles: entries.length,
      truncated: entries.length > 140,
      files: capped,
    };
  }

  if (toolName === 'read_project_file') {
    if (!ctx.boundRepoOwner || !ctx.boundRepoName) {
      return { ok: false, error: 'This conversation is not bound to a GitHub repository.' };
    }
    const safePath = sanitizeRelativeRepoPath(args.path);
    const tryBranches = ctx.activePreviewBranch
      ? [ctx.activePreviewBranch, ctx.boundBranch || 'main']
      : [ctx.boundBranch || 'main'];

    let res = null;
    let usedBranch = tryBranches[0];
    let lastErr = null;
    for (const br of tryBranches) {
      try {
        res = await readExternalRepoFile({
          owner: ctx.boundRepoOwner,
          repo: ctx.boundRepoName,
          branch: br,
          path: safePath,
          token: ctx.token,
        });
        usedBranch = br;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!res) {
      return { ok: false, error: lastErr?.message || `Could not read ${safePath}` };
    }
    const maxChars = 32000;
    const truncated = res.content.length > maxChars;
    return {
      ok: true,
      path: safePath,
      branch: usedBranch,
      truncated,
      content: truncated ? res.content.slice(0, maxChars) + '\n\n...[truncated]...' : res.content,
    };
  }

  if (toolName === 'propose_code_edits') {
    // HARD SANDBOX CHECKS — NEVER BYPASSED
    if (ctx.planOnly) {
      return { ok: false, error: 'Sandbox blocked: Plan Only mode is active (code edits disabled).' };
    }
    if (!ctx.boundRepoOwner || !ctx.boundRepoName) {
      return { ok: false, error: 'Sandbox blocked: conversation is not bound to a GitHub repository.' };
    }
    if (ctx.isProtected) {
      return {
        ok: false,
        error: `Sandbox blocked: "${ctx.boundRepoName}" is in Protected Read-Only Repositories.`,
      };
    }
    if (!ctx.token) {
      return { ok: false, error: 'GitHub PAT is required in Settings to commit preview branch edits.' };
    }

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

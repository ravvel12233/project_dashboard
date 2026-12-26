#!/usr/bin/env node
/**
 * Shared zero-dependency indexer for data/chats/*.md -> data/chats/index.json
 * Used both locally (scripts/sync-ai-chats.ps1) and in CI (.github/workflows/sync-chats-index.yml).
 */
import fs from 'node:fs';
import path from 'node:path';

const chatsDir = process.argv[2] || path.join(process.cwd(), 'data', 'chats');
if (!fs.existsSync(chatsDir)) {
  console.log(`Chats directory not found: ${chatsDir}`);
  process.exit(0);
}

function unquote(val) {
  const s = String(val || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"');
  }
  return s;
}

function parseFrontmatter(raw) {
  const text = String(raw).replace(/\r\n/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (v.startsWith('[') && v.endsWith(']')) {
      const inner = v.slice(1, -1).trim();
      meta[k] = inner
        ? inner
            .split(',')
            .map((s) => unquote(s))
            .filter(Boolean)
        : [];
    } else if (v === 'true' || v === 'false') {
      meta[k] = v === 'true';
    } else {
      meta[k] = unquote(v);
    }
  }
  return { meta, body: m[2] };
}

const files = fs
  .readdirSync(chatsDir)
  .filter((f) => f.endsWith('.md'))
  .sort()
  .reverse();

const chats = files.map((file) => {
  const raw = fs.readFileSync(path.join(chatsDir, file), 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  const base = file.replace(/\.md$/i, '');
  const heading = (body.match(/^#\s+(.+)$/m) || [])[1];
  const fallbackSummary = body
    .replace(/^#.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);

  return {
    id: meta.id || `chat_${base.replace(/[^a-z0-9]+/gi, '_')}`,
    title: meta.title || heading || base,
    project: meta.project || 'general',
    status: meta.status || 'active',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    updated:
      meta.updated ||
      (base.match(/^\d{4}-\d{2}-\d{2}/) || [new Date().toISOString().slice(0, 10)])[0],
    summary: meta.summary || fallbackSummary,
    path: `data/chats/${file}`,
  };
});

chats.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));

const indexPath = path.join(chatsDir, 'index.json');
const prev = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : null;
const next = { schemaVersion: 1, updatedAt: Date.now(), chats };

if (!prev || JSON.stringify(prev.chats) !== JSON.stringify(next.chats)) {
  fs.writeFileSync(indexPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  console.log(`Rebuilt data/chats/index.json with ${chats.length} conversation(s).`);
} else {
  console.log(`data/chats/index.json already up to date (${chats.length} conversation(s)).`);
}

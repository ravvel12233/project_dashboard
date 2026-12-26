/**
 * Safe zero-dependency YAML frontmatter parser + Markdown renderer
 * Supports headings, lists, checklists, tables, blockquotes, fenced code blocks,
 * inline formatting, links, and automatic Hebrew/Arabic RTL detection.
 */

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isRtlText(str = '') {
  const rtlMatches = (String(str).match(/[\u0590-\u05FF\u0600-\u06FF]/g) || []).length;
  const latinMatches = (String(str).match(/[A-Za-z]/g) || []).length;
  return rtlMatches > 0 && rtlMatches >= latinMatches * 0.4;
}

export function parseFrontmatter(raw = '') {
  const text = String(raw).replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: text };

  const meta = {};
  const lines = match[1].split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(':');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();

    if (val.startsWith('[') && val.endsWith(']')) {
      const inner = val.slice(1, -1).trim();
      meta[key] = inner
        ? inner
            .split(',')
            .map((s) => s.trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean)
        : [];
    } else if (val === 'true' || val === 'false') {
      meta[key] = val === 'true';
    } else {
      meta[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body: match[2] };
}

export function buildFrontmatter(meta = {}) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      lines.push(`${k}: [${v.map((x) => `"${String(x).replace(/"/g, '\\"')}"`).join(', ')}]`);
    } else if (typeof v === 'boolean' || typeof v === 'number') {
      lines.push(`${k}: ${v}`);
    } else {
      lines.push(`${k}: "${String(v).replace(/"/g, '\\"')}"`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

function renderInline(line) {
  let out = escapeHtml(line);
  // Inline code first so contents aren't transformed
  const codeSlots = [];
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  // Safe http/https links
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  // Bold + italic
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  // Restore code slots
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSlots[Number(idx)] || '');
  return out;
}

export function renderMarkdown(md = '') {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let inCode = false;
  let codeLang = '';
  let codeBuf = [];
  let listMode = null; // 'ul' | 'ol'
  let tableBuf = [];

  const flushList = () => {
    if (listMode) {
      html.push(`</${listMode}>`);
      listMode = null;
    }
  };

  const flushTable = () => {
    if (tableBuf.length === 0) return;
    const rows = tableBuf.map((r) =>
      r
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim())
    );
    const hasHeaderSep = rows.length > 1 && rows[1].every((c) => /^:?-{2,}:?$/.test(c));
    html.push('<div class="md-table-wrap"><table>');
    if (hasHeaderSep) {
      html.push('<thead><tr>' + rows[0].map((c) => `<th>${renderInline(c)}</th>`).join('') + '</tr></thead>');
      html.push('<tbody>');
      for (let i = 2; i < rows.length; i++) {
        html.push('<tr>' + rows[i].map((c) => `<td>${renderInline(c)}</td>`).join('') + '</tr>');
      }
      html.push('</tbody>');
    } else {
      html.push('<tbody>');
      for (const r of rows) {
        html.push('<tr>' + r.map((c) => `<td>${renderInline(c)}</td>`).join('') + '</tr>');
      }
      html.push('</tbody>');
    }
    html.push('</table></div>');
    tableBuf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (trimmed.startsWith('```')) {
      flushList();
      flushTable();
      if (!inCode) {
        inCode = true;
        codeLang = trimmed.slice(3).trim();
        codeBuf = [];
      } else {
        html.push(
          `<pre class="md-code"><code data-lang="${escapeHtml(codeLang)}">${escapeHtml(codeBuf.join('\n'))}</code></pre>`
        );
        inCode = false;
        codeLang = '';
        codeBuf = [];
      }
      continue;
    }

    if (inCode) {
      codeBuf.push(raw);
      continue;
    }

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushList();
      tableBuf.push(trimmed);
      continue;
    } else {
      flushTable();
    }

    if (!trimmed) {
      flushList();
      continue;
    }

    if (/^---+$|^\*\*\*+$/.test(trimmed)) {
      flushList();
      html.push('<hr />');
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const lvl = headingMatch[1].length;
      const dir = isRtlText(headingMatch[2]) ? ' dir="rtl"' : '';
      html.push(`<h${lvl}${dir}>${renderInline(headingMatch[2])}</h${lvl}>`);
      continue;
    }

    if (trimmed.startsWith('>')) {
      flushList();
      const quoteText = trimmed.replace(/^>\s?/, '');
      const dir = isRtlText(quoteText) ? ' dir="rtl"' : '';
      html.push(`<blockquote${dir}>${renderInline(quoteText)}</blockquote>`);
      continue;
    }

    const checkMatch = raw.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (checkMatch) {
      if (listMode !== 'ul') {
        flushList();
        listMode = 'ul';
        html.push('<ul class="md-checklist">');
      }
      const checked = checkMatch[1].toLowerCase() === 'x';
      const dir = isRtlText(checkMatch[2]) ? ' dir="rtl"' : '';
      html.push(
        `<li class="md-check-item ${checked ? 'is-done' : ''}"${dir}><span class="md-check-box">${checked ? '✓' : ''}</span><span>${renderInline(checkMatch[2])}</span></li>`
      );
      continue;
    }

    const ulMatch = raw.match(/^\s*[-*]\s+(.+)$/);
    if (ulMatch) {
      if (listMode !== 'ul') {
        flushList();
        listMode = 'ul';
        html.push('<ul>');
      }
      const dir = isRtlText(ulMatch[1]) ? ' dir="rtl"' : '';
      html.push(`<li${dir}>${renderInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = raw.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listMode !== 'ol') {
        flushList();
        listMode = 'ol';
        html.push('<ol>');
      }
      const dir = isRtlText(olMatch[1]) ? ' dir="rtl"' : '';
      html.push(`<li${dir}>${renderInline(olMatch[1])}</li>`);
      continue;
    }

    flushList();
    const dir = isRtlText(trimmed) ? ' dir="rtl"' : '';
    html.push(`<p${dir}>${renderInline(trimmed)}</p>`);
  }

  flushList();
  flushTable();
  if (inCode) {
    html.push(`<pre class="md-code"><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`);
  }
  return html.join('\n');
}

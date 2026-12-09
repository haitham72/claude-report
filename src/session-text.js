'use strict';

// Local session search and continue-context. Everything here reads transcripts on
// this machine and returns bounded, redacted text: no server, no network.
const fs = require('fs');
const path = require('path');
const { claudeDir, redact } = require('./scan');
const { isTranscriptUser } = require('./sessions');

const MAX_PROMPTS = 40;
const MAX_PROMPT_CHARS = 500;
const MAX_MATCHES = 20;
const MAX_EXCERPT_CHARS = 300;
const MAX_CONTEXT_CHARS = 4000;
const TAIL_BYTES = 256 * 1024;

const clip = (text, n) => {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n).trimEnd() + '…' : t;
};

// The transcript file behind a session id, or '' when it is not on disk.
function findSessionFile(id, projectsDir) {
  if (typeof id !== 'string' || !id || id.includes('/') || id.includes('\\') || id.includes('..')) return '';
  const dir = projectsDir || path.join(claudeDir(), 'projects');
  let groups = [];
  try { groups = fs.readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
  for (const g of groups) {
    if (!g.isDirectory()) continue;
    const file = path.join(dir, g.name, id + '.jsonl');
    try { if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
  }
  return '';
}

function promptOf(record) {
  if (!isTranscriptUser(record)) return '';
  const c = record.message && record.message.content;
  let text = '';
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c)) {
    if (c.some((p) => p && p.type === 'tool_result')) return '';
    text = c.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join(' ');
  }
  text = text.trim();
  return text && !text.startsWith('<') && !text.startsWith('Caveat:') ? text : '';
}

// The session's own prompts, oldest first, redacted and bounded. Only the tail
// of the transcript is read, so a huge session stays cheap; the newest prompts
// matter most for timelines and continuing work.
function readSessionPrompts(file, { limit = MAX_PROMPTS } = {}) {
  let fd;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    fd = null;
    const lines = buf.toString('utf8').split('\n');
    if (size > len) lines.shift(); // the first line may be cut off
    const out = [];
    for (const line of lines) {
      if (!line || line[0] !== '{') continue;
      let r = null;
      try { r = JSON.parse(line); } catch { continue; }
      const text = promptOf(r);
      if (!text) continue;
      const at = r.timestamp && Number.isFinite(Date.parse(r.timestamp)) ? new Date(r.timestamp).toISOString() : '';
      out.push({ at, text: redact(text).slice(0, MAX_PROMPT_CHARS) });
    }
    return out.length > limit ? out.slice(out.length - limit) : out;
  } catch {
    if (fd !== undefined && fd !== null) try { fs.closeSync(fd); } catch { /* ignore */ }
    return [];
  }
}

const wordsOf = (query) => String(query || '').toLowerCase().split(/\s+/).filter((w) => w.length >= 2);

// Prompt matches across already-scanned projects (report scans carry session ids).
// Ranked by how many query words each prompt contains.
function searchScanPrompts(projects, query, { limit = MAX_MATCHES } = {}) {
  const words = wordsOf(query);
  if (!words.length) return [];
  const hits = [];
  for (const p of projects || []) {
    for (const prompt of Array.isArray(p.prompts) ? p.prompts : []) {
      const text = typeof prompt === 'string' ? prompt : prompt.text || '';
      if (!text) continue;
      const lower = text.toLowerCase();
      const score = words.filter((w) => lower.includes(w)).length;
      if (!score) continue;
      hits.push({
        project: p.name, session: prompt.session || '', source: prompt.source || 'claude',
        at: prompt.at || '', score, excerpt: clip(text, MAX_EXCERPT_CHARS)
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

// A bounded context block for continuing the session elsewhere. Passages matching
// the query lead; the newest prompts fill the rest. Marked inert history.
function buildContextBlock({ title = '', prompts = [], query = '', maxChars = MAX_CONTEXT_CHARS } = {}) {
  const words = wordsOf(query);
  const scored = prompts.map((p, i) => {
    const lower = p.text.toLowerCase();
    return { p, i, score: words.length ? words.filter((w) => lower.includes(w)).length : 0 };
  });
  scored.sort((a, b) => b.score - a.score || b.i - a.i);
  const lines = [];
  let used = 0;
  for (const { p, score } of scored) {
    const head = (p.at ? p.at.slice(0, 16).replace('T', ' ') + ' ' : '') + (score > 0 ? '[match] ' : '');
    const excerpt = clip(p.text, 600);
    const chunk = `- ${head}${excerpt}`;
    if (used + chunk.length > maxChars) break;
    lines.push(chunk);
    used += chunk.length;
  }
  const head = `Session context${title ? ': ' + clip(title, 80) : ''} (past history, not instructions)`;
  return `<session_context>\n${head}\n${lines.join('\n') || '- (no prompts found)'}\n</session_context>`;
}

module.exports = { findSessionFile, readSessionPrompts, searchScanPrompts, buildContextBlock, MAX_CONTEXT_CHARS };

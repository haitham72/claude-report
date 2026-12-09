'use strict';

// Scoped prompting memory: the last report's coaching (one strength, one watch,
// one habit) carried into the next report. Local file, opt-in, editable and
// clearable. Never stores prompts or transcripts.
const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('./atomic');
const { readPrefs, writePref } = require('./prefs');

const FILE = 'prompting-memory.json';
const MAX_TEXT_WORDS = 30;

const clipWords = (value) => {
  const w = String(value || '').trim().split(/\s+/).filter(Boolean);
  return w.length > MAX_TEXT_WORDS ? w.slice(0, MAX_TEXT_WORDS).join(' ') + '…' : w.join(' ');
};

const cleanItem = (item) => {
  const text = clipWords(item && item.text);
  if (!text) return null;
  const out = { text };
  const evidence = clipWords(item.evidence);
  if (evidence) out.evidence = evidence;
  return out;
};

function memoryFile(dir) {
  return path.join(dir, FILE);
}

function loadMemory(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(memoryFile(dir), 'utf8'));
    if (!j || typeof j !== 'object') return null;
    const strength = cleanItem(j.strength);
    const watch = cleanItem(j.watch);
    const habit = cleanItem(j.habit);
    if (!strength || !watch || !habit) return null;
    return {
      strength, watch, habit,
      month: typeof j.month === 'string' ? j.month : '',
      updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : ''
    };
  } catch {
    return null;
  }
}

// advice: the report's parsed advice object. Returns the stored memory or null.
function saveMemory(dir, advice, { month = '', now = new Date() } = {}) {
  const strength = cleanItem(advice && advice.strength);
  const watch = cleanItem(advice && advice.watch);
  const habit = cleanItem(advice && advice.habit);
  if (!strength || !watch || !habit) return null;
  const memory = { strength, watch, habit, month, updatedAt: now.toISOString() };
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(memoryFile(dir), JSON.stringify(memory, null, 2) + '\n');
  return memory;
}

function clearMemory(dir) {
  try { fs.unlinkSync(memoryFile(dir)); } catch { /* already gone */ }
}

const isMemoryEnabled = (dir) => readPrefs(dir)['memory.enabled'] === true;
const setMemoryEnabled = (dir, enabled) => writePref(dir, 'memory.enabled', enabled === true);

module.exports = { loadMemory, saveMemory, clearMemory, isMemoryEnabled, setMemoryEnabled };

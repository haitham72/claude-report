'use strict';

const { readPrefs, writePref } = require('./prefs');
const { scrubDeep } = require('./scan');

const PROFILE_KEY = 'project.profiles';
const VALID_ID = /^[\w.-]{1,128}$/;
const MAX_NAME = 80;
const MAX_FOLDER = 160;
const MAX_NOTE = 600;

function cleanProjectName(value) {
  if (typeof value !== 'string') return '';
  const collapsed = value
    .replace(/\s+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!collapsed) return '';
  return scrubDeep(collapsed).slice(0, MAX_NAME).trim();
}

function cleanProjectNote(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
    .trim();
  if (!cleaned) return '';
  return scrubDeep(cleaned).slice(0, MAX_NOTE).trim();
}

function cleanFolder(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim();
}

function readProjectProfiles(home) {
  const raw = readPrefs(home)[PROFILE_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!VALID_ID.test(id)) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const profile = {};
    if (typeof entry.name === 'string' && entry.name.trim().length <= MAX_NAME) {
      const name = cleanProjectName(entry.name);
      if (name) profile.name = name;
    }
    if (typeof entry.folder === 'string') {
      const folder = cleanFolder(entry.folder);
      if (folder && folder.length <= MAX_FOLDER) profile.folder = folder;
    }
    if (typeof entry.note === 'string' && entry.note.trim().length <= MAX_NOTE) {
      const note = cleanProjectNote(entry.note);
      if (note) profile.note = note;
    }
    if (!profile.name && !profile.note) continue;
    out[id] = profile;
  }
  return out;
}

function applyField(target, key, value, cleaner) {
  if (value === '') {
    delete target[key];
    return;
  }
  if (value === undefined) return;
  const cleaned = cleaner(value);
  if (cleaned) target[key] = cleaned;
  else delete target[key];
}

function updateProjectProfile(home, id, { name, folder, note } = {}) {
  const existing = readProjectProfiles(home);
  if (!id || typeof id !== 'string' || !VALID_ID.test(id)) return existing;

  const nextProfiles = { ...existing };
  const current = existing[id] ? { ...existing[id] } : {};

  applyField(current, 'name', name, cleanProjectName);
  applyField(current, 'folder', folder, (v) => cleanFolder(v).slice(0, MAX_FOLDER).trim());
  applyField(current, 'note', note, cleanProjectNote);

  if (!current.name && !current.note) {
    delete nextProfiles[id];
  } else {
    nextProfiles[id] = current;
  }

  writePref(home, PROFILE_KEY, nextProfiles);
  return nextProfiles;
}

function aliasProjects(labelledProjects, profiles = {}) {
  const map = profiles && typeof profiles === 'object' && !Array.isArray(profiles) ? profiles : {};
  const desired = labelledProjects.map((project) => {
    const alias = project.id && map[project.id] && typeof map[project.id].name === 'string' ? map[project.id].name.trim() : '';
    return alias ? { project, alias, folderLabel: project.name } : { project, alias: null, folderLabel: null };
  });

  const nonAliasedNames = new Set();
  const aliasCounts = new Map();
  for (const item of desired) {
    if (item.alias) {
      aliasCounts.set(item.alias, (aliasCounts.get(item.alias) || 0) + 1);
    } else {
      nonAliasedNames.add(item.project.name);
    }
  }

  const used = new Set(nonAliasedNames);
  const resolved = new Array(desired.length);

  for (let i = 0; i < desired.length; i++) {
    const { project, alias } = desired[i];
    if (!alias) {
      resolved[i] = { ...project };
      continue;
    }
    const collides = nonAliasedNames.has(alias) || aliasCounts.get(alias) > 1;
    if (!collides) {
      used.add(alias);
      resolved[i] = { ...project, name: alias, folderLabel: project.name };
    }
  }

  for (let i = 0; i < desired.length; i++) {
    if (resolved[i]) continue;
    const { project, alias, folderLabel } = desired[i];
    const base = `${alias} (${folderLabel})`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base} (${suffix++})`;
    }
    used.add(candidate);
    resolved[i] = { ...project, name: candidate, folderLabel };
  }

  return resolved;
}

module.exports = {
  readProjectProfiles,
  cleanProjectName,
  cleanProjectNote,
  updateProjectProfile,
  aliasProjects
};

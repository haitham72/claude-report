'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { readPrefs, writePref } = require('../src/prefs');
const { labelProjects } = require('../src/report-revision');
const {
  readProjectProfiles,
  cleanProjectName,
  cleanProjectNote,
  updateProjectProfile,
  aliasProjects
} = require('../src/project-profiles');

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'profiles-'));
}

test('cleanProjectName strips control chars, collapses whitespace, scrubs secrets, and caps at 80', () => {
  assert.equal(cleanProjectName(null), '');
  assert.equal(cleanProjectName(42), '');
  assert.equal(cleanProjectName('   \x00\x07\x7f  '), '');
  assert.equal(cleanProjectName('  Alpha\x00   Beta\n\t2026\x7f  '), 'Alpha Beta 2026');
  assert.equal(cleanProjectName('Alpha user@example.com'), 'Alpha [redacted]');

  const longInput = 'Alpha Beta '.repeat(10); // 110 chars
  const cleaned = cleanProjectName(longInput);
  assert.equal(cleaned.length <= 80, true);
  assert.equal(cleaned, longInput.trim().slice(0, 80).trim());
});

test('cleanProjectNote preserves newlines, normalizes CRLF/CR, strips other control chars, scrubs, and caps at 600', () => {
  assert.equal(cleanProjectNote(undefined), '');
  assert.equal(cleanProjectNote('  \x00\t\x7f  '), '');
  assert.equal(
    cleanProjectNote('  Line one\r\nLine\x00\t two\rLine three\x7f  '),
    'Line one\nLine two\nLine three'
  );
  assert.equal(cleanProjectNote('Contact user@example.com for Beta'), 'Contact [redacted] for Beta');

  const longNote = 'Alpha Beta summary line. '.repeat(30); // 750 chars
  const cleaned = cleanProjectNote(longNote);
  assert.equal(cleaned.length <= 600, true);
  assert.equal(cleaned, longNote.trim().slice(0, 600).trim());
});

test('readProjectProfiles ignores invalid ids, over-length fields, and empty profiles', () => {
  const home = makeTempHome();
  assert.deepEqual(readProjectProfiles(home), {});

  writePref(home, 'project.profiles', {
    'valid-id_1.0': {
      name: '  Alpha\x00  Project  ',
      folder: '  2026-folder  ',
      note: 'First line\r\nSecond line'
    },
    '../bad': { name: 'Alpha' },
    '': { name: 'Beta' },
    ['x'.repeat(129)]: { name: 'Beta' },
    'not an object': 'Alpha',
    'array-entry': ['Alpha'],
    'overlong-name': { name: 'Alpha '.repeat(15) },
    'overlong-name-with-note': { name: 'Alpha '.repeat(15), note: 'Keep this note' },
    'overlong-note': { name: 'Beta', note: 'Beta '.repeat(150) },
    'overlong-folder': { name: 'Beta', folder: 'folder '.repeat(30) },
    'folder-only': { folder: '2026-folder' },
    'empty-entry': {}
  });

  assert.deepEqual(readProjectProfiles(home), {
    'valid-id_1.0': {
      name: 'Alpha Project',
      folder: '2026-folder',
      note: 'First line\nSecond line'
    },
    'overlong-name-with-note': {
      note: 'Keep this note'
    },
    'overlong-note': {
      name: 'Beta'
    },
    'overlong-folder': {
      name: 'Beta'
    }
  });
});

test('updateProjectProfile updates fields, clears with empty string, removes empty profiles, and ignores bad ids', () => {
  const home = makeTempHome();

  // Bad ids do not write prefs.json
  assert.deepEqual(updateProjectProfile(home, '../bad', { name: 'Alpha' }), {});
  assert.deepEqual(updateProjectProfile(home, '', { name: 'Alpha' }), {});
  assert.deepEqual(updateProjectProfile(home, 'a'.repeat(129), { name: 'Alpha' }), {});
  assert.equal(fs.existsSync(path.join(home, 'prefs.json')), false);

  // Create profile
  let profiles = updateProjectProfile(home, 'proj-1', {
    name: '  Alpha  ',
    folder: '2026-folder',
    note: 'Core platform'
  });
  assert.deepEqual(profiles, {
    'proj-1': { name: 'Alpha', folder: '2026-folder', note: 'Core platform' }
  });

  // undefined keeps existing fields
  profiles = updateProjectProfile(home, 'proj-1', { name: 'Beta' });
  assert.deepEqual(profiles, {
    'proj-1': { name: 'Beta', folder: '2026-folder', note: 'Core platform' }
  });

  // '' clears name while note keeps profile alive
  profiles = updateProjectProfile(home, 'proj-1', { name: '' });
  assert.deepEqual(profiles, {
    'proj-1': { folder: '2026-folder', note: 'Core platform' }
  });

  // Clearing note too removes the empty profile (never leaves dangling { folder })
  profiles = updateProjectProfile(home, 'proj-1', { note: '' });
  assert.deepEqual(profiles, {});
  assert.deepEqual(readPrefs(home)['project.profiles'], {});

  // Trying to store only folder never writes a profile
  profiles = updateProjectProfile(home, 'proj-2', { folder: '2026-folder' });
  assert.deepEqual(profiles, {});
});

test('aliasProjects applies aliases after labelProjects numbering and preserves id and baseName', () => {
  const raw = [
    { id: 'id-1', name: '2026-folder' },
    { id: 'id-2', name: '2026-folder' },
    { name: 'legacy-folder' }
  ];
  const labelled = labelProjects(raw);
  assert.deepEqual(labelled.map((p) => p.name), ['2026-folder (1)', '2026-folder (2)', 'legacy-folder']);

  const snapshot = structuredClone(labelled);
  const aliased = aliasProjects(labelled, {
    'id-1': { name: 'Alpha', folder: '2026-folder (1)' },
    'id-2': { note: 'Note only, no alias' }
  });

  // Input is unchanged
  assert.deepEqual(labelled, snapshot);

  assert.deepEqual(aliased, [
    { id: 'id-1', baseName: '2026-folder', name: 'Alpha', folderLabel: '2026-folder (1)' },
    { id: 'id-2', baseName: '2026-folder', name: '2026-folder (2)' },
    { baseName: 'legacy-folder', name: 'legacy-folder' }
  ]);
});

test('aliasProjects disambiguates collisions with folder suffix and numeric suffix', () => {
  // Collision with non-aliased project
  const withNonAliased = labelProjects([
    { id: 'id-1', name: '2026-folder' },
    { id: 'id-2', name: 'Alpha' }
  ]);
  const res1 = aliasProjects(withNonAliased, {
    'id-1': { name: 'Alpha' }
  });
  assert.deepEqual(res1, [
    { id: 'id-1', baseName: '2026-folder', name: 'Alpha (2026-folder)', folderLabel: '2026-folder' },
    { id: 'id-2', baseName: 'Alpha', name: 'Alpha' }
  ]);

  // Collision between two aliased projects wanting the same name
  const twoFolders = labelProjects([
    { id: 'id-a', name: '2026-folder' },
    { id: 'id-b', name: '2026-folder' }
  ]);
  const res2 = aliasProjects(twoFolders, {
    'id-a': { name: 'Alpha' },
    'id-b': { name: 'Alpha' }
  });
  assert.deepEqual(res2, [
    { id: 'id-a', baseName: '2026-folder', name: 'Alpha (2026-folder (1))', folderLabel: '2026-folder (1)' },
    { id: 'id-b', baseName: '2026-folder', name: 'Alpha (2026-folder (2))', folderLabel: '2026-folder (2)' }
  ]);

  // Double collision: Alpha and Alpha (2026-folder) are both already taken
  const doubleCollision = labelProjects([
    { id: 'id-1', name: '2026-folder' },
    { id: 'id-2', name: 'Alpha' },
    { id: 'id-3', name: 'Alpha (2026-folder)' },
    { id: 'id-4', name: 'Alpha (2026-folder) (2)' }
  ]);
  const res3 = aliasProjects(doubleCollision, {
    'id-1': { name: 'Alpha' }
  });
  assert.equal(res3[0].name, 'Alpha (2026-folder) (3)');
  assert.equal(res3[0].folderLabel, '2026-folder');
  assert.equal(res3[0].baseName, '2026-folder');
  assert.equal(res3[1].name, 'Alpha');
  assert.equal(res3[2].name, 'Alpha (2026-folder)');
  assert.equal(res3[3].name, 'Alpha (2026-folder) (2)');
});

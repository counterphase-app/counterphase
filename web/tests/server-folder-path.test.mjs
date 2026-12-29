import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { normalizeFolderPath } from '../server/folder-path.mjs';
import { normalizeJournalFolder } from '../server/modules/journal/files.mjs';
import { normalizeLocalFolder } from '../server/modules/knowledge/folder.mjs';
import { resolveFolder } from '../server/modules/progress/reader.mjs';

test('normalizeFolderPath handles quotes, curly quotes, escapes, file URLs, ~, and whitespace', () => {
  assert.equal(normalizeFolderPath("'/Users/someone/General/Chief of Staff'"), '/Users/someone/General/Chief of Staff');
  assert.equal(normalizeFolderPath('"/Users/someone/General/Chief of Staff"'), '/Users/someone/General/Chief of Staff');
  assert.equal(normalizeFolderPath('\u2018/Users/someone/General/Chief of Staff\u2019'), '/Users/someone/General/Chief of Staff');
  assert.equal(normalizeFolderPath('\u201c/Users/someone/General/Chief of Staff\u201d'), '/Users/someone/General/Chief of Staff');
  assert.equal(normalizeFolderPath("''/Users/someone/General''"), "'/Users/someone/General'");
  assert.equal(normalizeFolderPath('/Users/someone/General/Chief\\ of\\ Staff'), '/Users/someone/General/Chief of Staff');
  assert.equal(normalizeFolderPath("/Users/someone/It\\'s\\ \\(mine\\)"), "/Users/someone/It's (mine)");
  assert.equal(normalizeFolderPath('file:///Users/someone/General/Chief%20of%20Staff'), '/Users/someone/General/Chief of Staff');
  assert.equal(normalizeFolderPath('~'), os.homedir());
  assert.equal(normalizeFolderPath('~/General/Chief of Staff'), path.join(os.homedir(), 'General/Chief of Staff'));
  assert.equal(normalizeFolderPath("  '/Users/someone/General/Chief of Staff/'\n"), '/Users/someone/General/Chief of Staff/');
});

test('all three folder inputs accept quoted, escaped, file URL, ~, trailing slash and trailing newline paths', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-folder-paths-'));
  const target = path.join(base, 'Chief of Staff');
  await fs.mkdir(target);
  const realTarget = await fs.realpath(target);
  t.after(() => fs.rm(base, { recursive: true, force: true }));

  const escaped = target.replace(/ /g, '\\ ');
  const fileUrl = pathToFileURL(target).href;
  const variants = [
    `'${target}'`,
    `"${target}"`,
    `\u2018${target}\u2019`,
    escaped,
    fileUrl,
    `${target}/`,
    `'${target}/'\n`,
  ];

  for (const input of variants) {
    const progressRes = await resolveFolder(input);
    assert.equal(progressRes.ok, true, `resolveFolder failed for ${JSON.stringify(input)}`);
    assert.equal(progressRes.realFolder, realTarget);

    const journalRes = normalizeJournalFolder(input);
    assert.equal(journalRes.ok, true, `normalizeJournalFolder failed for ${JSON.stringify(input)}`);
    assert.equal(journalRes.folder, path.resolve(target));

    const knowledgeRes = normalizeLocalFolder(input);
    assert.equal(knowledgeRes.ok, true, `normalizeLocalFolder failed for ${JSON.stringify(input)}`);
    assert.equal(knowledgeRes.folder, path.resolve(target));
  }

  // ~ expansion in all three inputs
  const home = os.homedir();
  const realHome = await fs.realpath(home);
  const progressHome = await resolveFolder("'~/'\n");
  assert.equal(progressHome.ok, true);
  assert.equal(progressHome.realFolder, realHome);

  const journalHome = normalizeJournalFolder("'~/Documents/Counterphase Journal/'\n");
  assert.equal(journalHome.ok, true);
  assert.equal(journalHome.folder, path.join(home, 'Documents', 'Counterphase Journal'));

  const knowledgeHome = normalizeLocalFolder('"~/Documents/Notes/"\n');
  assert.equal(knowledgeHome.ok, true);
  assert.equal(knowledgeHome.folder, path.join(home, 'Documents', 'Notes'));
});

test('all three folder inputs still refuse ../etc and quoted relative paths', async () => {
  for (const bad of ["'../etc'", '"../etc"', '../etc', "'relative/folder'", '"relative/folder"', 'relative/folder']) {
    const progressRes = await resolveFolder(bad);
    assert.equal(progressRes.ok, false, `resolveFolder should refuse ${JSON.stringify(bad)}`);

    const journalRes = normalizeJournalFolder(bad);
    assert.equal(journalRes.ok, false, `normalizeJournalFolder should refuse ${JSON.stringify(bad)}`);

    const knowledgeRes = normalizeLocalFolder(bad);
    assert.equal(knowledgeRes.ok, false, `normalizeLocalFolder should refuse ${JSON.stringify(bad)}`);
  }

  // Traversal via ~ is still refused by journal
  assert.equal(normalizeJournalFolder("'~/../etc'").ok, false);
});

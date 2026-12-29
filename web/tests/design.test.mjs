import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const SRC = path.join(import.meta.dirname, '..', 'src');

const light = (hex) => {
  const parts = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
};
const contrast = (a, b) => {
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

test('words can be read in every theme', async () => {
  const css = await fs.readFile(path.join(SRC, 'shared', 'values.css'), 'utf8');
  for (const theme of ['light', 'paper', 'black', 'mocha', 'graphite']) {
    const block = css.slice(css.indexOf(`[data-theme='${theme}'] {`)).split('}')[0];
    const value = (name) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(block)[1];
    for (const ink of ['ink', 'text', 'dim', 'voice', 'mail', 'today', 'world', 'saved', 'overdue']) {
      for (const paper of ['bg', 'card']) {
        const ratio = contrast(value(ink), value(paper));
        assert.ok(ratio >= 4.5, `${theme}: ${ink} on ${paper} is ${ratio.toFixed(2)}`);
      }
    }
    if (theme !== 'mocha') {
      for (const ink of ['ink', 'text', 'faint', 'dim', 'voice', 'saved']) {
        for (const surface of ['card', 'bg', 'card2', 'sel', 'voice-bg']) {
          assert.ok(contrast(value(ink), value(surface)) >= 4.5, `${theme}: ${ink} on ${surface}`);
        }
      }
    }
    for (const tone of ['voice', 'mail', 'today', 'world', 'saved']) assert.ok(contrast(value('on'), value(tone)) >= 4.5, `${theme}: words on ${tone}`);
  }
});

test('every colour, style name and file of styles is used and known', async () => {
  const files = (await fs.readdir(SRC, { recursive: true })).filter((name) => name.endsWith('.css'));
  const listed = new Set();
  async function readImports(file) {
    const source = await fs.readFile(file, 'utf8');
    for (const [, name] of source.matchAll(/@import ['"]([^'"]+)['"]/g)) {
      const imported = path.resolve(path.dirname(file), name);
      const relative = path.relative(SRC, imported);
      if (listed.has(relative)) continue;
      listed.add(relative);
      await readImports(imported);
    }
  }
  await readImports(path.join(SRC, '..', 'styles.css'));
  assert.deepEqual([...listed].sort(), files.sort());
  const css = (await Promise.all(files.map((name) => fs.readFile(path.join(SRC, name), 'utf8')))).join('\n');
  const known = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(([, name]) => name));
  assert.deepEqual([...new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/g)].map(([, name]) => name))].filter((name) => !known.has(name)), [], 'every var(--x) in web/src CSS must be defined');
});

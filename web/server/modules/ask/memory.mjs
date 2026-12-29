/**
 * What the person's own agent remembers about them, for reading only. So far that is Claude Code on a Mac: the file that
 * the person writes for it, and the short notes that it keeps itself. Never its sessions, settings or sign-in.
 *
 * A line that looks like a password, a key or a code is left out. That is a help and no promise, so Ask also has no way to
 * send anything out. See answer.mjs.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { looksLikeSecret } from '../../secrets-guard.mjs';
import { paragraphs } from './answer.mjs';

const MAX_FILES = 200;
const MAX_FILE_BYTES = 40_000;
const MAX_TEXT = 16_000;
const SECRET_RE = /\b(?:pass(?:word|code|phrase|wort)?|pin|secret|token|api[ _-]?key|private key|credential|(?:access|door|gate|alarm|entry|security|recovery|backup|login|household) code|code (?:for|to|of)|iban|card number|cvv)\b/i;
const CODE_RE = /\b(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{3,}(?:-[A-Z0-9]{2,})+\b|\b[A-Za-z0-9+/_-]{28,}\b/;

const isSafe = (text) => !SECRET_RE.test(text) && !CODE_RE.test(text) && !looksLikeSecret(text);

/** A file that really lies in this folder. A link to somewhere else is not followed. */
async function readInside(root, file) {
  try {
    const real = await fs.realpath(file);
    if (!real.startsWith(`${root}${path.sep}`)) return null;
    const { size, mtimeMs } = await fs.stat(real);
    if (size > MAX_FILE_BYTES) return null;
    return { text: await fs.readFile(real, 'utf8'), at: mtimeMs };
  } catch {
    return null;
  }
}
const names = (folder) => fs.readdir(folder).catch(() => []);

/** @param {string} [home] */
export async function readMemory(home = os.homedir()) {
  const root = await fs.realpath(path.join(home, '.claude')).catch(() => null);
  if (!root) return [];
  const projects = path.join(root, 'projects');
  const files = [path.join(root, 'CLAUDE.md')];
  for (const project of await names(projects)) {
    const folder = path.join(projects, project, 'memory');
    for (const name of await names(folder)) if (name.endsWith('.md') && files.length < MAX_FILES) files.push(path.join(folder, name));
  }
  const found = (await Promise.all(files.map((file) => readInside(root, file)))).filter(Boolean);
  return found.sort((a, b) => b.at - a.at).map(({ text }) => paragraphs(text).split('\n').filter((one) => isSafe(one)).join('\n').trim()).filter(Boolean);
}

/** The parts that have most of these words, and then the newest. @param {string[]} texts @param {string} about */
export function pickMemory(texts, about) {
  const words = about.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2);
  const blocks = texts.flatMap((text) => text.split(/\n{2,}/)).map((text, order) => ({ text, order, hits: words.filter((word) => text.toLowerCase().includes(word)).length }));
  let left = MAX_TEXT;
  return blocks.sort((a, b) => b.hits - a.hits || a.order - b.order).filter(({ text }) => {
    left -= text.length;
    return left > 0;
  }).map(({ text }) => text);
}

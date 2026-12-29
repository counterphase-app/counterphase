/**
 * Opt-in STATUS.md rules block for a project's CLAUDE.md / AGENTS.md.
 * - Never writes unless the person explicitly clicks to add or remove the rule.
 * - Strictly limited to CLAUDE.md and AGENTS.md directly inside the chosen project folder.
 * - Refuses symlinks, writes atomically, never appends more than once, and removes cleanly.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { DONE_LOOKS_LIKE_LABEL } from './format.mjs';

export const RULES_START = '<!-- counterphase:status:start -->';
export const RULES_END = '<!-- counterphase:status:end -->';
export const RULES_FILES = Object.freeze(['CLAUDE.md', 'AGENTS.md']);

export const RULES_BLOCK = `${RULES_START}
## Project status (Counterphase)

This project's \`STATUS.md\` is followed by Counterphase. Update \`STATUS.md\` in the same turn as your work (write a temporary file, then rename). Never write passwords, health or money details in it.

Keep \`# Project name\`, one short goal sentence, \`Owner:\`, optional \`Due: YYYY-MM-DD\`, \`Latest update:\` (one short line on current progress), \`## ${DONE_LOOKS_LIKE_LABEL}\` (1 to 3 short lines; update if the goal shifts), \`## Needs you\`, and \`## Steps\` (\`confirmed\`, \`tested\`, \`done\`, \`now\`, \`waiting\`, \`todo\`).
${RULES_END}`;

const BLOCK_RE = /<!-- counterphase:status:start -->[\s\S]*?<!-- counterphase:status:end -->/g;

function hasMarkedBlock(text) {
  const start = text.indexOf(RULES_START);
  if (start < 0) return false;
  return text.indexOf(RULES_END, start + RULES_START.length) >= 0;
}

async function atomicWrite(filePath, content) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, filePath);
}

/**
 * Inspects CLAUDE.md and AGENTS.md directly inside `realFolder` (read-only).
 * @param {string} realFolder
 */
export async function inspectRulesFiles(realFolder) {
  const files = await Promise.all(RULES_FILES.map(async (name) => {
    const full = path.join(realFolder, name);
    let stat;
    try {
      stat = await fs.lstat(full);
    } catch {
      return { name, exists: false, hasRule: false, isSymlink: false };
    }
    if (stat.isSymbolicLink()) {
      return { name, exists: true, hasRule: false, isSymlink: true };
    }
    if (!stat.isFile()) {
      return { name, exists: false, hasRule: false, isSymlink: false };
    }
    try {
      const content = await fs.readFile(full, 'utf8');
      return { name, exists: true, hasRule: hasMarkedBlock(content), isSymlink: false };
    } catch {
      return { name, exists: true, hasRule: false, isSymlink: false };
    }
  }));
  const activeFiles = files.filter((f) => f.hasRule).map((f) => f.name);
  return {
    hasRule: activeFiles.length > 0,
    activeFiles,
    files,
  };
}

/**
 * Appends the marked STATUS.md rule block once to the target rules file(s).
 * @param {string} realFolder
 * @param {{ file?: 'auto' | 'CLAUDE.md' | 'AGENTS.md' }} [options]
 */
export async function addStatusRule(realFolder, { file = 'auto' } = {}) {
  if (file !== 'auto' && !RULES_FILES.includes(file)) {
    return { ok: false, message: 'Choose CLAUDE.md or AGENTS.md.' };
  }
  const before = await inspectRulesFiles(realFolder);

  /** @type {string[]} */
  let targets;
  if (file !== 'auto') {
    const entry = before.files.find((f) => f.name === file);
    if (entry?.isSymlink) {
      return { ok: false, message: `${file} is a link to another place, so Counterphase didn’t edit it.` };
    }
    targets = [file];
  } else {
    const existingPlain = before.files.filter((f) => f.exists && !f.isSymlink);
    if (existingPlain.length > 0) {
      targets = existingPlain.map((f) => f.name);
    } else {
      // Default to AGENTS.md when neither file exists yet (read by Codex and cross-agent setups).
      const agentsEntry = before.files.find((f) => f.name === 'AGENTS.md');
      if (agentsEntry?.isSymlink) {
        return { ok: false, message: 'AGENTS.md is a link to another place, so Counterphase didn’t edit it.' };
      }
      targets = ['AGENTS.md'];
    }
  }

  const updatedFiles = [];
  for (const name of targets) {
    const full = path.join(realFolder, name);
    let existing = '';
    try {
      const stat = await fs.lstat(full);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      existing = await fs.readFile(full, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') continue;
    }
    if (hasMarkedBlock(existing)) continue;
    const trimmedEnd = existing.replace(/\s+$/, '');
    const next = trimmedEnd ? `${trimmedEnd}\n\n${RULES_BLOCK}\n` : `${RULES_BLOCK}\n`;
    await atomicWrite(full, next);
    updatedFiles.push(name);
  }

  const after = await inspectRulesFiles(realFolder);
  return {
    ok: true,
    changed: updatedFiles.length > 0,
    alreadyPresent: updatedFiles.length === 0 && after.hasRule,
    updatedFiles,
    rules: after,
  };
}

/**
 * Removes the marked STATUS.md rule block cleanly, restoring prior content (or removing the file if it became empty).
 * @param {string} realFolder
 * @param {{ file?: 'auto' | 'CLAUDE.md' | 'AGENTS.md' }} [options]
 */
export async function removeStatusRule(realFolder, { file = 'auto' } = {}) {
  if (file !== 'auto' && !RULES_FILES.includes(file)) {
    return { ok: false, message: 'Choose CLAUDE.md or AGENTS.md.' };
  }
  const targets = file === 'auto' ? [...RULES_FILES] : [file];
  const removedFiles = [];

  for (const name of targets) {
    const full = path.join(realFolder, name);
    let existing;
    try {
      const stat = await fs.lstat(full);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      existing = await fs.readFile(full, 'utf8');
    } catch {
      continue;
    }
    if (!hasMarkedBlock(existing)) continue;
    const stripped = existing
      .replace(BLOCK_RE, '')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+/, '')
      .replace(/\s+$/, '');
    if (!stripped) {
      await fs.unlink(full);
    } else {
      await atomicWrite(full, `${stripped}\n`);
    }
    removedFiles.push(name);
  }

  const after = await inspectRulesFiles(realFolder);
  return {
    ok: true,
    changed: removedFiles.length > 0,
    removedFiles,
    rules: after,
  };
}

/**
 * An iCalendar file as blocks of lines, to change a few lines and give back everything else as it came. Other programs
 * keep things in their events that Counterphase does not know.
 *
 * @typedef {{ name: string, lines: string[], blocks: Block[] }} Block
 */
import { unfold } from './ics.mjs';

const FOLD_BYTES = 73;

/** @param {string} text @returns {Block | null}   Null when it is not one calendar from begin to end */
export function readBlocks(text) {
  const holder = { name: '', lines: [], blocks: [] };
  const stack = [holder];
  for (const line of unfold(text.replace(/^﻿/, ''))) {
    const [, kind, name] = /^(BEGIN|END):([\w-]{1,40})\s*$/i.exec(line) || [];
    if (!kind) stack.at(-1).lines.push(line);
    else if (kind.toUpperCase() === 'BEGIN') {
      const block = { name: name.toUpperCase(), lines: [], blocks: [] };
      stack.at(-1).blocks.push(block);
      stack.push(block);
    } else if (stack.length === 1 || stack.pop().name !== name.toUpperCase()) return null;
  }
  return stack.length === 1 && holder.blocks.length === 1 && holder.blocks[0].name === 'VCALENDAR' ? holder.blocks[0] : null;
}

/** @param {Block} block */
export function writeBlocks(block) {
  const all = [];
  const add = ({ name, lines, blocks }) => {
    all.push(`BEGIN:${name}`, ...lines.map(fold));
    blocks.forEach(add);
    all.push(`END:${name}`);
  };
  add(block);
  return `${all.join('\r\n')}\r\n`;
}

/** A line may have 75 bytes. The next ones start with a space. */
function fold(line) {
  if (Buffer.byteLength(line) <= FOLD_BYTES) return line;
  const parts = [];
  let part = '';
  let size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    if (size + bytes > FOLD_BYTES) {
      parts.push(part);
      part = '';
      size = 0;
    }
    part += ch;
    size += bytes;
  }
  return [...parts, part].join('\r\n ');
}

export const nameOf = (line) => /^[\w-]+/.exec(line)?.[0].toUpperCase() || '';

/** The first line with this name, or undefined. @param {Block} block */
export const lineOf = (block, name) => block.lines.find((line) => nameOf(line) === name);

/** Puts new lines where the old ones with these names were. @param {Block} block @param {string[]} names @param {string[]} lines */
export function replaceLines(block, names, lines) {
  const at = block.lines.findIndex((line) => names.includes(nameOf(line)));
  const rest = block.lines.filter((line) => !names.includes(nameOf(line)));
  rest.splice(at === -1 ? rest.length : at, 0, ...lines);
  block.lines = rest;
}

/** Text of a person in one value. No line can be added through it. */
export const escapeText = (value) => String(value).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').toWellFormed().replace(/[\;,]/g, '\\$&').replace(/\n/g, '\\n');

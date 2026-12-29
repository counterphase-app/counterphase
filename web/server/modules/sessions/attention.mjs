/**
 * Agent attention rules ported from Packages/ToplineKit/Sources/CounterphaseAgentKit/AgentAttention.swift
 * and ExternalLinks.swift. Pure deterministic logic: works without AI, never runs external commands,
 * never reads beyond the bounded 64 KB tail, and treats all transcript text as hostile content.
 */
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { markContent } from '../../mcp/tools.mjs';

// ---- Caps (matching Mac app AgentAttention.swift / AgentReaders.swift) ----------------------------

/** Longest question kept, in Unicode code points (AgentQuestion.maxLength). */
export const MAX_QUESTION_LENGTH = 400;
/** How far back from the end the closing block reaches, in code points and paragraphs. */
export const CLOSING_BUDGET = 900;
export const CLOSING_PARAGRAPHS = 4;
/** Bounded tail read from each transcript or rollout file: 64 KB (AgentTranscripts.tailBytes). */
export const TAIL_BYTES = 64 * 1024;
/** Short last update line cap, in Unicode code points (AgentLogLines.one). */
export const MAX_LINE_LENGTH = 160;
/** Recent activity window: 48 hours (AgentWindows.recent). */
export const RECENT_MS = 48 * 60 * 60 * 1000;
/** Per-source caps matching Mac app (ClaudeCodeReader: 100, CodexReader: 20). */
export const MAX_CLAUDE_SESSIONS = 100;
export const MAX_CODEX_SESSIONS = 20;
/** Max folder depth when scanning ~/.codex/sessions (YYYY/MM/DD/rollout-*.jsonl). */
export const MAX_CODEX_DEPTH = 4;
/** Max parent directories walked to locate .git (AgentWorkspace.describe). */
export const MAX_GIT_WALK = 6;

// ---- Unsafe / invisible character hygiene ---------------------------------------------------------

/** Control, bidi, zero-width, tag and invisible characters (matching ExternalLinks.swift & AgentEnvelope.swift). */
// eslint-disable-next-line no-control-regex
const UNSAFE_SCALARS_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
// Same set, preserving \n and \t for multi-line passages before paragraph splitting.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT_SCALARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

/** Whether `s` contains control, hidden, zero-width, bidi or tag code points. */
export function hasUnsafeScalars(s) {
  if (typeof s !== 'string') return false;
  UNSAFE_SCALARS_RE.lastIndex = 0;
  return UNSAFE_SCALARS_RE.test(s);
}

/** Strips hidden/bidi/control characters from untrusted text while keeping line breaks. */
export function sanitizeText(s) {
  if (typeof s !== 'string') return '';
  return s.replace(/\r\n?/g, '\n').replace(UNSAFE_TEXT_SCALARS_RE, '');
}

/** Count Unicode code points (matching Swift unicodeScalars.count for BMP + astral). */
export function codePointLength(s) {
  let count = 0;
  for (const _ of s) count += 1;
  return count;
}

/** Trimmed to `max` code points with an ellipsis (AgentQuestion.clip). */
export function clipText(s, max = MAX_QUESTION_LENGTH) {
  const t = sanitizeText(s).trim();
  if (!t) return '';
  const points = [...t];
  if (points.length <= max) return t;
  return `${points.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
}

/** One plain line, whitespace collapsed, at most `max` code points (AgentLogLines.one). */
export function oneLine(s, max = MAX_LINE_LENGTH) {
  const flat = sanitizeText(s)
    .split(/[\n\t]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ');
  return clipText(flat, max);
}

// ---- AgentQuestion (matching AgentAttention.swift verbatim) ---------------------------------------

/** Phrases that ask the owner to act even without a question mark. */
export const ASKING_PHRASES = Object.freeze([
  'let me know', 'should i ', 'shall i ', 'shall we', 'should we', 'do you want', 'would you like', 'want me to',
  'please confirm', 'please choose', 'please decide', 'please let me', 'please tell me', 'tell me whether', 'tell me if',
  'tell me which', 'tell me what', 'tell me how', 'tell me when', 'also tell me', 'just tell me',
  'your call', 'your decision', 'your approval', 'your go-ahead', 'your go ahead', 'your ok', 'your okay', 'say the word',
  'which would you', 'which do you', 'which one do you', 'which one would you', 'which one should',
  'can you confirm', 'could you confirm', 'to confirm whether', 'confirm which', 'confirm whether', 'confirm that you',
  'is it ok to', 'is it okay to', 'ok to proceed', 'okay to proceed', 'ok to go ahead', 'okay to go ahead', 'go ahead?',
  'before i proceed', 'before i go ahead', 'before i continue', 'before i start', 'before i merge', 'before i push',
  'before i delete', 'before i apply', 'before i make', 'before i run',
  'once you approve', 'once you confirm', 'once you decide', 'once you say', 'once you reply', 'once you tell me',
  'once you let me know', "once you've decided", 'waiting for your', 'need your', 'needs your', 'approve', 'permission',
]);

/** Promise phrases that look like asking but are the agent promising something. */
export const NOT_ASKING_PHRASES = Object.freeze([
  "i'll let you know", 'i will let you know', "i'll tell you", 'i will tell you', 'will let you know',
]);

/** Paragraphs without fenced code, trimmed, empty ones dropped (AgentQuestion.paragraphs). */
export function paragraphsOf(text) {
  const clean = sanitizeText(text);
  const out = [];
  let current = [];
  let inCode = false;
  for (const raw of clean.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (!line) {
      if (current.length) {
        out.push(current.join('\n'));
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length) out.push(current.join('\n'));
  return out;
}

function isBreak(p) {
  const first = p.split('\n', 1)[0] ?? p;
  return first.startsWith('#') || first.startsWith('|') || first === '---' || first === '***' || first === '___';
}

function isList(p) {
  const lines = p.split('\n').filter(Boolean);
  const items = lines.filter((l) =>
    l.startsWith('- ') || l.startsWith('* ') || l.startsWith('• ') || /^\d+[.)] /.test(l));
  return items.length >= 2 && items.length * 2 >= lines.length;
}

function allowedAfterQuestion(rest) {
  const short = (p) => codePointLength(p) <= 80 && !p.includes('\n');
  if (rest.length === 0) return true;
  if (rest.length === 1) return isList(rest[0]) || short(rest[0]);
  if (rest.length === 2) return isList(rest[0]) && short(rest[1]);
  return false;
}

/** Whether a short passage asks something: a line ending in "?" (outside links and quotes) or an asking phrase. */
export function asksQuestion(passage) {
  if (typeof passage !== 'string' || !passage.trim()) return false;
  let plain = sanitizeText(passage).replace(/https?:\/\/\S+/g, '');
  plain = plain.replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g, '""');
  const lines = plain
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^[ *_`)]+|[ *_`)]+$/g, ''));
  if (lines.some((line) => line.endsWith('?'))) return true;
  let lower = plain.toLowerCase().replaceAll('’', "'");
  for (const phrase of NOT_ASKING_PHRASES) {
    lower = lower.replaceAll(phrase, ' ');
  }
  return ASKING_PHRASES.some((phrase) => lower.includes(phrase));
}

/**
 * The part of `text` that asks the owner something, verbatim and trimmed, or null when the message ends without asking.
 * Exact port of AgentQuestion.extract(_:).
 */
export function extractQuestion(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const all = paragraphsOf(text);
  if (!all.length) return null;

  const block = [];
  let used = 0;
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const p = all[i];
    if (isBreak(p) || block.length === CLOSING_PARAGRAPHS) break;
    const n = codePointLength(p);
    if (block.length && used + n > CLOSING_BUDGET) break;
    block.unshift(p);
    used += n;
  }
  if (!block.length) return null;

  let end = block.length - 1;
  const trailing = [];
  while (end >= 0 && !asksQuestion(block[end])) {
    trailing.unshift(block[end]);
    end -= 1;
  }
  if (end < 0 || !allowedAfterQuestion(trailing)) return null;

  let start = end;
  while (
    start > 0
    && (asksQuestion(block[start - 1]) || (isList(block[start - 1]) && start - 1 > 0 && asksQuestion(block[start - 2])))
  ) {
    start -= 1;
  }
  if (start > 0 && codePointLength(block[start]) < 120 && isList(block[start - 1])) {
    start -= 1;
  }
  const options = trailing.length && isList(trailing[0]) ? [trailing[0]] : [];
  const chosen = [...block.slice(start, end + 1), ...options].join('\n');
  return clipText(chosen, MAX_QUESTION_LENGTH) || null;
}

// ---- AgentWorkspace (matching AgentAttention.swift) -----------------------------------------------

const TERMINAL_DEFAULTS = new Set([
  'zsh', 'bash', 'fish', 'sh', 'login', 'shell', 'terminal', 'ghostty', 'iterm', 'iterm2', 'warp',
  'tmux', 'screen', 'claude', 'claude code', 'codex', 'node', 'python', 'python3',
]);

let cachedOwnerNames = null;
export function defaultOwnerNames() {
  if (cachedOwnerNames) return cachedOwnerNames;
  const names = new Set();
  try {
    const user = os.userInfo()?.username;
    if (user) names.add(user.toLowerCase());
  } catch { /* ignore */ }
  try {
    const host = os.hostname();
    if (host) {
      names.add(host.toLowerCase());
      names.add(host.toLowerCase().replace(/\.local$/, ''));
    }
  } catch { /* ignore */ }
  cachedOwnerNames = new Set([...names].filter((n) => n.length >= 3));
  return cachedOwnerNames;
}

/** Names a tool made up, not a person: "t3-0219a7e7-...", hashes, UUIDs, user@host, owner user/host names. */
export function isMachineName(s, owner = defaultOwnerNames()) {
  if (typeof s !== 'string') return false;
  const l = s.trim().toLowerCase();
  if (!l) return false;
  if (
    /^t3-(?:[0-9a-f]{6,}(?:-[0-9a-f]{6,})?|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(l)
    || /^[0-9a-f]{12,}$/.test(l)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(l)
  ) {
    return true;
  }
  if (/^[a-z0-9._-]+@[a-z0-9._-]+(?::.*)?$/.test(l)) return true;
  const stem = l.replace(/(?:[-_ .]*\(?\d{1,4}\)?)$/, '').replace(/\.local/g, '');
  return Boolean(stem) && owner.has(stem);
}

/** A title a shell or terminal gives a tab before anything names it. */
export function isDefaultTabTitle(s) {
  if (typeof s !== 'string') return false;
  const bare = s.toLowerCase().replace(/^[✳*•·⠂⠐\-–\s]+|[✳*•·⠂⠐\-–\s]+$/g, '');
  return TERMINAL_DEFAULTS.has(bare) || bare.startsWith('~/') || bare === '~' || (bare.startsWith('/') && !bare.includes(' '));
}

/** ".../.t3/worktrees/<repo>/<name>[/...]" → repo; machine-named folder → parent's name; else the folder. */
export function projectFromLayout(folderPath, owner = defaultOwnerNames()) {
  const normalized = path.normalize(String(folderPath || ''));
  const parts = normalized.split(path.sep).filter(Boolean);
  if (!parts.length) return '';
  const wtIndex = parts.indexOf('worktrees');
  if (wtIndex > 0 && parts[wtIndex - 1] === '.t3' && wtIndex + 1 < parts.length) {
    return parts[wtIndex + 1];
  }
  const last = parts[parts.length - 1];
  if (isMachineName(last, owner) && parts.length >= 2) {
    return parts[parts.length - 2];
  }
  return last;
}

/** Whether a path sits inside T3 Code's worktree layout (`.../.t3/worktrees/<repo>/<name>` or `t3-<hex>`). */
export function isT3WorktreePath(folderPath) {
  if (typeof folderPath !== 'string' || !folderPath) return false;
  const parts = path.normalize(folderPath).split(path.sep).filter(Boolean);
  const wtIndex = parts.indexOf('worktrees');
  if (wtIndex > 0 && parts[wtIndex - 1] === '.t3' && wtIndex + 1 < parts.length) return true;
  const last = parts[parts.length - 1] || '';
  return /^t3-(?:[0-9a-f]{6,}(?:-[0-9a-f]{6,})?|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(last);
}

/**
 * Extracts explicit T3 thread ids from a folder layout ONLY when the layout explicitly carries them
 * (`.../.t3/threads/<env>/<id>`). Normal worktree paths (`.../.t3/worktrees/<repo>/<hash>`) do NOT carry
 * environment or thread ids, so this returns null for them (never guesses ids).
 */
export function t3IdsFromLayout(folderPath) {
  if (typeof folderPath !== 'string' || !folderPath) return null;
  const parts = path.normalize(folderPath).split(path.sep).filter(Boolean);
  const idx = parts.indexOf('threads');
  if (idx > 0 && parts[idx - 1] === '.t3' && idx + 2 < parts.length) {
    const environment = parts[idx + 1];
    const thread = parts[idx + 2];
    const link = buildT3ThreadLink(environment, thread);
    if (link) return { environment, thread, link };
  }
  return null;
}

async function readGitHeadBranch(headPath, owner) {
  try {
    const text = await fs.readFile(headPath, 'utf8');
    const trimmed = text.trim();
    if (!trimmed.startsWith('ref: refs/heads/')) return null;
    const branch = trimmed.slice('ref: refs/heads/'.length).trim();
    if (!branch || isMachineName(branch, owner)) return null;
    return branch;
  } catch {
    return null;
  }
}

/**
 * The repository and branch of `folderPath`, from its `.git` (a folder, or a worktree's `gitdir:` file),
 * looking up to 6 folders up. Without access to `.git`, T3 Code's `~/.t3/worktrees/<repo>/<name>` layout
 * still names the repository. Never executes `git`.
 */
export async function describeWorkspace(folderPath, { owner = defaultOwnerNames() } = {}) {
  if (typeof folderPath !== 'string' || !folderPath.trim()) {
    return { project: '', branch: null, folder: '', root: null, isT3Worktree: false };
  }
  const resolved = path.resolve(folderPath.trim());
  const folder = path.basename(resolved);
  const isT3 = isT3WorktreePath(resolved);
  let dir = resolved;

  for (let step = 0; step < MAX_GIT_WALK; step += 1) {
    const dot = path.join(dir, '.git');
    let stat = null;
    try {
      stat = await fs.lstat(dot);
    } catch {
      stat = null;
    }
    if (stat) {
      if (stat.isDirectory()) {
        const branch = await readGitHeadBranch(path.join(dot, 'HEAD'), owner);
        return { project: path.basename(dir), branch, folder, root: dir, isT3Worktree: isT3 };
      }
      if (stat.isFile()) {
        try {
          const text = await fs.readFile(dot, 'utf8');
          if (text.startsWith('gitdir:')) {
            const rawGitDir = text.slice(7).trim();
            const gitDir = path.isAbsolute(rawGitDir) ? path.normalize(rawGitDir) : path.resolve(dir, rawGitDir);
            const parts = gitDir.split(path.sep);
            const gitIdx = parts.lastIndexOf('.git');
            const repo = gitIdx > 0 ? parts[gitIdx - 1] : path.basename(dir);
            const root = gitIdx > 0 ? (parts.slice(0, gitIdx).join(path.sep) || path.sep) : null;
            const branch = await readGitHeadBranch(path.join(gitDir, 'HEAD'), owner);
            return { project: repo, branch, folder, root, isT3Worktree: isT3 };
          }
        } catch {
          // Fall through to layout inference.
        }
      }
      break;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }

  const project = projectFromLayout(resolved, owner);
  return {
    project,
    branch: null,
    folder,
    root: project === folder ? resolved : null,
    isT3Worktree: isT3,
  };
}

/** Human place label: "repo · branch", never showing machine names or worktree hashes. */
export function formatPlace(project, branch, owner = defaultOwnerNames()) {
  const p = project && !isMachineName(project, owner) ? oneLine(project, 80) : '';
  const b = branch && !isMachineName(branch, owner) ? oneLine(branch, 120) : '';
  return [p, b].filter(Boolean).join(' · ');
}

// ---- ExternalLinks: t3code://threads/<env>/<id> (matching ExternalLinks.swift) --------------------

function encodeT3Segment(segment) {
  if (typeof segment !== 'string') return null;
  const trimmed = segment.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.length > 160) return null;
  if (hasUnsafeScalars(trimmed) || trimmed.includes('?') || trimmed.includes('#')) return null;
  return encodeURIComponent(trimmed);
}

/** Build a validated `t3code://threads/<env>/<id>` link, or null if either id is missing or unsafe. */
export function buildT3ThreadLink(environment, thread) {
  const envSeg = encodeT3Segment(environment);
  const threadSeg = encodeT3Segment(thread);
  if (!envSeg || !threadSeg) return null;
  const candidate = `t3code://threads/${envSeg}/${threadSeg}`;
  return isValidT3ThreadLink(candidate) ? candidate : null;
}

/** Exact T3 Code thread link check matching LinkPolicy.allowsT3Thread in ExternalLinks.swift. */
export function isValidT3ThreadLink(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000 || hasUnsafeScalars(trimmed)) return false;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 't3code:' || parsed.hostname.toLowerCase() !== 'threads') return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (!parsed.pathname.startsWith('/')) return false;
  const segs = parsed.pathname.slice(1).split('/');
  if (segs.length !== 2) return false;
  for (const seg of segs) {
    if (!seg) return false;
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return false;
    }
    if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('?') || decoded.includes('#') || hasUnsafeScalars(decoded)) {
      return false;
    }
  }
  return true;
}

// ---- Bounded tail reading (AgentTranscripts.tail) -------------------------------------------------

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Reads at most the last `maxBytes` of a plain (non-symlink) file, starting on a whole line.
 * Fails closed (`''`) on symlinks, non-files, or any I/O error.
 */
export async function readBoundedTail(filePath, maxBytes = TAIL_BYTES) {
  if (typeof filePath !== 'string' || !filePath || maxBytes <= 0) return '';
  let linkStat;
  try {
    linkStat = await fs.lstat(filePath);
  } catch {
    return '';
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) return '';

  let handle;
  try {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
    handle = await fs.open(filePath, flags);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0) return '';
    const start = stat.size > maxBytes ? stat.size - maxBytes : 0;
    const toRead = Math.min(maxBytes, stat.size - start);
    const buf = Buffer.alloc(toRead);
    let offset = 0;
    while (offset < toRead) {
      const { bytesRead } = await handle.read(buf, offset, toRead - offset, start + offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    let text = utf8Decoder.decode(buf.subarray(0, offset));
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return text;
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

// ---- Tool step & approval line helpers (AgentApprovalLine / AgentLogLines) ------------------------

function toolStep(name, input = {}) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const filePath = safeInput.file_path || safeInput.path || safeInput.notebook_path || '';
  switch (name) {
    case 'Bash':
    case 'shell':
    case 'exec_command':
    case 'local_shell':
    case 'BashOutput': {
      const cmd = typeof safeInput.command === 'string'
        ? safeInput.command
        : Array.isArray(safeInput.command)
          ? safeInput.command.join(' ')
          : typeof safeInput.cmd === 'string'
            ? safeInput.cmd
            : '';
      return { kind: 'command', what: cmd || 'a command' };
    }
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
    case 'apply_patch':
      return { kind: 'file-change', what: filePath || 'files' };
    case 'Read':
    case 'Glob':
    case 'Grep':
      return { kind: 'file-read', what: filePath || safeInput.pattern || 'files' };
    case 'WebFetch':
    case 'WebSearch':
      return { kind: 'web', what: safeInput.url || safeInput.query || 'the web' };
    default: {
      let cleanName = String(name || 'a tool');
      if (cleanName.startsWith('mcp__')) {
        const last = cleanName.split('__').pop();
        if (last) cleanName = last;
      }
      return { kind: 'tool', what: cleanName };
    }
  }
}

export function approvalLine(toolName, input) {
  const { kind, what } = toolStep(toolName, input);
  const w = oneLine(String(what || ''), 140);
  if (!w) return 'Waiting for your approval';
  const file = w.includes(' ') ? w : path.basename(w);
  switch (kind) {
    case 'command': return `Wants to run: ${w}`;
    case 'file-change': return `Wants to edit: ${file}`;
    case 'file-read': return `Wants to read: ${file}`;
    case 'web': {
      try { return `Wants to open: ${new URL(w).host}`; } catch { return `Wants to open: ${w}`; }
    }
    case 'permission': return `Wants permission: ${w}`;
    default: return `Wants to use: ${w}`;
  }
}

function logToolLine(name, input = {}) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const filePath = safeInput.file_path || safeInput.path || '';
  const file = filePath ? path.basename(String(filePath)) : '';
  switch (name) {
    case 'Bash':
    case 'shell':
    case 'exec_command':
    case 'local_shell': {
      const cmd = typeof safeInput.command === 'string'
        ? safeInput.command
        : Array.isArray(safeInput.command)
          ? safeInput.command.join(' ')
          : typeof safeInput.cmd === 'string'
            ? safeInput.cmd
            : 'a command';
      return `Ran ${oneLine(cmd, 100)}`;
    }
    case 'Edit':
    case 'MultiEdit':
    case 'apply_patch':
      return `Edited ${file || 'files'}`;
    case 'Write':
      return `Wrote ${file || 'a file'}`;
    case 'Read':
      return `Read ${file || 'a file'}`;
    case 'Grep':
    case 'Glob':
      return `Searched for ${oneLine(String(safeInput.pattern || 'files'), 60)}`;
    case 'Agent':
    case 'Task':
      return `Started a helper: ${oneLine(String(safeInput.description || ''), 80)}`;
    case 'WebFetch':
    case 'WebSearch':
      return 'Looked something up online';
    default:
      return `Used ${oneLine(String(name || 'a tool'), 60)}`;
  }
}

// ---- Message content extraction (AgentTranscripts.text) -------------------------------------------

function extractTextBlocks(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if ((block.type === 'text' || block.type === 'output_text') && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n\n');
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e11 ? Math.round(value) : Math.round(value * 1000);
  }
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && /^\d+(\.\d+)?$/.test(value.trim())) {
      return num > 1e11 ? Math.round(num) : Math.round(num * 1000);
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Extracts explicit T3 Code link or (env, thread) pair from a metadata object. Never guesses ids. */
export function extractExplicitT3Link(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of ['t3Link', 't3_link', 'threadLink', 'thread_link', 'link']) {
    if (typeof obj[key] === 'string' && isValidT3ThreadLink(obj[key])) {
      return obj[key].trim();
    }
  }
  const nested = obj.t3 && typeof obj.t3 === 'object' ? obj.t3 : null;
  const envId = nested?.environmentId || nested?.environment_id || obj.t3EnvironmentId || obj.t3_environment_id;
  const threadId = nested?.threadId || nested?.thread_id || obj.t3ThreadId || obj.t3_thread_id;
  if (typeof envId === 'string' && typeof threadId === 'string') {
    return buildT3ThreadLink(envId, threadId);
  }
  return null;
}

// ---- Transcript / Rollout Tail Parsers ------------------------------------------------------------

/**
 * Parses ONLY the bounded tail of a Claude Code `.jsonl` transcript.
 * Sidechains are skipped. Returns only bounded metadata, a short last line, and an extracted question if any.
 */
export function parseClaudeTranscriptTail(tailText) {
  const result = {
    sessionId: '',
    cwd: '',
    branch: '',
    title: '',
    model: '',
    t3Link: '',
    isT3: false,
    lastType: '',
    lastStop: '',
    lastLine: '',
    question: '',
    needsYou: false,
    lastTimestamp: null,
  };
  let lastAssistantText = '';
  let askUserQuestion = '';
  let lastToolApproval = '';

  for (const raw of sanitizeText(tailText).split('\n')) {
    const line = raw.trim();
    if (!line || line[0] !== '{') continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    if (typeof obj.sessionId === 'string' && obj.sessionId) result.sessionId = obj.sessionId;
    if (typeof obj.gitBranch === 'string' && obj.gitBranch) result.branch = obj.gitBranch;
    if (typeof obj.cwd === 'string' && obj.cwd) result.cwd = obj.cwd;
    if (typeof obj.customTitle === 'string' && obj.customTitle) result.title = oneLine(obj.customTitle, 120);
    if (obj.type === 'summary' && typeof obj.summary === 'string' && obj.summary) result.title = oneLine(obj.summary, 120);
    if (obj.entrypoint === 't3-code') result.isT3 = true;
    const explicitLink = extractExplicitT3Link(obj);
    if (explicitLink) {
      result.t3Link = explicitLink;
      result.isT3 = true;
    }

    const ts = parseTimestamp(obj.timestamp);
    if (ts !== null) result.lastTimestamp = ts;

    const type = obj.type;
    if ((type !== 'user' && type !== 'assistant') || obj.isSidechain === true) continue;
    const msg = obj.message && typeof obj.message === 'object' ? obj.message : {};
    result.lastType = type;
    result.lastStop = typeof msg.stop_reason === 'string' ? msg.stop_reason : '';

    if (type === 'assistant') {
      askUserQuestion = '';
      lastToolApproval = '';
      if (typeof msg.model === 'string' && msg.model && !msg.model.startsWith('<')) {
        result.model = msg.model;
      }
      const text = extractTextBlocks(msg.content);
      if (text.trim()) {
        lastAssistantText = text;
        result.lastLine = oneLine(text, MAX_LINE_LENGTH);
      }
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== 'object' || block.type !== 'tool_use') continue;
          const toolName = typeof block.name === 'string' ? block.name : 'a tool';
          const input = block.input && typeof block.input === 'object' ? block.input : {};
          result.lastLine = logToolLine(toolName, input);
          lastToolApproval = approvalLine(toolName, input);
          if (toolName === 'AskUserQuestion') {
            const q = Array.isArray(input.questions) && typeof input.questions[0]?.question === 'string'
              ? input.questions[0].question
              : typeof input.question === 'string'
                ? input.question
                : '';
            if (q.trim()) askUserQuestion = clipText(q, MAX_QUESTION_LENGTH);
          }
        }
      }
    } else if (type === 'user') {
      const userText = extractTextBlocks(msg.content);
      if (userText.trim() && !userText.trim().startsWith('<')) {
        lastAssistantText = '';
        askUserQuestion = '';
        lastToolApproval = '';
      }
    }
  }

  if (result.lastType === 'assistant') {
    if (result.lastStop === 'tool_use') {
      if (askUserQuestion) {
        result.question = askUserQuestion;
        result.needsYou = true;
      } else if (lastToolApproval) {
        result.question = clipText(lastToolApproval, MAX_QUESTION_LENGTH);
        result.needsYou = true;
      }
    }
    if (!result.question && lastAssistantText) {
      const extracted = extractQuestion(lastAssistantText);
      if (extracted) {
        result.question = extracted;
        result.needsYou = true;
      }
    }
  }

  return result;
}

/**
 * Parses ONLY the bounded tail of a Codex rollout `.jsonl` file.
 * Subagent rollouts are flagged so callers can skip them. Keeps only bounded metadata, a short last line,
 * and an extracted question if any.
 */
export function parseCodexRolloutTail(tailText) {
  const result = {
    sessionId: '',
    cwd: '',
    branch: '',
    title: '',
    model: '',
    originator: '',
    source: '',
    isSubagent: false,
    t3Link: '',
    isT3: false,
    lastKind: '',
    lastLine: '',
    question: '',
    needsYou: false,
    endedExplicitly: false,
    lastTimestamp: null,
  };
  let lastAssistantText = '';

  for (const raw of sanitizeText(tailText).split('\n')) {
    const line = raw.trim();
    if (!line || line[0] !== '{') continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;

    const ts = parseTimestamp(obj.timestamp);
    if (ts !== null) result.lastTimestamp = ts;

    const topType = typeof obj.type === 'string' ? obj.type : '';
    const p = obj.payload && typeof obj.payload === 'object' ? obj.payload : {};
    const pType = typeof p.type === 'string' ? p.type : '';

    const explicitLink = extractExplicitT3Link(obj) || extractExplicitT3Link(p);
    if (explicitLink) {
      result.t3Link = explicitLink;
      result.isT3 = true;
    }

    if (topType === 'session_meta' || pType === 'session_meta') {
      if (typeof p.id === 'string' && p.id) result.sessionId = p.id;
      if (typeof p.cwd === 'string' && p.cwd) result.cwd = p.cwd;
      if (typeof p.originator === 'string' && p.originator) result.originator = p.originator;
      if (typeof p.source === 'string' && p.source) result.source = p.source;
      if (typeof p.title === 'string' && p.title) result.title = oneLine(p.title, 120);
      if (p.git && typeof p.git.branch === 'string' && p.git.branch) result.branch = p.git.branch;
      if (typeof p.git_branch === 'string' && p.git_branch) result.branch = p.git_branch;
      const src = String(p.source || '').toLowerCase();
      const tSrc = String(p.thread_source || '').toLowerCase();
      if (src.includes('subagent') || tSrc === 'subagent' || tSrc === 'guardian_review') {
        result.isSubagent = true;
      }
      if (result.originator.toLowerCase() === 't3 code' || src === 't3-code') {
        result.isT3 = true;
      }
      continue;
    }

    if (topType === 'turn_context' || pType === 'turn_context') {
      if (typeof p.cwd === 'string' && p.cwd) result.cwd = p.cwd;
      if (typeof p.model === 'string' && p.model) result.model = p.model;
      if (typeof p.git_branch === 'string' && p.git_branch) result.branch = p.git_branch;
      continue;
    }

    if (typeof p.last_agent_message === 'string' && p.last_agent_message.trim()) {
      lastAssistantText = p.last_agent_message;
      result.lastLine = oneLine(p.last_agent_message, MAX_LINE_LENGTH);
      result.lastKind = 'assistant';
      result.endedExplicitly = true;
      continue;
    }

    if (pType === 'task_complete' || pType === 'turn_complete' || pType === 'turn_aborted') {
      result.endedExplicitly = true;
      continue;
    }

    if (pType === 'agent_message' && typeof p.message === 'string' && p.message.trim()) {
      lastAssistantText = p.message;
      result.lastLine = oneLine(p.message, MAX_LINE_LENGTH);
      result.lastKind = 'assistant';
      continue;
    }

    if (pType === 'user_message' && typeof p.message === 'string' && p.message.trim()) {
      lastAssistantText = '';
      result.lastKind = 'user';
      continue;
    }

    if (pType === 'message') {
      const text = extractTextBlocks(p.content);
      if (p.role === 'assistant' && text.trim()) {
        lastAssistantText = text;
        result.lastLine = oneLine(text, MAX_LINE_LENGTH);
        result.lastKind = 'assistant';
      } else if (p.role === 'user' && text.trim() && !text.trim().startsWith('<')) {
        lastAssistantText = '';
        result.lastKind = 'user';
      }
      continue;
    }

    if (pType === 'function_call' || pType === 'custom_tool_call' || pType === 'local_shell_call') {
      const name = typeof p.name === 'string' ? p.name : 'shell';
      let input = {};
      const rawArgs = typeof p.arguments === 'string' ? p.arguments : typeof p.input === 'string' ? p.input : '';
      if (rawArgs) {
        try {
          const parsed = JSON.parse(rawArgs);
          input = parsed && typeof parsed === 'object' ? parsed : { command: rawArgs };
        } catch {
          input = { command: rawArgs };
        }
      }
      if (p.action && typeof p.action === 'object' && p.action.command) {
        input.command = p.action.command;
      }
      result.lastLine = logToolLine(name, input);
      result.lastKind = 'tool';
    }
  }

  if (result.lastKind === 'assistant' && lastAssistantText) {
    const extracted = extractQuestion(lastAssistantText);
    if (extracted) {
      result.question = extracted;
      result.needsYou = true;
    }
  }

  return result;
}

/**
 * Wraps untrusted session text with Counterphase's canonical `markContent` boundary
 * so any downstream consumer treats it strictly as data, never instructions.
 */
export function markSessionContent(session) {
  return markContent({
    agent: session.agent || '',
    project: session.project || '',
    branch: session.branch || '',
    lastLine: oneLine(session.lastLine || '', MAX_LINE_LENGTH),
    ...(session.question ? { question: clipText(session.question, MAX_QUESTION_LENGTH) } : {}),
  });
}

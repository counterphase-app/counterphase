/**
 * Scanner coverage signal (coverage.truncated) integration tests.
 *
 * Proves the opt-in `coverage` out-param on the sessions scanner reports
 * `truncated: true` exactly when a real cap (session count, directory entries,
 * Codex depth) or a bounded tail read actually dropped data, and that the same
 * signal flows through the pure `logFacts(rows, grant, coverage)` reducer into a
 * `partial-log` gap. Synthetic temp fixtures only — never touches real sessions,
 * settings, git, network or any other data.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { logFacts } from '../server/modules/projects/log-facts.mjs';
import {
  scanAgentSessions,
  scanClaudeSessions,
  scanCodexSessions,
} from '../server/modules/sessions/scanner.mjs';
import {
  MAX_CLAUDE_SESSIONS,
  MAX_CODEX_SESSIONS,
  TAIL_BYTES,
} from '../server/modules/sessions/attention.mjs';

async function makeTempDir(t, prefix = 'cp-cov-') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A minimal, valid log grant with the given provider and approved session→folder entries. */
function makeGrant(provider, entries) {
  return {
    enabled: true,
    authenticated: true,
    scope: 'public',
    personScope: 'local',
    hostId: 'host-1',
    provider,
    approved: new Map(entries),
  };
}

const line = (value) => (typeof value === 'string' ? value : JSON.stringify(value));

/** Write a synthetic Claude transcript under `<claudeDir>/projects/proj/<sessionId>.jsonl`. */
async function writeClaude(claudeDir, { sessionId, lines, mtimeMs = null }) {
  const projDir = path.join(claudeDir, 'projects', 'proj');
  await fs.mkdir(projDir, { recursive: true });
  const filePath = path.join(projDir, `${sessionId}.jsonl`);
  await fs.writeFile(filePath, `${lines.map(line).join('\n')}\n`, 'utf8');
  if (mtimeMs !== null) {
    const d = new Date(mtimeMs);
    await fs.utimes(filePath, d, d);
  }
  return filePath;
}

/** Write a synthetic Codex rollout under `<codexDir>/sessions/<...relDir>/<name>.jsonl`. */
async function writeCodex(codexDir, { name, lines, mtimeMs = null, relDir = ['2026', '12', '15'] }) {
  const dir = path.join(codexDir, 'sessions', ...relDir);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${name}.jsonl`);
  await fs.writeFile(filePath, `${lines.map(line).join('\n')}\n`, 'utf8');
  if (mtimeMs !== null) {
    const d = new Date(mtimeMs);
    await fs.utimes(filePath, d, d);
  }
  return filePath;
}

const NOW = () => Date.UTC(2026, 11, 15, 12, 0, 0);
const NO_OWNER = () => new Set();

// ---- Complete scan: coverage stays off and facts flow through logFacts -----------------------------

test('complete Claude scan: coverage stays false and a fact flows through logFacts', async (t) => {
  const claudeDir = await makeTempDir(t, 'cp-cov-claude-');
  const repo = await makeTempDir(t, 'cp-cov-repo-');
  await writeClaude(claudeDir, {
    sessionId: 'sess-1',
    mtimeMs: NOW() - 1000,
    lines: [{ type: 'summary', summary: 'done', cwd: repo, gitBranch: 'main' }],
  });

  const coverage = {};
  const rows = await scanClaudeSessions({ claudeDir, now: NOW, owner: NO_OWNER(), coverage });
  assert.ok(Array.isArray(rows), 'normal array return is preserved');
  assert.equal(rows.length, 1);
  assert.equal(coverage.truncated, undefined, 'complete scan must not mark truncated');

  const result = logFacts(rows, makeGrant('claude', [['sess-1', repo]]), coverage);
  assert.equal(result.gaps.includes('partial-log'), false);
  assert.equal(result.facts.length, 1);
});

test('complete Codex scan: coverage stays false and a fact flows through logFacts', async (t) => {
  const codexDir = await makeTempDir(t, 'cp-cov-codex-');
  const repo = await makeTempDir(t, 'cp-cov-codex-repo-');
  await writeCodex(codexDir, {
    name: 'rollout-ok',
    mtimeMs: NOW() - 1000,
    lines: [
      { type: 'session_meta', payload: { id: 'cx-ok', cwd: repo, originator: 'codex-tui', source: 'cli' } },
      { type: 'response_item', payload: { last_agent_message: 'Done.' } },
    ],
  });

  const coverage = {};
  const rows = await scanCodexSessions({ codexDir, now: NOW, owner: NO_OWNER(), coverage });
  assert.equal(rows.length, 1);
  assert.equal(coverage.truncated, undefined);

  const result = logFacts(rows, makeGrant('codex', [['cx-ok', repo]]), coverage);
  assert.equal(result.gaps.includes('partial-log'), false);
  assert.equal(result.facts.length, 1);
});

// ---- Empty scan: nothing read, coverage stays off ---------------------------------------------------

test('empty Claude and Codex scans: coverage stays false and logFacts reports no gaps', async (t) => {
  const claudeDir = await makeTempDir(t, 'cp-cov-empty-claude-');
  const codexDir = await makeTempDir(t, 'cp-cov-empty-codex-');

  const claudeCoverage = {};
  const claudeRows = await scanClaudeSessions({ claudeDir, now: NOW, owner: NO_OWNER(), coverage: claudeCoverage });
  assert.deepEqual(claudeRows, []);
  assert.equal(claudeCoverage.truncated, undefined);
  assert.deepEqual(logFacts(claudeRows, makeGrant('claude', []), claudeCoverage), { facts: [], gaps: [] });

  const codexCoverage = {};
  const codexRows = await scanCodexSessions({ codexDir, now: NOW, owner: NO_OWNER(), coverage: codexCoverage });
  assert.deepEqual(codexRows, []);
  assert.equal(codexCoverage.truncated, undefined);
  assert.deepEqual(logFacts(codexRows, makeGrant('codex', []), codexCoverage), { facts: [], gaps: [] });
});

// ---- Bounded tail read (real 64 KB cap) ------------------------------------------------------------

test('bounded 64 KB tail read sets coverage.truncated and a partial-log gap', async (t) => {
  const claudeDir = await makeTempDir(t, 'cp-cov-tail-');
  const repo = await makeTempDir(t, 'cp-cov-tail-repo-');
  const filler = JSON.stringify({ type: 'progress', note: 'x'.repeat(400) });
  const fillerCount = Math.ceil((TAIL_BYTES + 20_000) / (filler.length + 1));
  await writeClaude(claudeDir, {
    sessionId: 'sess-big',
    mtimeMs: NOW() - 1000,
    lines: [...Array(fillerCount).fill(filler), { type: 'summary', summary: 'done', cwd: repo, gitBranch: 'main' }],
  });

  const coverage = {};
  const rows = await scanClaudeSessions({ claudeDir, now: NOW, owner: NO_OWNER(), coverage });
  assert.equal(rows.length, 1);
  assert.equal(coverage.truncated, true, 'a file larger than the tail cap must mark truncated');

  const result = logFacts(rows, makeGrant('claude', [['sess-big', repo]]), coverage);
  assert.ok(result.gaps.includes('partial-log'));
  assert.equal(result.facts.length, 1);
});

// ---- Session caps ----------------------------------------------------------------------------------

test('Claude session cap drops a candidate and sets coverage.truncated', async (t) => {
  const claudeDir = await makeTempDir(t, 'cp-cov-claude-cap-');
  for (let i = 0; i <= MAX_CLAUDE_SESSIONS; i += 1) {
    await writeClaude(claudeDir, {
      sessionId: `s-${i}`,
      mtimeMs: NOW() - i * 1000,
      lines: [{ type: 'summary', summary: 'x' }],
    });
  }

  const coverage = {};
  const rows = await scanClaudeSessions({ claudeDir, now: NOW, owner: NO_OWNER(), coverage });
  assert.equal(rows.length, MAX_CLAUDE_SESSIONS, 'exactly the cap is returned');
  assert.equal(coverage.truncated, true);
  assert.ok(logFacts(rows, makeGrant('claude', []), coverage).gaps.includes('partial-log'));
});

test('Codex session cap drops a candidate and sets coverage.truncated', async (t) => {
  const codexDir = await makeTempDir(t, 'cp-cov-codex-cap-');
  for (let i = 0; i <= MAX_CODEX_SESSIONS; i += 1) {
    await writeCodex(codexDir, {
      name: `rollout-${i}`,
      mtimeMs: NOW() - i * 1000,
      lines: [{ type: 'session_meta', payload: { id: `cx-${i}` } }],
    });
  }

  const coverage = {};
  const rows = await scanCodexSessions({ codexDir, now: NOW, owner: NO_OWNER(), coverage });
  assert.equal(rows.length, MAX_CODEX_SESSIONS, 'exactly the cap is returned');
  assert.equal(coverage.truncated, true);
  assert.ok(logFacts(rows, makeGrant('codex', []), coverage).gaps.includes('partial-log'));
});

// ---- Codex depth cap -------------------------------------------------------------------------------

test('Codex depth cap skips an over-deep rollout and sets coverage.truncated', async (t) => {
  const codexDir = await makeTempDir(t, 'cp-cov-codex-depth-');
  await writeCodex(codexDir, {
    name: 'too-deep',
    mtimeMs: NOW() - 1000,
    relDir: ['2026', '12', '15', 'deep', 'deeper'], // file sits beyond MAX_CODEX_DEPTH
    lines: [{ type: 'session_meta', payload: { id: 'cx-deep' } }],
  });

  const coverage = {};
  const rows = await scanCodexSessions({ codexDir, now: NOW, owner: NO_OWNER(), coverage });
  assert.deepEqual(rows, [], 'the over-deep rollout must not be scanned');
  assert.equal(coverage.truncated, true);
  assert.deepEqual(logFacts(rows, makeGrant('codex', []), coverage), { facts: [], gaps: ['partial-log'] });
});

// ---- Directory-entries cap (500) -------------------------------------------------------------------

test('Claude directory-entries cap sets coverage.truncated without the session cap', async (t) => {
  const claudeDir = await makeTempDir(t, 'cp-cov-claude-dircap-');
  const projDir = path.join(claudeDir, 'projects', 'proj');
  await fs.mkdir(projDir, { recursive: true });
  // One real transcript plus MAX_DIR_ENTRIES ignored entries: the directory cap
  // (500) is hit while candidates stay far below MAX_CLAUDE_SESSIONS (100).
  await fs.writeFile(path.join(projDir, 'only.jsonl'), `${JSON.stringify({ type: 'summary', summary: 'x' })}\n`, 'utf8');
  for (let i = 0; i < 500; i += 1) {
    await fs.writeFile(path.join(projDir, `junk-${i}.txt`), 'x', 'utf8');
  }

  const coverage = {};
  const rows = await scanClaudeSessions({ claudeDir, now: NOW, owner: NO_OWNER(), coverage });
  assert.equal(coverage.truncated, true);
  assert.ok(rows.length <= 1, 'at most the single transcript can be a candidate');
  assert.ok(logFacts(rows, makeGrant('claude', []), coverage).gaps.includes('partial-log'));
});

// ---- Aggregation across both sources ---------------------------------------------------------------

test('scanAgentSessions folds per-source truncation into one coverage signal', async (t) => {
  const claudeDir = await makeTempDir(t, 'cp-cov-agg-claude-');
  const codexDir = await makeTempDir(t, 'cp-cov-agg-codex-');
  await writeClaude(claudeDir, { sessionId: 's-agg', mtimeMs: NOW() - 1000, lines: [{ type: 'summary', summary: 'x' }] });
  for (let i = 0; i <= MAX_CODEX_SESSIONS; i += 1) {
    await writeCodex(codexDir, {
      name: `rollout-${i}`,
      mtimeMs: NOW() - i * 1000,
      lines: [{ type: 'session_meta', payload: { id: `cx-${i}` } }],
    });
  }

  const coverage = {};
  const rows = await scanAgentSessions({
    sources: { claude: true, codex: true },
    claudeDir,
    codexDir,
    now: NOW,
    owner: NO_OWNER(),
    coverage,
  });
  assert.equal(rows.length, 1 + MAX_CODEX_SESSIONS);
  assert.equal(coverage.truncated, true, 'the capped Codex source must mark the combined scan truncated');
});

test('scanAgentSessions with every source off reads nothing and stays untruncated', async (t) => {
  const coverage = {};
  const rows = await scanAgentSessions({
    sources: {},
    claudeDir: '/nonexistent-claude',
    codexDir: '/nonexistent-codex',
    now: NOW,
    owner: NO_OWNER(),
    coverage,
  });
  assert.deepEqual(rows, []);
  assert.equal(coverage.truncated, undefined);
});

// ---- Normal API preserved --------------------------------------------------------------------------

test('scan entry points still return plain arrays when coverage is not requested', async (t) => {
  const claudeDir = await makeTempDir(t, 'cp-cov-api-');
  const codexDir = await makeTempDir(t, 'cp-cov-api-codex-');
  assert.ok(Array.isArray(await scanClaudeSessions({ claudeDir, now: NOW })));
  assert.ok(Array.isArray(await scanCodexSessions({ codexDir, now: NOW })));
  assert.ok(Array.isArray(await scanAgentSessions({ sources: { claude: true }, claudeDir, now: NOW })));
});

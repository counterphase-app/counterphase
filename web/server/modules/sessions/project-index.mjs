/** Person-only project metadata. Never read messages, prompts, or provider credentials. */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildT3ThreadLink } from './attention.mjs';

const LIMIT = 120;
const text = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 180) : '';
const key = value => createHash('sha256').update(value).digest('hex').slice(0, 24);

export function folderKey(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return '';
  const absolute = path.resolve(folder);
  return absolute === path.parse(absolute).root ? '' : key('folder:' + absolute);
}

export const threadKey = (source, id) => key(source + ':' + id);

function regular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || fs.realpathSync(file) !== file) throw new Error('Unsafe index path');
  return stat;
}

function openIndex(file) {
  regular(file);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try { regular(file + suffix); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=50');
    return db;
  } catch (err) { db.close(); throw err; }
}

function columns(db, table) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) throw new Error('Missing index');
  return new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
}

function t3Rows(db, dir) {
  const cols = columns(db, 'orchestration_v2_projection_threads');
  const projects = columns(db, 'projection_projects');
  const runTable = 'orchestration_v2_projection_runs';
  let runStatus = 'NULL';
  try {
    const runs = columns(db, runTable);
    if (['thread_id', 'status', 'ordinal'].every(column => runs.has(column))) {
      runStatus = `(SELECT r.status FROM ${runTable} r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1)`;
    }
  } catch { /* Older indexes may not have run metadata. */ }
  let env = '';
  try {
    const file = path.join(dir, 'environment-id');
    if (regular(file).size <= 256) env = fs.readFileSync(file, 'utf8').trim();
  } catch { /* Links are optional. */ }
  return db.prepare(`SELECT t.thread_id id, t.title, t.updated_at updated, p.title project, t.project_id workspace,
    ${projects.has('workspace_root') ? 'p.workspace_root' : 'NULL'} folder, ${runStatus} runStatus
    FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON t.project_id=p.project_id
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
    AND (t.project_id IS NULL OR t.project_id = '' OR p.project_id IS NOT NULL)
    ${projects.has('deleted_at') ? 'AND p.deleted_at IS NULL' : ''}
    ${cols.has('payload_json') ? "AND coalesce(json_extract(t.payload_json,'$.lineage.relationshipToParent'),'') != 'subagent'" : ''}
    ORDER BY t.updated_at DESC, t.thread_id LIMIT ?`).all(LIMIT + 1)
    .map(r => ({ ...r, at: Date.parse(r.updated), link: buildT3ThreadLink(env, r.id) || '' }));
}

function codexRows(db) {
  const cols = columns(db, 'threads');
  const updated = cols.has('updated_at_ms') ? 'updated_at_ms' : 'updated_at * 1000';
  return db.prepare(`SELECT id, title, cwd workspace, ${updated} AS at FROM threads
    WHERE archived=0 ${cols.has('source') ? "AND coalesce(source,'') NOT LIKE '%subagent%'" : ''}
    ORDER BY at DESC, id LIMIT ?`).all(LIMIT + 1)
    .map(r => ({ ...r, project: path.basename(r.workspace || '') }));
}

export function readProjectIndex(source, dir) {
  let db;
  try {
    const t3 = source === 't3';
    db = openIndex(path.join(dir, t3 ? 'statev2.sqlite' : 'state_5.sqlite'));
    const rows = t3 ? t3Rows(db, dir) : codexRows(db);
    const threads = rows.slice(0, LIMIT).map(r => ({
      id: threadKey(source, r.id),
      workspace: t3 && r.workspace ? key('t3-project:' + r.workspace) : '',
      folderKey: folderKey(t3 ? r.folder : r.workspace),
      title: text(r.title), project: text(r.project), link: r.link || '',
      ...(t3 && { runStatus: text(r.runStatus) }),
      at: Number.isFinite(r.at) ? r.at : 0,
    }));
    return { threads, truncated: rows.length > LIMIT };
  } catch { return { threads: [], unavailable: true }; }
  finally { db?.close(); }
}

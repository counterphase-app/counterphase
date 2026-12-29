/**
 * Generated capability sheet for Ask, built from the agent table and the settings tables so it never drifts.
 * Cached once per process and appended to the Ask system prompt.
 */
import { CHOICES, FIELDS, FORMS, PRESS } from '../../../src/agent/table.js';
import { SETTING_SECTIONS, SETTINGS as PAGE_SETTINGS, sectionOf } from '../../../src/places/settings/table.js';
import { NO_SETTING, SETTINGS as AGENT_SETTINGS } from '../layout/settings/table.mjs';

const SECTION_TITLES = new Map(SETTING_SECTIONS.map(({ id, title }) => [id, title]));
const PAGE_BY_ID = new Map(PAGE_SETTINGS.map((row) => [row.id, row]));

function sectionForRows(rows = []) {
  const first = rows[0];
  if (!first) return 'Other';
  return SECTION_TITLES.get(sectionOf(first)) || 'Other';
}

function groupByLevel(table) {
  /** @type {Record<string, string[]>} */
  const groups = {};
  for (const [name, level] of Object.entries(table)) {
    (groups[level] ||= []).push(name);
  }
  return groups;
}

function formatTableGroups(label, table) {
  const groups = groupByLevel(table);
  return Object.entries(groups)
    .map(([level, names]) => `- ${label} (${level}): ${names.join(', ')}`)
    .join('\n');
}

/** Builds the complete, compact capability sheet from the canonical settings and agent tables. */
export function buildCapabilitySheet() {
  /** @type {Map<string, string[]>} */
  const bySection = new Map([...SETTING_SECTIONS.map(({ title }) => [title, []]), ['Other', []]]);

  for (const setting of AGENT_SETTINGS) {
    const section = sectionForRows(setting.rows);
    const list = bySection.get(section) || bySection.get('Other');
    const rowIds = setting.rows.length ? setting.rows.join(', ') : '';
    const extra = setting.id === 'notesFolder'
      ? ' — save items or summaries as Markdown to a local folder or Obsidian vault (⇧S or save_to_notes_folder)'
      : '';
    const mode = setting.group === 'now' ? 'agent can change now' : setting.group === 'ask' ? 'agent can suggest' : 'person in Settings';
    list.push(`${setting.title} [${setting.id}${rowIds ? ` / ${rowIds}` : ''}; ${mode}]${extra}`);
  }

  for (const rowId of NO_SETTING) {
    const pageRow = PAGE_BY_ID.get(rowId);
    const section = sectionForRows([rowId]);
    const list = bySection.get(section) || bySection.get('Other');
    const title = pageRow?.title || rowId;
    list.push(`${title} [${rowId}; page control]`);
  }

  const settingsLines = [...bySection.entries()]
    .filter(([, entries]) => entries.length > 0)
    .map(([section, entries]) => `- ${section}: ${entries.join('; ')}`);

  return [
    '',
    'Counterphase capability sheet (generated from the app settings and agent tables; always up to date):',
    'Never say you did not look in Settings or claim Counterphase lacks a feature listed here. When the person asks whether Counterphase can do something, answer directly from this sheet and name the exact Settings section if they need to open it.',
    '',
    'Settings and features by section:',
    ...settingsLines,
    '',
    'Page controls from the agent table (see = view only, do = undoable change, asks = waits for person, item = use item tool, mail = use write_mail, person = person only):',
    formatTableGroups('Buttons', PRESS),
    formatTableGroups('Forms', FORMS),
    formatTableGroups('Choices', CHOICES),
    formatTableGroups('Fields', FIELDS),
  ].join('\n');
}

let cachedSheet = null;

/** Returns the cached capability sheet for the Ask system prompt. */
export function getCapabilitySheet() {
  if (cachedSheet === null) cachedSheet = buildCapabilitySheet();
  return cachedSheet;
}

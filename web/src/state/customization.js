/**
 * Strict, offline validator and diff builder for versioned local-agent
 * Counterphase web demo customisation files (`counterphase-web-config-1`).
 *
 * Security & isolation boundaries:
 *   - Pure, synchronous, zero network, zero DOM, zero storage access.
 *   - Strict top-level allowlist: unknown fields, prototype-pollution keys,
 *     secret-bearing keys, scripts, CSS, and URLs are rejected.
 *   - Allowlists only existing sidebar/mobile section IDs, themes, and
 *     bounded deterministic topic interests.
 *   - Never reads private data and is only applied after explicit user review
 *     in synthetic demo mode (isolated from imported snapshot mode).
 */

import { DEFAULT_LOOKS, isLooks, SAME_AS_DEVICE, THEMES } from '../shared/themes.js';
import { DEFAULT_SHORTCUTS, validateShortcutMap } from '../shared/shortcuts.js';
import {
  cleanInterestLabel,
  MAX_INTEREST_LENGTH,
  MAX_INTERESTS,
  normalizeInterestKey,
} from './interests.js';
import { DEFAULT_VIEW, isViewField, isViewValue, VIEW_SETTINGS } from './viewSettings.js';

export const CUSTOMIZATION_FORMAT = 'counterphase-web-config-1';
export const CUSTOMIZATION_VERSION = 1;
export const MAX_CONFIG_BYTES = 16 * 1024; // 16 KiB
export const MAX_TITLE_LENGTH = 60;
export const MAX_SUMMARY_LENGTH = 160;
const MAX_JSON_DEPTH = 6;
const MAX_TREE_NODES = 200;

export const DEFAULT_SECTION_IDS = Object.freeze([
  'today',
  'mail',
  'reading',
  'podcast',
  'note',
  'saved',
]);
/** Sections in `counterphase serve`, in the order of its modules. */
export const SERVER_DEFAULT_SECTION_IDS = Object.freeze(['today', 'reading', 'video', 'social', 'podcast', 'mail', 'event', 'note', 'saved', 'progress']);

export const LIVE_DEFAULT_SECTION_IDS = Object.freeze([
  'today',
  'mail',
  'reading',
]);
export const DEFAULT_THEME_ID = SAME_AS_DEVICE;

export const SECTION_LABELS = Object.freeze({
  today: 'Brief',
  mail: 'Mail',
  reading: 'Reading',
  podcast: 'Podcasts',
  video: 'Videos',
  social: 'Social',
  event: 'Calendar',
  note: 'Notes',
  saved: 'Saved',
  progress: 'Projects',
});

export const THEME_LABELS = Object.freeze({
  [SAME_AS_DEVICE]: 'Same as this device',
  ...Object.fromEntries(THEMES.map(({ id, label }) => [id, label])),
});

/** Size of the text in an open item. */
export const TEXT_SIZES = Object.freeze(['normal', 'large']);
/** Topics and sources that the person wants less of. */
export const MAX_LESS = 12;

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'format',
  'version',
  'title',
  'summary',
  'sections',
  'theme',
  'interests',
]);

const ALLOWED_SECTION_IDS = new Set(DEFAULT_SECTION_IDS);
const KNOWN_SECTION_IDS = new Set([...DEFAULT_SECTION_IDS, ...SERVER_DEFAULT_SECTION_IDS]);
const ALLOWED_THEME_IDS = new Set(Object.keys(THEME_LABELS));
const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

export const EXAMPLE_CUSTOMIZATION_CONFIG = Object.freeze({
  format: CUSTOMIZATION_FORMAT,
  version: CUSTOMIZATION_VERSION,
  title: 'Focused reading workspace',
  summary:
    'Keep the Brief, Reading, Mail, and Saved up front in Mocha with quiet software and coastal interests.',
  sections: Object.freeze(['today', 'reading', 'mail', 'saved']),
  theme: 'mocha',
  interests: Object.freeze(['quiet software', 'design', 'harbour']),
});

export const LIVE_EXAMPLE_CUSTOMIZATION_CONFIG = Object.freeze({
  format: CUSTOMIZATION_FORMAT,
  version: CUSTOMIZATION_VERSION,
  title: 'Calm live reading',
  summary:
    'Put Reading and the Brief up front in Mocha with quiet software and design topics for this session.',
  sections: Object.freeze(['reading', 'today', 'mail']),
  theme: 'mocha',
  interests: Object.freeze(['quiet software', 'design']),
});

export class CustomizationConfigError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message);
    this.name = 'CustomizationConfigError';
    this.code = code;
  }
}

/**
 * Normalize a persisted or session section-id list safely, falling back to defaults if invalid.
 *
 * @param {unknown} raw
 * @param {readonly string[]} [allowedSectionIds]
 * @returns {string[]}
 */
export function normalizeSavedSectionIds(raw, allowedSectionIds = DEFAULT_SECTION_IDS) {
  const allowedList = resolveAllowedSectionList(allowedSectionIds);
  const allowedSet = new Set(allowedList);
  if (!Array.isArray(raw) || raw.length === 0) {
    return [...allowedList];
  }
  const seen = new Set();
  const clean = [];
  for (const entry of raw) {
    if (typeof entry !== 'string' || !allowedSet.has(entry) || seen.has(entry)) {
      return [...allowedList];
    }
    seen.add(entry);
    clean.push(entry);
  }
  return clean.length > 0 ? clean : [...allowedList];
}

/**
 * Parse and strictly validate a versioned JSON customisation payload.
 *
 * @param {string} rawText
 * @param {{ fileName?: string, byteLength?: number, allowedSectionIds?: readonly string[] }} [options]
 * @returns {{
 *   format: 'counterphase-web-config-1',
 *   version: 1,
 *   title: string | null,
 *   summary: string | null,
 *   sections?: string[],
 *   theme?: string,
 *   interests?: string[],
 * }}
 */
export function parseCustomizationConfig(rawText, options = {}) {
  const allowedList = resolveAllowedSectionList(options.allowedSectionIds);
  if (typeof options.byteLength === 'number' && options.byteLength > MAX_CONFIG_BYTES) {
    throw new CustomizationConfigError(
      `Configuration is too large (${formatBytes(options.byteLength)}). Maximum size is ${formatBytes(MAX_CONFIG_BYTES)}.`,
      'config_too_large',
    );
  }

  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new CustomizationConfigError(
      'Paste or choose a JSON configuration first.',
      'empty_config',
    );
  }

  const utf8Bytes = new TextEncoder().encode(rawText).byteLength;
  if (utf8Bytes > MAX_CONFIG_BYTES) {
    throw new CustomizationConfigError(
      `Configuration is too large (${formatBytes(utf8Bytes)}). Maximum size is ${formatBytes(MAX_CONFIG_BYTES)}.`,
      'config_too_large',
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new CustomizationConfigError(
      'Could not parse JSON. Check commas, quotes, and brackets.',
      'invalid_json',
    );
  }

  if (!isPlainObject(parsed)) {
    throw new CustomizationConfigError(
      'Configuration root must be a JSON object.',
      'invalid_root',
    );
  }

  inspectTreeSafety(parsed);

  const unknownKeys = Object.keys(parsed).filter((key) => !ALLOWED_TOP_LEVEL_KEYS.has(key));
  if (unknownKeys.length > 0) {
    throw new CustomizationConfigError(
      `Disallowed field${unknownKeys.length === 1 ? '' : 's'} present. Only allowlisted fields (format, version, title, summary, sections, theme, interests) are accepted.`,
      'unknown_field',
    );
  }

  if (parsed.format !== CUSTOMIZATION_FORMAT) {
    throw new CustomizationConfigError(
      `Unsupported format. Expected "${CUSTOMIZATION_FORMAT}".`,
      'unsupported_format',
    );
  }

  if (
    typeof parsed.version !== 'number' ||
    !Number.isInteger(parsed.version) ||
    parsed.version !== CUSTOMIZATION_VERSION
  ) {
    throw new CustomizationConfigError(
      `Unsupported version. Expected integer ${CUSTOMIZATION_VERSION}.`,
      'unsupported_version',
    );
  }

  let title = null;
  if (parsed.title !== undefined) {
    if (typeof parsed.title !== 'string') {
      throw new CustomizationConfigError('Field "title" must be a string.', 'invalid_title');
    }
    title = cleanSingleLine(parsed.title, MAX_TITLE_LENGTH) || null;
  }

  let summary = null;
  if (parsed.summary !== undefined) {
    if (typeof parsed.summary !== 'string') {
      throw new CustomizationConfigError('Field "summary" must be a string.', 'invalid_summary');
    }
    summary = cleanSingleLine(parsed.summary, MAX_SUMMARY_LENGTH) || null;
  }

  const hasSections = parsed.sections !== undefined;
  const hasTheme = parsed.theme !== undefined;
  const hasInterests = parsed.interests !== undefined;

  if (!hasSections && !hasTheme && !hasInterests) {
    throw new CustomizationConfigError(
      'Configuration must include at least one of: sections, theme, or interests.',
      'empty_changes',
    );
  }

  /** @type {{
   *   format: 'counterphase-web-config-1',
   *   version: 1,
   *   title: string | null,
   *   summary: string | null,
   *   sections?: string[],
   *   theme?: string,
   *   interests?: string[],
   * }} */
  const result = {
    format: CUSTOMIZATION_FORMAT,
    version: CUSTOMIZATION_VERSION,
    title,
    summary,
  };

  if (hasSections) {
    result.sections = validateSections(parsed.sections, allowedList);
  }

  if (hasTheme) {
    result.theme = validateTheme(parsed.theme);
  }

  if (hasInterests) {
    result.interests = validateInterests(parsed.interests);
  }

  return result;
}

/**
 * Compute an explicit review diff between current layout settings and a validated config.
 *
 * @param {{
 *   sections: string[],
 *   theme: string,
 *   interests: string[],
 *   activeSection: string,
 * }} current
 * @param {ReturnType<typeof parseCustomizationConfig>} config
 * @param {{ allowedSectionIds?: readonly string[], sessionOnly?: boolean }} [options]
 */
export function diffCustomization(current, config, options = {}) {
  const allowedList = resolveAllowedSectionList(options.allowedSectionIds);
  const currentSections = normalizeSavedSectionIds(current.sections, allowedList);
  const currentTheme = ALLOWED_THEME_IDS.has(current.theme) ? current.theme : DEFAULT_THEME_ID;
  const currentInterests = Array.isArray(current.interests) ? [...current.interests] : [];

  const nextSections = config.sections
    ? validateSections(config.sections, allowedList)
    : [...currentSections];
  const nextTheme = config.theme ?? currentTheme;
  const nextInterests = config.interests ? [...config.interests] : [...currentInterests];

  const changes = [];
  const notes = [];

  if (!arraysEqual(currentSections, nextSections)) {
    const currentSet = new Set(currentSections);
    const nextSet = new Set(nextSections);
    const hidden = allowedList.filter((id) => !nextSet.has(id));
    const newlyShown = nextSections.filter((id) => !currentSet.has(id));
    const newlyHidden = currentSections.filter((id) => !nextSet.has(id));

    const orderLabels = nextSections.map((id, i) => `${i + 1}. ${SECTION_LABELS[id]}`).join(', ');
    const hiddenSummary =
      hidden.length > 0
        ? ` · Hides ${hidden.map((id) => SECTION_LABELS[id]).join(', ')}`
        : ' · All sections visible';

    changes.push({
      field: 'sections',
      label: 'Sidebar & mobile sections',
      detail: `${orderLabels}${hiddenSummary}`,
      before: currentSections,
      after: nextSections,
      newlyShown,
      newlyHidden,
    });
  }

  if (nextTheme !== currentTheme) {
    changes.push({
      field: 'theme',
      label: 'Appearance theme',
      detail: `${THEME_LABELS[currentTheme]} → ${THEME_LABELS[nextTheme]}`,
      before: currentTheme,
      after: nextTheme,
    });
  }

  if (!arraysEqual(currentInterests, nextInterests)) {
    const beforeLabel = currentInterests.length > 0 ? currentInterests.join(', ') : 'None';
    const afterLabel = nextInterests.length > 0 ? nextInterests.join(', ') : 'None (cleared)';
    changes.push({
      field: 'interests',
      label: 'Brief topics',
      detail: `${beforeLabel} → ${afterLabel}`,
      before: currentInterests,
      after: nextInterests,
    });
  }

  const nextSectionFallback = nextSections.includes(current.activeSection)
    ? current.activeSection
    : nextSections.includes('today')
      ? 'today'
      : nextSections[0];

  if (nextSectionFallback !== current.activeSection) {
    const prevLabel = SECTION_LABELS[current.activeSection] || current.activeSection;
    const nextLabel = SECTION_LABELS[nextSectionFallback] || nextSectionFallback;
    notes.push(
      `Current section (${prevLabel}) will be hidden; Counterphase will switch to ${nextLabel}.`,
    );
  }

  if (nextInterests.length > 0 && !nextSections.includes('today')) {
    notes.push(
      options.sessionOnly
        ? 'The Brief is hidden in this layout; session topic interests stay in memory and will surface when the Brief is visible.'
        : 'The Brief is hidden in this layout; topic interests stay saved and will surface when the Brief is visible.',
    );
  }

  return {
    hasChanges: changes.length > 0,
    changes,
    notes,
    next: {
      sections: nextSections,
      theme: nextTheme,
      interests: nextInterests,
      fallbackSection: nextSectionFallback,
    },
  };
}

/**
 * Format a validated customisation config as canonical indented JSON,
 * omitting unset optional fields so it cleanly round-trips through `parseCustomizationConfig`.
 *
 * @param {ReturnType<typeof parseCustomizationConfig>} config
 * @returns {string}
 */
export function serializeCustomizationConfig(config) {
  const canonical = {
    format: CUSTOMIZATION_FORMAT,
    version: CUSTOMIZATION_VERSION,
  };
  if (typeof config.title === 'string' && config.title.length > 0) {
    canonical.title = config.title;
  }
  if (typeof config.summary === 'string' && config.summary.length > 0) {
    canonical.summary = config.summary;
  }
  if (config.sections !== undefined) {
    canonical.sections = [...config.sections];
  }
  if (config.theme !== undefined) {
    canonical.theme = config.theme;
  }
  if (config.interests !== undefined) {
    canonical.interests = [...config.interests];
  }
  return JSON.stringify(canonical, null, 2);
}

/**
 * Format the built-in example configuration as indented JSON.
 *
 * @param {{ live?: boolean }} [options]
 */
export function formatExampleConfigJson(options = {}) {
  const sample = options.live ? LIVE_EXAMPLE_CUSTOMIZATION_CONFIG : EXAMPLE_CUSTOMIZATION_CONFIG;
  return JSON.stringify(sample, null, 2);
}

/** @typedef {{ sections: string[], theme: string, looks: { light: string, dark: string }, textSize: string, interests: string[], less: string[], shortcuts: Record<string, string>, [view: string]: any }} ServerLayout   With every field of viewSettings.js */

/** How the page looks in `counterphase serve` before anyone changes it. */
export const DEFAULT_SERVER_LAYOUT = Object.freeze({
  sections: SERVER_DEFAULT_SECTION_IDS,
  theme: DEFAULT_THEME_ID,
  looks: DEFAULT_LOOKS,
  textSize: 'normal',
  interests: Object.freeze([]),
  less: Object.freeze([]),
  shortcuts: DEFAULT_SHORTCUTS,
  ...DEFAULT_VIEW,
});

/**
 * Check a change to the layout that `counterphase serve` keeps for every browser. Same strict rules as a
 * pasted configuration, plus the settings that only the server knows.
 *
 * @param {unknown} input   Some or all fields of a ServerLayout, and nothing else
 * @returns {Partial<ServerLayout>}
 */
export function parseServerLayout(input) {
  if (!isPlainObject(input) || Object.keys(input).length === 0) {
    throw new CustomizationConfigError('There is nothing to change.', 'empty_changes');
  }
  if (!Object.keys(input).every((key) => Object.hasOwn(DEFAULT_SERVER_LAYOUT, key))) {
    throw new CustomizationConfigError(
      `Only these can change: ${Object.keys(DEFAULT_SERVER_LAYOUT).join(', ')}.`,
      'unknown_field',
    );
  }
  const { textSize, looks, less, shortcuts, ...rest } = input;
  const result = {};
  const shared = {};
  for (const [name, value] of Object.entries(rest)) {
    if (!isViewField(name)) shared[name] = value;
    else if (isViewValue(name, value)) result[name] = value;
    else throw new CustomizationConfigError(`${VIEW_SETTINGS[name].title} cannot be that.`, 'invalid_view');
  }
  if (Object.keys(shared).length > 0) {
    const config = parseCustomizationConfig(
      JSON.stringify({ format: CUSTOMIZATION_FORMAT, version: CUSTOMIZATION_VERSION, ...shared }),
      { allowedSectionIds: SERVER_DEFAULT_SECTION_IDS },
    );
    for (const key of Object.keys(shared)) result[key] = config[key];
  }
  if (textSize !== undefined) {
    if (!TEXT_SIZES.includes(textSize)) {
      throw new CustomizationConfigError(`Unknown text size. Use: ${TEXT_SIZES.join(', ')}.`, 'invalid_text_size');
    }
    result.textSize = textSize;
  }
  if (looks !== undefined) {
    if (!isLooks(looks)) throw new CustomizationConfigError('Choose a light look and a dark look.', 'invalid_looks');
    result.looks = { light: looks.light, dark: looks.dark };
  }
  if (less !== undefined) result.less = validateInterests(less, 'less', MAX_LESS);
  if (shortcuts !== undefined) {
    const checked = validateShortcutMap(shortcuts);
    if (!checked.ok) throw new CustomizationConfigError(checked.message, checked.code);
    result.shortcuts = checked.shortcuts;
  }
  return result;
}

function resolveAllowedSectionList(candidate) {
  if (!Array.isArray(candidate) || candidate.length === 0) {
    return DEFAULT_SECTION_IDS;
  }
  const seen = new Set();
  const clean = [];
  for (const entry of candidate) {
    if (typeof entry !== 'string' || !KNOWN_SECTION_IDS.has(entry) || seen.has(entry)) {
      return DEFAULT_SECTION_IDS;
    }
    seen.add(entry);
    clean.push(entry);
  }
  return clean.length > 0 ? clean : DEFAULT_SECTION_IDS;
}

function validateSections(value, allowedList = DEFAULT_SECTION_IDS) {
  const allowedSet = new Set(allowedList);
  if (!Array.isArray(value)) {
    throw new CustomizationConfigError(
      'Field "sections" must be an array of section IDs.',
      'invalid_sections',
    );
  }
  if (value.length === 0) {
    throw new CustomizationConfigError(
      'Field "sections" must include at least one section.',
      'empty_sections',
    );
  }
  if (value.length > allowedList.length) {
    throw new CustomizationConfigError(
      `Field "sections" accepts at most ${allowedList.length} sections.`,
      'invalid_sections',
    );
  }
  const seen = new Set();
  const clean = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !allowedSet.has(entry)) {
      const message =
        typeof entry === 'string' && ALLOWED_SECTION_IDS.has(entry)
          ? `Section "${entry}" is not available in live reader mode. Allowed sections: ${allowedList.join(', ')}.`
          : `Unknown section in "sections". Allowed sections: ${allowedList.join(', ')}.`;
      throw new CustomizationConfigError(message, 'invalid_section_id');
    }
    if (seen.has(entry)) {
      throw new CustomizationConfigError(
        `Duplicate section "${entry}" in "sections". Each section may appear once.`,
        'duplicate_section_id',
      );
    }
    seen.add(entry);
    clean.push(entry);
  }
  return clean;
}

function validateTheme(value) {
  if (typeof value !== 'string' || !ALLOWED_THEME_IDS.has(value)) {
    throw new CustomizationConfigError(
      `Unknown theme. Allowed themes: ${Object.keys(THEME_LABELS).join(', ')}.`,
      'invalid_theme',
    );
  }
  return value;
}

function validateInterests(value, field = 'interests', max = MAX_INTERESTS) {
  if (!Array.isArray(value)) {
    throw new CustomizationConfigError(
      `Field "${field}" must be an array of topic strings.`,
      'invalid_interests',
    );
  }
  if (value.length > max) {
    throw new CustomizationConfigError(
      `Field "${field}" accepts at most ${max} topics.`,
      'too_many_interests',
    );
  }
  const seen = new Set();
  const clean = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new CustomizationConfigError(
        `Every item in "${field}" must be a string.`,
        'invalid_interest_item',
      );
    }
    if (entry.trim().length > MAX_INTEREST_LENGTH) {
      throw new CustomizationConfigError(
        `Each topic in "${field}" must be ${MAX_INTEREST_LENGTH} characters or fewer.`,
        'invalid_interest_item',
      );
    }
    const label = cleanInterestLabel(entry);
    if (!label) {
      throw new CustomizationConfigError(
        `Each topic in "${field}" must contain letters or numbers.`,
        'invalid_interest_item',
      );
    }
    const key = normalizeInterestKey(label);
    if (seen.has(key)) {
      throw new CustomizationConfigError(
        `Duplicate topic "${label}" in "${field}".`,
        'duplicate_interest',
      );
    }
    seen.add(key);
    clean.push(label);
  }
  return clean;
}

function inspectTreeSafety(root) {
  let nodes = 0;
  const stack = [{ value: root, depth: 0 }];

  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    if (depth > MAX_JSON_DEPTH) {
      throw new CustomizationConfigError('Configuration JSON is nested too deeply.', 'unsafe_depth');
    }
    nodes += 1;
    if (nodes > MAX_TREE_NODES) {
      throw new CustomizationConfigError('Configuration JSON has too many entries.', 'config_too_large');
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object') {
          stack.push({ value: item, depth: depth + 1 });
        }
      }
    } else if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) {
        if (POLLUTION_KEYS.has(key)) {
          throw new CustomizationConfigError(
            `Refused unsafe property name "${key}".`,
            'unsafe_key',
          );
        }
        const child = value[key];
        if (child && typeof child === 'object') {
          stack.push({ value: child, depth: depth + 1 });
        }
      }
    }
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanSingleLine(value, maxLen) {
  return String(value ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function formatBytes(bytes) {
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

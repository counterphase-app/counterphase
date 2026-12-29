/** Versioned AI usage level presets, validation, migration and legacy budget mapping. */
import { USAGE_LEVEL_PRESETS } from '../../../src/shared/agentFirst.js';
import { MAX_DAILY_CALL_BUDGET } from './agent-first.mjs';

export const PRESETS = Object.freeze(Object.fromEntries(
  Object.entries(USAGE_LEVEL_PRESETS).map(([preset, { limit }]) => [preset, limit]),
));

export const DEFAULT_PRESET = 'low';
export const USAGE_LEVEL_VERSION = 1;

export function isLocalChoice(choice) {
  return choice?.type === 'local' || (choice?.type === 'decision' && choice.provider === 'gliner');
}

export function isFullyLocal(config) {
  const { ai, aiFor, aiBackup, aiBackupFor } = config;
  return ai?.type === 'local'
    && [aiBackup, ...Object.values(aiFor || {}), ...Object.values(aiBackupFor || {})]
      .every(choice => choice == null || isLocalChoice(choice));
}

// Evaluate onboarding defaults against current routing, including the actual provider
// of a queued request. Keep the saved preference so it can resume with local routing.
function allowsLocalDefault(config, provider) {
  return isFullyLocal(config) && (!provider || provider.isLocal
    || (provider.decision && provider.account === 'gliner'));
}

/** A choice that costs no money per request: a model on this computer, GLiNER, or a subscription CLI (Claude Code, Codex). */
export const isUnmeteredChoice = (choice) => isLocalChoice(choice) || choice?.type === 'cli';

/**
 * Every role runs on a subscription CLI or a model on this computer: no paid key and no paid sorter (Jev). Such a
 * profile starts with Unlimited, and its guards are the plan-share pause, the provider's own limits and back-off.
 */
export function isUnmetered(config) {
  const { ai, aiFor, aiBackup, aiBackupFor } = config || {};
  return isUnmeteredChoice(ai)
    && [aiBackup, ...Object.values(aiFor || {}), ...Object.values(aiBackupFor || {})].every((choice) => choice == null || isUnmeteredChoice(choice));
}

// The Unlimited default of setup holds while routing stays on a CLI or this computer. A paid key or Jev brings the
// count back (High), and the saved preference resumes when routing does.
function allowsUnlimitedDefault(config, provider) {
  return isUnmetered(config) && (!provider || provider.isLocal || provider.isCli
    || (provider.decision && provider.account === 'gliner'));
}

export function effectiveUsageLevel({ config, data }, provider) {
  if (data.localUnlimitedDefault && !allowsUnlimitedDefault(config, provider)) {
    return normalizeUsageLevel({ preset: 'high' });
  }
  return data.usageLevel;
}

export function effectiveExperienceLimit({ config, data }, provider) {
  if (data.localUnlimitedDefault && !data.experienceLimitChosen && allowsLocalDefault(config, provider)) return null;
  // Intelligence on this computer costs nothing, so it reviews without a limit unless the person chose one.
  if (provider?.isLocal && !data.experienceLimitChosen) return null;
  return data.experienceLimit ?? 0;
}

const PRESET_BY_BUDGET = new Map(
  Object.entries(PRESETS)
    .filter(([, limit]) => typeof limit === 'number')
    .map(([preset, limit]) => [limit, preset]),
);

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isCustomLimit = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_DAILY_CALL_BUDGET;

/**
 * Validates a usage level input or saved v1 record:
 * `{ preset }` for built-in presets, `{ preset: 'custom', limit }` for custom limits (1..200),
 * optionally with `version: 1` and matching `limit`.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isUsageLevel(value) {
  if (!isRecord(value)) return false;
  if (value.version !== undefined && value.version !== USAGE_LEVEL_VERSION) return false;
  for (const key of Object.keys(value)) {
    if (key !== 'version' && key !== 'preset' && key !== 'limit') return false;
  }
  if (value.preset === 'custom') return isCustomLimit(value.limit);
  if (!Object.hasOwn(PRESETS, value.preset)) return false;
  return value.limit === undefined || value.limit === PRESETS[value.preset];
}

/**
 * Returns a canonical v1 usage level record `{ version: 1, preset, limit }` for a validated input.
 * @param {{ preset: string, limit?: number | null }} value
 * @returns {{ version: 1, preset: string, limit: number | null }}
 */
export function normalizeUsageLevel(value) {
  if (!isUsageLevel(value)) {
    return { version: USAGE_LEVEL_VERSION, preset: DEFAULT_PRESET, limit: PRESETS[DEFAULT_PRESET] };
  }
  const limit = value.preset === 'custom' ? value.limit : PRESETS[value.preset];
  return { version: USAGE_LEVEL_VERSION, preset: value.preset, limit };
}

/**
 * Migrates saved AI settings into a v1 usage level record `{ version: 1, preset, limit }`.
 * Keeps an existing valid v1 `saved.usageLevel`; otherwise maps legacy `saved.agentSortingBudget`.
 * @param {unknown} saved
 * @returns {{ version: 1, preset: string, limit: number | null }}
 */
export function migrateUsageLevel(saved) {
  if (isRecord(saved) && isRecord(saved.usageLevel) && saved.usageLevel.version === USAGE_LEVEL_VERSION && isUsageLevel(saved.usageLevel)) {
    return normalizeUsageLevel(saved.usageLevel);
  }
  const old = saved?.usageLevel;
  const oldLimits = { low: 8, standard: 24, high: 72 };
  if (old?.version === USAGE_LEVEL_VERSION && Object.hasOwn(oldLimits, old.preset) && old.limit === oldLimits[old.preset]) {
    return normalizeUsageLevel({ preset: 'custom', limit: old.limit });
  }
  const budget = saved?.agentSortingBudget;
  if (Number.isInteger(budget) && budget >= 0 && budget <= MAX_DAILY_CALL_BUDGET) {
    const preset = PRESET_BY_BUDGET.get(budget);
    if (preset) return { version: USAGE_LEVEL_VERSION, preset, limit: PRESETS[preset] };
    return { version: USAGE_LEVEL_VERSION, preset: 'custom', limit: budget };
  }
  return { version: USAGE_LEVEL_VERSION, preset: DEFAULT_PRESET, limit: PRESETS[DEFAULT_PRESET] };
}

/**
 * Maps a usage level to the numeric `agentSortingBudget` expected by older clients.
 * `unlimited` maps to `MAX_DAILY_CALL_BUDGET` (never 0); `off` maps to 0.
 * @param {unknown} level
 * @returns {number}
 */
export function legacyBudgetOf(level) {
  if (!isUsageLevel(level)) return PRESETS[DEFAULT_PRESET];
  if (level.preset === 'unlimited') return MAX_DAILY_CALL_BUDGET;
  if (level.preset === 'off') return 0;
  return level.preset === 'custom' ? level.limit : PRESETS[level.preset];
}

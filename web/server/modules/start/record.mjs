/**
 * How far the person is with the setup, and what they chose until now. It is kept on the server, so a reload, another tab,
 * a new link or a restart goes on at the same place. Nothing in it counts before the person starts.
 */
import { isSubscriptionPausePercent } from '../../../src/shared/subscriptionUsage.js';
import { MAX_FEEDS } from '../../config.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { PARTS, makeUse } from '../../setup-parts.mjs';
import { validateGoalObject } from '../ai/overrides.mjs';
import { isUsageLevel } from '../ai/usage-level.mjs';
import { cleanLine } from '../../text.mjs';
import { OLD_STEPS, SETUP_STEPS } from '../../../src/shared/setupSteps.js';

/** The steps of the page, in order: Welcome (welcome + agent), What do you follow? (sources, mail, social, priorities). */
export const STEPS = SETUP_STEPS;
const BEFORE_START = STEPS;
export const MAX_CHOSEN = 60;
export const WORK_SCOPES = Object.freeze(['new_chats', 'when_asked', 'off']);
/** Those that were switched off again count too. */
const MAX_SOURCES = 4 * MAX_FEEDS;

/** @typedef {{ url: string, title: string, module?: string, topic?: string, account?: string }} Source   `account` is how to add a public account */
/**
 * @typedef {{
 *   isDone: boolean, isAgain: boolean, isTouched: boolean, hasBegun: boolean, way: 'steps' | 'one', step: string, seq: number,
 *   use: import('../../setup-parts.mjs').Use, chosen: string[], named: string[], added: string[], off: string[], suggested: string[], found: Source[], starterSets: Record<string, string[]>,
 *   ai: object | null, tookAt: number, heardAt: number, started: Source[], missed: string[], topics: string[], openedBy: string,
 *   sortingAi?: object | null, assistantAi?: object | null, usageLevel?: { preset: string, limit?: number | null }, subscriptionPausePercent?: number, agentConsent?: boolean, consentAgent?: string, experienceLimit?: number | null, withoutAi?: boolean,
 *   workScope: 'new_chats' | 'when_asked' | 'off', workConsentFromChat: boolean,
 * }} SetupRecord   `found` is what `added` refers to. `started`, `missed` and `topics` are what came of the start, so that the person can go back and change it. `suggested` are the addresses that an agent put in `added`. `starterSets` are the starter sets that the person added, by label, each with the addresses that only a set brought. `openedBy` is the agent whose link the person used
 */

/** @returns {SetupRecord} */
export const newRecord = (more = {}) => ({
  isDone: false, isAgain: false, isTouched: false, hasBegun: false, way: 'steps', step: 'welcome', seq: 1,
  use: makeUse((name) => name !== 'tasks'), chosen: [], named: [], added: [], off: [], suggested: [], found: [], starterSets: {}, ai: null, tookAt: 0, heardAt: 0, started: [], missed: [], topics: [], openedBy: '',
  workScope: 'off', workConsentFromChat: false, ...more,
});

/** A file that someone changed by hand, or that a later version wrote, starts again instead of failing. @returns {SetupRecord | null} */
export function restoreRecord(saved) {
  if (!saved || typeof saved !== 'object') return null;
  const whole = { ...newRecord(), ...saved, step: OLD_STEPS[saved.step] || saved.step };
  if (!isSubscriptionPausePercent(whole.subscriptionPausePercent)) delete whole.subscriptionPausePercent;
  if (![null, 0, 8, 24, 48, 72].includes(whole.experienceLimit)) delete whole.experienceLimit;
  if (!isUsageLevel(whole.usageLevel)) delete whole.usageLevel;
  if (!isList(whole.suggested)) whole.suggested = [];
  if (!isStarterSets(whole.starterSets)) whole.starterSets = {};
  const isWhole = [whole.chosen, whole.named, whole.added, whole.off, whole.missed, whole.topics].every((list) => isList(list))
    && [whole.found, whole.started].every((list) => Array.isArray(list) && list.every((one) => typeof one?.url === 'string' && typeof one.title === 'string'))
    && STEPS.includes(whole.step) && typeof whole.openedBy === 'string' && isUse(whole.use) && Number.isFinite(whole.seq)
    && WORK_SCOPES.includes(whole.workScope) && typeof whole.workConsentFromChat === 'boolean';
  return isWhole ? whole : newRecord({ isDone: whole.isDone === true });
}

const invalid = () => new CounterphaseError('That request is not valid.', 'invalid_request');
export const isList = (value, max = MAX_SOURCES) => Array.isArray(value) && value.length <= max && value.every((one) => typeof one === 'string' && one.length <= 2000);
const isStarterSets = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= MAX_CHOSEN && Object.entries(value).every(([label, urls]) => label.length <= 60 && isList(urls, MAX_FEEDS));
export const isUse = (value) => Boolean(value) && typeof value === 'object' && Object.keys(value).length === Object.keys(PARTS).length && Object.keys(PARTS).every((name) => typeof value[name] === 'boolean');
/** Whether it can work is checked at the start. */
export const isAi = (value) => value === null || (Boolean(value) && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(value).length < 4000);

/**
 * What the page sends while the person chooses. Only the fields that changed.
 * @param {SetupRecord} record @param {any} patch @param {(url: string) => boolean} isKnown
 */
export function readPatch(record, patch, isKnown) {
  // A page of an earlier version that is still open sends its own step names.
  const { step: sent, way, use, chosen, named, added, off, starterSets, ai, sortingAi, assistantAi, usageLevel, experienceLimit, subscriptionPausePercent, agentConsent, withoutAi, workScope, priorityText, priorityGoal, jobMode, ...more } = patch;
  const step = OLD_STEPS[sent] || sent;
  const lists = { chosen, named, added, off };
  const isValid = !Object.keys(more).length && (step === undefined || STEPS.includes(step)) && (way === undefined || ['steps', 'one'].includes(way)) && (use === undefined || isUse(use))
    && (priorityText === undefined || (typeof priorityText === 'string' && priorityText.length <= 240))
    && (jobMode === undefined || ['recommended', 'custom'].includes(jobMode))
    && (starterSets === undefined || isStarterSets(starterSets))
    && (withoutAi === undefined || typeof withoutAi === 'boolean')
    && (agentConsent === undefined || typeof agentConsent === 'boolean')
    && (experienceLimit === undefined || [null, 0, 8, 24, 48, 72].includes(experienceLimit))
    && (usageLevel === undefined || isUsageLevel(usageLevel))
    && (subscriptionPausePercent === undefined || isSubscriptionPausePercent(subscriptionPausePercent))
    && (ai === undefined || isAi(ai)) && (sortingAi === undefined || isAi(sortingAi)) && (assistantAi === undefined || isAi(assistantAi)) && (workScope === undefined || WORK_SCOPES.includes(workScope)) && Object.values(lists).every((list) => list === undefined || isList(list)) && (added || []).every(isKnown);
  if (!isValid) throw invalid();
  let goal;
  if (priorityGoal !== undefined) {
    try {
      goal = priorityGoal === null ? null : validateGoalObject(priorityGoal, 'setup', 'priorityGoal');
    } catch {
      throw invalid();
    }
  }
  if (step && !BEFORE_START.includes(step) && !record.hasBegun) throw new CounterphaseError('Choose your AI first, or leave that for later.', 'conflict');
  const given = Object.fromEntries(Object.entries({ step, way, use, ...lists, starterSets, ai, sortingAi, assistantAi, usageLevel, experienceLimit, subscriptionPausePercent, agentConsent, withoutAi, workScope, priorityText, priorityGoal: goal, jobMode }).filter(([, value]) => value !== undefined));
  for (const name of ['chosen', 'named']) if (given[name]) given[name] = [...new Set(given[name].map((topic) => cleanLine(topic, 60)).filter(Boolean))];
  return given;
}

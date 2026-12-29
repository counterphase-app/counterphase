// SECURITY REVIEW REQUIRED
/**
 * Every server feature, in the order in which `decorate` runs. The AI module makes the order.
 * Layout and rules run after it, so that what the person asked for less of stays lower.
 */
import agentEvents from './agent-events/index.mjs';
import agents from './agents/index.mjs';
import ai from './ai/index.mjs';
import ask from './ask/index.mjs';
import brief from './brief/index.mjs';
import calendar from './calendar/index.mjs';
import choices from './choices/index.mjs';
import journal from './journal/index.mjs';
import knowledge from './knowledge/index.mjs';
import keep from './keep/index.mjs';
import layout from './layout/index.mjs';
import mail from './mail/index.mjs';
import messages from './messages/index.mjs';
import page from './page/index.mjs';
import people from './people/index.mjs';
import phone from './phone/index.mjs';
import progress, { archivedProgress } from './progress/index.mjs';
import projects from './projects/index.mjs';
import reminders from './reminders/index.mjs';
import tracking from './tracking/index.mjs';
import reading from './reading/index.mjs';
import remoteMcp from './remote-mcp/index.mjs';
import rules from './rules/index.mjs';
import search from './search/index.mjs';
import signIn from './sign-in/index.mjs';
import sessions from './sessions/index.mjs';
import socialActions from './social-actions/index.mjs';
import sources from './sources/index.mjs';
import speech from './speech/index.mjs';
import start, { webStart } from './start/index.mjs';
import taskApps from './task-apps/index.mjs';
import trending from './trending/index.mjs';
import updates from './updates/index.mjs';
import work from './work/index.mjs';
import x from './x/index.mjs';

/** @type {import('../contract.mjs').ServerModule[]} */
export const MODULES = [choices, sources, socialActions, mail, calendar, signIn, phone, reading, ai, people, layout, rules, reminders, taskApps, tracking, brief, journal, knowledge, keep, agents, agentEvents, work, projects, messages, sessions, speech, search, trending, progress, x, page, ask, start, updates, remoteMcp];

// The Draft leaves archived feature data in place. Keep only the folder-hook
// response from progress; Tracking stays live with its privacy revocation handlers.
const archived = new Set([projects, sessions]);
const replacements = new Map([[start, webStart], [progress, archivedProgress]]);
export const DRAFT_MODULES = MODULES.filter((module) => !archived.has(module)).map((module) => replacements.get(module) ?? module);

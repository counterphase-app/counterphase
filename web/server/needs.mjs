/** "Needs you": lines that features deliver, in one order for all of them. Urgent agent messages sit above due reminders. */
import { agentNeedLine } from './contract.mjs';
import { partitionNeedsYou } from './modules/brief/needs.mjs';

const ORDER = ['question', 'alert', 'reminder', 'mail', 'event', 'source'];
const MAX_LINES = 50;

/**
 * @param {{ id: string, running: import('./contract.mjs').RunningModule }[]} started
 * @param {Parameters<NonNullable<import('./contract.mjs').RunningModule['needs']>>[0]} about
 * @returns {import('./contract.mjs').NeedLine[]}
 */
export function collectNeeds(started, about) {
  const unwanted = new Set(about.items.filter(({ hiddenBy, lowered }) => hiddenBy || lowered).map(({ id }) => id));
  const lines = started.flatMap(({ id, running }) => {
    try {
      return (running.needs?.(about) || []).filter((line) => isLine(line, id) && isShown(line, about, unwanted));
    } catch {
      return [];
    }
  });
  const personLines = lines.filter((line) => line.kind !== 'question' && line.kind !== 'alert');
  const agentLines = lines.filter((line) => line.kind === 'question' || line.kind === 'alert');
  const { urgent: urgentAgent, due: dueReminders, normalQuestions: normalAgent, other: otherLines } = partitionNeedsYou(personLines, agentLines, about.at);

  // Urgent agent lines stand above due reminders, but never push one out. Mail, events and
  // sources always keep room even if an agent sends many questions.
  const keptDue = dueReminders.slice(0, MAX_LINES);
  const remaining = Math.max(0, MAX_LINES - keptDue.length);
  const reservedOther = Math.min(otherLines.length, Math.min(remaining, 25));
  let agentBudget = Math.max(0, remaining - reservedOther);
  const keptUrgent = urgentAgent.slice(0, agentBudget);
  agentBudget -= keptUrgent.length;
  const keptNormal = normalAgent.slice(0, agentBudget);
  const keptOther = otherLines.slice(0, Math.max(0, remaining - keptUrgent.length - keptNormal.length));
  const kept = [...keptUrgent, ...keptDue, ...keptNormal, ...keptOther];
  return about.door?.name === 'person' ? kept : kept.map(agentNeedLine);
}

const isLine = ({ id, kind, title, actions = [] }, owner) =>
  typeof id === 'string' && ORDER.includes(kind) && typeof title === 'string' && title.trim() !== ''
  && actions.length <= (kind === 'question' ? 4 : 2) && actions.every(({ label, path }) => label && path.startsWith(`/api/${owner}/`));

/**
 * A line about an item is only for who may see that item. Others may see only what is about a source they know. What the person
 * wants less of asks nothing of them here. It stays in its own place. A reminder is their own, so no rule takes it away.
 */
function isShown({ item, kind, until = Infinity }, { door, at }, unwanted) {
  if (until <= at || (kind !== 'reminder' && unwanted.has(item))) return false;
  return item ? door.getItem(item) !== null : door.name === 'person' || kind === 'source';
}

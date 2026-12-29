/**
 * Ordering and time formatting for Projects, reused from web/projects/board.mjs.
 * All text from STATUS.md is untrusted; callers escape it before rendering.
 */
const DAY = 86_400_000;

export const FINISHED_STATES = Object.freeze(['done', 'tested', 'confirmed']);

export const STATE_LABELS = Object.freeze({
  now: 'Now',
  waiting: 'Waiting',
  todo: 'To do',
  done: 'Agent says done',
  tested: 'Tested',
  confirmed: 'Confirmed by you',
});

export function ago(time, now) {
  if (!time) return 'unknown';
  const minutes = Math.max(0, Math.round((now - time) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  if (minutes < 1440) {
    const hours = Math.round(minutes / 60);
    return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  const days = Math.round(minutes / 1440);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function dueText(due, now) {
  if (!due) return '';
  const today = new Date(now);
  const days = Math.round((Date.parse(due) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / DAY);
  if (days < 0) return `${-days} ${days === -1 ? 'day' : 'days'} late`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  return `Due ${new Date(`${due}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}

export function when(entry, now) {
  if (!entry.on) return ago(entry.changed, now);
  const today = new Date(now);
  const days = Math.round((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.parse(entry.on)) / DAY);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

export const isLate = ({ due }, now) => Boolean(due) && Date.parse(due) + DAY <= now;

const isActive = (project) => project.steps.some(({ state }) => state === 'now');

/** What holds up running work first; then by date so late ones lead; then what blocks something; then oldest. */
export function needsInOrder(projects) {
  return projects
    .flatMap((project) =>
      (project.needs || []).map((need) => ({
        ...need,
        project: project.title,
        projectId: project.id,
        holdsUp: Boolean(need.blocks) && isActive(project),
      })),
    )
    .sort(
      (a, b) =>
        Number(b.holdsUp) - Number(a.holdsUp) ||
        (a.due || '9').localeCompare(b.due || '9') ||
        Number(!a.blocks) - Number(!b.blocks) ||
        (a.changed || 0) - (b.changed || 0),
    );
}

/** Late or waiting for the person first, then active, then quiet, and finished last. Latest update leads. */
export function projectsInOrder(projects, now) {
  const rank = (project) => {
    if (project.finished) return 3;
    const isOpen = (step) => !FINISHED_STATES.includes(step.state);
    if (
      [project, ...(project.needs || []), ...(project.steps || []).filter(isOpen)].some((entry) => isLate(entry, now)) ||
      (project.needs || []).some(({ blocks }) => blocks)
    ) {
      return 0;
    }
    return isActive(project) ? 1 : 2;
  };
  return projects
    .map((project) => ({ project, rank: rank(project) }))
    .sort((a, b) => a.rank - b.rank || (b.project.updated || 0) - (a.project.updated || 0))
    .map(({ project }) => project);
}

const collectSteps = (projects, states) =>
  projects.flatMap((project) =>
    (project.steps || [])
      .filter((step) => states.includes(step.state))
      .map((step) => ({ ...step, project: project.title, projectId: project.id })),
  );

export const waitingInOrder = (projects) =>
  collectSteps(projects, ['waiting']).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));

export const finishedLately = (projects, now, days = 7) =>
  collectSteps(projects, FINISHED_STATES)
    .filter((step) => step.changed && now - step.changed < days * DAY)
    .sort((a, b) => (b.changed || 0) - (a.changed || 0));

export const stepsByStates = collectSteps;

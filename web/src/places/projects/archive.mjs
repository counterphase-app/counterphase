/**
 * Projects page (slice 4 page) — Run 4 archive search.
 *
 * Pure, synchronous helpers over the Projects page read model. They perform no
 * I/O, no model call, no network fetch and never mutate their inputs.
 */

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function textIncludes(value, needle) {
  return typeof value === 'string' && value.toLowerCase().includes(needle);
}

/** Goal text for one read-model project: joined `goals[].text` plus a plain `goal` string fallback. */
function goalText(project) {
  if (!isObjectLike(project)) return '';
  const parts = asArray(project.goals)
    .map((goal) => (isObjectLike(goal) && hasText(goal.text) ? goal.text.trim() : ''))
    .filter(Boolean);
  if (hasText(project.goal)) parts.push(project.goal.trim());
  return parts.join(' · ');
}

/**
 * @param {object} readModel output of `normalizeProjectActivity`
 * @returns {object[]} projects whose `status` is `'archived'`
 */
export function archivedProjects(readModel) {
  if (!isObjectLike(readModel)) return [];
  return asArray(readModel.projects).filter(
    (project) => isObjectLike(project) && project.status === 'archived',
  );
}

/**
 * Case-insensitive substring search over archived projects. An empty or
 * whitespace-only query returns all archived projects in read-model order.
 *
 * @param {object} readModel output of `normalizeProjectActivity`
 * @param {string} query
 * @param {string|number} [_nowIso] kept for the render contract; ordering is read-model order
 * @returns {object[]}
 */
export function searchArchived(readModel, query, _nowIso) {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const projects = archivedProjects(readModel);
  if (!needle) return projects;
  return projects.filter((project) => {
    const goal = goalText(project);
    return textIncludes(project?.name, needle) || textIncludes(goal, needle);
  });
}

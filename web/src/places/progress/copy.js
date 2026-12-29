/**
 * UI copy constants for Projects (status-always & Design look).
 * Approved verbatim strings come from Comms (words-projects-status-2026-12-15.md).
 */

export const PROGRESS_COPY = Object.freeze({
  // Verbatim from Comms (words-projects-status-2026-12-15.md)
  notStartedHeading: 'Not started',
  notStartedNote: 'No status yet. Your agent adds one when work starts here.',
  notStartedAction: 'Start with your agent',
  showFolderMenu: 'Show folder',
  copyFolderPathMenu: 'Copy folder path',
  copiedFolderPathToast: 'Copied folder path.',
  removeFolderMenu: 'Remove folder',
  rulesOfferPrefix: 'Ask your agent to record project updates. ',
  rulesOfferLink: 'Add an update rule',
  staleMetaSuffix: 'may be out of date',
  staleRefreshMenu: 'Ask your agent to update',

  // Additional UI strings (approved by Comms)
  rulesAddMenu: 'Add STATUS.md rule',
  rulesRemoveMenu: 'Remove STATUS.md rule',
  rulesAddedToast: (files) => `Added STATUS.md rule to ${files.join(' and ')}.`,
  rulesAlreadyToast: 'The STATUS.md rule is already in place.',
  rulesRemovedToast: (files) => `Removed STATUS.md rule from ${files.join(' and ')}.`,
  problemsHeading: 'Lines in STATUS.md that need fixing:',
  copiedPromptToast: 'No AI is set up in Counterphase yet. Copied the prompt for your agent instead.',
  codexNote: 'Claude Code can remind your agent to update project status at the end of a turn. Counterphase can flag an out-of-date project for either agent.',
});

export function startStatusPrompt(project) {
  const folder = project?.folder || project?.title || 'this folder';
  return `Create a STATUS.md file in ${folder} using the Counterphase format, including a “Done when” section (1 to 3 short lines), current status, and next steps. Keep it up to date as we work.`;
}

export function refreshStatusPrompt(project, agoText = '') {
  const folder = project?.folder || project?.title || 'this folder';
  const updatedPart = agoText ? `was last updated ${agoText} and ` : '';
  return `STATUS.md in ${folder} ${updatedPart}may be out of date. Check the project and update STATUS.md, including “Done when” if the goal changed.`;
}

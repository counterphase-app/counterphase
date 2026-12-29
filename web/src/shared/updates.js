/** Comms-approved copy and constants for update checks, banner, Settings, and session-start hook. */

export const UPDATE_COMMAND = 'counterphase update';
/** Where a person asks for a feature or sends a report. Links only: Counterphase sends nothing itself, and no report text goes in a URL. */
export const REPOSITORY_URL = 'https://github.com/counterphase-app/counterphase';
export const CONTACT_ADDRESS = 'hello@counterphase.app';
export const FEATURE_REQUEST_URL = `${REPOSITORY_URL}/issues/new?template=feature_idea.yml`;
export const BUG_REPORT_URL = `${REPOSITORY_URL}/issues/new?template=bug_report.yml`;
export const FEATURE_REQUEST_MAIL = `mailto:${CONTACT_ADDRESS}?subject=Feature%20request`;
export const PROBLEM_REPORT_MAIL = `mailto:${CONTACT_ADDRESS}?subject=Problem%20report`;
export const REPORT_DESTINATION = `Send it to: ${CONTACT_ADDRESS}, or open a report at ${REPOSITORY_URL}/issues`;
export const RELEASE_STAGE = 'Beta';

export const DEFAULT_CHECK_INTERVAL_HOURS = 6;
export const LATER_HIDE_DAYS = 3;

export const UPDATE_INTERVAL_CHOICES = Object.freeze([
  { value: '6', label: 'Every 6 hours' },
  { value: '12', label: 'Every 12 hours' },
  { value: '24', label: 'Every day' },
  { value: '168', label: 'Every week' },
]);

export const UPDATE_WORDS = Object.freeze({
  bannerAriaLabel: 'Counterphase update',
  pillLabel: (version) => `Update ${version}`,
  available: (version) => `Counterphase ${version} is available`,
  whatsNew: 'What’s new',
  fullNotes: 'Full release notes',
  howToUpdate: 'How to update',
  updateAction: 'Update',
  runInTerminal: 'Run in a terminal:',
  noAutoUpdate: 'Counterphase never updates itself automatically.',
  copy: 'Copy',
  copied: 'Copied',
  copiedToast: `Copied “${UPDATE_COMMAND}”`,
  copiedCommand: (cmd) => `Copied “${cmd}”`,
  copyFailedToast: 'Couldn’t copy the command.',
  later: 'Later',

  // Settings -> General
  checkButton: 'Check for updates',
  checkingButton: 'Checking…',
  upToDate: 'Up to date',
  notCheckedYet: 'Not checked yet',
  notApplicable: 'Updates are managed outside Counterphase',
  lastChecked: (when) => `Last checked ${when}`,
  autoCheckTitle: 'Check for updates automatically',
  autoCheckNote: 'Checks for a new version at startup and at the interval you choose below.',
  intervalTitle: 'How often to check for updates',
  intervalNote: 'You can also check at any time below.',
  reportProblem: 'Report a problem',
  requestFeature: 'Request a feature',
  noGithub: 'No GitHub account? Write to',
  openOnGithub: 'Open a report on GitHub',
  orSendTo: 'or send it to',
  attachYourself: 'Paste or attach the report yourself. Issues on GitHub are public, so read it before you post.',

  // Server log / agent hook
  badSignatureWarning: 'Update check ignored: the release signature is not valid.',
  sessionStartLine: (available, current, command = UPDATE_COMMAND) =>
    `Counterphase ${available} is available (installed: ${current}). Mention it to the user once; they can update with: ${command}`,
});

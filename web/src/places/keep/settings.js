/** The rows of Settings about how long things stay, and about what is on this computer. */
import { DAY_CHOICES, inDays } from './words.js';

const isKept = (state) => Boolean(state.keep?.limits);
const days = (name) => ({
  kind: 'choice', options: DAY_CHOICES.map((value) => ({ value: String(value), label: inDays(value) })),
  value: ({ keep }) => String(keep.limits[name]), set: ({ store }, value) => store.setKeepLimit(name, Number(value)),
});
const HOW_LONG = ['how long', 'longer', 'older', 'old', 'keep', 'kept', 'days', 'delete after', 'disappeared'];

export const MAIL_DAYS = {
  id: 'mail.listDays', title: 'Show read mail for', note: 'Older mail leaves the lists. Find still has it, and it stays in your mailbox.',
  synonyms: [...HOW_LONG, 'archive', 'inbox', 'week', 'month'], isShown: (state) => isKept(state) && Boolean(state.server?.mail?.accounts), control: days('mailDays'),
};
export const FEED_DAYS = {
  id: 'feed.keepDays', title: 'Keep items for', note: 'Counterphase removes unsaved articles, videos and posts after the period you choose.',
  synonyms: [...HOW_LONG, 'feed items', 'expire', 'week', 'month', 'articles', 'videos', 'missing'], isShown: isKept, control: days('feedDays'),
};

export const DATA_SETTINGS = [
  {
    id: 'data.kept', title: 'What is kept, and for how long', note: 'Counterphase deletes copies and its own work. What you made goes only when you delete it.',
    synonyms: [...HOW_LONG, 'history', 'where did it go', 'archive', 'trash', 'bin', 'retention', 'everything'],
    isShown: isKept, value: ({ keep }) => `Read mail ${inDays(keep.limits.mailDays)} · articles ${inDays(keep.limits.feedDays)}`, control: { kind: 'custom', name: 'kept' },
  },
  {
    id: 'data.changes', title: 'Recently changed', note: 'What you, your agent or a rule did in the last 30 days. Undo works for each one.',
    synonyms: ['undo', 'trash', 'bin', 'where did it go', 'where did my mail go', 'get archived items back', 'deleted', 'get back', 'restore', 'recover', 'history', 'log', 'agent', 'mistake', 'gone', 'archive'],
    isShown: isKept, value: () => '30 days', control: { kind: 'custom', name: 'recentChanges' },
  },
  {
    id: 'data.history', title: 'History', note: 'What you opened, played, saved or answered, for a year. Find uses it for what is gone.',
    synonyms: ['clear history', 'how long', 'forget', 'tracking', 'opened', 'watched', 'played', 'delete history', 'year'],
    isShown: isKept, value: () => 'A year', control: { kind: 'button', label: 'Clear history', action: 'clear-history' },
  },
  {
    id: 'data.storage', title: 'Space used', note: '',
    synonyms: ['storage', 'disk', 'size', 'big', 'full', 'clear cache', 'caches', 'clean', 'megabytes', 'clear saved', 'empty'],
    isShown: isKept, control: { kind: 'custom', name: 'space' },
  },
  {
    id: 'data.backup', title: 'Daily backup', note: 'Counterphase keeps 7 compressed daily copies, 2 from before updates, and 1 from before a restore. Passwords and keys are never in them.',
    synonyms: ['backup', 'copy', 'safe', 'automatic', 'how many', 'every day'],
    isShown: isKept, control: { kind: 'switch', value: ({ keep }) => keep.backups?.on !== false, set: ({ store }, value) => store.setBackups(value) },
  },
  {
    id: 'data.restore', title: 'Restore a backup', note: 'Look inside first. What you deleted or made private since then stays that way.',
    synonyms: ['restore', 'backup', 'back in time', 'recover', 'older version', 'lost', 'get back', 'copy'],
    isShown: isKept, value: ({ keep }) => (keep.backups ? `${keep.backups.backups.length} to choose from` : ''), control: { kind: 'custom', name: 'backups' },
  },
  {
    id: 'data.export', title: 'Export everything', note: 'Download a copy of your Counterphase data. You can choose to include mail.',
    synonyms: ['download', 'save a copy', 'markdown', 'json', 'zip', 'move', 'leave', 'take out', 'obsidian', 'archive', 'notes', 'highlights', 'saved items'],
    isShown: isKept, control: { kind: 'button', label: ({ keep }) => (keep.isExporting ? 'Making it…' : 'Export'), action: 'export-everything' },
  },
  {
    id: 'data.deleteAll', title: 'Delete all data', note: 'Permanently delete Counterphase data and backups on this computer.',
    synonyms: ['reset', 'erase', 'wipe', 'remove everything', 'start over', 'uninstall', 'close account', 'clean'],
    isShown: isKept, control: { kind: 'button', label: 'Delete…', action: 'delete-all-data' },
  },
];

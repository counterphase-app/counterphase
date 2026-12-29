/** What is kept, for how long, and where it went: in the words of the page and of the search. */

export const DAY_CHOICES = [2, 3, 5, 7, 14, 30];
export const inDays = (days) => `${days} days`;

/**
 * `setting` is the one that changes it. Each kind has the words a person could search with when something is gone.
 * @type {{ id: string, title: string, icon: string, tone: string, stays: (limits: any) => string, then: string, setting?: string, words: string[] }[]}
 */
export const KEPT = [
  {
    id: 'mail', title: 'Mail', icon: 'mail', tone: 'mail', setting: 'mail.listDays', stays: ({ mailDays }) => `Read mail shows for ${inDays(mailDays)}`,
    then: 'Find still has it, and your mailbox keeps it. Counterphase never deletes mail there.',
    words: ['how long is mail kept', 'old mail', 'archived mail', 'what happens when i archive', 'get archived items back', 'bin', 'trash', 'deleted mail'],
  },
  {
    id: 'feed', title: 'Articles, videos and posts', icon: 'feed', tone: 'world', setting: 'feed.keepDays', stays: ({ feedDays }) => inDays(feedDays),
    then: 'They leave the lists, and three days later Counterphase. Save one to keep it.',
    words: ['old articles', 'feed items', 'videos', 'news', 'posts', 'disappeared', 'missing'],
  },
  {
    id: 'podcasts', title: 'Podcasts', icon: 'podcast', tone: 'world', stays: () => 'The newest 10 of each show',
    then: 'An episode that you have not finished stays too.', words: ['old episodes', 'podcast', 'unfinished'],
  },
  {
    id: 'saved', title: 'Saved', icon: 'saved', tone: 'saved', stays: () => 'Until you take it out',
    then: 'The text stays too. Nothing here goes by itself.', words: ['saved items', 'read later', 'bookmarks'],
  },
  {
    id: 'notes', title: 'Notes and highlights', icon: 'note', tone: 'saved', stays: () => 'Until you delete them',
    then: 'Deleted ones are under Recently changed for 30 days.', words: ['deleted note', 'highlights', 'notes'],
  },
  {
    id: 'rules', title: 'Your rules', icon: 'sliders', tone: 'saved', stays: () => 'Until you delete them', setting: 'you.rules',
    then: 'What a rule hides is not deleted. It is under Recently changed for 30 days.', words: ['rules', 'hidden', 'never show', 'more and less', 'unless'],
  },
  {
    id: 'calendar', title: 'Calendar', icon: 'calendar', tone: 'today', stays: () => 'As long as your calendar has it',
    then: 'Counterphase shows a year back and two years ahead. It changes only what you change here.', words: ['events', 'appointments', 'calendar'],
  },
  {
    id: 'reminders', title: 'Your reminders', icon: 'check', tone: 'today', stays: () => 'Until you tick them off or delete them',
    then: 'One that is done stays for a year. A deleted one is under Recently changed for 30 days.', words: ['to do', 'tasks', 'deleted reminder', 'ticked off'],
  },
  {
    id: 'work', title: 'Tasks and projects', icon: 'projects', tone: 'today', stays: () => 'Until you or your agent removes them',
    then: 'What is done stays for a year. A removed one is under Recently changed for 30 days.', words: ['tasks', 'projects', 'today', 'agents', 'ticked off'],
  },
  {
    id: 'messages', title: 'Messages from your agents', icon: 'need', tone: 'mail', stays: () => '90 days after they are handled or expire',
    then: 'Questions, alerts and results from approved agents. A removed one is under Recently changed for 30 days.', words: ['messages', 'agents', 'questions', 'alerts', 'results'],
  },
  {
    id: 'history', title: 'What you opened, played, saved or answered', icon: 'later', tone: 'today', stays: () => 'A year',
    then: 'The title, link, summary and date, also after the text is gone. Find has it under Older.', setting: 'data.history', words: ['history', 'half watched', 'opened', 'answered', 'that video'],
  },
  {
    id: 'ai', title: 'Summaries by your AI', icon: 'brief', tone: 'today', stays: () => 'As long as their item',
    then: 'They go at once when you make something private.', words: ['summaries', 'transcripts', 'ai'],
  },
  {
    id: 'conversations', title: 'Conversations in Ask', icon: 'ask', tone: 'voice', stays: () => 'The last 300, until you delete them',
    then: 'One goes at once when something in it becomes private.', words: ['ask', 'agent', 'questions', 'conversation', 'chat'],
  },
  {
    id: 'learning', title: 'What Counterphase learnt', icon: 'sliders', tone: 'saved', stays: () => '180 days', setting: 'you.learning',
    then: 'It counts for less as it gets older. You can forget it at any time.', words: ['learning', 'taste'],
  },
  {
    id: 'changes', title: 'Recently changed', icon: 'later', tone: 'today', stays: () => '30 days', setting: 'data.changes',
    then: 'After that a change can no longer be undone.', words: ['log', 'undo'],
  },
  {
    id: 'backups', title: 'Backups', icon: 'folder', tone: 'world', stays: () => '7 daily copies, 2 before updates, 1 before a restore', setting: 'data.restore',
    then: 'What you delete for good goes from the backups too.', words: ['backup', 'copies'],
  },
];

/** The kinds of the server, in the order of the page. Only the first group is about what the person would miss. */
export const SPACE_NAMES = {
  saved: 'Saved', notes: 'Notes', mail: 'Mail', calendar: 'Calendar', feed: 'Articles, videos and podcasts', history: 'History',
  changes: 'Recently changed', rules: 'Your rules', reminders: 'Reminders', work: 'Tasks and projects', messages: 'Messages from your agents', learning: 'Learning', conversations: 'Conversations in Ask', search: 'Search and room to work', backups: 'Backups', backupCopy: 'Safety backup copy', log: 'Server log',
};

/** @param {number} bytes */
export function sizeOf(bytes) {
  if (bytes < 1000) return bytes ? 'Under 1 kB' : 'Nothing';
  const [unit, value] = bytes < 1e6 ? ['kB', bytes / 1e3] : bytes < 1e9 ? ['MB', bytes / 1e6] : ['GB', bytes / 1e9];
  return `${value < 10 && unit !== 'kB' ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

export const countOf = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const whenOf = (at) => new Date(at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

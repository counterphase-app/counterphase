/** "What Counterphase can do" — a plain, scannable guide to every place in the app. */
import { PHONE_APP_AVAILABLE } from '../../shared/release.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { GETTING_STARTED_WORDS } from '../brief/gettingStartedWords.js';

/** Hidden until the iPhone app is available to testers. */
export const SHOW_IPHONE_CARD = PHONE_APP_AVAILABLE;

export const WHAT_IT_DOES_SECTIONS = Object.freeze([
  {
    id: 'brief',
    title: 'Brief',
    icon: 'brief',
    tone: 'voice',
    summary: 'Your starting page for the day, organised before you open it.',
    items: [
      'Daily greeting, “You might have missed” (clashes, overdue reminders and unanswered mail) and local weather — for example, click Use my location to see today’s forecast.',
      'Feed picks grouped into Read, Watch and Listen, alongside what needs you, today’s tasks, reminders and calendar events.',
      'Optional private daily journal (turn it on in Setup or Settings) for text, pictures, links and voice notes transcribed on your computer.',
    ],
  },
  {
    id: 'feed',
    title: 'Feed',
    icon: 'feed',
    tone: 'world',
    summary: 'Articles, videos, podcasts and social posts in one place, with what interests you most shown first.',
    items: [
      'Switch between List, Cards and one-at-a-time Flow views, and set how much appears in Settings.',
      'Star favourite sources or writers so their new items appear first, and filter by trending topics across your sources.',
      'Mark any story with “This mattered”, More or Less — or say “Add these three articles to Counterphase” in a chat with your agent to save links straight into Saved.',
    ],
  },
  {
    id: 'mail',
    title: 'Mail',
    icon: 'mail',
    tone: 'mail',
    summary: 'Priority emails are elevated, the rest is minimised.',
    items: [
      'Sorted into Matters now, Worth reading and Held back (newsletters, promotions, receipts and notifications tucked away until you want them).',
      'Connect IMAP accounts for your agent to sort, or keep any account as plain mail with No AI.',
      'Reply with suggested answers, snooze for later, or tell your agent “Archive this” or “Draft a reply saying I can make Thursday” — no mail is ever sent without you.',
    ],
  },
  {
    id: 'calendar',
    title: 'Calendar',
    icon: 'calendar',
    tone: 'today',
    summary: 'Your schedule alongside Counterphase’s own reminders.',
    items: [
      'Switch between Upcoming, Day, Week, Month, Year and Agenda views, synced with CalDAV, ICS files and mail invitations.',
      'Add events in plain words — for example, “Lunch with Sam next Thursday at 12:30” — and keep reminders in Counterphase (separate from Apple Reminders).',
    ],
  },
  {
    id: 'saved',
    title: 'Saved',
    icon: 'saved',
    tone: 'saved',
    summary: 'Everything you keep, highlight or write down.',
    items: [
      'Save links from your feed or from an agent chat — for example, “Add these three articles to Counterphase” — with passage highlights and your own notes.',
      'Write and pin quick local notes right in Counterphase.',
      'Save items as Markdown to a local folder or your Obsidian vault, with “Open in Obsidian” and your own edits left untouched.',
    ],
  },
  {
    id: 'agent',
    title: 'Working with your agent',
    icon: 'ask',
    tone: 'agents',
    summary: 'Ask about what is on screen, let your agent act, and track work together.',
    items: [
      'Ask and act on screen: tell your agent “Archive this”, “Save this to Read later” or “Summarise this thread”, with whole-request undo.',
      'Tasks and projects: keep Today, This week and Later synced with your Markdown task list, and turn on Projects in Settings to follow progress from your project folders.',
      'Reminders and messages: get your agent’s questions and alerts in one place, and use local dictation that cleans up fillers and repeated words.',
    ],
  },
  {
    id: 'privacy',
    title: 'Learning and privacy',
    icon: 'lock',
    tone: 'today',
    summary: 'Your rules always win, and learning stays on this computer.',
    items: [
      'Feed and Brief learn on your computer from what you read, finish, save, mark with “This mattered” or dismiss — never from simply opening an item or scrolling past.',
      'Set plain-English rules — for example, “Don’t show me email from Amazon unless it’s an order update” — and pause, reset or turn learning off at any time.',
      'If your agent uses a cloud model, the learning details it uses are sent to the cloud. Mark items or accounts private to keep them out of Counterphase’s model requests.',
    ],
  },
  {
    id: 'iphone',
    title: 'The iPhone link',
    icon: 'phone',
    tone: 'voice',
    hidden: !SHOW_IPHONE_CARD,
    summary: 'Connect the Counterphase iPhone app (early testing) to this computer.',
    items: [
      'Encrypted sync over your private network or Tailscale while this computer is awake.',
      'Pair with a timed QR code in Settings, and unpair at any time.',
      'Lists, saves, dismissals and private marks stay in sync.',
    ],
  },
]);

export const VISIBLE_WHAT_IT_DOES_SECTIONS = Object.freeze(WHAT_IT_DOES_SECTIONS.filter((section) => !section.hidden));

const CORE_COPY = {
  brief: { items: ['See what needs your attention from Feed, Mail and Agenda.'] },
  feed: { items: [
    'Choose List, Cards or Flow, and mark sources or writers as favourites.',
    'Save something as you read, watch or listen. Open Saved in Feed to find it again.',
  ] },
  calendar: { title: 'Agenda' },
  agent: {
    title: 'Ask',
    summary: 'Ask about the item you have open.',
    items: ['Use Ask to summarise a thread or ask a question about an article.'],
  },
};

function sectionsFor(state) {
  if (!state?.isServerMode) return VISIBLE_WHAT_IT_DOES_SECTIONS;
  return VISIBLE_WHAT_IT_DOES_SECTIONS
    .filter(({ id }) => id !== 'saved' && (id !== 'agent' || state.server.ask))
    .map((section) => ({ ...section, ...CORE_COPY[section.id] }));
}

export function renderWhatItDoes(state) {
  return `
    <div class="wid-page">
      <header class="wid-head">
        <h1>What Counterphase can do</h1>
        <p class="wid-intro">See what you can do in Counterphase.</p>
      </header>
      <div class="wid-grid">
        ${sectionsFor(state).map(renderSection).join('')}
      </div>
      <section class="wid-restore" aria-label="${escapeHtml(GETTING_STARTED_WORDS.title)}">
        <p class="wid-restore-line">${escapeHtml(GETTING_STARTED_WORDS.restoreLine)}</p>
        <button type="button" class="btn wid-restore-btn" id="wid-show-getting-started" data-action="brief-show-getting-started">${escapeHtml(GETTING_STARTED_WORDS.restoreButton)}</button>
      </section>
    </div>`;
}

function renderSection({ id, title, icon, tone, summary, items }) {
  return `
    <section class="wid-card" id="wid-${id}" aria-labelledby="wid-title-${id}">
      <div class="wid-card-head">
        <span class="tile tone-${tone}" aria-hidden="true">${iconSvg(icon, 16)}</span>
        <div class="wid-card-titles">
          <h2 id="wid-title-${id}">${escapeHtml(title)}</h2>
          <p class="wid-summary">${escapeHtml(summary)}</p>
        </div>
        <button type="button" class="btn wid-try" data-action="try-place" data-id="${id}" aria-label="Try ${escapeHtml(title)}">Try it</button>
      </div>
      <ul class="wid-list">
        ${items.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
      </ul>
    </section>`;
}

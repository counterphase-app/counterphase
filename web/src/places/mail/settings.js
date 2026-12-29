import { INITIAL_MAIL_DAYS, MAIL_RANGE_CHOICES } from '../../shared/intake.js';
import { escapeHtml } from '../../shared/html.js';
import { renderField } from '../../shared/parts.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { languagesRead, TRANSLATION_LANGUAGES } from '../../shared/translation.js';
import { MAX_SIGNATURE } from '../../shared/mail-signature.js';

/** The rows of Mail in Settings. They are kept by the server, so they are the same in every browser. */
const chosen = (state) => state.server?.mail?.settings || {};
const isShown = (state) => Boolean(state.server?.mail?.list?.length);
const toggle = (name) => ({ kind: 'switch', value: (state) => Boolean(chosen(state)[name]), set: ({ store }, value) => void store.setMailSetting({ [name]: value }) });

/** The tick boxes under the dot on the browser tab, see frame/tabMarker.js. */
const TAB_REASONS = [['tabMarkerMail', 'Important mail'], ['tabMarkerBrief', 'A new Brief'], ['tabMarkerStories', 'Stories not to miss']];

export const MAIL_SETTINGS = [
  {
    id: 'mail.fullInbox', title: 'Sync entire Inbox', isShown,
    note: 'Downloads older Inbox mail from all connected accounts to this computer. Choose Newest first to browse it. Other folders still use the date range below. Turning this off keeps mail already downloaded.',
    synonyms: ['history', 'all mail', 'older', 'download'], control: toggle('fullInbox'),
  },
  {
    id: 'mail.days', title: 'How much mail to fetch', note: 'Older unread, starred and answered mail can come too. The rest follows while your computer is idle.', isShown,
    synonyms: ['fetch mail from the last', 'how long', 'older', 'history', 'keep', 'period', 'how far back', 'days', 'month', 'year', 'download', 'sync'],
    control: { kind: 'choice', options: MAIL_RANGE_CHOICES.map((days) => ({ value: String(days), label: days === 365 ? '1 year' : `${days} days` })), value: (state) => String(chosen(state).days || INITIAL_MAIL_DAYS), set: ({ store }, value) => void store.setMailSetting({ days: Number(value) }) },
  },
  {
    id: 'mail.done', title: 'When I archive', note: 'The mail moves in your mailbox too.', isShown,
    synonyms: ['archive button and e', 'checkmark', 'check mark', 'done', 'archive', 'delete', 'trash', 'bin', 'remove', 'what happens when i archive', 'button'],
    control: { kind: 'choice', options: [{ value: 'archive', label: 'Archive' }, { value: 'bin', label: 'Delete' }], value: (state) => chosen(state).done || 'archive', set: ({ store }, value) => void store.setMailSetting({ done: value }) },
  },
  {
    id: 'mail.section', title: 'Ask before archiving “Needs a reply”', note: 'Only when you archive the whole section at once.', isShown,
    synonyms: ['archive all', 'section', 'confirm', 'sure', 'bulk', 'everything', 'question'],
    control: toggle('asksSection'),
  },
  {
    id: 'mail.tabMarker', title: 'Show a dot on the browser tab', isShown: (state) => Boolean(state.server?.mail),
    note: 'For what is new, with its number in the tab’s title. Opening that place clears it. Private items never count.',
    synonyms: ['notifications', 'favicon', 'badge', 'important mail', 'unread', 'a new brief', 'stories not to miss', 'don’t miss', 'title', 'count', 'number'],
    value: (state) => (chosen(state).tabMarker ? TAB_REASONS.filter(([name]) => chosen(state)[name] !== false).map(([, label]) => label).join(', ') || 'Nothing ticked' : 'Off'),
    control: { ...toggle('tabMarker'), kind: 'custom', name: 'tabMarker', inSearch: true },
  },
  {
    id: 'mail.read', title: 'Mark as read when opened', note: (state) => `In your mailbox too. Without it, use ${shortcutLabelOf(state.shortcuts, 'markRead')}.`, isShown,
    synonyms: ['unread', 'seen', 'bold', 'open', 'automatic'],
    control: toggle('marksRead'),
  },
  {
    id: 'mail.pictures', title: 'Pictures in mail', note: 'Loading them can tell the sender that you read the mail.', isShown,
    synonyms: ['images', 'remote', 'tracking', 'pixel', 'load', 'external', 'newsletter', 'privacy'],
    control: { kind: 'choice', options: [{ value: 'ask', label: 'Ask each time' }, { value: 'load', label: 'Always show' }], value: (state) => (chosen(state).asksPictures === false ? 'load' : 'ask'), set: ({ store }, value) => void store.setMailSetting({ asksPictures: value === 'ask' }) },
  },
  {
    id: 'mail.readLanguages', title: 'Languages I read',
    note: 'Mail and Feed in another language offer Translate. Your AI only translates when you press it.',
    isShown: (state) => Boolean(state.server?.mail),
    synonyms: ['language', 'languages', 'translate', 'translation', 'foreign', 'english', 'french', 'german', 'spanish'],
    value: (state) => languagesRead(chosen(state).readLanguages).map((code) => TRANSLATION_LANGUAGES[code] || code).join(', '),
    control: { kind: 'custom', name: 'readLanguages' },
  },
  {
    id: 'mail.signAs', title: 'Sign mail as',
    note: 'Counterphase puts it at the end of mail you write here, by hand or with your agent. Leave it empty to end without a name.',
    isShown,
    synonyms: ['signature', 'sign', 'sign off', 'name', 'closing', 'reply', 'agent', 'regards', 'footer', 'account'],
    value: (state) => chosen(state).signAs || 'None',
    control: { kind: 'custom', name: 'mailSignAs' },
  },
  {
    id: 'mail.attachFolders', title: 'Folders agents may attach files from',
    note: 'Hidden files and keys are always refused.',
    isShown,
    synonyms: ['files your agent may attach', 'attachment', 'attachments', 'files', 'folder', 'folders', 'agent', 'share', 'send'],
    value: (state) => {
      const list = chosen(state).attachFolders || [];
      return list.length ? `${list.length} ${list.length === 1 ? 'folder' : 'folders'}` : 'None';
    },
    control: { kind: 'custom', name: 'attachFolders' },
  },
];

/** One name for every account. With more accounts, each can have a text of its own in its place. */
export function renderMailSignAs(state) {
  const accounts = state.server?.mail?.list || [];
  const { signAs = '', signsMail } = chosen(state);
  const idea = ({ source, signatureIdea }) => (signatureIdea && !signAs
    ? `<p class="signature-idea"><span>Sign as “${escapeHtml(signatureIdea)}”?</span> <button type="button" class="text-btn" data-action="mail-signature-use" data-account="${escapeHtml(source)}">Use</button></p>` : '');
  const isEach = accounts.length > 1 || accounts.some(({ signature }) => signature);
  return `<div class="mail-signatures">
    ${renderField({ id: 'mail-sign-as', label: 'Sign mail as', hint: 'Leave empty for no name', value: signAs, attributes: 'data-action="mail-sign-as" maxlength="80"', hasMic: false })}
    ${isEach ? '' : accounts.map(idea).join('')}
    <div class="mail-signature-on"><span id="mail-signature-on">Add my signature to mail I write here</span><button type="button" role="switch" class="switch" data-action="mail-signature-switch" aria-checked="${signsMail !== false}" aria-labelledby="mail-signature-on"><i></i></button></div>
    ${isEach ? accounts.map((account) => {
      const id = `mail-signature-${escapeHtml(account.source.replace(/[^\w-]/g, '-'))}`;
      return `<div class="mail-signature" data-key="${id}"><b>${escapeHtml(account.label)}</b>
        ${renderField({ id, label: `Signature for ${account.label}`, hint: signAs ? `As above: ${signAs}` : 'Only for this account', value: account.signature || '', rows: 3, attributes: `data-action="mail-signature" data-account="${escapeHtml(account.source)}" maxlength="${MAX_SIGNATURE}"`, hasMic: false })}
        ${account.signature ? '' : idea(account)}</div>`;
    }).join('') : ''}
  </div>`;
}

export function renderTabMarker(state) {
  const settings = chosen(state);
  return `<div class="tab-marker">
    <button type="button" role="switch" class="switch" id="control-mail.tabMarker" data-action="switch-setting" data-id="mail.tabMarker" aria-checked="${Boolean(settings.tabMarker)}" aria-labelledby="label-mail.tabMarker"><i></i></button>
    <fieldset class="read-languages switch-list"><legend class="sr-only">What the dot is for</legend>${TAB_REASONS.map(([name, label]) =>
      `<label><input type="checkbox" class="switch" role="switch" id="tab-reason-${name}" data-action="tab-reason" value="${name}" ${settings[name] !== false ? 'checked' : ''} ${settings.tabMarker ? '' : 'disabled'}> ${label}</label>`).join('')}</fieldset>
  </div>`;
}

export function renderReadLanguages(state) {
  const read = languagesRead(chosen(state).readLanguages);
  return `<fieldset class="read-languages"><legend class="sr-only">Languages I read</legend>${Object.entries(TRANSLATION_LANGUAGES).map(([code, name]) =>
    `<label><input type="checkbox" data-action="read-language" value="${code}" ${read.includes(code) ? 'checked' : ''} ${read.length === 1 && read.includes(code) ? 'disabled title="Keep at least one"' : ''}> ${escapeHtml(name)}</label>`).join('')}</fieldset>`;
}

export const mailSettingChanges = {
  'read-language'({ store, el }) {
    const picked = [...el.closest('fieldset').querySelectorAll('input[data-action="read-language"]:checked')].map((box) => box.value);
    if (picked.length) void store.setMailSetting({ readLanguages: picked });
  },
  'tab-reason': ({ store, el }) => void store.setMailSetting({ [el.value]: el.checked }),
  'mail-signature': ({ store, el }) => void store.setSignature(el.dataset.account, { text: el.value }),
  'mail-sign-as': ({ store, el }) => void store.setSignature('', { text: el.value }),
};

export function renderAttachFolders(state) {
  const folders = chosen(state).attachFolders || [];
  const err = state.mail?.attachFolderError || '';
  return `
    <div class="attach-folders">
      ${folders.length ? `<ul class="attach-folders-list">${folders.map((folder) => `
        <li><code>${escapeHtml(folder)}</code><button type="button" class="text-btn" data-action="mail-remove-attach-folder" data-folder="${escapeHtml(folder)}">Remove</button></li>`).join('')}</ul>`
        : '<span class="setting-note">None yet. Your agent can only attach files from folders you add here.</span>'}
      <div class="attach-folders-add">
        <input id="mail-attach-folder-input" type="text" placeholder="~/Documents/Share" aria-label="Folder path" autocomplete="off" />
        <button type="button" class="btn" data-action="mail-add-attach-folder">Add folder</button>
      </div>
      ${err ? `<p class="attach-folders-err" role="alert">${escapeHtml(err)}</p>` : ''}
    </div>`;
}

export const attachFolderActions = {
  async 'mail-add-attach-folder'({ store, root }) {
    const input = root.querySelector('#mail-attach-folder-input');
    if (!input) return;
    const ok = await store.addAttachFolder(input.value);
    if (ok) input.value = '';
  },
  'mail-remove-attach-folder': ({ store, el }) => void store.removeAttachFolder(el.dataset.folder),
};

export const MAIL_LOG_SETTING = {
  id: 'privacy.mailChanges', title: 'Changes made to your mailbox', note: 'Everything that Counterphase changed there, and the way back.', isShown,
  synonyms: ['log', 'history', 'undo', 'archived', 'deleted', 'moved', 'trash', 'bin', 'get back', 'recently changed', 'what happened'],
  control: { kind: 'button', label: 'Show', run: ({ hooks }) => hooks.openMailChanges?.() },
};

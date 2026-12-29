import { summaryButton } from '../../reader/summaryControl.js';
import { canAskAbout } from '../ask/dock.js';
import { canForward } from './compose.js';
import { isNoReply, mailKind } from './kinds.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';

import { renderFollowUpButton } from './followUps.js';
import { canFocus } from '../../reader/focus/state.js';

const ONLY_READ = ['drafts', 'sent'];

/** What can be done with the open mail. */
export function renderMailCommands(state, item, act, designed = false) {
  const id = escapeHtml(item.id);
  const isDone = item.status === 'done';
  const isLater = item.status === 'later';
  const box = item.mail?.box || 'inbox';
  const isInbox = box === 'inbox' && state.items.some((one) => one.id === item.id);
  const isBack = isDone || !isInbox;
  const doneKey = shortcutLabelOf(state.shortcuts, 'done');
  const laterKey = shortcutLabelOf(state.shortcuts, 'later');
  const kind = mailKind(item);
  const newsletter = kind === 'newsletter';
  const mayForward = canForward(state, item);
  const mayReply = mayForward && ['person', 'newsletter'].includes(kind) && !['drafts', 'junk'].includes(box)
    && !isNoReply(item, state.mail.details[item.id]);
  const writingActions = [
    ...(mayReply ? [['reply', 'mail-answer', 'reply', 'Reply'], ['replyAll', 'mail-reply-all', 'reply', 'Reply all']] : []),
    ...(mayForward ? [['forward', 'mail-forward', 'forward', 'Forward']] : []),
  ];
  const archiveFirst = ['alert', 'delivery', 'receipt'].includes(kind) && isInbox && !isDone;
  const archive = ONLY_READ.includes(box) ? '' : archiveFirst
    ? act('mail-archive-message', 'archive', 'Archive', doneKey)
    : act('done', isBack ? 'undo' : 'archive', isBack ? 'Back to inbox' : doneLabel(state), doneKey);
  const saved = Boolean(item.saved) || state.server?.mail?.readLater?.some((one) => one.id === item.id);
  // Only the text, in Counterphase's type, with the timer, sound and highlights (reader/focus).
  // A plain mail is easy to read already, so there the button is the first to give its room to the others.
  const isHtml = Boolean(state.mail.details[item.id]?.html);
  const focusKey = shortcutLabelOf(state.shortcuts, 'readingView');
  const focusButton = (cls) => (canFocus({ ...state, selectedItem: item })
    ? `<button type="button" class="${cls}" data-action="open-focus" data-id="${id}" data-toolbar-icon="focus"${focusKey ? ` data-toolbar-key="${escapeHtml(focusKey)}"` : ''} data-toolbar-priority="${isHtml ? 88 : 5}" title="Read only the text${focusKey ? ` (${escapeHtml(focusKey)})` : ''}">${iconSvg('focus', cls === 'btn' ? 16 : 17)}${cls === 'btn' ? '<span>Focus</span>' : 'Focus'}</button>` : '');
  if (designed) {
    const action = (name, icon, label, attrs = '', cls = 'b') =>
      `<button type="button" class="${cls}" data-action="${name}" data-id="${id}" data-toolbar-icon="${icon}" ${attrs}>${iconSvg(icon, 17)}${label}</button>`;
    // Mail from a person is answered: Reply comes first and Summarise after it. A newsletter or a notice is read or
    // summed up: Summarise comes first and Reply is in the menu.
    const summariseFirst = kind !== 'person' && Boolean(summaryButton(state, item));
    const summarise = summaryButton(state, item, { keep: true, primary: summariseFirst });
    const replies = writingActions.map(([key, name, icon, label]) => {
      const shortcut = escapeHtml(shortcutLabelOf(state.shortcuts, key));
      const inMenu = summariseFirst && key !== 'forward';
      const placement = inMenu ? 'data-toolbar-folded data-overflowed' : summariseFirst ? '' : key === 'reply' ? 'data-toolbar-keep' : mayReply ? 'data-mail-reply-choice' : '';
      return action(name, icon, label, `title="${label} (${shortcut})" data-toolbar-key="${shortcut}" ${placement}`, key === 'reply' && !summariseFirst ? 'b p' : 'b');
    });
    const replyMenu = mayReply && !summariseFirst
      ? action('open-menu', 'down', '', 'data-mail-reply-menu data-overflowed data-menu="mail-reply-options" aria-haspopup="menu" aria-label="Reply options"', 'b p reply-options') : '';
    const later = isInbox && !isDone ? (isLater ? act('later', 'later', 'Not later', laterKey, { isOn: true })
      : action('open-menu', 'later', 'Later', 'data-menu="mailLater" aria-haspopup="menu"', 'b desk')) : '';
    const primary = summariseFirst ? summarise + archive + replies.join('')
      : mayReply ? replies[0] + replyMenu + summarise + replies.slice(1).join('') + archive
        : archive + replies.join('') + summarise;
    // Summarise is always in the row; More and Less like this in ···.
    // Ask is the bar at the foot; where the foot is the reply bar, Ask waits in ··· instead.
    const ask = canAskAbout(state, item) ? action('open-ask', 'ask', 'Ask', 'data-toolbar-folded data-overflowed') : '';
    return primary + later + ask
      + (!ONLY_READ.includes(box) ? act('mail-newsletter-save', saved ? 'savedFill' : 'saved', saved ? 'Saved' : 'Save', shortcutLabelOf(state.shortcuts, 'save'), { isOn: saved }) : '')
      + focusButton('b')
      + (item.private ? action('open-menu', 'lock', 'Private', 'data-menu="private" aria-haspopup="menu"') : '')
      + action('open-menu', 'dots', '', `data-toolbar-keep data-menu="item"${state.felt?.[item.id] ? ' data-felt' : ''} aria-haspopup="menu" aria-label="More actions"`, 'ib push');
  }
  return `
    <div class="commands tone-mail" role="toolbar" aria-label="Actions for this mail">
      <div class="commands-strip">
        ${item.private ? `<button type="button" class="private-pill" data-action="open-menu" data-menu="private" data-id="${id}" aria-haspopup="menu">${iconSvg('lock', 15)}<span>Private</span></button>` : ''}
        ${!ONLY_READ.includes(box) ? act('mail-newsletter-save', saved ? 'savedFill' : 'saved', saved ? 'Saved' : 'Save', shortcutLabelOf(state.shortcuts, 'save'), { isOn: saved }) : ''}
        ${archiveFirst ? archive : ''}
        ${writingActions.map(([key, name, icon, label]) => act(name, icon, label, shortcutLabelOf(state.shortcuts, key))).join('')}
        ${archiveFirst ? '' : archive}
        ${isInbox && !isDone ? (isLater ? act('later', 'later', 'Not later', laterKey, { isOn: true }) : `<button type="button" class="btn" data-action="open-menu" data-menu="mailLater" data-id="${id}" aria-haspopup="menu" title="Later (${escapeHtml(laterKey)} for tomorrow)">${iconSvg('later', 16)}<span>Later</span></button>`) : ''}
        ${summaryButton(state, item, { cls: 'btn' })}
        ${kind === 'person' ? renderFollowUpButton(state, item) : ''}
        ${focusButton('btn')}
      </div>
      <button type="button" class="btn is-dots" data-action="open-menu" data-menu="item" data-id="${id}"${state.felt?.[item.id] ? ' data-felt' : ''} aria-haspopup="menu" aria-label="More actions" title="More actions">${iconSvg('dots', 17)}</button>
    </div>`;
}

/** What the check mark does, as the person chose it. */
export const doneLabel = (state) => (state.server?.mail?.settings?.done === 'bin' ? 'Delete' : 'Archive');

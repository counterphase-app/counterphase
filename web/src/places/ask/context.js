import { escapeHtml as esc } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { hasAi } from './words.js';
import { renderCompose } from '../mail/compose.js';
import { isForAgent } from '../mail/voice.js';

const media = item => ['podcast','video'].includes(item.kind);
const writable = state => state.calendar?.calendars?.filter(c => c.canWrite) || [];
const available = (state, item) => item && !state.isReadOnly && !item.private && !item.hiddenBy && !item.lowered && !item.localLabel?.localOnly;
export function contextSource(state, id) {
  const item = state.items.find(i => i.id === id);
  return available(state, item) ? item : null;
}

export function canPrepareNotes(state, item) {
  const kb = state.server?.knowledge;
  return available(state,item) && hasAi(state) && kb?.folder && kb.isAvailable &&
    (['reading','podcast','video'].includes(item.kind) ||
      (item.mail?.category === 'newsletter' && isForAgent(state,item)));
}

/** The kinds of story, as the sorter marked them (`ANGLES` in server/modules/ai/prompt.mjs), that make a case. */
const ARGUED = new Set(['opinion', 'analysis']);
/** Only a mark says that there is an argument. A report, an unmarked item and a newsletter get the neutral words. */
export const isArgued = (item) => ARGUED.has(item?.angle);

/** Whether an item may go along with a question from the page. */
export const canAttach = (state, item) => Boolean(available(state, item)) && (!item.mail || isForAgent(state, item));

/** @param {string[]} [cited]   What a paragraph of the Brief cites: the question goes with all of it, not only with `item` */
export function contextButtons(state, item, preferred = '', limit = Infinity, look = '', cited = []) {
  if (!available(state, item)) return '';
  const classes = look ? ` class="${esc(look)}"` : '';
  const button = (kind, icon, label, about = '') => `<button type="button"${classes} data-action="context-open" data-id="${esc(item.id)}" data-kind="${kind}"${about} title="${esc(item.title)}">${iconSvg(icon,14)}${esc(label)}</button>`;
  const actions = [];
  const wants = action => !preferred || preferred === action;
  if (item.mail?.box === 'inbox') {
    const suggestion = !item.mail.isAnswered && isForAgent(state,item) && item.mail.replies?.[0];
    if (wants('reply')) actions.push(button(suggestion ? 'suggest' : 'reply','reply',suggestion ? 'Draft · ' + suggestion.label : 'Draft reply'));
    if (wants('reminder') && state.reminders) actions.push(button('reminder','clock','Remind me'));
    if (wants('event') && writable(state).length && /\b(today|tomorrow|\w+day|\d{1,2}[:/]\d{2}|meeting|appointment|invitation)\b/i.test([item.title,item.mail.ask,item.body].join(' '))) actions.push(button('event','calendar','Add to calendar'));
  }
  if (wants('explain') && hasAi(state) && (item.mail ? item.mail.category === 'newsletter' && isForAgent(state,item)
    : ['reading','social','podcast','video'].includes(item.kind))) {
    const about = cited.length > 1 ? ` data-cited="${esc(cited.join(' '))}"` : '';
    actions.push(isArgued(item) ? button('argue','ask','Explore the argument',about) : button('ask','ask','Tell me more',about));
  }
  if (wants('notes') && canPrepareNotes(state,item)) {
    actions.push(button('notes','folder',state.server.knowledge.isObsidian ? 'Summarise for Obsidian' : 'Summarise for notes'));
  }
  if (wants('later') && media(item) && !item.saved) actions.push(`<button type="button"${classes} data-action="save" data-id="${esc(item.id)}">${iconSvg('saved',14)}${item.kind === 'video' ? 'Watch later' : 'Listen later'}</button>`);
  return actions.length ? `<div class="context-actions tone-${item.mail ? 'mail' : 'media'}">${actions.slice(0, limit).join('')}</div>` : '';
}

export function renderContext(state) {
  const {id, kind, busy, done} = state.ask.context;
  const item = contextSource(state,id);
  const close = `<button class="text-btn" type="button" data-action="context-close" ${busy ? 'disabled' : ''}>Done</button>`;
  if (!item || (state.ask.context.chat && !isForAgent(state,item)) || item.mail?.box !== 'inbox') return `<p role="status">This message is no longer available. ${close}</p>`;
  const reply = kind === 'reply';
  const event = kind === 'event';
  const answer = state.mail.details[id]?.answer;
  const one = state.mail.drafts[answer];
  const field = (name,type,label,value='') => {
    const input = `<input required type="${type}" name="${name}" aria-label="${label}" data-draft="context-${kind}-${esc(id)}-${name}" value="${esc(value)}">`;
    return `<label>${label}${type === 'text' ? withMic(input, { ai: false }) : input}</label>`;
  };
  // A reply deadline can seed a reminder, but is not the meeting time.
  const due = !event && isForAgent(state,item) && Number.isFinite(item.mail.due) && item.mail.due > Date.now() ? new Date(item.mail.due) : null;
  const local = due ? new Date(due.getTime() - due.getTimezoneOffset()*60000).toISOString() : '';
  const editor = () => `<form data-form="context-plan" data-key="${kind}-${esc(id)}">
    ${field('title','text','Title',item.title)}
    ${field('day','date','Date',local.slice(0,10))}${field('time','time','Time',local.slice(11,16))}
    ${event ? `<label>Calendar<select name="calendar" required>${writable(state).map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label>` : ''}
    <button type="submit" class="btn primary" ${busy ? 'disabled' : ''}>${event ? 'Create event' : 'Create reminder'}</button>
    </form>`;
  function body() {
    if (done) return '<p role="status">Added to Agenda</p>';
    if (!reply) return editor();
    if (state.mail.opening === id) return 'Opening draft…';
    if (!one) return 'Draft unavailable.';
    const otherReply = state.mail.details[state.selectedId]?.answer && state.selectedId !== id;
    if (state.mail.writing || state.selectedItem?.mail?.box === 'drafts' || otherReply) return 'Close the open mail editor to continue here.';
    return renderCompose(state,answer);
  }
  return `<section class="context-editor" data-key="side-${kind}-${esc(id)}">
    <header><strong>${reply ? 'Reply' : event ? 'Calendar event' : 'Reminder'}</strong>${close}</header>
    <p>${iconSvg('mail',14)} ${esc(reply && one?.fields.subject || item.title)}</p>
    ${body()}
  </section>`;
}

import { renderTime } from '../../shared/itemTime.js';
import { playableOf } from '../../player/playable.js';
/** One question with its answer: the text, what was done, what waits for the person, and where it comes from. */
import { displayUrlHost, escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { PRIVATE_LEFT } from './words.js';
import { renderTranscriptOffer } from './transcriptOffer.js';
import { settingsAskLine } from '../settings/askLine.js';
import { aboutItem, documentFileName, documentMarkdown, documentText, inertMarkdown, markdownOf, plainOf } from '../../shared/noteDocument.js';
import { renderRich } from '../../shared/richText.js';

const MAX_SOURCES = 5;
const MAX_NAMED = 4;
const plain = (text) => escapeHtml(text.replace(/\s+/g, ' ').trim());

/** A link, because a long title has to go on in the next line. */
const itemLink = ({ item, title }) => `<a class="ask-item" href="/?item=${encodeURIComponent(item)}" data-action="open-ask-source" data-id="${escapeHtml(item)}">${plain(title)}</a>`;

/** The whole address is there to read before anyone opens it. Counterphase itself loads nothing from it. */
function renderLink({ link, isMail, words }) {
  if (!isSafeExternalHref(link)) return escapeHtml(words || link);
  // With other words, the site it goes to still stands beside them.
  if (words) return `<a class="ask-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(words)}</a> <span class="ask-from-mail">${escapeHtml(displayUrlHost(link))}</span>`;
  return `<a class="ask-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(link)}</a>${isMail ? ' <span class="ask-from-mail">link from a mail</span>' : ''}`;
}

/** A picture of an item, by its place in it. It is loaded as the reader loads it: through this server, and one of a mail only once the person let that mail's pictures load. */
function renderPicture({ picture, part, words = '', isMail }, state) {
  const item = state?.items?.find((one) => one.id === picture) || (state?.selectedItem?.id === picture ? state.selectedItem : null);
  if (!item || item.private) return '';
  const caption = words ? `<figcaption dir="auto">${escapeHtml(words)}</figcaption>` : '';
  if (isMail) {
    const found = state.mail?.pictures?.[picture]?.found?.[part];
    return typeof found === 'string' && found.startsWith('data:image/')
      ? `<figure class="ask-picture"><img src="${escapeHtml(found)}" alt="${escapeHtml(words)}">${caption}</figure>`
      : `<figure class="ask-picture"><p class="ask-line">Show the pictures in the mail to see this one here.</p>${caption}</figure>`;
  }
  const at = part === undefined ? '' : ` data-part="${escapeHtml(part)}"`;
  const key = `ask-picture-${escapeHtml(picture)}-${escapeHtml(part ?? 'lead')}`;
  return `<figure class="ask-picture"><span class="article-picture" data-picture="${escapeHtml(picture)}" data-size="large"${at} data-key="${key}" data-kept data-alt="${escapeHtml(words)}"></span>${caption}</figure>`;
}

/** The answer with its marks. Everything in it is escaped, and items, links and pictures are drawn here and nowhere else. */
export const renderText = (parts, state) => renderRich(parts, { level: 4, draw: (part) => ('picture' in part ? renderPicture(part, state) : 'link' in part ? renderLink(part) : itemLink(part)) });

const MAX_TALK = 280;
const SAVE_RE = /\b(?:sav(?:e|ed|ing)|notes? folder|obsidian|vault)\b/i;

/** What Ask wrote for keeping, apart from what the answer has already. */
const writtenTexts = (turn) => (turn.texts || []).filter(({ isInAnswer }) => !isInAnswer);

/** The text of a turn as one document: what was written for keeping, and the answer too when it says something of its own. */
export function documentOf(turn, state) {
  const itemOf = (id) => state.items?.find((one) => one.id === id) || null;
  const texts = writtenTexts(turn);
  const isTalk = texts.length > 0 && plainOf(turn.parts).length < MAX_TALK;
  const all = [...(isTalk ? [] : [turn.parts || []]), ...texts.map(({ parts }) => parts)];
  const joined = (write) => all.map(write).filter(Boolean).join('\n\n');
  const body = joined((parts) => markdownOf(parts, itemOf));
  if (!body) return null;
  const only = turn.texts?.length === 1 ? turn.texts[0] : null;
  const id = only?.item || (!only && turn.sources?.length === 1 ? turn.sources[0].id : '');
  const item = id ? itemOf(id) : null;
  const known = item?.title || turn.sources?.find((one) => one.id === id)?.title;
  return { title: only?.title || known || turn.text.replace(/\s+/g, ' ').slice(0, 80), body, plain: joined(plainOf), item, ...(id ? { id } : {}) };
}

/** The file of a turn, the same for every way to keep it. */
export function fileOf(turn, state, at = Date.now()) {
  const found = documentOf(turn, state);
  if (!found) return null;
  const about = { title: found.title, ...aboutItem(found.item), at };
  return { ...found, at, content: documentMarkdown({ ...about, body: found.body }), text: documentText({ ...about, body: found.plain }) };
}

/** Headings of an answer stand under the question, which has the second level. */
const lowered = (body) => body.replace(/^(#{1,4})(?=\s)/gm, '##$1');

/** All of the conversation that is open, as one Markdown file. Null while there is nothing to keep. */
export function conversationFile(state, at = Date.now()) {
  const { conversation, list = [], id } = state.ask;
  const turns = (conversation?.turns || []).filter((turn) => turn.state !== 'working');
  const itemOf = (one) => state.items?.find((item) => item.id === one) || null;
  const body = turns.map((turn) => {
    const said = [turn.parts || [], ...writtenTexts(turn).map(({ parts }) => parts)].map((parts) => markdownOf(parts, itemOf)).filter(Boolean).join('\n\n');
    return `## ${inertMarkdown(turn.text.replace(/\s+/g, ' ').trim())}\n\n${lowered(said) || '(No answer.)'}`;
  }).join('\n\n');
  if (!body) return null;
  const title = conversation.title || list.find((one) => one.id === id)?.title || 'Conversation';
  return { fileName: documentFileName(title, at), content: documentMarkdown({ title, at, body }) };
}

function renderKeep(turn, state) {
  if (!state.isServerMode || turn.state === 'working' || !documentOf(turn, state)) return '';
  const id = escapeHtml(turn.id);
  const kb = state.server?.knowledge;
  const { problems = {}, kept = {} } = state.ask;
  const hasCard = turn.cards?.some((card) => card.kind === 'save-notes' && card.state === 'waiting');
  const act = (action, label, more = '') => `<button type="button" class="link" data-action="${action}" data-id="${id}" ${more}>${label}</button>`;
  // While a card asks about the save, its buttons do that.
  const save = state.isReadOnly || !kb || hasCard ? ''
    : !kb.folder ? act('ask-notes-folder-text', 'Choose notes folder…')
      : act('ask-save-text', kb.isObsidian ? 'Save to Obsidian' : 'Save to notes', state.ask.saving === turn.id ? 'disabled' : '');
  const line = problems[turn.id] ? `<p class="ask-kept is-problem" role="alert">${escapeHtml(problems[turn.id])}</p>`
    : kept[turn.id] ? `<p class="ask-kept" role="status">Saved as ${escapeHtml(kept[turn.id])}</p>` : '';
  return `<div class="ask-keep" data-key="keep-${id}">${save}${act('open-menu', 'Export…', 'data-menu="ask-export" aria-haspopup="menu"')}${act('ask-copy-text', 'Copy')}</div>${line}`;
}

const button = (action, label, { id, more = '', isFirst = false }) => `<button type="button" class="btn ${isFirst ? 'is-first' : ''}" data-action="${action}" data-id="${id}" ${more}>${label}</button>`;

function renderReceipt({ id, label, title, count, detail, where, canUndo, undone, undoLabel, undoWith }, busy) {
  let name = count > 1 ? `${label}: ${count} items` : label;
  let about = title ? `${title}${count > MAX_NAMED ? ` and ${count - MAX_NAMED} more` : ''}` : detail || '';
  if (!undone && title && count === 1 && label === 'Pinned to Brief') {
    name = `Pinned “${title}” to your Brief.`;
    about = detail || '';
  } else if (!undone && title && count === 1 && label === 'Added to today’s Brief') {
    name = `Added “${title}” to today’s Brief.`;
    about = detail || '';
  } else if (!undone && title && ['Task added', 'Project added', 'Task updated', 'Project updated'].includes(label)) {
    name = `${label}: ${title}.`;
    about = '';
  } else if (!undone && title && (label === 'Reminder set' || label === 'Added a reminder')) {
    name = `Reminder set${where ? ` in ${where}` : ''}: ${title}${detail ? ` · ${detail}` : ''}.`;
    about = '';
  }
  return `
    <div class="ask-card ${undone ? 'is-off' : ''}" data-key="receipt-${id}">
      <header>${iconSvg(undone ? 'undo' : 'check', 16)}<b>${undone ? (undoLabel ? escapeHtml(undoLabel) : `Undone: ${escapeHtml(name[0].toLowerCase() + name.slice(1))}`) : escapeHtml(name)}</b>${canUndo && !undone && !undoWith ? `<button type="button" data-action="ask-undo" data-id="${id}" aria-label="Undo: ${escapeHtml(name)}" ${busy.has(id) ? 'disabled' : ''}>Undo</button>` : ''}</header>
      ${about ? `<p>${plain(about)}</p>` : ''}
    </div>`;
}

const named = (items, count) => `<ul class="ask-named">${items.slice(0, MAX_NAMED).map(({ title }) => `<li>${plain(title)}</li>`).join('')}${count > MAX_NAMED ? `<li>and ${count - MAX_NAMED} more</li>` : ''}</ul>`;

/** A card belongs to Counterphase. The agent can ask for one and has no way to press it. */
function renderCard(card, state) {
  const { id, kind, count, items, text } = card;
  let title = kind === 'setting' ? settingsAskLine(card.row) : card.title;
  const open = (body, icon, buttons) => `
    <div class="ask-card is-waiting" data-key="card-${id}" role="group" aria-label="Confirmation required">
      <header>${iconSvg(icon, 16)}<b>${escapeHtml(title)}</b></header>${body}<footer>${buttons}</footer>
    </div>`;
  const closed = (words) => `<div class="ask-card is-off" data-key="card-${id}"><header>${iconSvg('close', 16)}<b>${words}</b></header><p>${plain(title)}</p></div>`;
  // The text stays above, with its own way to save it.
  if (card.state === 'dismissed') return kind === 'save-notes' ? '' : closed('You said no');
  if (kind === 'choice') {
    if (card.state !== 'waiting') return '';
    return open('', 'many', items.map((item) => `<button type="button" class="ask-choice" data-action="ask-choose" data-id="${escapeHtml(item.id)}" data-card="${id}">${iconSvg(item.kind, 15)}<span>${plain(item.title)}${item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ''}</span></button>`).join(''));
  }
  if (kind === 'rule') {
    const proposal = state.rules?.proposals.find((one) => one.text === text);
    if (!proposal) return card.state === 'waiting' && !state.rules ? '' : closed('You already answered this suggestion');
    return open('<p>Preview which items this rule would move before you apply it.</p>', 'later', button('ask-rule', 'See what it would do', { id: escapeHtml(proposal.id), isFirst: true }) + button('ask-no-rule', 'No rule', { id, more: `data-proposal="${escapeHtml(proposal.id)}"` }));
  }
  // Design, 16 Dec: what only changes in Settings is asked here; only the person's press goes there.
  if (kind === 'setting') {
    if (card.state !== 'waiting') return '';
    return open('', 'gear', `<button type="button" class="btn is-first" data-action="open-setting" data-id="${escapeHtml(card.row || '')}">Open</button>${button('ask-no', 'Not now', { id })}`);
  }
  if (kind === 'queue') {
    if (card.state !== 'waiting') return card.state === 'done' ? closed('Playback requested') : '';
    const order = state.ask.queueEdits[id] || items.map((item) => item.id);
    const available = order.flatMap((id) => state.items.find((item) => item.id === id && !item.private && !item.localLabel?.localOnly && playableOf(item, state)) || []);
    const controls = (item, label, act, disabled = false) => `<button type="button" class="btn" data-action="ask-queue-edit" data-id="${escapeHtml(item.id)}" data-card="${id}" data-move="${act}" aria-label="${label} ${escapeHtml(item.title)}" ${disabled ? 'disabled' : ''}>${label}</button>`;
    const body = available.length ? `<ol class="ask-queue">${available.map((item, index) => `<li><b>${escapeHtml(item.title)}</b><div>${controls(item, 'Move up', 'up', index === 0)}${controls(item, 'Move down', 'down', index === available.length - 1)}${controls(item, 'Remove', 'remove')}</div></li>`).join('')}</ol>` : '<p>No playable episodes remain.</p>';
    return open(body, 'queue', `<button type="button" class="btn is-first" data-action="ask-play-queue" data-id="${id}" ${available.length ? '' : 'disabled'}>Play</button>` + button('ask-no', 'Discard', { id }));
  }
  if (kind === 'reminder' && card.state === 'waiting') {
    const { title: name, day, time, days } = card.plan;
    const date = days
      ? `<label>Date<select required name="day" data-action="ask-review-date" data-draft="ask-card-${id}-day"><option value="">Choose a Friday</option>${days.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(new Date(value + 'T12:00:00Z').toLocaleDateString('en-GB', { dateStyle: 'full', timeZone: 'UTC' }))}</option>`).join('')}</select></label>`
      : `<label>Date<input type="date" name="day" data-draft="ask-card-${id}-day" value="${escapeHtml(day || '')}"></label>`;
    return open(`<form id="ask-review-${id}" class="ask-review" data-form="ask-review" data-id="${id}">
      <label>Title${withMic(`<input name="title" aria-label="Title" data-draft="ask-card-${id}-title" required maxlength="200" value="${escapeHtml(name)}">`, { ai: false })}</label>
      ${date}<label>Time<input type="time" name="time" data-draft="ask-card-${id}-time" value="${escapeHtml(time || '')}"></label>
    </form>`, 'clock', `<button type="submit" form="ask-review-${id}" class="btn is-first" ${days ? 'disabled' : ''}>Add reminder</button>` + button('ask-no', 'Discard', { id }));
  }
  if (kind === 'save-notes') {
    if (card.state !== 'waiting') return '';
    const kb = state.server?.knowledge;
    const hasFolder = Boolean(kb?.folder);
    const isObsidian = hasFolder ? Boolean(kb?.isObsidian) : Boolean(card.isObsidian);
    const itemTitle = items?.[0]?.title;
    const heading = itemTitle
      ? (hasFolder && isObsidian ? `Save “${itemTitle}” to Obsidian?` : `Save “${itemTitle}” to your notes?`)
      : title;
    const body = !hasFolder
      ? '<p>Choose where to save your notes.</p>'
      : card.summary
        ? `<form id="ask-review-${id}" data-form="ask-review" data-id="${id}" class="ask-review"><details><summary>Edit before saving</summary><label>Summary${withMic(`<textarea name="summary" aria-label="Summary" data-draft="ask-card-${id}-summary" rows="6" maxlength="20000">${escapeHtml(card.summary)}</textarea>`, { ai: false })}</label></details></form>`
        : '';
    // The button names the place; the whole path is its title.
    const name = hasFolder ? kb.folder.split(/[\\/]+/).filter(Boolean).at(-1) || kb.folder : '';
    const label = escapeHtml(`${isObsidian ? 'Save to Obsidian' : 'Save to notes'} in ${name}`);
    const where = hasFolder ? `title="${escapeHtml(kb.folder)}"` : '';
    const choose = button('ask-notes-folder', 'Choose notes folder…', { id, isFirst: !hasFolder });
    const isGone = hasFolder && kb.isAvailable === false;
    const primary = hasFolder
      ? (card.summary ? `<button type="submit" form="ask-review-${id}" class="btn is-first" ${where}>${label}</button>` : button('ask-yes', label, { id, more: where, isFirst: true })) + (isGone ? choose : '')
      : choose;
    return `
      <div class="ask-card is-waiting" data-key="card-${id}" role="group" aria-label="Confirmation required">
        <header>${iconSvg('folder', 16)}<b>${escapeHtml(heading)}</b></header>${body}${isGone ? '<p>This folder isn’t on this computer.</p>' : ''}${state.ask.problems?.[id] ? `<p class="ask-kept is-problem" role="alert">${escapeHtml(state.ask.problems[id])}</p>` : ''}<footer>${primary + button('ask-no', 'Not now', { id })}</footer>
      </div>`;
  }
  if (card.state !== 'waiting') return '';
  const cancel = button('ask-no', 'No', { id });
  if (kind === 'delete') {
    const kindsKnown = items?.length === count;
    const mailOnly = kindsKnown && items.every(({ kind: itemKind }) => itemKind === 'mail');
    const notesOnly = kindsKnown && items.every(({ kind: itemKind }) => itemKind === 'note');
    let label = 'Confirm changes';
    let explanation = '<p>Mail moves to the Bin. Notes are deleted from Counterphase.</p>';
    if (mailOnly) {
      label = 'Move to Bin';
      title = count === 1 ? `Move “${items[0].title}” to the Bin?` : `Move ${count} messages to the Bin?`;
      explanation = '';
    } else if (notesOnly) {
      label = count === 1 ? 'Delete note' : 'Delete notes';
      explanation = '';
    }
    return open(explanation + (count > 1 ? named(items, count) : ''), 'trash', button('ask-yes', label, { id, isFirst: true }) + cancel);
  }
  return open(count > 1 ? named(items, count) : '', 'later', button('ask-yes', `Yes, all ${count}`, { id, isFirst: true }) + cancel);
}

function renderSources(sources, items = []) {
  if (!sources.length) return '';
  const timeOfSource = (id) => {
    const item = items.find((one) => one.id === id);
    const time = item && item.kind !== 'event' ? renderTime(item.publishedAt) : '';
    return time && `<em>${time}</em>`;
  };
  const row = ({ id, title, kind, isGone }) => (isGone
    ? `<span class="ask-source is-gone">${iconSvg(kind, 14)}<span>${plain(title)}</span><em>No longer here</em></span>`
    : `<button type="button" class="ask-source" data-action="open-ask-source" data-id="${escapeHtml(id)}">${iconSvg(kind, 14)}<span>${plain(title)}</span>${timeOfSource(id)}</button>`);
  const more = sources.slice(MAX_SOURCES);
  return `<section class="ask-sources" aria-label="Sources">${sources.slice(0, MAX_SOURCES).map(row).join('')}${more.length ? `<details><summary>${more.length} more</summary>${more.map(row).join('')}</details>` : ''}</section>`;
}

function renderEnd({ id, state: how, message, needsSettings, text }, isLast, hasRecovery) {
  if (how === 'done' || how === 'working') return '';
  const words = message || (how === 'stopped' ? 'Stopped.' : 'Your AI could not answer this. Try again.');
  return `
    <div class="ask-end ${how === 'failed' ? 'is-failed' : ''}" role="status"><span>${escapeHtml(words)}</span>
      ${needsSettings && !hasRecovery ? '<button type="button" class="link" data-action="open-ai">AI settings</button>' : ''}
      ${how === 'held' ? '<button type="button" class="link" data-action="ask-stop">Cancel question</button>' : isLast ? `<button type="button" class="link" data-action="ask-again" data-id="${id}" data-text="${escapeHtml(text)}">Ask again</button>` : ''}
    </div>`;
}

/** Answer text for a save-to-notes turn, following its live state. */
export function saveNotesAnswerText(turn, state) {
  const saveCard = turn.cards?.find((card) => card.kind === 'save-notes');
  if (!saveCard || saveCard.state === 'dismissed') return null;
  // Only words about the save are replaced by where it stands now, and only while the text itself is shown below them.
  const words = plainOf(turn.parts);
  if (!saveCard.summary || turn.texts?.some(({ isInAnswer }) => isInAnswer) || words.length >= MAX_TALK || (words.trim() && !SAVE_RE.test(words))) return null;
  if (saveCard.state === 'done') {
    const isQueued = saveCard.outcome === 'queued'
      || turn.receipts?.some((r) => r.label === 'Will save when your notes folder is available');
    return isQueued ? 'I’ll save it when your notes folder is available.' : 'Saved.';
  }
  const kb = state.server?.knowledge;
  if (!kb?.folder) return 'Choose a notes folder and I can save this there.';
  return kb.isObsidian ? 'Want me to save this to Obsidian?' : 'Want me to save this to your notes?';
}

export const goneWords = (name) => `${name} is no longer available. Ask uses your default model.`;

/** A model on this computer that is gone is not replaced by one in a cloud. */
export const heldWords = (name) => `${name} isn’t available. Start it, or choose another model.`;

/** Which model wrote an answer. What Counterphase answered by itself has none. */
function renderBy({ by, model, state }) {
  if (state !== 'done' || !by || !model) return '';
  const provider = by.replace(/ key$/, '');
  return `<p class="ask-line">${iconSvg('ask', 12)}<span>Answered by ${escapeHtml(provider === model ? model : `${model} in ${provider}`)}.</span></p>`;
}

/** @param {any} turn @param {any} state @param {{ isLast: boolean }} options */
export function renderTurn(turn, state, { isLast, hasRecovery = false }) {
  const isWorking = turn.state === 'working';
  const busy = state.ask.busy || new Set();
  const stateAnswer = isWorking ? null : saveNotesAnswerText(turn, state);
  const answerHtml = stateAnswer !== null ? renderText([{ text: stateAnswer }]) : renderText(turn.parts, state);
  return `
    <article class="ask-turn" data-key="turn-${turn.id}">
      <h3 class="ask-mine"><span class="sr-only">You asked: </span>${escapeHtml(turn.text)}</h3>
      <div class="ask-answer">
        ${turn.gone ? `<p class="ask-line ask-gone">${escapeHtml(goneWords(turn.gone))}</p>` : ''}
        <div class="ask-text">${answerHtml}</div>
        ${writtenTexts(turn).map((one) => `<section class="ask-wrote" data-key="wrote-${escapeHtml(one.id)}" aria-label="${escapeHtml(one.title || 'What Ask wrote')}">${one.title ? `<h4>${plain(one.title)}</h4>` : ''}<div class="ask-text">${renderText(one.parts, state)}</div></section>`).join('')}
        ${renderKeep(turn, state)}
        ${turn.receipts.map((receipt) => renderReceipt(receipt, busy)).join('')}
        ${turn.cards.filter((card) => isLast || card.kind !== 'choice').map((card) => renderCard(card, state)).join('')}
        ${isWorking ? `<div class="ask-progress"><i></i><span role="status">${escapeHtml(turn.doing || (turn.parts.length ? 'Writing' : 'Thinking'))}</span><button type="button" data-action="ask-stop">${iconSvg('stop', 14)}Stop</button></div>` : ''}
        ${renderEnd(turn, isLast, hasRecovery)}
        ${isWorking ? '' : renderTranscriptOffer(turn, state, { isLast })}
        ${isWorking ? '' : renderSources(turn.sources, state.items)}
        ${renderBy(turn)}
        ${isWorking || (turn.state !== 'done' && !turn.parts.length) ? '' : `<p class="ask-line">${iconSvg('lock', 12)}<span>${PRIVATE_LEFT}</span></p>`}
        ${turn.usedMemory ? `<p class="ask-line">${iconSvg('folder', 12)}<span>Used your agent’s memory. <button type="button" class="link" data-action="open-setting" data-id="ai.memory">Change</button></span></p>` : ''}
      </div>
    </article>`;
}

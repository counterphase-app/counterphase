import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { pauseTime } from './suggestions.js';

const FIRST = 5;
/** In the order of the page. `types` are those of a line. */
const GROUPS = [
  { id: 'sources', title: 'Sources', types: ['source'] },
  { id: 'people', title: 'People and channels', types: ['creator'] },
  { id: 'topics', title: 'Topics', types: ['topic', 'here', 'topicAngle'] },
  { id: 'subjects', title: 'Subjects', types: ['subject', 'subjectAngle'] },
];
const dayOf = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
/** An AI names subjects in lower case. */
const capital = (name) => name.charAt(0).toUpperCase() + name.slice(1);
const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

export function renderTaste({ taste }) {
  const { data, problem } = taste;
  if (!data) {
    return problem
      ? `<p class="taste-problem" role="alert">${escapeHtml(problem)}</p><div class="setting-buttons"><button type="button" class="btn" id="taste-load" data-action="load-taste">Try again</button></div>`
      : '<p class="setting-note" role="status">Loading…</p>';
  }
  const { lines, about, corrected, paused, off } = data;
  return `
    ${problem ? `<p class="taste-problem" role="alert">${escapeHtml(problem)}</p>` : ''}
    ${off ? '<p class="taste-paused" role="status">Learning is off. Nothing is recorded and past learning isn’t used to rank items. Your topics and rules still apply.</p>' : ''}
    ${!off && paused ? `<p class="taste-paused" role="status">Learning is paused${paused.until ? ` until ${escapeHtml(pauseTime(paused.until))}` : ''}. Nothing new is recorded, and what was learnt before still counts.</p>` : ''}
    <p class="setting-note">What you ask for always wins over this. Nothing is learnt from private items, and Counterphase never learns interests around health, religion, politics, money or relationships. Health, money and family labels are kept as codes on this computer for that item and your own rules only — and for private or No AI items, labels are computed locally by rules, never stored, and never sent to the cloud or to your agent.</p>
    ${lines.length ? GROUPS.map((group) => renderGroup(group, lines.filter(({ type }) => group.types.includes(type)), taste)).join('') : '<p class="taste-none">Nothing yet. Counterphase needs at least three items from one source, person or topic.</p>'}
    ${about.length ? `<h4 id="taste-h-about">What your sources write about</h4><ul class="taste-list" aria-labelledby="taste-h-about">${about.map((line) => renderAbout(line, taste)).join('')}</ul>` : ''}
    ${corrected.length ? `<h4 id="taste-h-corrected">Corrected by you</h4><ul class="taste-list" aria-labelledby="taste-h-corrected">${corrected.map((line) => renderCorrected(line, taste)).join('')}</ul>` : ''}`;
}

function renderGroup({ id, title }, lines, taste) {
  if (!lines.length) return '';
  const shown = taste.whole.includes(id) ? lines : lines.slice(0, FIRST);
  return `
    <h4 id="taste-h-${id}">${title}</h4>
    <ul class="taste-list" aria-labelledby="taste-h-${id}">${shown.map((line) => renderLine(line, taste)).join('')}</ul>
    ${shown.length < lines.length ? `<button type="button" class="link taste-all" id="taste-all-${id}" data-action="show-all-taste" data-id="${id}">Show all ${lines.length}</button>` : ''}`;
}

const button = (action, label, { id, isBusy, about }) =>
  `<button type="button" class="btn" id="${action}-${id}" data-action="${action}" data-id="${escapeHtml(id)}" aria-label="${escapeHtml(`${label}: ${about}`)}" ${isBusy ? 'disabled' : ''}>${label}</button>`;

function renderLine(line, { open, isBusy, data }) {
  const { id, type, name, source, effect, text, last, together, items, count } = line;
  const isOpen = open === id;
  const tools = { id, isBusy, about: source ? `${name}, in ${source}` : name };
  return `
    <li data-key="taste-${id}" class="${isOpen ? 'is-open' : ''}">
      <button type="button" class="taste-line" id="taste-${id}" data-action="open-taste" data-id="${id}" aria-expanded="${isOpen}" ${isOpen ? `aria-controls="taste-about-${id}"` : ''}>
        <span class="taste-mark ${effect === 'higher' ? 'is-up' : ''}">${iconSvg(effect === 'higher' ? 'more' : 'less', 15)}</span>
        <span><b>${escapeHtml(type === 'subject' || type === 'subjectAngle' ? capital(name) : name)}</b>${source ? ` <i>in ${escapeHtml(source)}</i>` : ''}<em>${escapeHtml(text)}</em></span>
        <span class="taste-open">${iconSvg('down', 15)}</span>
      </button>
      ${
        isOpen
          ? `<div class="taste-about" id="taste-about-${id}">
               ${items.length ? `<ul>${items.map((item) => `<li><button type="button" class="rule-item" data-action="open-evidence" data-id="${escapeHtml(item.id)}">${escapeHtml(item.title)}</button><em>${escapeHtml(item.did)}</em></li>`).join('')}</ul>` : ''}
               <p>${[count > items.length ? (items.length ? `And ${count - items.length} more.` : 'These items are no longer in your lists.') : '', `Last on ${dayOf(last)}.`, together ? `Goes with ${escapeHtml(list(together))}.` : ''].filter(Boolean).join(' ')}</p>
               <div class="taste-tools">
                 ${line.less ? button('less-taste', 'Less of this', tools) : ''}${button('wrong-taste', 'Not true', tools)}${button('forget-taste', 'Forget', tools)}${button('forget-taste-actions', 'Forget what I did too', tools)}
               </div>
               <p class="setting-note">“Not true” stays until you change it. “Forget” starts again from zero.</p>
               ${type === 'subject' ? renderSame(line, data.subjects, isBusy) : ''}
             </div>`
          : ''
      }
    </li>`;
}

function renderSame({ id, name }, subjects, isBusy) {
  const others = subjects.filter((one) => one !== name);
  if (!others.length) return '';
  return `
    <form id="taste-same-form" class="taste-same" data-name="${escapeHtml(name)}">
      <label for="taste-as-${id}">The same as</label>
      <select id="taste-as-${id}" name="as"><option value="">Choose a subject</option>${others.map((one) => `<option value="${escapeHtml(one)}">${escapeHtml(capital(one))}</option>`).join('')}</select>
      <button type="submit" class="btn" ${isBusy ? 'disabled' : ''}>Join them</button>
    </form>`;
}

const renderAbout = ({ id, name, topic, text }, { isBusy }) => `
  <li data-key="about-${id}" class="taste-row"><div><b>${escapeHtml(name)}</b> <i>mostly ${escapeHtml(topic)}</i><em>${escapeHtml(text)}</em></div>
    ${button('wrong-taste', 'That’s wrong', { id, isBusy, about: `${name}, mostly ${topic}` })}</li>`;

function renderCorrected({ id, type, name, source, as, topic }, { isBusy }) {
  const text = type === 'same' ? `The same as ${as}.` : type === 'about' ? `Not mostly ${topic}.` : 'Not true, so it has no effect.';
  return `
    <li data-key="corrected-${escapeHtml(id)}" class="taste-row"><div><b>${escapeHtml(['same', 'subject'].includes(type) ? capital(name) : name)}</b>${source ? ` <i>in ${escapeHtml(source)}</i>` : ''}<em>${escapeHtml(text)}</em></div>
      <button type="button" class="btn" id="back-${escapeHtml(id.replaceAll(' ', '-'))}" data-action="${type === 'same' ? 'part-subjects' : 'right-taste'}" data-id="${escapeHtml(id)}" data-name="${escapeHtml(name)}" aria-label="${escapeHtml(`Take back: ${name}`)}" ${isBusy ? 'disabled' : ''}>Take back</button></li>`;
}

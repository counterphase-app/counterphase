/** What the person's AI made of the open mail. Nothing of it for a private mail or an account without an agent. */
import { escapeHtml } from '../../shared/html.js';
import { voiceWaveSvg } from '../../shared/icons.js';
import { whyOf } from '../../shared/parts.js';
import { accountsOf, isWithAgent } from './list.js';
import { withoutSignature } from './signature.js';

export const isForAgent = (state, item) =>
  !item.private && !item.localLabel?.localOnly && item.mail?.box === 'inbox' && accountsOf(state).some((account) => account.source === item.mail.account && isWithAgent(account));

/** More and Less are for every mail that has an order, also a private one. An account without an agent is in the order of time. */
export const hasFeel = (state, item) =>
  (item.mail?.box || 'inbox') === 'inbox' && !accountsOf(state).some((account) => account.source === item.mail?.account && !isWithAgent(account));

/** What is asked (and any local people reason) is why a mail is here. */
export const mailFeel = (state, item) => {
  const ask = isForAgent(state, item) && !item.lowered ? item.mail.ask : '';
  const why = whyOf(state, item);
  const reason = ask && why && ask !== why ? `${ask} · ${why}` : (ask || why);
  return { reason, isOffered: hasFeel(state, item) };
};

export const canSummarise = (state, item) =>
  isForAgent(state, item) && !item.mail.summary && Boolean(state.server.ai) && (item.mail.count > 1 || item.body.length > 600);

export function renderMailVoice(state, item) {
  if (!isForAgent(state, item)) return '';
  const { summary, line, ask } = item.mail;
  const asked = !item.lowered && ask ? ask : '';
  // Without a summary the box is only for what is asked, with the sorting line under it. It is not called a summary.
  const text = summary?.text || (asked ? line : '');
  const title = asked && asked !== text ? asked : summary ? 'Summary' : 'Request';
  const wait = state.mail.summing?.id === item.id ? state.mail.summing : null;
  return `
    ${
      text || wait
        ? `<section class="voice-box mail-voice" aria-label="${summary || !asked ? 'AI summary' : 'What is asked'}">
             <div class="voice-box-head">${voiceWaveSvg(15)}<strong>${escapeHtml(title)}</strong></div>
             ${text ? `<p class="mail-voice-text">${escapeHtml(text)}</p>` : ''}
             ${summary?.points?.length ? `<ul class="voice-points">${summary.points.map((point) => `<li>${escapeHtml(point)}</li>`).join('')}</ul>` : ''}
             ${wait ? `<p class="voice-wait" role="status">${wait.message ? escapeHtml(wait.message) : 'Summarising…'}</p>` : ''}
           </section>`
        : ''
    }`;
}

/** Short answers. A click puts the words in the reply, where the person changes and sends them. */
export function renderReplies(state, item) {
  const { replies } = item.mail || {};
  if (state.isReadOnly || !replies?.length || !isForAgent(state, item) || item.mail.isAnswered) return '';
  if (state.mail.details[item.id]?.conversation?.some((row) => row.isMine && row.at >= item.publishedAt)) return '';
  const one = state.mail.drafts[state.mail.details[item.id]?.answer];
  const { draft } = one || {};
  // What is on its way can't change any more.
  if (draft && !['draft', 'refused'].includes(draft.state)) return '';
  const here = one && withoutSignature(state, one).trim();
  return `
    <section class="replies" aria-label="Suggested replies">
      <div class="replies-row">${replies.map(({ label, text }, n) => `<button type="button" data-action="mail-reply" data-id="${escapeHtml(item.id)}" data-n="${n}" aria-pressed="${text.trim() === here}">${escapeHtml(label)}</button>`).join('')}</div>
    </section>`;
}

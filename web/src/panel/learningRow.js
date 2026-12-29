/** How well Counterphase knows a new person: one row in Glance under Your AI. The server counts it and says when it is over. */
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';

const STAGES = [
  { name: 'Still learning', line: () => 'Read, save and dismiss as usual. Every choice teaches Counterphase.' },
  { name: 'Getting better', line: (count) => `Counterphase has learnt from ${count.toLocaleString('en-GB')} of your choices.` },
  { name: 'Knows your main interests', line: () => 'Correct Counterphase when it gets something wrong.' },
  { name: 'Knows you well', line: (_count, asked) => (asked ? 'Counterphase keeps learning from what you do.' : 'What could Counterphase do better?') },
];

export function renderLearningRow({ server, isReadOnly, panel }) {
  const learnt = server?.ai?.learningStage;
  const stage = STAGES[learnt?.stage - 1];
  if (!stage || learnt.hidden || panel?.editing) return '';
  const canAnswer = learnt.stage === STAGES.length && !learnt.asked && !isReadOnly;
  return `<section class="wd w learn-row" data-key="learning-row" aria-label="How well Counterphase knows you">
<button type="button" class="learn-open" id="learning-row-open" data-action="open-setting" data-id="you.learning" title="See what Counterphase has learnt">
<span class="learn-meter" role="img" aria-label="Step ${learnt.stage} of ${STAGES.length}:">${STAGES.map((_, at) => `<i${at < learnt.stage ? ' class="is-on"' : ''}></i>`).join('')}</span>
<b>${stage.name}</b><span class="sm mute">${escapeHtml(stage.line(learnt.count, learnt.asked))}</span></button>
${isReadOnly ? '' : `<button type="button" class="ib learn-close" data-action="close-learning-row" aria-label="Hide this for good" title="Hide this for good">${iconSvg('close', 14)}</button>`}
${canAnswer ? '<button type="button" class="b learn-answer" data-action="answer-learning-row" data-id="you.learning">Correct what it learnt</button>' : ''}</section>`;
}

// Run explicitly with Node. Offline synthetic classifier smoke test.
import { decisionProvider } from '../server/modules/ai/decide.mjs';
import { askLocalModel } from '../server/modules/ai/local-model.mjs';
import { buildMailPrompt, readSorting, SORT_PROMPT, SORT_SCHEMA } from '../server/modules/mail/sort-prompt.mjs';
import { buildPrompt, readAnswer, SYSTEM_PROMPT, ANSWER_SCHEMA } from '../server/modules/ai/prompt.mjs';

const examples = [
  ['mail', 'Friday news', 'Thank you for joining us this term. Please sign the school trip form by noon tomorrow. Collection has moved to 15:00.', 'matters'],
  ['mail', 'Sortie scolaire', 'Merci de confirmer la participation de votre enfant avant demain midi.', 'matters'],
  ['mail', 'Direct debit', 'Your scheduled payment will be collected automatically. No action is needed.', 'recent'],
  ['mail', 'Offre spéciale', 'Profitez de 40 % de réduction sur toutes les chaussures ce weekend.', 'recent'],
  ['feed', 'Local AI on a laptop', 'We measured offline inference speed and memory use for three small language models.', 'priority'],
  ['feed', 'Offre du jour', 'Achetez deux t-shirts et recevez le troisième gratuitement.', 'routine'],
  ['mail', 'Studio keys', 'Can you let me know by 4 pm who will collect the keys?', 'matters'],
  ['mail', 'Rendez-vous', 'Pouvez-vous me répondre avant vendredi pour fixer la date de la réunion ?', 'matters'],
  ['mail', 'Reçu', 'Votre facture a été réglée. Merci pour votre achat.', 'recent'],
  ['feed', 'On-device models', 'How we ran a language model offline on a phone without a network connection.', 'priority'],
];
const model = process.argv[2];
const provider = decisionProvider('gliner');
for (const [kind, title, text, expected] of examples) {
  const item = { title, text, from: 'Example', at: Date.now(), kind: 'reading', source: 'Example' };
  const mail = kind === 'mail';
  const interests = ['Local AI'];
  const prompt = mail ? buildMailPrompt([item], Date.now()) : buildPrompt([item], { interests });
  const start = performance.now();
  const signal = AbortSignal.timeout(60000);
  const result = model ? await askLocalModel({ server: 'llamacpp', model, prompt, signal,
    systemPrompt: mail ? SORT_PROMPT : SYSTEM_PROMPT, schema: mail ? SORT_SCHEMA : ANSWER_SCHEMA })
    : await provider.ask({ prompt, signal });
  const outcome = mail ? readSorting(result.text, [item], !model)[0]?.lane
    : readAnswer(result.text, [item], interests, !model)[0]?.score >= 70 ? 'priority' : 'routine';
  console.log(title, expected, outcome, Math.round(performance.now() - start), 'ms', result.tokens || '');
}

/** Dictation in Settings: on or off in this browser, and the speech model on the computer of Counterphase. */
import { escapeHtml } from '../html.js';
import { megabytes, renderBar, STAYS } from './views.js';

const speechOf = (state) => state.server?.speech;
const WORDS = ['dictation', 'dictate', 'speak', 'speech', 'voice', 'microphone', 'talk', 'say', 'transcribe'];

export const DICTATION_SETTINGS = [
  {
    id: 'general.dictation', title: 'Dictation', note: `A microphone in every text field of this browser. ${STAYS}`,
    synonyms: [...WORDS, 'type', 'instead of typing', 'recording', 'audio'],
    isShown: (state) => Boolean(speechOf(state)) && speechOf(state).state !== 'unsupported',
    control: { kind: 'switch', value: ({ dictation }) => dictation.isOn, set: ({ store }, value) => store.setDictation(value) },
  },
  {
    id: 'general.dictationTidy', title: 'Tidy what I say',
    note: 'Leaves out “um”, repeats and false starts. Names, numbers and quotes stay as you said them.',
    synonyms: [...WORDS, 'spoken words', 'tidy', 'clean', 'filler', 'um', 'uh', 'exact', 'verbatim', 'polish'],
    isShown: (state) => Boolean(speechOf(state)) && speechOf(state).state !== 'unsupported',
    control: {
      kind: 'choice',
      options: [
        { value: 'tidy', label: 'Tidy up what I say' },
        { value: 'raw', label: 'Exactly as I said it' },
      ],
      value: ({ dictation }) => (dictation.tidy === false ? 'raw' : 'tidy'),
      set: ({ store }, value) => store.setDictationTidy(value === 'tidy'),
    },
  },
  {
    id: 'general.speechModel', title: 'Speech on this computer', note: (state) => `Turns your voice into text without the internet.${speechOf(state)?.bytes ? ` ${megabytes(speechOf(state).bytes)}.` : ''}`,
    synonyms: [...WORDS, 'speech model', 'language', 'english', 'dutch', 'german', 'download', 'remove', 'offline', 'parakeet'],
    isShown: (state) => Boolean(speechOf(state)),
    value: (state) => ({ ready: 'On this computer', missing: 'Not here yet', fetching: 'On its way', unsupported: 'Not possible here' })[speechOf(state).state],
    control: { kind: 'custom', name: 'speechModel' },
  },
];

const button = (action, label, isFirst = false) => `<button type="button" class="btn ${isFirst ? 'is-first' : ''}" data-action="${action}">${label}</button>`;
const FROM = `<span class="setting-note">NVIDIA Parakeet TDT 0.6B v3 (int8, CC BY 4.0), downloaded once from Hugging Face.</span>
  <span class="setting-note">Also transcribes a podcast episode when you ask. The sound comes from the publisher, as when you play it, and nothing is sent anywhere to transcribe it.</span>`;

export function renderSpeechModel(state) {
  const speech = speechOf(state);
  const problem = speech.problem ? `<p class="dictation-problem" role="status">${escapeHtml(speech.problem)}</p>` : '';
  if (speech.state === 'unsupported') return problem;
  if (speech.state === 'fetching') {
    return `${renderBar(speech)}<div class="speech-model"><span class="num">${megabytes(speech.done || 0)} of ${megabytes(speech.bytes)}</span>${button('stop-speech-model', 'Stop')}</div>${FROM}`;
  }
  const isReady = speech.state === 'ready';
  return `${problem}<div class="speech-model"><span>${isReady ? `On this computer, ${megabytes(speech.bytes)}` : `Not here yet, ${megabytes(speech.bytes)}`}</span>${isReady ? button('remove-speech-model', 'Remove') : button('get-speech-model', problem ? 'Try again' : 'Download model', true)}</div>${FROM}`;
}

export const dictationActions = {
  'get-speech-model': ({ store }) => void store.getSpeechModel(),
  'stop-speech-model': ({ store }) => void store.stopSpeechModel(),
  'remove-speech-model': ({ store }) => void store.removeSpeechModel(),
};

const RATES = [0.8, 1, 1.25, 1.5, 2];
const UNAVAILABLE = 'No matching on-device voice is available.';
const FAILED = 'Reading aloud stopped. Try again.';

export const canReadAloud = () => typeof globalThis.SpeechSynthesisUtterance === 'function'
  && typeof globalThis.speechSynthesis?.getVoices === 'function';

function localVoices(synth) {
  return synth.getVoices().filter((voice) => voice.localService === true && voice.lang);
}

function chooseVoice(synth, language) {
  if (!language) return undefined;
  const voices = localVoices(synth);
  const lang = language.toLowerCase();
  return voices.find((voice) => voice.lang.toLowerCase() === lang)
    || voices.find((voice) => voice.lang.toLowerCase().split('-')[0] === lang.split('-')[0]);
}

/** Snapshot the spoken text independently of the reader's layout and rendered highlights. */
function passages(prose) {
  const parts = [];
  for (const block of prose.children) {
    if (block.matches('figure')) continue;
    let text = block.innerText.replace(/\s+/g, ' ').trim();
    while (text.length > 220) {
      const space = text.lastIndexOf(' ', 220);
      const cut = space > 0 ? space : text.match(/^.{1,220}/u)[0].length;
      parts.push(text.slice(0, cut));
      text = text.slice(cut).trimStart();
    }
    if (text) parts.push(text);
  }
  return parts;
}

export function focusReadAloud(core, { audioAllowed, releaseSound, update }) {
  const { state } = core;
  let session = null;
  let attempt = null;
  const change = (next, notify = true) => {
    update({ readAloud: { ...state.focus.readAloud, ...next } });
    if (notify) core.notify();
  };
  const stillHere = () => state.focus.isOpen && attempt?.id === state.selectedId && !core.isReadOnly();

  function stopReadAloud(notify = true, problem = '') {
    if (!attempt) return false;
    const previous = session;
    session = null;
    if (previous) {
      previous.synth.cancel();
      // Cancellation empties the queue but can leave the browser paused.
      if (previous.synth.paused) previous.synth.resume();
    }
    if (notify && stillHere()) {
      const active = globalThis.document?.activeElement;
      if (active?.matches('[data-action="focus-read-aloud-stop"], [data-action="focus-read-aloud-speed"]')) {
        active.closest('.focus-speech')?.querySelector('[data-action="focus-read-aloud"]')?.focus({ preventScroll: true });
      }
    }
    if (!problem) attempt = null;
    change({ mode: 'idle', problem }, notify);
    return true;
  }

  // Check again before each passage and resume. A voice can disappear while speaking.
  const currentVoice = ({ synth, voice }) => localVoices(synth).find((candidate) =>
    candidate.voiceURI === voice.voiceURI && candidate.lang === voice.lang);

  function speakNext(current) {
    if (!stillHere() || !audioAllowed()) return stopReadAloud();
    const text = current.parts[current.index];
    if (!text) {
      session = null;
      return stopReadAloud();
    }
    try {
      const voice = currentVoice(current);
      if (!voice) return stopReadAloud(true, UNAVAILABLE);
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = state.focus.readAloud.rate;
      current.utterance = utterance;
      utterance.onend = () => {
        if (session !== current || current.utterance !== utterance) return;
        current.utterance = null;
        current.index += 1;
        if (state.focus.readAloud.mode === 'playing') speakNext(current);
      };
      utterance.onerror = () => {
        if (session === current && current.utterance === utterance) stopReadAloud(true, FAILED);
      };
      current.synth.speak(utterance);
    } catch {
      stopReadAloud(true, FAILED);
    }
  }

  return {
    stopReadAloud,
    checkReadAloud() {
      if (attempt && (!stillHere() || !audioAllowed())) return stopReadAloud();
      return false;
    },
    refreshReadAloudVoices() {
      if (session && !currentVoice(session)) return stopReadAloud(true, UNAVAILABLE);
      if (attempt && state.focus.readAloud.problem === UNAVAILABLE &&
          chooseVoice(globalThis.speechSynthesis, attempt.language)) stopReadAloud();
    },
    toggleReadAloud(prose, id) {
      if (!canReadAloud() || !audioAllowed() || core.isReadOnly() || id !== state.selectedId || !prose) return;
      const synth = globalThis.speechSynthesis;
      if (session && stillHere()) {
        try {
          if (state.focus.readAloud.mode === 'playing') {
            synth.pause();
            change({ mode: 'paused' });
          } else {
            if (!currentVoice(session)) return stopReadAloud(true, UNAVAILABLE);
            synth.resume();
            change({ mode: 'playing' });
            if (session && !session.utterance) speakNext(session);
          }
        } catch {
          stopReadAloud(true, FAILED);
        }
        return;
      }
      const parts = passages(prose);
      if (!parts.length) return;
      // Article text does not currently carry a language on every source.
      const language = prose.closest('[lang]')?.lang || document.documentElement.lang;
      attempt = { id, language };
      try {
        const voice = chooseVoice(synth, language);
        if (!voice) return stopReadAloud(true, UNAVAILABLE);
        if (synth.speaking || synth.pending || synth.paused) return stopReadAloud(true, 'Other speech is playing. Try again when it stops.');
        releaseSound();
        session = { synth, voice, parts, index: 0, utterance: null };
        change({ mode: 'playing', problem: '' }, false);
        speakNext(session);
        if (session) core.notify();
      } catch {
        stopReadAloud(true, FAILED);
      }
    },
    cycleReadAloudRate() {
      if (!session || !stillHere()) return;
      const rate = state.focus.readAloud.rate;
      // Apply the rate to the next passage without restarting the current one.
      change({ rate: RATES[(RATES.indexOf(rate) + 1) % RATES.length] });
    },
  };
}

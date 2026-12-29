/** Whether this browser shows the microphone, and how far the speech model on the server is. */
import { isTranscribing } from '../../player/transcribe.js';

const LOOK_AGAIN_MS = 700;
/** A transcript of an episode moves more slowly than a download. */
const LOOK_AT_WORK_MS = 1500;

export function dictationSlice(core) {
  const { state, own, prefs } = core;
  let timer = null;
  state.dictation = {
    isOn: prefs.get('dictation', true) !== false,
    tidy: prefs.get('dictationTidy', true) !== false,
  };

  const setSpeech = (speech) => {
    noticeJob(state.server.speech?.job, speech?.job);
    state.server = { ...state.server, speech };
    core.notify();
  };

  /** When a transcript or its summary is ready, the lists are fetched again. */
  function noticeJob(before, after) {
    if (!before || !after || before.id !== after.id) return;
    if ((after.state === 'done' && before.state !== 'done') || (before.summary === 'writing' && after.summary !== 'writing')) setTimeout(() => void core.syncServer?.(), 0);
  }

  /** The page itself only looks now and then, which is too slow for a bar that fills. */
  const isMoving = (speech) => speech?.state === 'fetching' || isTranscribing(speech);

  function follow() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      const answer = await own.activeAdapter.callFeature('/api/speech/status').catch(() => null);
      if (answer) setSpeech(answer);
      if (isMoving(state.server.speech)) follow();
    }, state.server.speech?.state === 'fetching' ? LOOK_AGAIN_MS : LOOK_AT_WORK_MS);
  }
  core.followSpeech = () => {
    if (!timer && isMoving(state.server.speech)) follow();
  };

  async function ask(name) {
    try {
      setSpeech(await own.activeAdapter.callFeature(`/api/speech/${name}`, {}));
      core.followSpeech();
    } catch (err) {
      if (err.code === 'rejected') core.setToast(err.message);
      else setSpeech({ ...state.server.speech, problem: err.message });
      core.notify();
    }
  }

  core.applySpeech = (speech) => {
    noticeJob(state.server.speech?.job, speech?.job);
    // Also after the page was closed and opened again while something was on its way.
    if (!timer && isMoving(speech)) setTimeout(() => core.followSpeech(), 0);
    return speech;
  };

  return {
    setDictation(isOn) {
      state.dictation = { ...state.dictation, isOn };
      prefs.set('dictation', isOn);
      core.notify();
    },
    setDictationTidy(tidy) {
      state.dictation = { ...state.dictation, tidy };
      prefs.set('dictationTidy', tidy);
      core.notify();
    },
    getSpeechModel: () => ask('fetch'),
    stopSpeechModel: () => ask('fetch/stop'),
    removeSpeechModel: () => ask('remove'),
  };
}

export const canDictate = (state) => Boolean(state.server?.speech && state.server.speech.state !== 'unsupported' && state.dictation.isOn);

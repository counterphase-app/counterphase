import { LIVE_DEFAULT_SECTION_IDS } from '../state/customization.js';

export function modeSlice(core) {
  const { state, baseSectionIds } = core;

  function isLiveMode() {
    return Boolean(state.info && state.info.mode === 'live');
  }

  function isLiveDisconnected() {
    return isLiveMode() && state.live.status === 'disconnected';
  }

  function isSnapshotMode() {
    return Boolean(state.info && state.info.mode === 'snapshot');
  }

  function isReaderSession() {
    return isSnapshotMode() || isLiveMode();
  }

  function isReadOnly() {
    return Boolean(
      state.info &&
        (state.info.readOnly || state.info.mode === 'snapshot' || state.info.mode === 'live'),
    );
  }

  function canCustomizeLayout() {
    if (isLiveMode()) {
      return !isLiveDisconnected();
    }
    return !isReadOnly();
  }

  function getAllowedSectionIds() {
    return isLiveMode() ? LIVE_DEFAULT_SECTION_IDS : baseSectionIds;
  }

  function guardReadOnly(message) {
    if (!isReadOnly()) return false;
    const resolved =
      message ||
      (isLiveMode()
        ? 'Live reader is read-only · Actions stay in Counterphase on your Mac'
        : 'Imported snapshot is read-only · Return to demo for local demo actions');
    core.setToast(resolved, false);
    core.notify();
    return true;
  }

  // ---- Layout kept by `counterphase serve` ---------------------------------------------------

  Object.assign(core, { isLiveMode, isLiveDisconnected, isSnapshotMode, isReaderSession, isReadOnly, canCustomizeLayout, getAllowedSectionIds, guardReadOnly });

  return {};
}

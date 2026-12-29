/** The two small windows of the bar, as in the Mac app: the sound with its volume, and the text with its size. */
import { openPopover } from '../../shared/menu.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { fontOf, FONTS } from '../look.js';
import { NOISES } from './sound.js';
import { focusSize, TEXT_SIZES } from './state.js';

const radio = (field, value, label, isOn) =>
  `<button type="button" role="radio" aria-checked="${isOn}" data-${field}="${value}">${escapeHtml(label)}</button>`;

export function openFocusSound(anchor, store) {
  const draw = () => {
    const { focus, podcast } = store.getState();
    if (podcast.playingId || podcast.loading) return '<h2>Background sound</h2><p>Sound is off while something plays.</p>';
    return `
      <h2>Background sound</h2>
      <div class="focus-noises" role="radiogroup" aria-label="Sound">${[['off', 'Off'], ...NOISES].map(([kind, label]) => radio('noise', kind, label, focus.ambient ? focus.noise === kind : kind === 'off')).join('')}</div>
      <label class="focus-slide">${iconSvg('speakerLow', 14)}<input type="range" min="0" max="100" value="${Math.round(focus.volume * 100)}" aria-label="Volume" data-volume>${iconSvg('speaker', 16)}</label>
      <p>Made on this computer as it plays. It fades out when you leave.</p>`;
  };
  openPopover(anchor, 'Background sound', 'focus-pop', draw, (control) => {
    if (control.dataset.noise) void store.setFocusNoise(control.dataset.noise);
    else if (control.matches('[data-volume]')) store.setFocusVolume(Number(control.value) / 100);
  });
}

export function openFocusLook(anchor, store) {
  const draw = () => {
    const state = store.getState();
    return `
      <div class="focus-faces" role="radiogroup" aria-label="Typeface">${[...FONTS].reverse().map(({ id, label }) => radio('face', id, label, fontOf(state) === id)).join('')}</div>
      <label class="focus-slide"><span class="is-small">A</span><input type="range" min="${TEXT_SIZES.min}" max="${TEXT_SIZES.max}" step="1" value="${focusSize(state)}" aria-label="Text size" data-size><span class="is-large">A</span></label>`;
  };
  openPopover(anchor, 'Text size and typeface', 'focus-pop look-pop', draw, (control) => {
    if (control.dataset.face) store.setLook({ font: control.dataset.face });
    else if (control.matches('[data-size]')) store.setFocusSize(Number(control.value));
  });
}

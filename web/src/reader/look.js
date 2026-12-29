/** How a text looks in the reader: size, letters and the length of the lines. Focus takes the letters and has its own size. Kept in this browser. */

/** In steps, because the page may have no styles of its own in its HTML. See reader.css. */
export const SIZES = 7;
const NORMAL = 1;
/** From here on Counterphase calls it large, also for the person's agent. */
const LARGE = 3;
export const FONTS = [{ id: 'sans', label: 'Sans' }, { id: 'serif', label: 'Serif' }];
export const WIDTHS = [{ id: 'narrow', label: 'Short' }, { id: 'normal', label: 'Normal' }, { id: 'wide', label: 'Long' }];

const known = (list, value, other) => (list.some(({ id }) => id === value) ? value : other);

export function readLook(saved) {
  return {
    size: Number.isInteger(saved?.size) && saved.size >= 0 && saved.size < SIZES ? saved.size : NORMAL,
    font: known(FONTS, saved?.font, ''),
    width: known(WIDTHS, saved?.width, 'normal'),
  };
}

/** The size in steps. The person's agent only says normal or large, and wins when that is not what this browser had. */
export function sizeOf({ readerScale, look }) {
  const isLarge = readerScale === 'large';
  return look.size >= LARGE === isLarge ? look.size : isLarge ? LARGE : NORMAL;
}

export const scaleOf = (size) => (size >= LARGE ? 'large' : 'normal');

/** Until the person chooses, the reader has the letters of the page and Focus those of a book. */
export const fontOf = ({ look, focus }) => look.font || (focus?.isOpen ? 'serif' : 'sans');

export const lookClasses = (state) => `size-${sizeOf(state)} font-${fontOf(state)} width-${state.look.width}`;

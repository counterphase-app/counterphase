/** The same widths as in the styles. Below `PHONE`, the page is one column. From `WIDE`, the panel fits beside it. */
export const PHONE = 760;
export const WIDE = 1180;
/** From `SIDE`, the list, the open item and the side panel fit beside each other (frame/shell.css). */
export const SIDE = 1020;
export const isNarrow = () => window.matchMedia(`(max-width: ${PHONE}px)`).matches;
/** For words that are shorter on a phone. Drawn without a page, there is room. */
export const isPhone = () => Boolean(globalThis.window?.matchMedia) && isNarrow();
export const isWide = () => window.matchMedia(`(min-width: ${WIDE}px)`).matches;
export const isSide = () => window.matchMedia(`(min-width: ${SIDE}px)`).matches;
export const roomNow = () => (isNarrow() ? 'phone' : isWide() ? 'wide' : 'middle');

/** Tells which of the three the window is, each time that changes. Returns how to stop. */
export function followRoom(tell) {
  const lines = [window.matchMedia(`(max-width: ${PHONE}px)`), window.matchMedia(`(min-width: ${WIDE}px)`)];
  const onChange = () => tell(roomNow());
  for (const line of lines) line.addEventListener('change', onChange);
  return () => lines.forEach((line) => line.removeEventListener('change', onChange));
}
